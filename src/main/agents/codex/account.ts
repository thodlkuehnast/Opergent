// The ChatGPT sign-in of Codex and its Windows sandbox, for the settings.
// Codex does the sign-in itself: the app opens the address Codex gives in the
// browser and waits until Codex says it is done. The app never sees or keeps
// the sign-in, and it does not pass on the email address of the account.

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ModelInfo } from '../../../shared/models'
import type { CodexStatus, SandboxSetupMode } from '../../../shared/types'
import { codexArgs, MXC_CHECK_FOLDER } from './config'
import { codexModels } from './models'
import { CodexClient, type SpawnCodex } from './rpc'

export interface CodexAccountDeps {
  /** Starts Codex; null when the program is missing. */
  spawn: SpawnCodex | null
  env(): Record<string, string | undefined>
  /** Where Codex runs for these calls. */
  cwd: string
  version: string
  platform: NodeJS.Platform
  /** Opens the sign-in page in the browser. */
  openUrl(url: string): Promise<void>
  onChange(status: CodexStatus): void
  /** The models Codex offers, each time it lists them. */
  onModels?(models: ModelInfo[]): void
}

/** How long a sign-in in the browser may take. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000
/** How long the sandbox setup may take, with the question for administrator rights. */
const SETUP_TIMEOUT_MS = 10 * 60_000
const CALL_TIMEOUT_MS = 30_000
/** How long the model list is kept before Codex is asked again. */
const MODELS_TTL_MS = 30 * 60_000

/** Codex for questions about the account: no tools, nothing else. */
const ARGS = codexArgs({ sandbox: 'read-only', approvalPolicy: 'never', shell: false, web: false, sandboxed: false, blackBox: false })

function sandboxState(status: unknown): CodexStatus['sandbox'] {
  if (status === 'ready') return 'ready'
  if (status === 'notConfigured') return 'not-set-up'
  if (status === 'updateRequired') return 'update-required'
  return 'unknown'
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function within<T>(promise: Promise<T>, ms: number, text: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(text)), ms)))])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export class CodexAccount {
  private signIn: { client: CodexClient; loginId: string } | null = null
  private settingUp = false
  private error = ''
  private last: CodexStatus | null = null
  private modelList: { at: number; models: ModelInfo[] } | null = null
  private loadingModels: Promise<ModelInfo[]> | null = null
  private mxcAnswer: boolean | null = null
  private checkingMxc: Promise<boolean> | null = null

  constructor(private readonly deps: CodexAccountDeps) {}

  /** The models Codex offers; null when Codex is missing or did not answer. */
  async models(): Promise<ModelInfo[] | null> {
    if (!this.deps.spawn) return null
    if (this.modelList && Date.now() - this.modelList.at < MODELS_TTL_MS) return this.modelList.models
    try {
      return await this.loadModels()
    } catch {
      return this.modelList?.models ?? null
    }
  }

  /** Codex's list anew, also within the half hour, for the check for new models; throws when Codex is missing or does not answer. */
  async freshModels(): Promise<ModelInfo[]> {
    if (!this.deps.spawn) throw new Error('Codex is missing.')
    return this.loadModels()
  }

  /** Asks Codex, once for callers at the same time; throws when it does not answer or lists no model. */
  private loadModels(): Promise<ModelInfo[]> {
    this.loadingModels ??= this.askModels().finally(() => (this.loadingModels = null))
    return this.loadingModels
  }

  private async askModels(): Promise<ModelInfo[]> {
    const entries = await this.withCodex(async (client) => {
      const all: unknown[] = []
      let cursor: string | null = null
      do {
        const page: { data?: unknown[]; nextCursor?: string | null } = await client.request('model/list', { cursor, includeHidden: true })
        all.push(...(page.data ?? []))
        cursor = page.nextCursor ?? null
      } while (cursor && all.length < 500)
      return all
    })
    const models = codexModels(entries)
    if (!models.length) throw new Error('Codex listed no models.')
    this.modelList = { at: Date.now(), models }
    this.deps.onModels?.(models)
    return models
  }

  /**
   * Whether Codex isolates the commands with the process isolation of Windows
   * itself (MXC) on this computer. Codex in a new, empty folder of its own
   * says that its sandbox is ready only then, as nothing is set up there.
   * Asked once; after an error, asked again the next time.
   */
  async mxc(): Promise<boolean> {
    if (this.deps.platform !== 'win32' || !this.deps.spawn) return false
    if (this.mxcAnswer !== null) return this.mxcAnswer
    this.checkingMxc ??= this.checkMxc().finally(() => (this.checkingMxc = null))
    return this.checkingMxc
  }

  private async checkMxc(): Promise<boolean> {
    let folder: string | null = null
    try {
      folder = await mkdtemp(path.join(os.tmpdir(), MXC_CHECK_FOLDER))
      const env = { ...this.deps.env(), CODEX_HOME: folder }
      const client = new CodexClient(this.deps.spawn!({ args: ARGS, env, cwd: folder }))
      try {
        await within(client.initialize(this.deps.version), CALL_TIMEOUT_MS, 'Codex did not start in time.')
        const readiness = await within(
          client.request<{ status?: string }>('windowsSandbox/readiness', undefined),
          CALL_TIMEOUT_MS,
          'Codex did not answer in time.'
        )
        this.mxcAnswer = readiness.status === 'ready'
        return this.mxcAnswer
      } finally {
        client.close()
      }
    } catch (err) {
      console.warn('Codex did not say whether Windows isolates its commands:', message(err))
      return false
    } finally {
      if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined)
    }
  }

  /** Asks Codex whether it is signed in and whether its sandbox is ready. */
  async status(): Promise<CodexStatus> {
    if (!this.deps.spawn) return this.remember(this.base({ installed: false }))
    try {
      const found: Partial<CodexStatus> = await this.withCodex(async (client) => {
        const answer = await client.request<{ account: { type?: string; planType?: string } | null }>('account/read', {
          refreshToken: false
        })
        const account = answer.account
        const signedIn = account?.type === 'chatgpt'
        let sandbox: CodexStatus['sandbox'] = 'not-needed'
        let sandboxMode: CodexStatus['sandboxMode'] = ''
        if (this.deps.platform === 'win32') {
          const readiness = await client.request<{ status?: string }>('windowsSandbox/readiness', undefined)
          sandbox = sandboxState(readiness.status)
          // Codex keeps how it was set up in its settings.
          const config = await client.request<{ config?: { windows?: { sandbox?: unknown } | null } }>('config/read', { includeLayers: false })
          const mode = config.config?.windows?.sandbox
          sandboxMode = mode === 'elevated' || mode === 'unelevated' ? mode : ''
        }
        const plan = signedIn && account?.planType && account.planType !== 'unknown' ? account.planType : ''
        return { signedIn, plan, sandbox, sandboxMode }
      })
      // With MXC, Codex needs no setup and keeps the lock.
      if (await this.mxc()) Object.assign(found, { sandbox: 'ready', sandboxMode: 'mxc' })
      return this.remember(this.base(found))
    } catch (err) {
      return this.remember(this.base({ error: `Codex did not answer: ${message(err)}` }))
    }
  }

  /** Starts the sign-in: the browser opens, the result comes as a change. */
  async startSignIn(): Promise<CodexStatus> {
    const spawn = this.deps.spawn
    if (!spawn) return this.status()
    if (this.signIn) return this.current()
    this.error = ''
    const client = new CodexClient(spawn({ args: ARGS, env: this.deps.env(), cwd: this.deps.cwd }))
    try {
      await within(client.initialize(this.deps.version), CALL_TIMEOUT_MS, 'Codex did not start in time.')
      const started = await within(
        client.request<{ loginId?: string; authUrl?: string }>('account/login/start', { type: 'chatgpt' }),
        CALL_TIMEOUT_MS,
        'Codex did not answer in time.'
      )
      if (!started.loginId || !started.authUrl || !/^https:\/\//i.test(started.authUrl)) throw new Error('Codex gave no sign-in address.')
      const loginId = started.loginId
      this.signIn = { client, loginId }
      const timer = setTimeout(() => void this.cancelSignIn(), SIGN_IN_TIMEOUT_MS)
      client.onNotification((method, raw) => {
        if (method !== 'account/login/completed') return
        const p = (raw ?? {}) as { loginId?: string | null; success?: boolean; error?: string | null }
        if (p.loginId && p.loginId !== loginId) return
        clearTimeout(timer)
        if (!p.success) this.error = p.error && !/not completed|cancel/i.test(p.error) ? `The sign-in failed: ${p.error}` : ''
        this.endSignIn()
      })
      client.onExit(() => {
        clearTimeout(timer)
        if (this.signIn?.client === client) this.endSignIn()
      })
      await this.deps.openUrl(started.authUrl)
      return this.changed()
    } catch (err) {
      client.close()
      this.signIn = null
      this.error = `The sign-in could not start: ${message(err)}`
      return this.changed()
    }
  }

  /** Ends a sign-in that is still waiting for the browser. */
  async cancelSignIn(): Promise<void> {
    const running = this.signIn
    if (!running) return
    try {
      await within(running.client.request('account/login/cancel', { loginId: running.loginId }), 5000, 'timeout')
    } catch {
      // Codex ends with the process anyway.
    }
    this.endSignIn()
  }

  async signOut(): Promise<CodexStatus> {
    if (!this.deps.spawn) return this.status()
    this.error = ''
    try {
      await this.withCodex((client) => client.request('account/logout', undefined))
    } catch (err) {
      this.error = `Signing out failed: ${message(err)}`
    }
    const status = await this.status()
    // Codex may report a failure for a store that held nothing; signed out is signed out.
    if (!status.signedIn && this.error) {
      this.error = ''
      status.error = ''
    }
    this.deps.onChange(status)
    return status
  }

  /** Sets up Codex's sandbox on Windows; “elevated” asks Windows for administrator rights once. */
  async setUpSandbox(mode: SandboxSetupMode): Promise<CodexStatus> {
    if (!this.deps.spawn || this.deps.platform !== 'win32' || this.settingUp) return this.status()
    this.settingUp = true
    this.error = ''
    this.changed()
    try {
      await this.withCodex(async (client) => {
        const done = new Promise<{ success?: boolean; error?: string | null }>((resolve) => {
          client.onNotification((method, raw) => {
            if (method === 'windowsSandbox/setupCompleted') resolve((raw ?? {}) as { success?: boolean; error?: string | null })
          })
        })
        await client.request('windowsSandbox/setupStart', { mode })
        const result = await within(done, SETUP_TIMEOUT_MS, 'The setup took too long.')
        if (!result.success) this.error = `The sandbox setup failed${result.error ? `: ${result.error}` : '.'}`
      }, SETUP_TIMEOUT_MS + CALL_TIMEOUT_MS)
    } catch (err) {
      this.error = `The sandbox setup failed: ${message(err)}`
    } finally {
      this.settingUp = false
    }
    const status = await this.status()
    this.deps.onChange(status)
    return status
  }

  /** Ends a running sign-in, e.g. when the app quits. */
  close(): void {
    this.signIn?.client.close()
    this.signIn = null
  }

  private endSignIn(): void {
    const running = this.signIn
    if (!running) return
    this.signIn = null
    running.client.close()
    void this.status().then((status) => this.deps.onChange(status))
  }

  private async withCodex<T>(work: (client: CodexClient) => Promise<T>, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
    const client = new CodexClient(this.deps.spawn!({ args: ARGS, env: this.deps.env(), cwd: this.deps.cwd }))
    try {
      await within(client.initialize(this.deps.version), CALL_TIMEOUT_MS, 'Codex did not start in time.')
      return await within(work(client), timeoutMs, 'Codex did not answer in time.')
    } finally {
      client.close()
    }
  }

  private base(values: Partial<CodexStatus>): CodexStatus {
    return {
      installed: true,
      signedIn: false,
      plan: '',
      sandbox: this.deps.platform === 'win32' ? 'unknown' : 'not-needed',
      sandboxMode: '',
      signingIn: this.signIn !== null,
      settingUp: this.settingUp,
      error: this.error,
      ...values
    }
  }

  private remember(status: CodexStatus): CodexStatus {
    // With another account, Codex may offer other models.
    if (this.last && this.last.signedIn !== status.signedIn) this.modelList = null
    this.last = status
    return status
  }

  /** The last known status with what is going on now. */
  private current(): CodexStatus {
    const status = { ...(this.last ?? this.base({})), signingIn: this.signIn !== null, settingUp: this.settingUp, error: this.error }
    return this.remember(status)
  }

  private changed(): CodexStatus {
    const status = this.current()
    this.deps.onChange(status)
    return status
  }
}
