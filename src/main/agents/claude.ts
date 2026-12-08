// One turn of a Claude persona: starts Claude Code through the Agent SDK,
// resumes the persona's session, streams the answer and routes every
// permission question to the app. The app never sees or passes on tokens;
// Claude Code uses the login it manages itself.

import type {
  HookCallbackMatcher,
  McpSdkServerConfigWithInstance,
  ModelUsage,
  Options,
  PermissionResult,
  PermissionUpdate,
  Query,
  SDKControlGetUsageResponse,
  SDKMessage,
  SDKRateLimitInfo,
  SDKUserMessage,
  SandboxSettings,
  SpawnedProcess,
  SpawnOptions
} from '@anthropic-ai/claude-agent-sdk'
import { isCommandRule, ruleMayCover } from '../../shared/rules'
import type { LimitWindow, PlanLimits, TokenCounts } from '../../shared/types'
import type { Transcript } from '../store/transcripts'
import { APP_TOOL_SERVER, type AppTool } from './apptools'
import { withoutSecrets } from './env'
import { leavesWorkFolder } from './tools'
import { hostInput, linuxAbsolute, linuxLockReason, linuxToolPaths, type LinuxPlace } from './wsl/paths'

/** Starts a turn of Claude Code; the tools of the app come along and become an MCP server. */
export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options; appTools?: AppTool[] }) => Query

type Sdk = typeof import('@anthropic-ai/claude-agent-sdk')

let sdkQuery: QueryFn | null = null

/** Loads the Agent SDK on first use; it is an ES module, the main process is not. */
export async function loadSdkQuery(): Promise<QueryFn> {
  if (!sdkQuery) {
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    sdkQuery = ({ prompt, options, appTools }) => {
      if (!appTools?.length) return sdk.query({ prompt, options })
      const mcpServers = { ...options?.mcpServers, [APP_TOOL_SERVER]: appToolServer(sdk, appTools) }
      return sdk.query({ prompt, options: { ...options, mcpServers } })
    }
  }
  return sdkQuery
}

/**
 * The tools of the app as an MCP server inside the app. Claude Code always
 * sees them, so they never hide behind its tool search.
 */
export function appToolServer(sdk: Pick<Sdk, 'createSdkMcpServer' | 'tool'>, tools: AppTool[]): McpSdkServerConfigWithInstance {
  return sdk.createSdkMcpServer({
    name: APP_TOOL_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: tools.map((t) =>
      sdk.tool(t.name, t.description, t.shape, async (args) => {
        const result = await t.run(args)
        return { content: [{ type: 'text', text: result.text }], isError: result.isError }
      })
    )
  })
}

/** The file tools of Claude Code whose paths the app checks before Claude Code decides by itself. */
export const FILE_HOOK_TOOLS = 'Read|Glob|Grep|Edit|Write|NotebookEdit'
const FILE_TOOLS = new Set(FILE_HOOK_TOOLS.split('|'))

/** Variables that would make Claude Code bill an API key instead of the subscription. */
const KEY_VARIABLES = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']

/** The environment for Claude Code: no API keys, and no optional traffic such as surveys or feedback. */
export function claudeEnv(base: NodeJS.ProcessEnv): Record<string, string | undefined> {
  // A sign-in token made with "claude setup-token" is Claude Code's own; other secrets stay out.
  const env = withoutSecrets(base, ['CLAUDE_CODE_OAUTH_TOKEN'])
  for (const key of KEY_VARIABLES) delete env[key]
  // Set when the app was started from inside a Claude Code session; each turn is a session of its own.
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  for (const key of Object.keys(env)) {
    if (key.startsWith('OPERGENT_')) delete env[key]
  }
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  env.DISABLE_FEEDBACK_COMMAND = '1'
  // The personas keep their memory in the app; Claude Code's own memory of a folder would be shared by all of them.
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'
  // Commands run in the foreground, so a turn ends when its work is done.
  env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '1'
  return env
}

/**
 * The environment for a turn on your Anthropic API key: Claude Code bills the
 * key instead of the subscription. Claude Code keeps the key away from the
 * commands, hooks and servers it starts.
 */
export function withApiKey(env: Record<string, string | undefined>, key: string): Record<string, string | undefined> {
  return { ...env, ANTHROPIC_API_KEY: key, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' }
}

/**
 * The environment for a turn of a persona: Claude Code keeps the prompt cache
 * for an hour rather than five minutes, on the subscription and on an API key
 * alike, so the session is still in the cache when the persona's next turn
 * comes after the other AIs had theirs. Writing to it costs twice the input
 * instead of 1.25 times.
 */
export function withHourCache(env: Record<string, string | undefined>): Record<string, string | undefined> {
  return { ...env, CLAUDE_CODE_PROMPT_CACHE_TTL: '1h' }
}

/**
 * Claude Code condenses the session of a persona when its context nears this
 * many tokens, also on a model with a window of a million: every request of a
 * turn sends the whole session again, so a larger session costs more at each
 * step. It sums up the session so far and goes on in the same session.
 */
export const COMPACT_WINDOW = 400_000

/** The environment for a turn of a persona: Claude Code condenses its session at about COMPACT_WINDOW tokens. */
export function withCompactWindow(env: Record<string, string | undefined>): Record<string, string | undefined> {
  return { ...env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(COMPACT_WINDOW) }
}

export interface PermissionAsk {
  toolName: string
  toolUseId: string
  /** In the sandbox: with the paths of the app instead of Linux paths. */
  input: Record<string, unknown>
  suggestions: PermissionUpdate[]
  blockedPath: string | null
  decisionReason: string | null
  suppressAlways: boolean
  signal: AbortSignal
  /** In the sandbox: a path lies only in Linux, or Linux could not tell where it leads. */
  outside?: boolean
  /** In the sandbox: where the paths really lead, through links Windows cannot follow. */
  extraPaths?: string[]
  /** In the sandbox: why no AI may reach the place at all, e.g. Claude Code's own folder in Linux. */
  lockedReason?: string | null
}

export interface ClaudeTurnHandlers {
  onInit(info: { sessionId: string; model: string; apiKeySource: string }): void
  /** A piece of the answer while it streams. */
  onTextDelta(text: string): void
  /** A finished text block of the answer. */
  onText(text: string): void
  onToolUse(id: string, name: string, input: Record<string, unknown>): void
  onToolResult(id: string, output: string, isError: boolean): void
  onRateLimit(info: SDKRateLimitInfo): void
  /** Tokens of the turn so far, while it runs. */
  onTokens(tokens: TokenCounts): void
  /** Usage limits of the subscription; null when no plan limits apply (e.g. an API key). */
  onLimits(limits: PlanLimits | null): void
  /** Whether the app would like fresh usage limits. */
  limitsStale(): boolean
  onActivity(text: string): void
  /** Claude Code condensed the session: its context before and, when it says, after. */
  onCompacted?(before: number, after: number | null): void
  askPermission(ask: PermissionAsk): Promise<PermissionResult>
}

export interface ClaudeTurnParams {
  cwd: string
  model: string
  effort: string
  tools: string[]
  /** The tools of the app: memory, look-up, decisions, main room. None for a black box. */
  appTools: AppTool[]
  /** Rules Claude Code may apply without asking (commands of the persona, rules of the topic). */
  allowedRules: string[]
  /** Added to Claude Code's own system prompt, or for a black box the whole system prompt: its name. */
  systemPrompt: { append: string } | { replace: string }
  prompt: string
  resume: string | null
  env: Record<string, string | undefined>
  /** Why a file tool may not run at all: it reaches a folder no AI may reach. Null when it may. */
  locked?: (tool: string, input: Record<string, unknown>, extra?: (string | null)[]) => Promise<string | null>
  /** Claude Code runs in the Claude sandbox, in Linux; null or missing: directly in Windows. */
  sandbox?: ClaudeSandbox | null
}

/** A turn in the Claude sandbox: Claude Code runs in the Linux of WSL2, with its own sandbox for the commands. */
export interface ClaudeSandbox {
  /** Starts Claude Code in Linux. */
  spawn(options: SpawnOptions): SpawnedProcess
  /** Claude Code in Linux. */
  claudePath: string
  sandbox: SandboxSettings
  /** The rules of the turn, as Claude Code's settings. */
  settings: Record<string, unknown>
  /** The work folder and the home folder in Linux, and how its paths map onto those of the app. */
  place: LinuxPlace
  /** Where Linux paths really lead, through links; null when Linux could not tell. */
  realPaths(paths: string[]): Promise<string[] | null>
}

export type TurnErrorKind = 'auth' | 'rate-limit' | 'session' | 'sandbox' | 'other'

export interface TurnUsage {
  durationMs: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  /** Of the tokens written to the cache, the ones kept for an hour; missing when the model does not say. */
  cacheCreationHourTokens?: number
}

export interface ClaudeTurnResult {
  sessionId: string | null
  /** All text blocks of the answer. */
  text: string
  error: { kind: TurnErrorKind; message: string } | null
  usage: TurnUsage | null
  /** Tokens of the turn for the chat; null when the model was never reached. */
  tokens: TokenCounts | null
  apiKeySource: string | null
  stopped: boolean
  /** In the work mode API chat: the conversation after the turn, kept with the session. */
  transcript?: Transcript
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
type Effort = (typeof EFFORTS)[number]

function asEffort(value: string): Effort | undefined {
  return (EFFORTS as readonly string[]).includes(value) ? (value as Effort) : undefined
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text') {
          return String((block as { text?: unknown }).text ?? '')
        }
        if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'image') return '[image]'
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

/** Signed in with a subscription rather than an API key. */
export function usesSubscription(apiKeySource: string | null): boolean {
  return apiKeySource === 'none' || apiKeySource === 'oauth'
}

/** One request to the model within a turn. */
export interface Step {
  input: number
  cacheWrite: number
  /** Of the cache writes, the ones kept for an hour, when the model says. */
  cacheWriteHour?: number
  cacheRead: number
  output: number
  /** The model reported the output tokens; until then they are estimated. */
  exact: boolean
  /** Characters of text and tool input streamed so far, and of thinking. */
  chars: number
  thinkingChars: number
  /** Thinking tokens Claude Code estimates while the model thinks. */
  thinkingTokens: number
}

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)

/** Of the tokens a request or a turn wrote to the cache, the ones kept for an hour; 0 when the usage does not say. */
function hourWrites(usage: unknown): number {
  const creation = usage && typeof usage === 'object' ? (usage as { cache_creation?: unknown }).cache_creation : undefined
  return creation && typeof creation === 'object' ? num((creation as { ephemeral_1h_input_tokens?: unknown }).ephemeral_1h_input_tokens) : 0
}

/** About four characters make a token. */
function estimateOutput(step: Step): number {
  return Math.ceil(step.chars / 4 + Math.max(step.thinkingChars / 4, step.thinkingTokens))
}

/** The counts the chat shows: new input, output, cache reads and the size of the context. */
export function tokensOf(steps: Step[], totals: TurnUsage | null, contextWindow?: number): TokenCounts | null {
  const last = steps[steps.length - 1]
  const summed = steps.reduce(
    (t, s) => ({
      input: t.input + s.input + s.cacheWrite,
      cacheWrite: t.cacheWrite + s.cacheWrite,
      cacheWriteHour: t.cacheWriteHour + Math.min(s.cacheWriteHour ?? 0, s.cacheWrite),
      output: t.output + s.output,
      cache: t.cache + s.cacheRead
    }),
    { input: 0, cacheWrite: 0, cacheWriteHour: 0, output: 0, cache: 0 }
  )
  const exact = totals && totals.inputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheCreationTokens > 0
  const counts = exact
    ? {
        input: totals.inputTokens + totals.cacheCreationTokens,
        cacheWrite: totals.cacheCreationTokens,
        cacheWriteHour: Math.min(totals.cacheCreationHourTokens ?? 0, totals.cacheCreationTokens),
        output: totals.outputTokens,
        cache: totals.cacheReadTokens
      }
    : summed
  if (!last && !exact) return null
  const tokens: TokenCounts = {
    input: counts.input,
    output: counts.output,
    cache: counts.cache,
    context: last ? last.input + last.cacheWrite + last.cacheRead + last.output : 0
  }
  // The cache writes count for what a turn on an API key costs, those for an hour at a higher price.
  if (counts.cacheWrite) tokens.cacheWrite = counts.cacheWrite
  if (counts.cacheWriteHour) tokens.cacheWriteHour = counts.cacheWriteHour
  if (contextWindow) tokens.contextWindow = contextWindow
  return tokens
}

function contextWindowOf(modelUsage: Record<string, ModelUsage> | undefined, model: string): number | undefined {
  if (!modelUsage) return undefined
  const own = modelUsage[model]?.contextWindow
  if (own) return own
  const sizes = Object.values(modelUsage)
    .map((u) => u.contextWindow)
    .filter((n) => typeof n === 'number' && n > 0)
  return sizes.length ? Math.max(...sizes) : undefined
}

function windowFrom(used: unknown, resetsAt: string): LimitWindow | null {
  if (typeof used !== 'number' || !Number.isFinite(used)) return null
  return { used: Math.max(0, Math.min(100, used)), resetsAt }
}

function isoFromSeconds(seconds: unknown): string {
  return typeof seconds === 'number' && seconds > 0 ? new Date(seconds < 1e12 ? seconds * 1000 : seconds).toISOString() : ''
}

/** The limits in Claude Code's /usage data. Null when the plan has none, e.g. with an API key. */
export function limitsFromUsage(answer: SDKControlGetUsageResponse): PlanLimits | null {
  if (!answer.rate_limits_available || !answer.rate_limits) return null
  const limits: PlanLimits = {}
  const week = answer.rate_limits.seven_day
  const five = answer.rate_limits.five_hour
  const weekly = week ? windowFrom(week.utilization, week.resets_at ?? '') : null
  const fiveHour = five ? windowFrom(five.utilization, five.resets_at ?? '') : null
  if (weekly) limits.weekly = weekly
  if (fiveHour) limits.fiveHour = fiveHour
  return limits
}

interface EventWindow {
  utilization?: unknown
  resetsAt?: unknown
}

/** The limits in a rate limit event of Claude Code (utilization there is a fraction). */
export function limitsFromEvent(info: SDKRateLimitInfo): PlanLimits {
  const limits: PlanLimits = {}
  const windows = (info as SDKRateLimitInfo & { unifiedWindows?: Record<string, EventWindow | undefined> }).unifiedWindows
  const fromFraction = (w: EventWindow | undefined) =>
    w && typeof w.utilization === 'number' ? windowFrom(w.utilization * 100, isoFromSeconds(w.resetsAt)) : null
  if (windows) {
    const weekly = fromFraction(windows.seven_day)
    const fiveHour = fromFraction(windows.five_hour)
    if (weekly) limits.weekly = weekly
    if (fiveHour) limits.fiveHour = fiveHour
    return limits
  }
  const single = fromFraction({ utilization: info.utilization, resetsAt: info.resetsAt })
  if (single && info.rateLimitType === 'seven_day') limits.weekly = single
  if (single && info.rateLimitType === 'five_hour') limits.fiveHour = single
  return limits
}

type UsageQuery = Query & {
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (opts?: { skipBehaviors?: boolean }) => Promise<SDKControlGetUsageResponse>
}

/** How Claude Code reports a session it cannot resume, e.g. "No conversation found with session ID: …". */
const SESSION_LOST = /no conversation found|session/i

/** An error before Claude Code started: a lost session, or in the sandbox a sandbox that did not start. */
function startErrorKind(params: ClaudeTurnParams, started: boolean, text: string): TurnErrorKind {
  if (params.resume && !started && SESSION_LOST.test(text)) return 'session'
  return params.sandbox && !started ? 'sandbox' : 'other'
}

/**
 * What the app needs to decide on a file tool in the sandbox: the paths of the
 * app, and where the paths lead in Linux, also through links that only Linux
 * can follow. A place Linux cannot tell counts as outside.
 */
async function sandboxFileAsk(
  sandbox: ClaudeSandbox,
  tool: string,
  raw: Record<string, unknown>,
  blockedPath: string | null
): Promise<Pick<PermissionAsk, 'input' | 'blockedPath' | 'outside' | 'extraPaths' | 'lockedReason'>> {
  const { place } = sandbox
  const host = hostInput(tool, raw, place)
  const linuxPaths = linuxToolPaths(tool, raw, place)
  const blocked = blockedPath ? linuxAbsolute(blockedPath, place) : null
  if (blocked) linuxPaths.push(blocked)
  const real = await sandbox.realPaths(linuxPaths)
  const extraPaths: string[] = []
  let outside = host.linuxOnly || real === null
  for (const target of real ?? []) {
    const mapped = place.map.toHost(target)
    if (mapped === null) outside = true
    else extraPaths.push(mapped)
  }
  return {
    input: host.input,
    blockedPath: blocked ? (place.map.toHost(blocked) ?? place.map.linuxOnly(blocked)) : null,
    outside,
    extraPaths,
    lockedReason: linuxLockReason(tool, [...linuxPaths, ...(real ?? [])], place.home)
  }
}

function errorKind(error: string | undefined): TurnErrorKind {
  if (error === 'authentication_failed' || error === 'oauth_org_not_allowed') return 'auth'
  if (error === 'rate_limit') return 'rate-limit'
  return 'other'
}

export class ClaudeTurn {
  private query: Query | null = null
  private releaseInput: (() => void) | null = null
  private stopRequested = false
  private stopTimer: NodeJS.Timeout | null = null
  /** Command rules of the persona; the hook below lets these through to Claude Code's own check. */
  private readonly commandRules: string[]

  constructor(
    private readonly queryFn: QueryFn,
    private readonly params: ClaudeTurnParams,
    private readonly handlers: ClaudeTurnHandlers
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
    this.releaseInput?.()
    this.query?.close()
  }

  /** Stops the turn: Claude Code is interrupted and ends it with what it has. */
  async stop(): Promise<void> {
    if (this.stopRequested) return
    this.stopRequested = true
    this.handlers.onActivity('Stopping…')
    const query = this.query
    if (!query) return
    try {
      await query.interrupt()
    } catch (err) {
      console.warn('Interrupt failed; closing the session:', err)
      query.close()
    }
    // If Claude Code does not end the turn soon, end the process.
    this.stopTimer = setTimeout(() => query.close(), 15_000)
  }

  async run(): Promise<ClaudeTurnResult> {
    const { params, handlers } = this
    const done = new Promise<void>((resolve) => {
      this.releaseInput = resolve
    })
    const prompt = params.prompt
    async function* input(): AsyncGenerator<SDKUserMessage> {
      yield { type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null }
      await done
    }

    const commandRules = this.commandRules
    const sandbox = params.sandbox ?? null
    // Every command comes as an approval card unless one of the persona's
    // rules may cover it. Without this hook Claude Code would run some
    // read-only commands without asking. In the sandbox the sandbox decides.
    const commandHook: HookCallbackMatcher = {
      matcher: 'Bash|PowerShell',
      hooks: [
        async (hookInput) => {
          if (hookInput.hook_event_name !== 'PreToolUse') return {}
          const command = (hookInput.tool_input as { command?: unknown } | null)?.command
          const covered =
            typeof command === 'string' && commandRules.some((rule) => ruleMayCover(rule, hookInput.tool_name, command))
          if (covered) return {}
          return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } }
        }
      ]
    }

    // Claude Code reads files in its folder without asking. A link in the folder that
    // leads outside, or a search pattern that leaves it, comes to the app as a question.
    // A folder no AI may reach is refused before any question. In the sandbox the
    // app checks the Linux paths as the paths of the app they stand for, and where
    // they really lead: a link that a command made in the work folder can point
    // into Linux, which Windows cannot follow.
    const fileHook: HookCallbackMatcher = {
      matcher: FILE_HOOK_TOOLS,
      hooks: [
        async (hookInput) => {
          if (hookInput.hook_event_name !== 'PreToolUse') return {}
          const raw = (hookInput.tool_input ?? {}) as Record<string, unknown>
          const tool = hookInput.tool_name
          const deny = (reason: string) =>
            ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }) as const
          const seen = sandbox ? await sandboxFileAsk(sandbox, tool, raw, null) : null
          if (seen?.lockedReason) return deny(seen.lockedReason)
          const input = seen?.input ?? raw
          const extra = seen?.extraPaths ?? []
          const locked = await params.locked?.(tool, input, extra)
          if (locked) return deny(locked)
          if (!seen?.outside && !(await leavesWorkFolder(params.cwd, tool, input, extra))) return {}
          return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } }
        }
      ]
    }

    const options: Options = {
      cwd: params.cwd,
      model: params.model,
      effort: asEffort(params.effort),
      // Linux has no PowerShell.
      tools: sandbox ? params.tools.filter((tool) => tool !== 'PowerShell') : params.tools,
      // The tools of the app are not listed here: Claude Code asks the app, which allows them.
      // In the sandbox the rules go with the settings, so no rule passes the command line of wsl.exe.
      allowedTools: sandbox ? [] : params.allowedRules,
      permissionMode: 'default',
      // Only the app's settings count: no settings files, CLAUDE.md, skills, plugins or MCP servers from elsewhere.
      settingSources: [],
      strictMcpConfig: true,
      // A black box gets only its name: no instructions of Claude Code and none of the app.
      systemPrompt:
        'replace' in params.systemPrompt
          ? params.systemPrompt.replace
          : { type: 'preset', preset: 'claude_code', append: params.systemPrompt.append, snapshot: false },
      includePartialMessages: true,
      env: params.env,
      hooks: { PreToolUse: sandbox ? [fileHook] : [commandHook, fileHook] },
      canUseTool: async (toolName, toolInput, opts) => {
        if (this.stopRequested) return { behavior: 'deny', message: 'The user stopped this turn.', interrupt: true }
        const ask: PermissionAsk = {
          toolName,
          toolUseId: opts.toolUseID,
          input: toolInput,
          suggestions: opts.suggestions ?? [],
          blockedPath: opts.blockedPath ?? null,
          decisionReason: opts.decisionReason ?? null,
          suppressAlways: opts.suppressAlwaysAllowRule === true,
          signal: opts.signal
        }
        if (!sandbox || !FILE_TOOLS.has(toolName)) return handlers.askPermission(ask)
        const result = await handlers.askPermission({ ...ask, ...(await sandboxFileAsk(sandbox, toolName, toolInput, ask.blockedPath)) })
        // Claude Code gets its input back as it gave it: the app only looked at the paths.
        return result.behavior === 'allow' ? { ...result, updatedInput: toolInput } : result
      }
    }
    if (params.resume) options.resume = params.resume
    if (sandbox) {
      options.spawnClaudeCodeProcess = sandbox.spawn
      options.pathToClaudeCodeExecutable = sandbox.claudePath
      options.sandbox = sandbox.sandbox
      options.settings = sandbox.settings
      // Over stdin rather than as JSON on the command line of wsl.exe (an option the Agent SDK does not list).
      ;(options as Options & { settingsDelivery?: 'argv' | 'initialize' }).settingsDelivery = 'initialize'
    }

    const result: ClaudeTurnResult = {
      sessionId: params.resume,
      text: '',
      error: null,
      usage: null,
      tokens: null,
      apiKeySource: null,
      stopped: false
    }
    const texts: string[] = []
    const steps: Step[] = []
    let model = params.model
    let gotResult = false
    let started = false
    let compacting = false
    const reportTokens = () => {
      const tokens = tokensOf(steps, null)
      if (tokens) handlers.onTokens(tokens)
    }

    try {
      this.query = this.queryFn({ prompt: input(), options, appTools: params.appTools })
      if (this.stopRequested) void this.query.interrupt().catch(() => this.query?.close())
      for await (const message of this.query as AsyncIterable<SDKMessage>) {
        if (message.type === 'system' && message.subtype === 'init') {
          started = true
          result.sessionId = message.session_id
          result.apiKeySource = message.apiKeySource
          model = message.model || model
          handlers.onInit({ sessionId: message.session_id, model: message.model, apiKeySource: message.apiKeySource })
          handlers.onActivity('Thinking…')
          if (!usesSubscription(message.apiKeySource)) handlers.onLimits(null)
          else if (handlers.limitsStale()) void this.fetchLimits(8000)
          continue
        }
        if (message.type === 'system' && message.subtype === 'thinking_tokens') {
          const step = steps[steps.length - 1]
          if (step && !step.exact) {
            step.thinkingTokens += num(message.estimated_tokens_delta)
            step.output = estimateOutput(step)
            reportTokens()
          }
          continue
        }
        if (message.type === 'system' && message.subtype === 'api_retry') {
          handlers.onActivity(`Connection problem, trying again (${message.attempt}/${message.max_retries})…`)
          continue
        }
        if (message.type === 'system' && message.subtype === 'status') {
          // Condensing the session takes a while; after it, also when it failed, the AI thinks again.
          const now = message.status === 'compacting'
          if (now !== compacting) handlers.onActivity(now ? 'Condensing its session…' : 'Thinking…')
          compacting = now
          continue
        }
        if (message.type === 'system' && message.subtype === 'compact_boundary') {
          const { pre_tokens: before, post_tokens: after } = message.compact_metadata
          handlers.onCompacted?.(num(before), typeof after === 'number' && after > 0 ? after : null)
          if (compacting) handlers.onActivity('Thinking…')
          compacting = false
          continue
        }
        if (message.type === 'stream_event') {
          if (message.parent_tool_use_id !== null) continue
          const event = message.event
          const step = steps[steps.length - 1]
          if (event.type === 'message_start') {
            const usage = event.message.usage
            steps.push({
              input: num(usage?.input_tokens),
              cacheWrite: num(usage?.cache_creation_input_tokens),
              cacheWriteHour: hourWrites(usage),
              cacheRead: num(usage?.cache_read_input_tokens),
              output: num(usage?.output_tokens),
              exact: false,
              chars: 0,
              thinkingChars: 0,
              thinkingTokens: 0
            })
            reportTokens()
          } else if (event.type === 'message_delta') {
            const usage = event.usage as unknown as Record<string, unknown> | undefined
            if (step && usage) {
              if (num(usage.input_tokens)) step.input = num(usage.input_tokens)
              if (num(usage.cache_creation_input_tokens)) step.cacheWrite = num(usage.cache_creation_input_tokens)
              const hour = hourWrites(usage)
              if (hour) step.cacheWriteHour = hour
              if (num(usage.cache_read_input_tokens)) step.cacheRead = num(usage.cache_read_input_tokens)
              if (typeof usage.output_tokens === 'number') {
                step.output = num(usage.output_tokens)
                step.exact = true
              }
              reportTokens()
            }
          } else if (event.type === 'content_block_delta') {
            const delta = event.delta
            if (delta.type === 'text_delta') handlers.onTextDelta(delta.text)
            if (step && !step.exact) {
              if (delta.type === 'text_delta') step.chars += delta.text.length
              else if (delta.type === 'input_json_delta') step.chars += delta.partial_json.length
              else if (delta.type === 'thinking_delta') step.thinkingChars += delta.thinking.length
              const estimate = estimateOutput(step)
              // Updates in steps of about ten tokens, so the window is not flooded.
              if (estimate - step.output >= 10) {
                step.output = estimate
                reportTokens()
              }
            }
          } else if (event.type === 'content_block_start') {
            if (event.content_block.type === 'thinking') handlers.onActivity('Thinking…')
            else if (event.content_block.type === 'text') handlers.onActivity('Writing…')
          }
          continue
        }
        if (message.type === 'assistant') {
          if (message.parent_tool_use_id !== null) continue
          if (message.error && !result.error) {
            const text = message.message.content
              .map((block) => (block.type === 'text' ? block.text : ''))
              .join('')
              .trim()
            result.error = { kind: errorKind(message.error), message: text || message.error }
            continue
          }
          for (const block of message.message.content) {
            if (block.type === 'text' && block.text.trim()) {
              texts.push(block.text.trim())
              handlers.onText(block.text)
            } else if (block.type === 'tool_use') {
              handlers.onToolUse(block.id, block.name, (block.input ?? {}) as Record<string, unknown>)
            }
          }
          continue
        }
        if (message.type === 'user') {
          if (message.parent_tool_use_id !== null) continue
          const content = message.message.content
          if (Array.isArray(content)) {
            for (const block of content) {
              if (block.type === 'tool_result') {
                handlers.onToolResult(block.tool_use_id, toolResultText(block.content), block.is_error === true)
              }
            }
          }
          continue
        }
        if (message.type === 'rate_limit_event') {
          handlers.onRateLimit(message.rate_limit_info)
          if (usesSubscription(result.apiKeySource)) {
            const limits = limitsFromEvent(message.rate_limit_info)
            if (limits.weekly || limits.fiveHour) handlers.onLimits(limits)
          }
          continue
        }
        if (message.type === 'result') {
          gotResult = true
          result.sessionId = message.session_id || result.sessionId
          result.usage = {
            durationMs: message.duration_ms,
            inputTokens: message.usage.input_tokens ?? 0,
            outputTokens: message.usage.output_tokens ?? 0,
            cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
            cacheCreationTokens: message.usage.cache_creation_input_tokens ?? 0,
            cacheCreationHourTokens: hourWrites(message.usage)
          }
          if (message.subtype === 'success') {
            if (message.is_error && !result.error && !this.stopRequested) {
              result.error = { kind: 'other', message: message.result || 'Claude Code reported an error.' }
            }
          } else if (!result.error && !this.stopRequested) {
            const text = message.errors.join(' ') || `The turn ended early (${message.subtype}).`
            result.error = { kind: startErrorKind(params, started, text), message: text }
          }
          result.tokens = tokensOf(steps, result.usage, contextWindowOf(message.modelUsage, model))
          // The limits after this turn, while Claude Code still runs.
          if (started && usesSubscription(result.apiKeySource) && handlers.limitsStale()) await this.fetchLimits(4000)
          this.releaseInput?.()
        }
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err)
      // After an error result the SDK throws the same error once more.
      if (!gotResult && !result.error && !this.stopRequested) {
        result.error = { kind: startErrorKind(params, started, text), message: text }
      }
    } finally {
      this.releaseInput?.()
      if (this.stopTimer) clearTimeout(this.stopTimer)
      this.query?.close()
    }
    result.text = texts.join('\n\n')
    result.stopped = this.stopRequested
    if (!result.tokens) result.tokens = tokensOf(steps, result.usage)
    return result
  }

  /** Asks Claude Code for the usage limits of the subscription (the data behind /usage). */
  private async fetchLimits(timeoutMs: number): Promise<void> {
    const query = this.query as UsageQuery | null
    const ask = query?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET
    if (!query || typeof ask !== 'function') return
    let timer: NodeJS.Timeout | undefined
    try {
      const answer = await Promise.race([
        ask.call(query, { skipBehaviors: true }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), timeoutMs)
        })
      ])
      // An answer without limits says nothing about how the turn is billed: keep what is shown.
      const limits = answer ? limitsFromUsage(answer) : null
      if (limits) this.handlers.onLimits(limits)
    } catch (err) {
      // The call is experimental in Claude Code; without it the chat shows no limits.
      console.warn('Claude Code did not report the usage limits:', err instanceof Error ? err.message : err)
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}

type AddRules = Extract<PermissionUpdate, { type: 'addRules' }>

/** The rules an "Always allow" would add, in Claude Code's notation. The app keeps them itself. */
export function rulesFromSuggestions(suggestions: PermissionUpdate[], tool: string): string[] {
  const rules: string[] = []
  const additions = suggestions.filter((s): s is AddRules => s.type === 'addRules' && s.behavior === 'allow')
  for (const s of additions) {
    for (const r of s.rules) {
      if (r.toolName !== tool) continue
      rules.push(r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)
    }
  }
  return rules
}
