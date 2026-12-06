// API chat with OpenAI: the Responses API through its SDK. The conversation is
// a list of items; OpenAI keeps nothing of it (store: false). The thinking of
// the model comes back encrypted, so the next request can build on it, and
// the session is the key of the prompt cache.

import type OpenAI from 'openai'
import type { FunctionTool, Response, ResponseInputItem, ResponseStreamEvent } from 'openai/resources/responses/responses'
import { appToolSchema, type AppTool } from '../apptools'
import { ChatError, type ChatProvider, type ChatRequest, type ChatStep, type StepEvents, type ToolCall } from './turn'

type Sdk = typeof import('openai')

export interface ClientOptions {
  /** Another address of the API, for the tests. */
  baseURL?: string
}

/** The address of the API; set here, so that no variable of the environment sends the key elsewhere. */
const API_URL = 'https://api.openai.com/v1'

const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
type Effort = (typeof EFFORTS)[number]

/** The tools of the app as functions; not strict, as some of their fields are optional. */
function toolOf(tool: AppTool): FunctionTool {
  return { type: 'function', name: tool.name, description: tool.description, parameters: appToolSchema(tool), strict: false }
}

export function openaiChat(apiKey: string, options: ClientOptions = {}): ChatProvider {
  let client: Promise<OpenAI> | null = null
  // The SDK is loaded on the first request, so the app starts as fast without it.
  const connect = () =>
    (client ??= import('openai').then(
      // Organization and project come from the key alone, not from variables of the environment.
      ({ default: Client }) => new Client({ apiKey, organization: null, project: null, baseURL: options.baseURL ?? API_URL, maxRetries: 2 })
    ))
  let sdk: Sdk | null = null

  return {
    userItems(text, update) {
      const items: ResponseInputItem[] = []
      // A change of the instructions comes as developer message, as with Codex.
      if (update) items.push({ type: 'message', role: 'developer', content: update })
      items.push({ type: 'message', role: 'user', content: text })
      return items
    },

    resultItems(results) {
      return results.map(
        (r): ResponseInputItem => ({ type: 'function_call_output', call_id: r.id, output: r.isError ? `Error: ${r.text}` : r.text })
      )
    },

    async step(request: ChatRequest, events: StepEvents, signal: AbortSignal): Promise<ChatStep> {
      sdk ??= await import('openai')
      const api = await connect()
      const effort = (EFFORTS as readonly string[]).includes(request.effort) ? (request.effort as Effort) : undefined
      let response: Response
      try {
        const stream = api.responses.stream(
          {
            model: request.model,
            instructions: request.system,
            input: request.items as ResponseInputItem[],
            ...(request.tools.length ? { tools: request.tools.map(toolOf) } : {}),
            ...(effort ? { reasoning: { effort } } : {}),
            max_output_tokens: request.maxTokens,
            store: false,
            include: ['reasoning.encrypted_content'],
            prompt_cache_key: request.session
          },
          { signal }
        )
        stream.on('event', (event) => streamed(event, events))
        response = await stream.finalResponse()
      } catch (err) {
        throw chatError(sdk, err, signal)
      }
      if (response.status === 'failed') throw new ChatError('other', response.error?.message || 'OpenAI could not answer.')
      const texts: string[] = []
      const calls: ToolCall[] = []
      let refused = false
      for (const item of response.output) {
        if (item.type === 'message') {
          const text = item.content.map((part) => (part.type === 'output_text' ? part.text : '')).join('')
          if (text) texts.push(text)
          if (item.content.some((part) => part.type === 'refusal')) refused = true
        } else if (item.type === 'function_call') {
          try {
            calls.push({ id: item.call_id, name: item.name, input: item.arguments.trim() ? JSON.parse(item.arguments) : {} })
          } catch {
            calls.push({ id: item.call_id, name: item.name, input: null, invalid: item.arguments })
          }
        }
      }
      const incomplete = response.status === 'incomplete' ? response.incomplete_details?.reason : undefined
      const usage = response.usage
      const cached = usage?.input_tokens_details?.cached_tokens ?? 0
      const written = usage?.input_tokens_details?.cache_write_tokens ?? 0
      return {
        texts,
        calls,
        stop: refused || incomplete === 'content_filter' ? 'refusal' : incomplete === 'max_output_tokens' ? 'max-tokens' : calls.length ? 'tools' : 'end',
        usage: {
          input: Math.max(0, (usage?.input_tokens ?? 0) - cached - written),
          cacheWrite: written,
          cacheRead: cached,
          output: usage?.output_tokens ?? 0
        },
        // The items as the API wants them back: plain data, the thinking encrypted.
        items: JSON.parse(JSON.stringify(response.output)) as unknown[]
      }
    }
  }
}

function streamed(event: ResponseStreamEvent, events: StepEvents): void {
  switch (event.type) {
    case 'response.created':
      events.onStart(null)
      break
    case 'response.output_item.added':
      if (event.item.type === 'reasoning') events.onBlock('thinking')
      else if (event.item.type === 'message') events.onBlock('text')
      else if (event.item.type === 'function_call') events.onBlock('tool')
      break
    case 'response.output_text.delta':
      events.onTextDelta(event.delta)
      break
    case 'response.reasoning_summary_text.delta':
    case 'response.reasoning_text.delta':
      events.onChars(event.delta.length, true)
      break
    case 'response.function_call_arguments.delta':
      events.onChars(event.delta.length, false)
      break
  }
}

/** The error of the SDK as the app tells it apart. */
function chatError(sdk: Sdk, err: unknown, signal: AbortSignal): ChatError {
  if (err instanceof ChatError) return err
  if (err instanceof sdk.APIUserAbortError || signal.aborted) return new ChatError('aborted', 'The request was cancelled.')
  if (err instanceof sdk.APIConnectionError) return new ChatError('other', `No connection to OpenAI: ${err.message}`)
  if (!(err instanceof sdk.APIError)) return new ChatError('other', err instanceof Error ? err.message : String(err))
  const body = err.error as { message?: unknown } | undefined
  const message = typeof body?.message === 'string' && body.message ? body.message : err.message
  if (err instanceof sdk.AuthenticationError || err instanceof sdk.PermissionDeniedError) return new ChatError('auth', message)
  // A used-up quota comes as a rate limit too: the key works, but cannot be used now.
  if (err instanceof sdk.RateLimitError) return new ChatError('rate-limit', message)
  if (err instanceof sdk.BadRequestError) return new ChatError(err.code === 'context_length_exceeded' ? 'too-long' : 'invalid', message)
  return new ChatError('other', err.status ? `${message} (HTTP ${err.status})` : message)
}
