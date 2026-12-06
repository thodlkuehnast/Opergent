// The ways to the APIs of Anthropic and OpenAI, against a stand-in server on
// this computer that answers like the APIs: the requests the app sends, the
// answers it reads from the stream and the errors it tells apart.

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { anthropicChat, listAnthropicModels } from '../../src/main/agents/apichat/anthropic'
import { openaiChat } from '../../src/main/agents/apichat/openai'
import { ChatError, type ChatRequest, type StepEvents } from '../../src/main/agents/apichat/turn'
import type { AppTool } from '../../src/main/agents/apptools'

interface Received {
  url: string
  headers: http.IncomingHttpHeaders
  body: Record<string, unknown>
}

type Reply = { status: number; json: unknown } | { events: { type: string; [key: string]: unknown }[] }

let server: http.Server
let address = ''
let reply: Reply = { status: 500, json: {} }
/** Answers for the next requests, one each, before the reply above. */
let replies: Reply[] = []
let received: Received[] = []

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      received.push({ url: req.url ?? '', headers: req.headers, body: raw ? JSON.parse(raw) : {} })
      const answer = replies.shift() ?? reply
      if ('events' in answer) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        for (const event of answer.events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
        res.end()
        return
      }
      // The SDKs would try again after some errors; the stand-in tells them not to.
      res.writeHead(answer.status, { 'content-type': 'application/json', 'x-should-retry': 'false' })
      res.end(JSON.stringify(answer.json))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
})

const tool: AppTool = {
  name: 'remember',
  description: 'Keep a note.',
  shape: { memory: z.enum(['personal', 'topic']), note: z.string(), reason: z.string().optional() },
  run: async () => ({ text: 'Noted.', isError: false })
}

function request(items: unknown[], effort = 'high'): ChatRequest {
  return { model: 'the-model', effort, system: 'You are Nova.', items, tools: [tool], session: 'session-1', maxTokens: 64_000 }
}

function recorder() {
  const seen = { started: [] as unknown[], blocks: [] as string[], deltas: [] as string[], chars: 0 }
  const events: StepEvents = {
    onStart: (usage) => seen.started.push(usage),
    onBlock: (kind) => seen.blocks.push(kind),
    onTextDelta: (text) => seen.deltas.push(text),
    onChars: (chars) => (seen.chars += chars)
  }
  return { seen, events }
}

async function failure(promise: Promise<unknown>): Promise<{ kind: string; message: string }> {
  try {
    await promise
  } catch (err) {
    expect(err).toBeInstanceOf(ChatError)
    return { kind: (err as ChatError).kind, message: (err as ChatError).message }
  }
  throw new Error('The request did not fail.')
}

describe('Anthropic', () => {
  const chat = () => anthropicChat('sk-ant-test', { baseURL: address })

  it('streams the answer with its thinking, text and tool call, and keeps the message for the conversation', async () => {
    received = []
    reply = {
      events: [
        {
          type: 'message_start',
          message: {
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'the-model',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 300, output_tokens: 1 }
          }
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me think.' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-1' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello ' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'there.' } },
        { type: 'content_block_stop', index: 1 },
        { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'remember', input: {} } },
        { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"memory": "topic", ' } },
        { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"note": "May"}' } },
        { type: 'content_block_stop', index: 2 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 42 } },
        { type: 'message_stop' }
      ]
    }
    const provider = chat()
    const items = provider.userItems('[Alex · 2026-12-02 18:00]\nHello', 'Your instructions changed.')
    const { seen, events } = recorder()
    const step = await provider.step(request(items), events, new AbortController().signal)

    const [sent] = received
    expect(sent.url).toBe('/v1/messages')
    // The SDK sends the key in one of its headers, depending on its version.
    expect(sent.headers['x-api-key'] ?? sent.headers.authorization).toMatch(/^(Bearer )?sk-ant-test$/)
    expect(sent.body).toMatchObject({
      model: 'the-model',
      max_tokens: 64_000,
      system: 'You are Nova.',
      stream: true,
      output_config: { effort: 'high' },
      cache_control: { type: 'ephemeral' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Your instructions changed.' },
            { type: 'text', text: '[Alex · 2026-12-02 18:00]\nHello' }
          ]
        }
      ]
    })
    // Thinking stays with the model; the tools come without a forced choice.
    expect(sent.body.thinking).toBeUndefined()
    expect(sent.body.tool_choice).toBeUndefined()
    const tools = sent.body.tools as { name: string; input_schema: { properties: object; required: string[] }; eager_input_streaming?: boolean }[]
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({ name: 'remember', description: 'Keep a note.', input_schema: { type: 'object', required: ['memory', 'note'] } })
    expect(Object.keys(tools[0].input_schema.properties)).toEqual(['memory', 'note', 'reason'])

    expect(step.texts).toEqual(['Hello there.'])
    expect(step.calls).toEqual([{ id: 'toolu_1', name: 'remember', input: { memory: 'topic', note: 'May' } }])
    expect(step.stop).toBe('tools')
    expect(step.usage).toEqual({ input: 100, cacheWrite: 20, cacheRead: 300, output: 42 })
    expect(step.items).toEqual([
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Let me think.', signature: 'sig-1' },
          expect.objectContaining({ type: 'text', text: 'Hello there.' }),
          expect.objectContaining({ type: 'tool_use', id: 'toolu_1', name: 'remember', input: { memory: 'topic', note: 'May' } })
        ]
      }
    ])
    expect(seen.started).toEqual([{ input: 100, cacheWrite: 20, cacheRead: 300, output: 1 }])
    expect(seen.blocks).toEqual(['thinking', 'text', 'tool'])
    expect(seen.deltas).toEqual(['Hello ', 'there.'])
    expect(seen.chars).toBe('Let me think.'.length + '{"memory": "topic", "note": "May"}'.length)

    // The results of the tools go back in one message, errors marked as such.
    expect(provider.resultItems([{ id: 'toolu_1', name: 'remember', text: 'Not now.', isError: true }])).toEqual([
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'Not now.', is_error: true }] }
    ])
  })

  it('sends no effort the model does not know and tells the stops apart', async () => {
    received = []
    const events = (stop: string) => [
      { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
      { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 1 } },
      { type: 'message_stop' }
    ]
    reply = { events: events('refusal') }
    const refused = await chat().step(request([], 'ultra'), recorder().events, new AbortController().signal)
    expect(received[0].body.output_config).toBeUndefined()
    expect(refused.stop).toBe('refusal')
    // An answer without content does not go into the conversation.
    expect(refused.items).toEqual([])
    reply = { events: events('max_tokens') }
    expect((await chat().step(request([]), recorder().events, new AbortController().signal)).stop).toBe('max-tokens')
    reply = { events: events('model_context_window_exceeded') }
    expect((await chat().step(request([]), recorder().events, new AbortController().signal)).stop).toBe('context-full')
    reply = { events: events('end_turn') }
    expect((await chat().step(request([]), recorder().events, new AbortController().signal)).stop).toBe('end')
  })

  it('tells the errors of the API apart', async () => {
    const error = (status: number, type: string, message: string) => ({ status, json: { type: 'error', error: { type, message } } })
    const step = () => failure(chat().step(request([]), recorder().events, new AbortController().signal))
    reply = error(401, 'authentication_error', 'invalid x-api-key')
    expect(await step()).toEqual({ kind: 'auth', message: 'invalid x-api-key' })
    reply = error(429, 'rate_limit_error', 'Number of requests per minute exceeded.')
    expect(await step()).toEqual({ kind: 'rate-limit', message: 'Number of requests per minute exceeded.' })
    reply = error(402, 'billing_error', 'Your credit balance is too low.')
    expect((await step()).kind).toBe('rate-limit')
    reply = error(400, 'invalid_request_error', 'prompt is too long: 1000001 tokens > 1000000 maximum')
    expect((await step()).kind).toBe('too-long')
    reply = error(400, 'invalid_request_error', 'messages.1: unexpected tool_use_id')
    expect(await step()).toEqual({ kind: 'invalid', message: 'messages.1: unexpected tool_use_id' })
    reply = error(404, 'not_found_error', 'model: the-model')
    expect(await step()).toEqual({ kind: 'other', message: 'model: the-model (HTTP 404)' })
  })

  it('cancels the request when the turn stops', async () => {
    reply = { events: [] }
    const abort = new AbortController()
    abort.abort()
    expect((await failure(chat().step(request([]), recorder().events, abort.signal))).kind).toBe('aborted')
  })
})

describe('OpenAI', () => {
  const chat = () => openaiChat('sk-openai-test', { baseURL: `${address}/v1` })

  const response = (status: string, output: unknown[], usage: unknown) => ({
    id: 'resp_1',
    object: 'response',
    created_at: 1,
    status,
    model: 'the-model',
    output,
    usage,
    error: null,
    incomplete_details: status === 'incomplete' ? { reason: 'max_output_tokens' } : null,
    instructions: 'You are Nova.',
    tools: [],
    parallel_tool_calls: true,
    tool_choice: 'auto',
    metadata: {},
    temperature: null,
    top_p: null
  })

  const reasoning = { id: 'rs_1', type: 'reasoning', summary: [], encrypted_content: 'enc-1' }
  const message = (text: string) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }]
  })
  const call = (args: string) => ({ id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'remember', arguments: args, status: 'completed' })

  function stream(args: string): Reply {
    let n = 0
    const seq = () => n++
    const usage = {
      input_tokens: 1000,
      input_tokens_details: { cached_tokens: 800, cache_write_tokens: 50 },
      output_tokens: 60,
      output_tokens_details: { reasoning_tokens: 20 },
      total_tokens: 1060
    }
    return {
      events: [
        { type: 'response.created', sequence_number: seq(), response: response('in_progress', [], null) },
        { type: 'response.output_item.added', sequence_number: seq(), output_index: 0, item: { ...reasoning } },
        { type: 'response.output_item.done', sequence_number: seq(), output_index: 0, item: reasoning },
        { type: 'response.output_item.added', sequence_number: seq(), output_index: 1, item: { ...message(''), status: 'in_progress', content: [] } },
        {
          type: 'response.content_part.added',
          sequence_number: seq(),
          output_index: 1,
          item_id: 'msg_1',
          content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] }
        },
        { type: 'response.output_text.delta', sequence_number: seq(), output_index: 1, item_id: 'msg_1', content_index: 0, delta: 'Hello ', logprobs: [] },
        { type: 'response.output_text.delta', sequence_number: seq(), output_index: 1, item_id: 'msg_1', content_index: 0, delta: 'there.', logprobs: [] },
        { type: 'response.output_text.done', sequence_number: seq(), output_index: 1, item_id: 'msg_1', content_index: 0, text: 'Hello there.', logprobs: [] },
        {
          type: 'response.content_part.done',
          sequence_number: seq(),
          output_index: 1,
          item_id: 'msg_1',
          content_index: 0,
          part: { type: 'output_text', text: 'Hello there.', annotations: [] }
        },
        { type: 'response.output_item.done', sequence_number: seq(), output_index: 1, item: message('Hello there.') },
        { type: 'response.output_item.added', sequence_number: seq(), output_index: 2, item: { ...call(''), status: 'in_progress' } },
        { type: 'response.function_call_arguments.delta', sequence_number: seq(), output_index: 2, item_id: 'fc_1', delta: args },
        { type: 'response.function_call_arguments.done', sequence_number: seq(), output_index: 2, item_id: 'fc_1', arguments: args },
        { type: 'response.output_item.done', sequence_number: seq(), output_index: 2, item: call(args) },
        { type: 'response.completed', sequence_number: seq(), response: response('completed', [reasoning, message('Hello there.'), call(args)], usage) }
      ]
    }
  }

  it('streams the answer with its encrypted thinking and function call, and keeps the items for the conversation', async () => {
    received = []
    reply = stream('{"memory":"topic","note":"May"}')
    const provider = chat()
    const items = provider.userItems('[Alex · 2026-12-02 18:00]\nHello', 'Your instructions changed.')
    const { seen, events } = recorder()
    const step = await provider.step(request(items), events, new AbortController().signal)

    const [sent] = received
    expect(sent.url).toBe('/v1/responses')
    expect(sent.headers.authorization).toBe('Bearer sk-openai-test')
    expect(sent.headers['openai-organization']).toBeUndefined()
    expect(sent.body).toMatchObject({
      model: 'the-model',
      instructions: 'You are Nova.',
      stream: true,
      store: false,
      include: ['reasoning.encrypted_content'],
      reasoning: { effort: 'high' },
      max_output_tokens: 64_000,
      prompt_cache_key: 'session-1',
      input: [
        { type: 'message', role: 'developer', content: 'Your instructions changed.' },
        { type: 'message', role: 'user', content: '[Alex · 2026-12-02 18:00]\nHello' }
      ],
      tools: [{ type: 'function', name: 'remember', description: 'Keep a note.', strict: false, parameters: { type: 'object', required: ['memory', 'note'] } }]
    })

    expect(step.texts).toEqual(['Hello there.'])
    expect(step.calls).toEqual([{ id: 'call_1', name: 'remember', input: { memory: 'topic', note: 'May' } }])
    expect(step.stop).toBe('tools')
    expect(step.usage).toEqual({ input: 150, cacheWrite: 50, cacheRead: 800, output: 60 })
    expect(step.items).toEqual([
      expect.objectContaining({ type: 'reasoning', encrypted_content: 'enc-1' }),
      expect.objectContaining({ type: 'message', content: [expect.objectContaining({ type: 'output_text', text: 'Hello there.' })] }),
      expect.objectContaining({ type: 'function_call', call_id: 'call_1', arguments: '{"memory":"topic","note":"May"}' })
    ])
    expect(seen.started).toEqual([null])
    expect(seen.blocks).toEqual(['thinking', 'text', 'tool'])
    expect(seen.deltas).toEqual(['Hello ', 'there.'])

    expect(provider.resultItems([{ id: 'call_1', name: 'remember', text: 'Not now.', isError: true }])).toEqual([
      { type: 'function_call_output', call_id: 'call_1', output: 'Error: Not now.' }
    ])
  })

  it('hands broken arguments back instead of running the tool', async () => {
    reply = stream('{"memory": "top')
    const step = await chat().step(request([]), recorder().events, new AbortController().signal)
    expect(step.calls).toEqual([{ id: 'call_1', name: 'remember', input: null, invalid: '{"memory": "top' }])
  })

  it('tells the errors of the API apart', async () => {
    const error = (status: number, message: string, code: string | null = null) => ({ status, json: { error: { message, type: 'invalid_request_error', code, param: null } } })
    const step = () => failure(chat().step(request([]), recorder().events, new AbortController().signal))
    reply = error(401, 'Incorrect API key provided.', 'invalid_api_key')
    expect(await step()).toEqual({ kind: 'auth', message: 'Incorrect API key provided.' })
    reply = error(429, 'You exceeded your current quota.', 'insufficient_quota')
    expect(await step()).toEqual({ kind: 'rate-limit', message: 'You exceeded your current quota.' })
    reply = error(400, 'Your input exceeds the context window of this model.', 'context_length_exceeded')
    expect((await step()).kind).toBe('too-long')
    reply = error(400, "Item 'rs_1' was provided without its required following item.")
    expect((await step()).kind).toBe('invalid')
  })
})

describe('the Models API of Anthropic', () => {
  it('reads every page of the list, with the key and from the address of the app', async () => {
    received = []
    const model = (id: string) => ({ type: 'model', id, display_name: id.toUpperCase(), created_at: '2026-01-01T00:00:00Z', lifecycle: 'active', capabilities: null })
    replies = [
      { status: 200, json: { data: [model('claude-a'), model('claude-b')], has_more: true, first_id: 'claude-a', last_id: 'claude-b' } },
      { status: 200, json: { data: [model('claude-c')], has_more: false, first_id: 'claude-c', last_id: 'claude-c' } }
    ]
    const entries = await listAnthropicModels('sk-ant-test', { baseURL: address })
    expect(entries.map((e) => (e as { id: string }).id)).toEqual(['claude-a', 'claude-b', 'claude-c'])
    expect(received.map((r) => r.url)).toEqual(['/v1/models?limit=100', '/v1/models?limit=100&after_id=claude-b'])
    expect(received[0].headers['x-api-key'] ?? received[0].headers.authorization).toMatch(/^(Bearer )?sk-ant-test$/)
  })

  it('fails when the key is refused', async () => {
    replies = [{ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }]
    await expect(listAnthropicModels('sk-ant-test', { baseURL: address })).rejects.toThrow('invalid x-api-key')
  })
})
