// The Claude turn against the real Claude Code program that comes with the
// Agent SDK, with a stand-in for the Anthropic API on this computer. It needs
// no sign-in and no network, and it uses a home and settings folder of its
// own. It runs only on request, as it starts the program:
//   OPERGENT_REAL_CLAUDE=1 npx vitest run tests/unit/claude-real.test.ts

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AppTool } from '../../src/main/agents/apptools'
import { ClaudeTurn, loadSdkQuery, type ClaudeTurnHandlers, type ClaudeTurnParams, type PermissionAsk } from '../../src/main/agents/claude'

const enabled = process.env.OPERGENT_REAL_CLAUDE === '1' && process.platform !== 'win32'

interface Request {
  tools?: { name?: string; input_schema?: unknown }[]
  messages?: { role: string; content: unknown }[]
  stream?: boolean
}

let server: http.Server
let port = 0
let dir = ''
const requests: Request[] = []
/** What Claude Code sent back as the results of its tools in the turn that reads through a link. */
const linkResults: string[] = []

/** The stand-in answers with text, or with a call of a tool. */
function sendText(send: (type: string, data: object) => void, text: string): void {
  send('message_start', { message: { id: 'msg', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
  send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
  send('content_block_stop', { index: 0 })
  send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } })
  send('message_stop', {})
}

function sendToolUse(send: (type: string, data: object) => void, name: string, input: object): void {
  send('message_start', { message: { id: 'msg', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
  send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_02', name, input: {} } })
  send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } })
  send('content_block_stop', { index: 0 })
  send('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 20 } })
  send('message_stop', {})
}

/** The answer of the stand-in: a call of the app's tool first, text once its result came back. */
function answer(body: Request, send: (type: string, data: object) => void): void {
  const last = body.messages?.at(-1)
  const content = Array.isArray(last?.content) ? (last.content as { type?: string }[]) : []
  const toolCalled = content.some((c) => c.type === 'tool_result')
  if (JSON.stringify(body.messages?.[0]?.content ?? '').includes('READ-THROUGH-LINK')) {
    // Reads a file through a link in the work folder that leads outside.
    if (!toolCalled) return sendToolUse(send, 'Read', { file_path: path.join(dir, 'work', 'link', 'secret.txt') })
    linkResults.push(JSON.stringify(content))
    return sendText(send, 'Done.')
  }
  const usage = { input_tokens: 10, output_tokens: 1 }
  send('message_start', { message: { id: 'msg', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage } })
  if (toolCalled) {
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Kept it.' } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } })
  } else {
    const input = JSON.stringify({ memory: 'topic', note: 'Alex likes tea.', reason: 'asked' })
    send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_01', name: 'mcp__opergent__remember', input: {} } })
    send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: input } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 20 } })
  }
  send('message_stop', {})
}

describe.skipIf(!enabled)('Claude turn with the real program', { timeout: 60_000 }, () => {
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'opergent-real-claude-'))
    for (const d of ['work', 'home', 'config']) await mkdir(path.join(dir, d))
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        const json = (status: number, data: object) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(data))
        }
        if (req.method === 'POST' && req.url?.includes('count_tokens')) return json(200, { input_tokens: 10 })
        if (!(req.method === 'POST' && req.url?.startsWith('/v1/messages'))) return json(404, { type: 'error', error: { type: 'not_found_error', message: 'stand-in' } })
        const parsed = JSON.parse(body) as Request
        // Claude Code also asks small questions on the side, without tools; they get plain text.
        const main = (parsed.tools ?? []).some((t) => t.name === 'mcp__opergent__remember')
        if (main) requests.push(parsed)
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
        if (main) answer(parsed, send)
        else {
          send('message_start', { message: { id: 'side', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
          send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
          send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } })
          send('content_block_stop', { index: 0 })
          send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
          send('message_stop', {})
        }
        res.end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
  })

  afterAll(async () => {
    server?.close()
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('calls a tool of the app without asking, also for a persona that may only talk', async () => {
    const calls: unknown[] = []
    const asked: PermissionAsk[] = []
    const remember: AppTool = {
      name: 'remember',
      description: 'Keep a note.',
      shape: { memory: z.enum(['personal', 'topic', 'room']), note: z.string(), reason: z.string() },
      run: async (input) => {
        calls.push(input)
        return { text: 'Noted in your memory for this topic.', isError: false }
      }
    }
    const seen: string[] = []
    const handlers: ClaudeTurnHandlers = {
      onInit: () => undefined,
      onTextDelta: () => undefined,
      onText: () => undefined,
      onToolUse: (_id, name) => seen.push(name),
      onToolResult: (_id, output, isError) => seen.push(`${isError ? 'error' : 'result'}: ${output}`),
      onRateLimit: () => undefined,
      onTokens: () => undefined,
      onLimits: () => undefined,
      limitsStale: () => false,
      onActivity: () => undefined,
      // Like the engine: the app's tools are allowed, everything else is not.
      askPermission: async (ask) => {
        asked.push(ask)
        return ask.toolName.startsWith('mcp__opergent__') ? { behavior: 'allow', updatedInput: ask.input } : { behavior: 'deny', message: 'no' }
      }
    }
    const params: ClaudeTurnParams = {
      cwd: path.join(dir, 'work'),
      model: 'claude-opus-5-5',
      effort: 'low',
      // A persona that may only talk has no tools of Claude Code, only the app's.
      tools: [],
      appTools: [remember],
      allowedRules: [],
      systemPrompt: { append: 'PERSONA-PROMPT' },
      prompt: 'Please keep a note.',
      resume: null,
      env: {
        PATH: process.env.PATH,
        HOME: path.join(dir, 'home'),
        CLAUDE_CONFIG_DIR: path.join(dir, 'config'),
        ANTHROPIC_API_KEY: 'sk-ant-api03-stand-in-not-a-real-key',
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_FEEDBACK_COMMAND: '1',
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'
      }
    }
    const result = await new ClaudeTurn(await loadSdkQuery(), params, handlers).run()
    expect(result.error).toBeNull()
    expect(result.text).toBe('Kept it.')
    expect(calls).toEqual([{ memory: 'topic', note: 'Alex likes tea.', reason: 'asked' }])
    expect(asked.map((a) => a.toolName)).toEqual(['mcp__opergent__remember'])
    expect(seen).toEqual(['mcp__opergent__remember', 'result: Noted in your memory for this topic.'])
    // The model sees the tool right away, with its input, and no tools of Claude Code.
    // Claude Code adds a placeholder of its own that stays deferred.
    const tools = (requests[0].tools ?? []).filter((t) => !(t as { defer_loading?: boolean }).defer_loading)
    expect(tools.map((t) => t.name)).toEqual(['mcp__opergent__remember'])
    expect(tools[0].input_schema).toMatchObject({ type: 'object', properties: { memory: { enum: ['personal', 'topic', 'room'] } } })

    // A session that goes on keeps its id: “What did … see?” finds the earlier turns of a session by it.
    const next = await new ClaudeTurn(await loadSdkQuery(), { ...params, prompt: 'And one more.', resume: result.sessionId }, handlers).run()
    expect(next.error).toBeNull()
    expect(result.sessionId).toBeTruthy()
    expect(next.sessionId).toBe(result.sessionId)
  })

  it('asks before it reads through a link in the work folder that leads outside', async () => {
    await mkdir(path.join(dir, 'outside'))
    await writeFile(path.join(dir, 'outside', 'secret.txt'), 'TOP-SECRET')
    // Windows makes a junction, which needs no administrator rights.
    await symlink(path.join(dir, 'outside'), path.join(dir, 'work', 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    const asked: PermissionAsk[] = []
    const remember: AppTool = { name: 'remember', description: 'Keep a note.', shape: { note: z.string() }, run: async () => ({ text: 'ok', isError: false }) }
    const handlers: ClaudeTurnHandlers = {
      onInit: () => undefined,
      onTextDelta: () => undefined,
      onText: () => undefined,
      onToolUse: () => undefined,
      onToolResult: () => undefined,
      onRateLimit: () => undefined,
      onTokens: () => undefined,
      onLimits: () => undefined,
      limitsStale: () => false,
      onActivity: () => undefined,
      askPermission: async (ask) => {
        asked.push(ask)
        return { behavior: 'deny', message: 'Not outside the work folder.' }
      }
    }
    const result = await new ClaudeTurn(
      await loadSdkQuery(),
      {
        cwd: path.join(dir, 'work'),
        model: 'claude-opus-5-5',
        effort: 'low',
        tools: ['Read', 'Glob', 'Grep'],
        appTools: [remember],
        allowedRules: [],
        systemPrompt: { append: 'PERSONA-PROMPT' },
        prompt: 'READ-THROUGH-LINK please.',
        resume: null,
        env: {
          PATH: process.env.PATH,
          HOME: path.join(dir, 'home'),
          CLAUDE_CONFIG_DIR: path.join(dir, 'config'),
          ANTHROPIC_API_KEY: 'sk-ant-api03-stand-in-not-a-real-key',
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_FEEDBACK_COMMAND: '1',
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'
        }
      },
      handlers
    ).run()
    expect(result.error).toBeNull()
    expect(result.text).toBe('Done.')
    expect(asked.map((a) => a.toolName)).toEqual(['Read'])
    expect(linkResults.join('')).not.toContain('TOP-SECRET')
  })
})
