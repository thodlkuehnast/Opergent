// The Claude sign-in of Claude Code, for the settings. Claude Code signs in by
// itself: it opens the sign-in page in the browser and keeps the sign-in in its
// own folder. The app only starts its commands “auth status”, “auth login” and
// “auth logout” and reads what they print. It never reads or keeps the sign-in,
// and it shows the plan, not the email address of the account.

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { ClaudeStatus } from '../../shared/types'

/** A command of Claude Code while it runs. */
export interface ClaudeCommand {
  /** What it prints, in pieces as they come. */
  onOutput(listener: (text: string) => void): void
  /** The exit code; null when it was ended or could not start. */
  done: Promise<number | null>
  kill(): void
  /** Writes to what it reads, e.g. the code of the sign-in page; missing where the command reads nothing. */
  input?(text: string): void
}

export type RunClaude = (args: string[]) => ClaudeCommand

export interface ClaudeAccountDeps {
  /** Starts a command of Claude Code; null when the program is missing. */
  run: RunClaude | null
  /** Opens the sign-in page in the browser again, if Claude Code could not. */
  openUrl(url: string): Promise<void>
  /** Opens the sign-in page as soon as Claude Code names it, for a Claude Code that cannot open the browser itself (in Linux). */
  openPageItself?: boolean
  onChange(status: ClaudeStatus): void
}

/** The code the sign-in page shows: two parts with a # in the middle, as Claude Code reads it. */
const SIGN_IN_CODE = /^[A-Za-z0-9._~-]+#[A-Za-z0-9._~-]+$/

/** How long a sign-in in the browser may take. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000
const CALL_TIMEOUT_MS = 30_000

/** The pages a sign-in may open: Anthropic's own, over https. */
const SIGN_IN_HOST = /^(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)$/i

/** The path of the Claude Code that comes with the app (with the Agent SDK), or null when it is not installed. */
export function findClaude(platform: string = process.platform, arch: string = process.arch): string | null {
  const base = `@anthropic-ai/claude-agent-sdk-${platform}-${arch}`
  const packages = platform === 'linux' ? [base, `${base}-musl`] : [base]
  const file = platform === 'win32' ? 'claude.exe' : 'claude'
  // The main process is CommonJS; tests may run it as a module.
  const require = createRequire(typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.js'))
  for (const name of packages) {
    try {
      const candidate = path.join(path.dirname(require.resolve(`${name}/package.json`)), file)
      if (existsSync(candidate)) return candidate
    } catch {
      // Not installed for this system; try the next one.
    }
  }
  return null
}

/**
 * The version of the Claude Code that comes with the app, as the Agent SDK
 * names it; the Claude sandbox installs the same one in Linux. Empty when it
 * cannot be read.
 */
export function bundledClaudeVersion(): string {
  const require = createRequire(typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.js'))
  try {
    // The package file is not among the exports of the SDK; it lies next to its main file.
    const main = require.resolve('@anthropic-ai/claude-agent-sdk')
    const pkg = JSON.parse(readFileSync(path.join(path.dirname(main), 'package.json'), 'utf8')) as { claudeCodeVersion?: unknown }
    const version = typeof pkg.claudeCodeVersion === 'string' ? pkg.claudeCodeVersion.trim() : ''
    return /^\d+\.\d+\.\d+$/.test(version) ? version : ''
  } catch {
    return ''
  }
}

/** Runs Claude Code's commands with the environment of the turns, so the status is the one the turns get. */
export function claudeRunner(binary: string, env: () => Record<string, string | undefined>, cwd: string): RunClaude {
  return (args) => {
    const listeners: ((text: string) => void)[] = []
    const emit = (text: string) => {
      for (const listener of listeners) listener(text)
    }
    const child = spawn(binary, args, { cwd, env: env(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    child.stdout?.on('data', (chunk: Buffer) => emit(chunk.toString('utf8')))
    child.stderr?.on('data', (chunk: Buffer) => emit(chunk.toString('utf8')))
    // Nothing is typed in: a sign-in finishes in the browser.
    child.stdin?.on('error', () => undefined)
    const done = new Promise<number | null>((resolve) => {
      child.on('error', (err) => {
        emit(`\nClaude Code could not start: ${err.message}\n`)
        resolve(null)
      })
      child.on('close', (code) => resolve(code))
    })
    return {
      onOutput: (listener) => listeners.push(listener),
      done,
      kill: () => {
        if (child.exitCode === null && !child.killed) child.kill()
      }
    }
  }
}

/** The address of the sign-in page in what Claude Code printed; empty while there is none. */
export function signInAddress(text: string): string {
  for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try {
      const url = new URL(match[0])
      if (url.protocol === 'https:' && SIGN_IN_HOST.test(url.hostname)) return url.toString()
    } catch {
      // Not an address.
    }
  }
  return ''
}

/** What “claude auth status --json” says, as the settings show it. */
export function statusFromJson(raw: unknown): Pick<ClaudeStatus, 'signedIn' | 'method' | 'plan'> {
  const data = (raw && typeof raw === 'object' ? raw : {}) as { loggedIn?: unknown; authMethod?: unknown; subscriptionType?: unknown }
  if (data.loggedIn !== true) return { signedIn: false, method: '', plan: '' }
  switch (data.authMethod) {
    case 'claude.ai':
    case 'oauth_token':
      return { signedIn: true, method: 'subscription', plan: typeof data.subscriptionType === 'string' ? data.subscriptionType : '' }
    case 'api_key':
    case 'api_key_helper':
      return { signedIn: true, method: 'api-key', plan: '' }
    default:
      return { signedIn: true, method: 'other', plan: '' }
  }
}

/** The JSON object in the output; Claude Code may print a line before it. */
function jsonOf(output: string): unknown {
  const start = output.indexOf('{')
  const end = output.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error('Claude Code gave no status.')
  return JSON.parse(output.slice(start, end + 1))
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The last line Claude Code printed, for an error message; without its question for a code. */
function lastLine(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*Paste code here if prompted\s*>\s*/i, '').trim())
    .filter(Boolean)
  const line = lines.at(-1) ?? ''
  return line.length > 200 ? `${line.slice(0, 199)}…` : line
}

/** Waits for a command and returns its output and exit code; ends it after the time. */
async function finish(command: ClaudeCommand, ms: number): Promise<{ output: string; code: number | null }> {
  let output = ''
  command.onOutput((text) => (output += text))
  let timer: NodeJS.Timeout | undefined
  try {
    const code = await Promise.race([
      command.done,
      new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Claude Code did not answer in time.')), ms)))
    ])
    return { output, code }
  } catch (err) {
    command.kill()
    throw err
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export class ClaudeAccount {
  private signIn: { command: ClaudeCommand; url: string; canceled: boolean; codeSent: boolean } | null = null
  private error = ''
  private last: Pick<ClaudeStatus, 'signedIn' | 'method' | 'plan'> = { signedIn: false, method: '', plan: '' }

  constructor(private readonly deps: ClaudeAccountDeps) {}

  /** Asks Claude Code whether it is signed in, and how. */
  async status(): Promise<ClaudeStatus> {
    const run = this.deps.run
    if (!run) return this.base({ installed: false })
    try {
      const { output } = await finish(run(['auth', 'status', '--json']), CALL_TIMEOUT_MS)
      this.last = statusFromJson(jsonOf(output))
      return this.base(this.last)
    } catch (err) {
      return this.base({ error: `Claude Code did not answer: ${message(err)}` })
    }
  }

  /** Starts the sign-in: Claude Code opens the browser, the result comes as a change. */
  async startSignIn(): Promise<ClaudeStatus> {
    const run = this.deps.run
    if (!run) return this.status()
    if (this.signIn) return this.base(this.last)
    this.error = ''
    let command: ClaudeCommand
    try {
      command = run(['auth', 'login', '--claudeai'])
    } catch (err) {
      this.error = `The sign-in could not start: ${message(err)}`
      return this.changed()
    }
    const running = { command, url: '', canceled: false, codeSent: false }
    this.signIn = running
    let output = ''
    command.onOutput((text) => {
      output += text
      if (running.url) return
      running.url = signInAddress(output)
      if (running.url && this.signIn === running) {
        if (this.deps.openPageItself) void this.deps.openUrl(running.url).catch((err) => console.warn('Could not open the sign-in page:', err))
        this.changed()
      }
    })
    const timer = setTimeout(() => void this.cancelSignIn(), SIGN_IN_TIMEOUT_MS)
    void command.done.then(async (code) => {
      clearTimeout(timer)
      if (this.signIn === running) this.signIn = null
      if (code !== 0 && !running.canceled) {
        const reason = lastLine(output)
        this.error = `The sign-in did not finish${reason ? `: ${reason}` : '.'}`
      }
      this.deps.onChange(await this.status())
    })
    return this.changed()
  }

  /** Opens the sign-in page again, for when the browser did not open. */
  async openSignInPage(): Promise<void> {
    const url = this.signIn?.url
    if (url) await this.deps.openUrl(url)
  }

  /**
   * Hands Claude Code the code the sign-in page shows, for a sign-in whose page
   * cannot return to Claude Code by itself, as in the Claude sandbox. Only one
   * line in the form of such a code goes on.
   */
  async sendCode(code: string): Promise<ClaudeStatus> {
    const running = this.signIn
    if (!running?.command.input) {
      this.error = 'No sign-in is waiting for a code. Click “Sign in to Claude Code” first.'
      return this.changed()
    }
    const clean = code.trim()
    if (clean.length > 4096 || !SIGN_IN_CODE.test(clean)) {
      this.error = 'That does not look like the full code. Copy all of it, including the # in the middle.'
      return this.changed()
    }
    this.error = ''
    running.codeSent = true
    running.command.input(`${clean}\n`)
    return this.changed()
  }

  /** Ends a sign-in that is still waiting for the browser. */
  async cancelSignIn(): Promise<ClaudeStatus> {
    const running = this.signIn
    if (!running) return this.status()
    running.canceled = true
    running.command.kill()
    await Promise.race([running.command.done, new Promise((resolve) => setTimeout(resolve, 5000))])
    if (this.signIn === running) this.signIn = null
    return this.status()
  }

  /** Signs Claude Code out on this computer. */
  async signOut(): Promise<ClaudeStatus> {
    const run = this.deps.run
    if (!run) return this.status()
    this.error = ''
    try {
      const { output, code } = await finish(run(['auth', 'logout']), CALL_TIMEOUT_MS)
      if (code !== 0) this.error = `Signing out failed${lastLine(output) ? `: ${lastLine(output)}` : '.'}`
    } catch (err) {
      this.error = `Signing out failed: ${message(err)}`
    }
    const status = await this.status()
    // Signed out is signed out, even if Claude Code had nothing to remove.
    if (!status.signedIn && this.error) {
      this.error = ''
      status.error = ''
    }
    this.deps.onChange(status)
    return status
  }

  /** Ends a running sign-in, e.g. when the app quits. */
  close(): void {
    const running = this.signIn
    this.signIn = null
    if (running) {
      running.canceled = true
      running.command.kill()
    }
  }

  private changed(): ClaudeStatus {
    const status = this.base(this.last)
    this.deps.onChange(status)
    return status
  }

  private base(values: Partial<ClaudeStatus>): ClaudeStatus {
    return {
      installed: true,
      signedIn: false,
      method: '',
      plan: '',
      signingIn: this.signIn !== null,
      signInPage: !!this.signIn?.url,
      ...(this.signIn?.codeSent ? { codeSent: true } : {}),
      error: this.error,
      ...values
    }
  }
}
