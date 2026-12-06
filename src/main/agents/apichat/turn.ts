// One turn of a persona in the work mode API chat: the app talks to the model
// of Anthropic or OpenAI directly, with your API key, without Claude Code or
// Codex. The persona has no files, commands or web, only the tools of the app.
// The app holds the conversation itself: it sends all of it with every
// request, runs the tools the model calls and hands the conversation back at
// the end of the turn, to be kept with the session. The providers differ only
// in the form of their API; that is the part of ChatProvider.

import { findModel } from '../../../shared/models'
import { priceOf } from '../../../shared/prices'
import type { Provider } from '../../../shared/types'
import type { Transcript } from '../../store/transcripts'
import { APP_TOOL_PREFIX, type AppTool } from '../apptools'
import { tokensOf, type ClaudeTurnHandlers, type ClaudeTurnResult, type Step, type TurnErrorKind } from '../claude'

/** The most tokens one answer of a model may have, thinking included, when the app does not know the limit of the model. */
export const MAX_OUTPUT_TOKENS = 64_000

/**
 * The most tokens one answer may have, thinking included: the limit of the
 * model as the Models API of Anthropic names it (128,000 for the current
 * Claude models), else the one above. The thinking counts too, so a low limit
 * cuts off a long piece of work before the model writes it down.
 */
export function outputLimit(provider: Provider, model: string): number {
  return findModel(provider, model)?.maxOutput ?? MAX_OUTPUT_TOKENS
}

/**
 * The tokens a session may fill before it ends, as the context window of
 * Claude Code and Codex: 200,000 for Claude and 272,000 for OpenAI, and never
 * more than the size above which a request costs more.
 */
const SESSION_WINDOW: Record<Provider, number> = { anthropic: 200_000, openai: 272_000 }

export function sessionWindow(provider: Provider, model: string): number {
  return Math.min(SESSION_WINDOW[provider], priceOf(provider, model)?.longContext?.above ?? Number.POSITIVE_INFINITY)
}

/** How an answer of the model ended. */
export type StepStop = 'end' | 'tools' | 'max-tokens' | 'refusal' | 'context-full'

export interface ToolCall {
  id: string
  /** The name of the tool of the app, without a prefix. */
  name: string
  /** The input as the model sent it. */
  input: unknown
  /** The input as it came, when it was no valid JSON; the tool does not run. */
  invalid?: string
}

export interface ToolResult {
  id: string
  name: string
  text: string
  isError: boolean
}

/** The tokens of one request: new input without the cache, written to the cache, read from it, and output. */
export interface StepUsage {
  input: number
  cacheWrite: number
  cacheRead: number
  output: number
}

/** One answer of the model. */
export interface ChatStep {
  /** The text blocks of the answer. */
  texts: string[]
  calls: ToolCall[]
  stop: StepStop
  usage: StepUsage
  /** What the answer adds to the conversation, in the form of the provider's API. */
  items: unknown[]
}

export interface ChatRequest {
  model: string
  effort: string
  system: string
  /** The conversation so far, in the form of the provider's API. */
  items: unknown[]
  tools: AppTool[]
  /** The session, e.g. as the key of the prompt cache. */
  session: string
  maxTokens: number
}

/** What the model does while it answers. */
export interface StepEvents {
  /** The answer starts; the input tokens when the provider reports them that early. */
  onStart(usage: StepUsage | null): void
  /** A block of the answer starts. */
  onBlock(kind: 'thinking' | 'text' | 'tool'): void
  onTextDelta(text: string): void
  /** Characters of thinking or of a tool input, for the estimate of the output tokens while it streams. */
  onChars(chars: number, thinking: boolean): void
}

/** The way to the API of one provider. */
export interface ChatProvider {
  /** Your message as items of the conversation; a change of the instructions comes before it. */
  userItems(text: string, update: string | null): unknown[]
  /** The results of the tool calls as items of the conversation. */
  resultItems(results: ToolResult[]): unknown[]
  /** Sends the conversation and streams the answer; fails with a ChatError. */
  step(request: ChatRequest, events: StepEvents, signal: AbortSignal): Promise<ChatStep>
}

export type ChatProviderFactory = (provider: Provider, apiKey: string) => ChatProvider

/** Why a request failed: invalid means the provider refused the request itself (HTTP 400). */
export type ChatErrorKind = Exclude<TurnErrorKind, 'session' | 'sandbox'> | 'invalid' | 'too-long' | 'aborted'

export class ChatError extends Error {
  constructor(
    readonly kind: ChatErrorKind,
    message: string
  ) {
    super(message)
  }
}

export interface ApiChatParams {
  provider: Provider
  model: string
  effort: string
  /** The session to go on with and its conversation; null for a new session. */
  transcript: Transcript | null
  /** The id and the instructions of a new session. */
  session: string
  system: string
  /** The message of the turn, and the change of the instructions since the last turn. */
  prompt: string
  update: string | null
  tools: AppTool[]
  /** The tokens the session may fill (see sessionWindow). */
  window: number
}

export type ApiChatHandlers = Pick<ClaudeTurnHandlers, 'onTextDelta' | 'onText' | 'onToolUse' | 'onToolResult' | 'onTokens' | 'onActivity'>

const STOPPED = 'The user stopped this turn.'

export class ApiChatTurn {
  private readonly abort = new AbortController()
  private stopRequested = false

  constructor(
    private readonly chat: ChatProvider,
    private readonly params: ApiChatParams,
    private readonly handlers: ApiChatHandlers
  ) {}

  /** API chat asks for no approvals, so there is nothing to allow. */
  allowRules(): void {}

  /** Ends the turn at once, e.g. when the app quits. */
  close(): void {
    this.stopRequested = true
    this.abort.abort()
  }

  /** Stops the turn: the request is cancelled, and the turn ends with what it has. */
  async stop(): Promise<void> {
    if (this.stopRequested) return
    this.stopRequested = true
    this.handlers.onActivity('Stopping…')
    this.abort.abort()
  }

  async run(): Promise<ClaudeTurnResult> {
    const { chat, params, handlers } = this
    const started = Date.now()
    const earlier = params.transcript
    const session = earlier?.session ?? params.session
    const system = earlier?.system ?? params.system
    // The conversation as it goes on; it is kept only when the turn is.
    const items = [...(earlier?.items ?? []), ...chat.userItems(params.prompt, params.update)]
    const result: ClaudeTurnResult = { sessionId: session, text: '', error: null, usage: null, tokens: null, apiKeySource: null, stopped: false }
    const maxTokens = outputLimit(params.provider, params.model)
    const texts: string[] = []
    const steps: Step[] = []
    const report = () => {
      const tokens = tokensOf(steps, null, params.window)
      if (tokens) handlers.onTokens(tokens)
    }

    while (!this.stopRequested) {
      handlers.onActivity('Thinking…')
      const step: Step = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, exact: false, chars: 0, thinkingChars: 0, thinkingTokens: 0 }
      let wrote = false
      const begin = () => {
        if (!steps.includes(step)) steps.push(step)
      }
      const estimate = () => {
        const output = Math.ceil(step.chars / 4 + step.thinkingChars / 4)
        // Updates in steps of about ten tokens, so the window is not flooded.
        if (output - step.output >= 10) {
          step.output = output
          report()
        }
      }
      const events: StepEvents = {
        onStart: (usage) => {
          begin()
          if (usage) Object.assign(step, usage)
          report()
        },
        onBlock: (kind) => {
          begin()
          if (kind === 'thinking') handlers.onActivity('Thinking…')
          if (kind === 'text') {
            handlers.onActivity('Writing…')
            // A second text block of the same answer starts a new paragraph.
            if (wrote) handlers.onTextDelta('\n\n')
            wrote = true
          }
        },
        onTextDelta: (text) => {
          step.chars += text.length
          handlers.onTextDelta(text)
          estimate()
        },
        onChars: (chars, thinking) => {
          if (thinking) step.thinkingChars += chars
          else step.chars += chars
          estimate()
        }
      }
      let answer: ChatStep
      try {
        answer = await chat.step(
          { model: params.model, effort: params.effort, system, items, tools: params.tools, session, maxTokens },
          events,
          this.abort.signal
        )
      } catch (err) {
        if (!this.stopRequested) result.error = turnError(err, earlier !== null)
        break
      }
      begin()
      Object.assign(step, answer.usage, { exact: true })
      report()
      items.push(...answer.items)
      for (const text of answer.texts) {
        if (!text.trim()) continue
        texts.push(text.trim())
        handlers.onText(text)
      }
      // A cut-off or refused answer may hold a tool call that is not complete: no tool runs.
      if (answer.stop === 'max-tokens') {
        result.error = { kind: 'other', message: cutOff(maxTokens, answer.texts.some((text) => text.trim() !== '')) }
        break
      }
      if (answer.stop === 'refusal') {
        result.error = { kind: 'other', message: 'The model declined to answer.' }
        break
      }
      if (answer.stop === 'context-full') {
        result.error = { kind: 'session', message: 'The conversation of the session is too long for the model.' }
        break
      }
      if (!answer.calls.length) break
      const results: ToolResult[] = []
      for (const call of answer.calls) results.push(await this.runTool(call))
      items.push(...chat.resultItems(results))
    }

    result.text = texts.join('\n\n')
    result.stopped = this.stopRequested
    const done = steps.filter((s) => s.exact)
    if (done.length) {
      result.usage = {
        durationMs: Date.now() - started,
        inputTokens: done.reduce((n, s) => n + s.input, 0),
        outputTokens: done.reduce((n, s) => n + s.output, 0),
        cacheReadTokens: done.reduce((n, s) => n + s.cacheRead, 0),
        cacheCreationTokens: done.reduce((n, s) => n + s.cacheWrite, 0)
      }
    }
    // A request that was cancelled counts with what it streamed until then.
    result.tokens = tokensOf(steps, null, params.window)
    result.transcript = { session, provider: params.provider, model: params.model, system, items }
    return result
  }

  /** Runs a tool of the app the model called; after a stop, none runs any more. */
  private async runTool(call: ToolCall): Promise<ToolResult> {
    const { handlers } = this
    const name = `${APP_TOOL_PREFIX}${call.name}`
    const input = call.input && typeof call.input === 'object' && !Array.isArray(call.input) ? (call.input as Record<string, unknown>) : {}
    handlers.onToolUse(call.id, name, input)
    let outcome: { text: string; isError: boolean }
    const tool = this.params.tools.find((t) => t.name === call.name)
    if (this.stopRequested) outcome = { text: STOPPED, isError: true }
    // Input that is no valid JSON goes back as it came, so the model can send it again.
    else if (call.invalid !== undefined) outcome = { text: JSON.stringify({ INVALID_JSON: call.invalid }), isError: true }
    else if (!tool) outcome = { text: `There is no tool named ${call.name}.`, isError: true }
    else {
      try {
        // The tool checks its input against its schema before it does anything.
        outcome = await tool.run(call.input)
      } catch (err) {
        outcome = { text: err instanceof Error ? err.message : String(err), isError: true }
      }
    }
    handlers.onToolResult(call.id, outcome.text, outcome.isError)
    return { id: call.id, name: call.name, ...outcome }
  }
}

/** Why an answer stopped at the output limit; without text the model spent it on its thinking. */
function cutOff(limit: number, wrote: boolean): string {
  const reached = `The answer reached the limit of ${limit.toLocaleString('en-US')} output tokens, thinking included,`
  return wrote
    ? `${reached} and was cut off.`
    : `${reached} and was cut off before the model wrote any text. A lower effort, or the task in smaller steps, leaves room for the answer.`
}

/** A failed request as the error of the turn. A request the provider refuses in a session that goes on may be due to the conversation: then the session starts again. */
function turnError(err: unknown, resumed: boolean): NonNullable<ClaudeTurnResult['error']> {
  const error = err instanceof ChatError ? err : new ChatError('other', err instanceof Error ? err.message : String(err))
  switch (error.kind) {
    case 'invalid':
      return { kind: resumed ? 'session' : 'other', message: error.message }
    case 'too-long':
      return { kind: 'session', message: error.message }
    case 'aborted':
      return { kind: 'other', message: 'The request was cancelled.' }
    default:
      return { kind: error.kind, message: error.message }
  }
}
