// API chat with Claude: the Messages API of Anthropic through its SDK. The
// conversation is a list of messages; the answer streams, the app keeps the
// whole message with its thinking blocks, as the API wants them back. The
// prompt cache covers the conversation up to its newest message.

import type Anthropic from '@anthropic-ai/sdk'
import type { Message, MessageParam, RawMessageStreamEvent, Tool } from '@anthropic-ai/sdk/resources/messages'
import { appToolSchema, type AppTool } from '../apptools'
import { ChatError, type ChatProvider, type ChatRequest, type ChatStep, type StepEvents, type StepStop, type ToolCall } from './turn'

type Sdk = typeof import('@anthropic-ai/sdk')

export interface ClientOptions {
  /** Another address of the API, for the tests. */
  baseURL?: string
}

/** The address of the API; set here, so that no variable of the environment sends the key elsewhere. */
const API_URL = 'https://api.anthropic.com'

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
type Effort = (typeof EFFORTS)[number]

const STOPS: Record<string, StepStop> = {
  tool_use: 'tools',
  max_tokens: 'max-tokens',
  refusal: 'refusal',
  model_context_window_exceeded: 'context-full'
}

/**
 * The tools of the app for the Messages API. The input of a tool is buffered
 * and checked by the API before it streams, which costs no noticeable time
 * with the short inputs of these tools and never hands back broken JSON; the
 * tool checks it against its schema once more before it runs.
 */
function toolOf(tool: AppTool): Tool {
  return { name: tool.name, description: tool.description, input_schema: appToolSchema(tool) as Tool['input_schema'] }
}

/** The entries of the Models API for the key, every page: the active and the deprecated models, newest first. */
export async function listAnthropicModels(apiKey: string, options: ClientOptions = {}): Promise<unknown[]> {
  const { default: Client } = await import('@anthropic-ai/sdk')
  const client = new Client({ apiKey, baseURL: options.baseURL ?? API_URL, maxRetries: 2, timeout: 20_000 })
  const entries: unknown[] = []
  for await (const model of client.models.list({ limit: 100 })) entries.push(model)
  return entries
}

export function anthropicChat(apiKey: string, options: ClientOptions = {}): ChatProvider {
  let client: Promise<Anthropic> | null = null
  // The SDK is loaded on the first request, so the app starts as fast without it.
  const connect = () =>
    (client ??= import('@anthropic-ai/sdk').then(({ default: Client }) => new Client({ apiKey, baseURL: options.baseURL ?? API_URL, maxRetries: 2 })))
  let sdk: Sdk | null = null

  return {
    userItems(text, update) {
      const content = (update ? [update, text] : [text]).map((part) => ({ type: 'text' as const, text: part }))
      return [{ role: 'user', content } satisfies MessageParam]
    },

    resultItems(results) {
      const content = results.map((r) => ({ type: 'tool_result' as const, tool_use_id: r.id, content: r.text, is_error: r.isError }))
      return [{ role: 'user', content } satisfies MessageParam]
    },

    async step(request: ChatRequest, events: StepEvents, signal: AbortSignal): Promise<ChatStep> {
      sdk ??= await import('@anthropic-ai/sdk')
      const api = await connect()
      const effort = (EFFORTS as readonly string[]).includes(request.effort) ? (request.effort as Effort) : undefined
      let message: Message
      try {
        // Thinking is left to the model: adaptive, as its default is, with the effort of the persona.
        const stream = api.messages.stream(
          {
            model: request.model,
            max_tokens: request.maxTokens,
            system: request.system,
            messages: request.items as MessageParam[],
            ...(request.tools.length ? { tools: request.tools.map(toolOf) } : {}),
            ...(effort ? { output_config: { effort } } : {}),
            // The cache ends at the newest message, so the next request reads the conversation from it.
            cache_control: { type: 'ephemeral' }
          },
          { signal }
        )
        stream.on('streamEvent', (event) => streamed(event, events))
        message = await stream.finalMessage()
      } catch (err) {
        throw chatError(sdk, err, signal)
      }
      const usage = message.usage
      const calls: ToolCall[] = []
      const texts: string[] = []
      for (const block of message.content) {
        if (block.type === 'text') texts.push(block.text)
        else if (block.type === 'tool_use') calls.push({ id: block.id, name: block.name, input: block.input })
      }
      // The message as the API wants it back: plain data, thinking blocks with their signatures.
      const content: unknown[] = JSON.parse(JSON.stringify(message.content))
      return {
        texts,
        calls,
        stop: STOPS[message.stop_reason ?? ''] ?? (calls.length ? 'tools' : 'end'),
        usage: {
          input: usage.input_tokens,
          cacheWrite: usage.cache_creation_input_tokens ?? 0,
          cacheRead: usage.cache_read_input_tokens ?? 0,
          output: usage.output_tokens
        },
        // An answer without content may not stand in the conversation.
        items: content.length ? [{ role: 'assistant', content }] : []
      }
    }
  }
}

function streamed(event: RawMessageStreamEvent, events: StepEvents): void {
  switch (event.type) {
    case 'message_start': {
      const usage = event.message.usage
      events.onStart({
        input: usage.input_tokens,
        cacheWrite: usage.cache_creation_input_tokens ?? 0,
        cacheRead: usage.cache_read_input_tokens ?? 0,
        output: usage.output_tokens
      })
      break
    }
    case 'content_block_start': {
      const type = event.content_block.type
      if (type === 'thinking' || type === 'redacted_thinking') events.onBlock('thinking')
      else if (type === 'text') events.onBlock('text')
      else if (type === 'tool_use') events.onBlock('tool')
      break
    }
    case 'content_block_delta': {
      const delta = event.delta
      if (delta.type === 'text_delta') events.onTextDelta(delta.text)
      else if (delta.type === 'thinking_delta') events.onChars(delta.thinking.length, true)
      else if (delta.type === 'input_json_delta') events.onChars(delta.partial_json.length, false)
      break
    }
  }
}

/** The error of the SDK as the app tells it apart. */
function chatError(sdk: Sdk, err: unknown, signal: AbortSignal): ChatError {
  if (err instanceof ChatError) return err
  if (err instanceof sdk.APIUserAbortError || signal.aborted) return new ChatError('aborted', 'The request was cancelled.')
  if (err instanceof sdk.APIConnectionError) return new ChatError('other', `No connection to Anthropic: ${err.message}`)
  if (!(err instanceof sdk.APIError)) return new ChatError('other', err instanceof Error ? err.message : String(err))
  const message = err.apiMessage || err.message
  if (err instanceof sdk.AuthenticationError || err instanceof sdk.PermissionDeniedError) return new ChatError('auth', message)
  // No credit left counts like a reached limit: the key works, but cannot be used now.
  if (err instanceof sdk.RateLimitError || err instanceof sdk.PaymentRequiredError || /credit balance/i.test(message)) {
    return new ChatError('rate-limit', message)
  }
  if (err instanceof sdk.ContentTooLargeError) return new ChatError('too-long', message)
  if (err instanceof sdk.BadRequestError) return new ChatError(/prompt is too long/i.test(message) ? 'too-long' : 'invalid', message)
  if (err instanceof sdk.OverloadedError) return new ChatError('other', `Anthropic is overloaded right now (${message}). Post again in a moment.`)
  return new ChatError('other', err.status ? `${message} (HTTP ${err.status})` : message)
}
