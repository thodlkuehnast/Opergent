// One turn of an OpenAI persona: starts `codex app-server`, resumes the
// persona's session (a Codex thread) or starts one, streams the answer and
// routes every approval Codex asks for to the app. The app never sees the
// sign-in; Codex keeps it in its own folder.

import path from 'node:path'
import type { PermissionResult, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import { isCommandRule, ruleMayCover } from '../../../shared/rules'
import type { PlanLimits, TokenCounts } from '../../../shared/types'
import { APP_TOOL_PREFIX, APP_TOOL_SERVER, appToolSchema, type AppTool } from '../apptools'
import type { ClaudeTurnResult, PermissionAsk, TurnErrorKind } from '../claude'
import { codexArgs, LOCKED_PROFILE, lockedSandbox, type CodexSetup } from './config'
import { CodexClient, exitMessage, RpcError, type SpawnCodex } from './rpc'
import { breakdown, limitsFromSnapshot, turnTokens, type CodexTokenUpdate } from './usage'

export interface CodexTurnHandlers {
  onStart(info: { threadId: string }): void
  /** A piece of the answer while it streams. */
  onTextDelta(text: string): void
  /** A finished message of the answer. */
  onText(text: string): void
  onToolUse(id: string, name: string, input: Record<string, unknown>): void
  onToolResult(id: string, output: string, isError: boolean): void
  /** Tokens of the turn so far, while it runs. */
  onTokens(tokens: TokenCounts): void
  /** Usage limits of the ChatGPT plan; a window that is missing stays as it was. */
  onLimits(limits: PlanLimits): void
  /** Whether the app would like fresh usage limits. */
  limitsStale(): boolean
  onActivity(text: string): void
  askPermission(ask: PermissionAsk): Promise<PermissionResult>
}

export interface CodexTurnParams {
  cwd: string
  model: string
  effort: string
  setup: CodexSetup
  /**
   * The instructions of a new session: Codex's own plus the persona's as
   * developer instructions. A black box replaces Codex's own with its name.
   */
  instructions: { developer: string } | { base: string }
  /** What changed in the persona's instructions since its session started; added before the turn. */
  update: string | null
  prompt: string
  resume: string | null
  /** Command rules that need no card: the persona's and the topic's. */
  allowedRules: string[]
  /**
   * The paths the sandbox keeps from the commands: the folders no AI may
   * reach (see lock.ts). Empty without the sandbox.
   */
  locked: string[]
  /** Codex isolates the commands with the process isolation of Windows itself (MXC), which keeps the lock without a setup. */
  mxc?: boolean
  /**
   * The tools of the app. A new session gets them as tools of its own and
   * keeps them; a resumed one has the ones it started with.
   */
  appTools: AppTool[]
  env: Record<string, string | undefined>
  /** The turn runs on your OpenAI API key, which the environment carries, instead of the ChatGPT sign-in. */
  apiKey?: boolean
  /** The app's version, for Codex's hello. */
  version: string
  platform: NodeJS.Platform
}

interface CodexTurnInfo {
  id: string
  status: string
  error: { message?: string; codexErrorInfo?: unknown } | null
}

/** How long Codex may take to start and answer a question before the turn gives up. */
const START_TIMEOUT_MS = 60_000
/** After a stop, Codex gets this long to end the turn before its process ends. */
const STOP_GRACE_MS = 15_000

/** Characters that make a command more than one plain command. */
const SHELL_SYNTAX = /[;&|`$<>\n\r(){}]/

const SHELL = /(^|[\\/\s"'])(bash|sh|zsh|dash)(\.exe)?["']?\s+-l?c\s/i
const POWERSHELL = /(^|[\\/\s"'])(powershell|pwsh)(\.exe)?["']?(\s|$)/i

/** The tool name the app uses for a command: PowerShell on Windows, Bash elsewhere. */
export function commandTool(command: string): 'Bash' | 'PowerShell' {
  return POWERSHELL.test(command) ? 'PowerShell' : 'Bash'
}

/** The command as you would type it, without the shell Codex wraps it in. */
export function commandText(command: unknown, actions: unknown): string {
  const list = Array.isArray(actions) ? actions : []
  const single = list.length === 1 && list[0] && typeof (list[0] as { command?: unknown }).command === 'string'
  if (single) return String((list[0] as { command: string }).command).trim()
  const full = typeof command === 'string' ? command.trim() : ''
  const shell = /^\S*?(?:bash|sh|zsh)(?:\.exe)?\s+-l?c\s+'([\s\S]*)'$/.exec(full)
  if (shell) return shell[1].replace(/'\\''/g, "'").trim()
  const ps = /^(?:"[^"]*"|\S+)\s+(?:-NoProfile\s+)?-Command\s+(?:"([\s\S]*)"|'([\s\S]*)'|([\s\S]*))$/i.exec(full)
  if (ps && POWERSHELL.test(full)) return (ps[1] ?? ps[2] ?? ps[3] ?? '').trim()
  return full
}

/** A rule for "Always allow": the start Codex proposes, unless that is a whole shell script. */
export function suggestedRule(tool: string, amendment: unknown): string | null {
  if (!Array.isArray(amendment) || amendment.length === 0 || !amendment.every((t) => typeof t === 'string')) return null
  const tokens = amendment as string[]
  if (SHELL.test(`${tokens[0]} ${tokens[1] ?? ''} `) || POWERSHELL.test(tokens[0])) return null
  const prefix = tokens.join(' ').trim()
  if (!prefix || SHELL_SYNTAX.test(prefix)) return null
  return `${tool}(${prefix}:*)`
}

/** A command that one of the rules allows without a card. Only plain commands, never chains. */
export function commandAllowed(rules: string[], tool: string, command: string): boolean {
  if (!command || SHELL_SYNTAX.test(command)) return false
  return rules.some((rule) => isCommandRule(rule) && ruleMayCover(rule, tool, command))
}

/** The arguments of a tool call as an object; Codex may send them as a JSON string. */
function toolArguments(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function changeTool(kind: unknown): 'Write' | 'Edit' | 'Delete' {
  const type = kind && typeof kind === 'object' ? (kind as { type?: unknown }).type : null
  if (type === 'add') return 'Write'
  if (type === 'delete') return 'Delete'
  return 'Edit'
}

interface FileChange {
  path: string
  tool: 'Write' | 'Edit' | 'Delete'
}

function fileChanges(raw: unknown): FileChange[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((c) => c && typeof c === 'object' && typeof (c as { path?: unknown }).path === 'string')
    .map((c) => ({ path: (c as { path: string }).path, tool: changeTool((c as { kind?: unknown }).kind) }))
}

/** Whether Codex runs the session with the sandbox with the lock. */
function takesLock(profile: unknown): boolean {
  return (profile as { id?: unknown } | null | undefined)?.id === LOCKED_PROFILE
}

function withoutLock(result: ClaudeTurnResult): ClaudeTurnResult {
  result.error = { kind: 'other', message: 'Codex did not take the lock for the folders no AI may reach, so the turn did not start.' }
  return result
}

/** What went wrong, in the app's kinds: not signed in, a limit, or anything else. */
export function errorOf(error: CodexTurnInfo['error'] | undefined, fallback: string): { kind: TurnErrorKind; message: string } {
  const info = error?.codexErrorInfo
  const code = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : ''
  const message = error?.message?.trim() || fallback
  if (code === 'unauthorized') return { kind: 'auth', message }
  if (code === 'usageLimitExceeded' || code === 'rateLimitExceeded') return { kind: 'rate-limit', message }
  return { kind: 'other', message }
}

async function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export class CodexTurn {
  private client: CodexClient | null = null
  private threadId: string | null = null
  private turnId: string | null = null
  private stopRequested = false
  private interrupted = false
  private stopTimer: NodeJS.Timeout | null = null
  private finishTurn: ((turn: CodexTurnInfo) => void) | null = null
  private readonly tokenUpdates: CodexTokenUpdate[] = []
  private readonly texts: string[] = []
  /** File changes Codex is about to make, by item, for their approvals. */
  private readonly changes = new Map<string, FileChange[]>()
  private readonly commands = new Map<string, { tool: string; command: string }>()
  /** Approvals waiting for an answer; they are withdrawn when the turn ends. */
  private readonly asking = new Set<AbortController>()
  private lastError: CodexTurnInfo['error'] = null
  /** Command rules of the persona and the topic, and the ones allowed during the turn. */
  private readonly commandRules: string[]

  constructor(
    private readonly spawn: SpawnCodex,
    private readonly params: CodexTurnParams,
    private readonly handlers: CodexTurnHandlers,
    /** More arguments for Codex, e.g. a test model. */
    private readonly extraArgs: string[] = []
  ) {
    this.commandRules = params.allowedRules.filter(isCommandRule)
  }

  get stopping(): boolean {
    return this.stopRequested
  }

  /** Rules you allowed during the turn ("Always allow"). */
  allowRules(rules: string[]): void {
    for (const rule of rules) {
      if (isCommandRule(rule) && !this.commandRules.includes(rule)) this.commandRules.push(rule)
    }
  }

  /** Ends the turn at once, e.g. when the app quits. */
  close(): void {
    this.stopRequested = true
    this.withdrawAll()
    this.client?.close()
  }

  /** Stops the turn: Codex is interrupted and ends it with what it has. */
  async stop(): Promise<void> {
    if (this.stopRequested) return
    this.stopRequested = true
    this.handlers.onActivity('Stopping…')
    this.withdrawAll()
    await this.interrupt()
  }

  private async interrupt(): Promise<void> {
    const client = this.client
    if (!client) return
    // Before the turn has started there is nothing to interrupt; run() stops at its next step.
    if (!this.threadId || !this.turnId || this.interrupted) return
    this.interrupted = true
    this.stopTimer = setTimeout(() => client.close(), STOP_GRACE_MS)
    try {
      await client.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId })
    } catch (err) {
      console.warn('Codex did not take the stop; ending it:', err instanceof Error ? err.message : err)
      client.close()
    }
  }

  async run(): Promise<ClaudeTurnResult> {
    const { params, handlers } = this
    const result: ClaudeTurnResult = {
      sessionId: params.resume,
      text: '',
      error: null,
      usage: null,
      tokens: null,
      apiKeySource: null,
      stopped: false
    }
    const startedAt = Date.now()
    let turnStarted = false
    try {
      if (this.stopRequested) return this.done(result)
      const client = new CodexClient(
        this.spawn({ args: [...codexArgs(params.setup, params.apiKey), ...this.extraArgs], env: params.env, cwd: params.cwd })
      )
      this.client = client
      const completed = new Promise<CodexTurnInfo>((resolve, reject) => {
        this.finishTurn = resolve
        client.onExit((info) => reject(new Error(exitMessage(info))))
      })
      // The promise may end before anyone waits for it, e.g. when Codex does not start.
      completed.catch(() => undefined)
      client.onNotification((method, p) => this.notification(method, p))
      client.onRequest((method, p) => this.serverRequest(method, p))

      await within(client.initialize(params.version), START_TIMEOUT_MS, 'Codex did not start in time.')
      const account = await within(
        client.request<{ account: { type?: string } | null; requiresOpenaiAuth?: boolean }>('account/read', { refreshToken: false }),
        START_TIMEOUT_MS,
        'Codex did not answer in time.'
      )
      // On the API key, Codex needs no sign-in.
      if (!params.apiKey && account.requiresOpenaiAuth !== false && account.account?.type !== 'chatgpt') {
        result.error = { kind: 'auth', message: 'Codex is not signed in with ChatGPT.' }
        return this.done(result)
      }
      if (params.setup.sandboxed && params.platform === 'win32') {
        const readiness = await client.request<{ status?: string }>('windowsSandbox/readiness', undefined)
        if (readiness.status !== 'ready') {
          const message =
            readiness.status === 'updateRequired'
              ? 'The Codex sandbox on this computer needs to be set up again.'
              : 'The Codex sandbox is not set up on this computer yet.'
          result.error = { kind: 'sandbox', message }
          return this.done(result)
        }
      }
      // A turn on the API key uses no plan, so it has no limits to show.
      if (!params.apiKey && handlers.limitsStale()) void this.fetchLimits(client, START_TIMEOUT_MS)
      if (this.stopRequested) return this.done(result)

      const { setup } = params
      const thread: Record<string, unknown> = {
        cwd: params.cwd,
        model: params.model,
        approvalPolicy: setup.approvalPolicy
      }
      // With the lock, the sandbox comes as a permission profile instead of the sandbox mode.
      const locked = await this.lockedSandbox(client)
      if (locked) thread.config = locked
      else thread.sandbox = setup.sandbox
      if ('base' in params.instructions) thread.baseInstructions = params.instructions.base
      if (params.resume) {
        let profile: unknown
        try {
          const resumed = await client.request<{ activePermissionProfile?: unknown }>('thread/resume', {
            ...thread,
            threadId: params.resume,
            excludeTurns: true
          })
          profile = resumed.activePermissionProfile
        } catch (err) {
          // Codex does not know the session (any more): the app starts a new one from the log.
          if (err instanceof RpcError && err.code !== null) {
            result.error = { kind: 'session', message: err.message }
            return this.done(result)
          }
          throw err
        }
        this.threadId = params.resume
        if (locked && !takesLock(profile)) return this.done(withoutLock(result))
        if (params.update) {
          await client.request('thread/inject_items', {
            threadId: params.resume,
            items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: params.update }] }]
          })
        }
      } else {
        if ('developer' in params.instructions) thread.developerInstructions = params.instructions.developer
        if (params.appTools.length) {
          // In a namespace of their own, which Codex offers the model as calls of their own (see config.ts).
          thread.dynamicTools = [
            {
              type: 'namespace',
              name: APP_TOOL_SERVER,
              description: '',
              tools: params.appTools.map((t) => ({ type: 'function', name: t.name, description: t.description, inputSchema: appToolSchema(t) }))
            }
          ]
        }
        const started = await client.request<{ thread: { id: string }; activePermissionProfile?: unknown }>('thread/start', {
          ...thread,
          ephemeral: false
        })
        this.threadId = started.thread.id
        // A new session that did not take the lock is not kept.
        if (locked && !takesLock(started.activePermissionProfile)) return this.done(withoutLock(result))
      }
      result.sessionId = this.threadId
      handlers.onStart({ threadId: this.threadId })
      if (this.stopRequested) return this.done(result)

      handlers.onActivity('Thinking…')
      const turn: Record<string, unknown> = {
        threadId: this.threadId,
        input: [{ type: 'text', text: params.prompt, text_elements: [] }]
      }
      if (params.effort) turn.effort = params.effort
      const answer = await client.request<{ turn: { id: string } }>('turn/start', turn)
      this.turnId = this.turnId ?? answer.turn.id
      turnStarted = true
      this.reportTokens()
      if (this.stopRequested) void this.interrupt()

      const info = await completed
      if (info.status === 'failed' && !this.stopRequested) {
        result.error = errorOf(info.error ?? this.lastError, 'Codex could not finish the turn.')
      } else if (info.status === 'interrupted' && !this.stopRequested) {
        result.error = errorOf(info.error ?? this.lastError, 'Codex ended the turn early.')
      }
      // The limits after this turn, while Codex still runs.
      if (!params.apiKey && handlers.limitsStale()) await this.fetchLimits(client, 4000)
    } catch (err) {
      if (!this.stopRequested && !result.error) {
        result.error = { kind: 'other', message: err instanceof Error ? err.message : String(err) }
      }
    } finally {
      this.withdrawAll()
      if (this.stopTimer) clearTimeout(this.stopTimer)
      this.client?.close()
    }
    if (turnStarted) {
      const tokens = turnTokens(this.tokenUpdates, this.turnId)
      result.tokens = tokens
      result.usage = {
        durationMs: Date.now() - startedAt,
        inputTokens: tokens?.input ?? 0,
        outputTokens: tokens?.output ?? 0,
        cacheReadTokens: tokens?.cache ?? 0,
        cacheCreationTokens: 0
      }
    }
    return this.done(result)
  }

  /**
   * The sandbox with the lock, when Codex can keep it on this computer: on
   * Windows only with MXC or the sandbox set up with administrator rights.
   * Null without it; the sandbox mode of the setup applies then.
   */
  private async lockedSandbox(client: CodexClient): Promise<Record<string, unknown> | null> {
    const { params } = this
    if (!params.setup.sandboxed || !params.locked.length) return null
    if (params.platform === 'win32' && !params.mxc) {
      const answer = await within(
        client.request<{ config?: { windows?: { sandbox?: unknown } | null } }>('config/read', { includeLayers: false }),
        START_TIMEOUT_MS,
        'Codex did not answer in time.'
      )
      if (answer.config?.windows?.sandbox !== 'elevated') return null
    }
    return lockedSandbox(params.setup, params.locked)
  }

  private done(result: ClaudeTurnResult): ClaudeTurnResult {
    result.text = this.texts.join('\n\n')
    result.stopped = this.stopRequested
    return result
  }

  private reportTokens(): void {
    const tokens = turnTokens(this.tokenUpdates, this.turnId)
    if (tokens) this.handlers.onTokens(tokens)
  }

  private async fetchLimits(client: CodexClient, timeoutMs: number): Promise<void> {
    try {
      const answer = await within(client.request<{ rateLimits?: unknown }>('account/rateLimits/read', undefined), timeoutMs, 'timeout')
      const limits = limitsFromSnapshot(answer.rateLimits)
      if (limits.weekly || limits.fiveHour) this.handlers.onLimits(limits)
    } catch (err) {
      // Without them the chat shows no limits.
      console.warn('Codex did not report the usage limits:', err instanceof Error ? err.message : err)
    }
  }

  // ------------------------------------------------------------ what Codex reports

  private notification(method: string, raw: unknown): void {
    const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    // One process serves one turn; anything about another thread is not ours.
    if (typeof p.threadId === 'string' && this.threadId && p.threadId !== this.threadId) return
    const { handlers } = this
    switch (method) {
      case 'turn/started': {
        const id = (p.turn as { id?: unknown } | undefined)?.id
        if (!this.turnId && typeof id === 'string') this.turnId = id
        return
      }
      case 'item/agentMessage/delta':
        if (typeof p.delta === 'string') handlers.onTextDelta(p.delta)
        return
      case 'item/started':
        this.itemStarted(p.item)
        return
      case 'item/completed':
        this.itemCompleted(p.item)
        return
      case 'thread/tokenUsage/updated': {
        const usage = (p.tokenUsage ?? {}) as Record<string, unknown>
        this.tokenUpdates.push({
          turnId: typeof p.turnId === 'string' ? p.turnId : '',
          total: breakdown(usage.total),
          last: breakdown(usage.last),
          contextWindow: typeof usage.modelContextWindow === 'number' ? usage.modelContextWindow : null
        })
        this.reportTokens()
        return
      }
      case 'account/rateLimits/updated': {
        const limits = limitsFromSnapshot(p.rateLimits)
        if (limits.weekly || limits.fiveHour) handlers.onLimits(limits)
        return
      }
      case 'error':
        if (p.willRetry === true) handlers.onActivity('Connection problem, trying again…')
        else if (p.error && typeof p.error === 'object') this.lastError = p.error as CodexTurnInfo['error']
        return
      case 'turn/completed': {
        const turn = (p.turn ?? {}) as Partial<CodexTurnInfo>
        if (this.turnId && turn.id && turn.id !== this.turnId) return
        this.finishTurn?.({ id: String(turn.id ?? ''), status: String(turn.status ?? 'completed'), error: turn.error ?? null })
        return
      }
      default:
        return
    }
  }

  private itemStarted(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return
    const item = raw as Record<string, unknown>
    const id = String(item.id ?? '')
    switch (item.type) {
      case 'reasoning':
        this.handlers.onActivity('Thinking…')
        return
      case 'agentMessage':
        this.handlers.onActivity('Writing…')
        return
      case 'commandExecution': {
        const tool = commandTool(String(item.command ?? ''))
        const command = commandText(item.command, item.commandActions)
        this.commands.set(id, { tool, command })
        this.handlers.onToolUse(id, tool, { command })
        return
      }
      case 'fileChange': {
        const changes = fileChanges(item.changes)
        this.changes.set(id, changes)
        changes.forEach((change, i) => this.handlers.onToolUse(`${id}#${i}`, change.tool, { file_path: change.path }))
        return
      }
      case 'webSearch':
        this.handlers.onActivity('Searching the web')
        return
      case 'contextCompaction':
        this.handlers.onActivity('Making room in the context…')
        return
      case 'dynamicToolCall':
        this.handlers.onToolUse(id, `${APP_TOOL_PREFIX}${String(item.tool ?? '')}`, toolArguments(item.arguments))
        return
      default:
        return
    }
  }

  private itemCompleted(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return
    const item = raw as Record<string, unknown>
    const id = String(item.id ?? '')
    const status = String(item.status ?? '')
    switch (item.type) {
      case 'agentMessage': {
        const text = typeof item.text === 'string' ? item.text.trim() : ''
        if (text) {
          this.texts.push(text)
          this.handlers.onText(text)
        }
        return
      }
      case 'commandExecution': {
        if (!this.commands.has(id)) {
          const tool = commandTool(String(item.command ?? ''))
          this.handlers.onToolUse(id, tool, { command: commandText(item.command, item.commandActions) })
        }
        this.commands.delete(id)
        const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : ''
        const failed = status !== 'completed' || (typeof item.exitCode === 'number' && item.exitCode !== 0)
        this.handlers.onToolResult(id, output, failed)
        return
      }
      case 'fileChange': {
        const known = this.changes.get(id)
        const changes = known ?? fileChanges(item.changes)
        this.changes.delete(id)
        changes.forEach((change, i) => {
          if (!known) this.handlers.onToolUse(`${id}#${i}`, change.tool, { file_path: change.path })
          this.handlers.onToolResult(`${id}#${i}`, '', status !== 'completed')
        })
        return
      }
      case 'dynamicToolCall': {
        const items = Array.isArray(item.contentItems) ? (item.contentItems as { type?: unknown; text?: unknown }[]) : []
        const output = items.map((c) => (c.type === 'inputText' && typeof c.text === 'string' ? c.text : '')).join('\n')
        this.handlers.onToolResult(id, output, status !== 'completed' || item.success === false)
        return
      }
      case 'webSearch': {
        const action = (item.action ?? {}) as Record<string, unknown>
        const url = typeof action.url === 'string' ? action.url : ''
        const query = typeof item.query === 'string' ? item.query : typeof action.query === 'string' ? action.query : ''
        const [tool, input] = url ? ['WebFetch', { url }] : ['WebSearch', { query }]
        if (!url && !query) return
        this.handlers.onToolUse(id, tool, input)
        this.handlers.onToolResult(id, '', false)
        return
      }
      default:
        return
    }
  }

  // ------------------------------------------------------------ what Codex asks

  private async serverRequest(method: string, raw: unknown): Promise<unknown> {
    const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    if (method === 'item/commandExecution/requestApproval') return { decision: await this.commandApproval(p) }
    if (method === 'item/fileChange/requestApproval') return { decision: await this.fileApproval(p) }
    if (method === 'item/tool/call') return this.toolCall(p)
    // Everything else stays with Codex's defaults; the sign-in above all.
    throw new Error(`Opergent does not answer ${method}.`)
  }

  /** Codex calls one of the app's tools. */
  private async toolCall(p: Record<string, unknown>): Promise<{ contentItems: { type: 'inputText'; text: string }[]; success: boolean }> {
    const answer = (text: string, success: boolean) => ({ contentItems: [{ type: 'inputText' as const, text }], success })
    if (this.stopRequested) return answer('The user stopped this turn.', false)
    const tool = p.namespace === APP_TOOL_SERVER ? this.params.appTools.find((t) => t.name === p.tool) : undefined
    if (!tool) return answer(`Unknown tool ${String(p.tool ?? '')}.`, false)
    const result = await tool.run(toolArguments(p.arguments))
    return answer(result.text, !result.isError)
  }

  private async commandApproval(p: Record<string, unknown>): Promise<'accept' | 'decline' | 'cancel'> {
    if (this.stopRequested) return 'cancel'
    const id = String(p.itemId ?? '')
    const known = this.commands.get(id)
    const tool = known?.tool ?? commandTool(String(p.command ?? ''))
    const command = commandText(p.command, p.commandActions) || known?.command || ''
    if (commandAllowed(this.commandRules, tool, command)) return 'accept'
    const rule = suggestedRule(tool, p.proposedExecpolicyAmendment)
    const suggestions: PermissionUpdate[] = rule
      ? [{ type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: tool, ruleContent: rule.slice(tool.length + 1, -1) }] }]
      : []
    const reason = typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim() : null
    return this.ask({
      toolName: tool,
      toolUseId: id,
      input: { command },
      suggestions,
      blockedPath: null,
      decisionReason: reason,
      // One click must not allow a whole chain of commands.
      suppressAlways: SHELL_SYNTAX.test(command)
    })
  }

  private async fileApproval(p: Record<string, unknown>): Promise<'accept' | 'decline' | 'cancel'> {
    if (this.stopRequested) return 'cancel'
    const id = String(p.itemId ?? '')
    const changes = this.changes.get(id) ?? []
    // Without the files, there is nothing to show on a card.
    if (!changes.length) return 'decline'
    // The card names the file that needs it most: one outside the work folder, else the first.
    const outside = changes.find((c) => {
      const rel = path.relative(this.params.cwd, path.resolve(this.params.cwd, c.path))
      return rel.startsWith('..') || path.isAbsolute(rel)
    })
    const change = outside ?? changes.find((c) => c.tool === 'Delete') ?? changes[0]
    const grantRoot = typeof p.grantRoot === 'string' && p.grantRoot ? p.grantRoot : null
    return this.ask({
      toolName: change.tool,
      toolUseId: id,
      input: { file_path: change.path },
      suggestions: [],
      blockedPath: grantRoot,
      decisionReason: typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim() : null,
      suppressAlways: true
    })
  }

  private async ask(ask: Omit<PermissionAsk, 'signal'>): Promise<'accept' | 'decline' | 'cancel'> {
    const controller = new AbortController()
    this.asking.add(controller)
    try {
      const result = await this.handlers.askPermission({ ...ask, signal: controller.signal })
      if (result.behavior === 'allow') return 'accept'
      return result.interrupt ? 'cancel' : 'decline'
    } finally {
      this.asking.delete(controller)
    }
  }

  private withdrawAll(): void {
    for (const controller of this.asking) controller.abort()
    this.asking.clear()
  }
}
