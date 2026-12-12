// The Codex turn against the real Codex program that comes with the app, with
// a stand-in for the OpenAI server on this computer. No sign-in and no
// network are needed. It runs only on request, as it starts the program:
//   OPERGENT_REAL_CODEX=1 npx vitest run tests/unit/codex-real.test.ts

import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AppTool } from '../../src/main/agents/apptools'
import { CODEX_SETUP } from '../../src/main/agents/archivist'
import type { PermissionAsk } from '../../src/main/agents/claude'
import { findCodex } from '../../src/main/agents/codex/binary'
import { codexEnv, codexSetup } from '../../src/main/agents/codex/config'
import { spawnCodexProcess } from '../../src/main/agents/codex/rpc'
import { CodexTurn, type CodexTurnHandlers, type CodexTurnParams } from '../../src/main/agents/codex/turn'
import { defaultPersonaInput } from '../../src/main/store/personas'
import type { Persona, TokenCounts } from '../../src/shared/types'

const binary = findCodex()
const enabled = process.env.OPERGENT_REAL_CODEX === '1' && binary !== null && process.platform !== 'win32'

type Body = { input?: { type?: string; role?: string; content?: { text?: string }[]; tools?: unknown[] }[]; tools?: unknown[] }
type Respond = (body: Body, send: (type: string, data: object) => void) => boolean | void

let server: http.Server
let port = 0
let respond: Respond = () => undefined
const bodies: string[] = []
let dir = ''

function say(send: (type: string, data: object) => void, id: string, text: string): void {
  send('response.output_item.added', { output_index: 0, item: { type: 'message', id, role: 'assistant', status: 'in_progress', content: [] } })
  send('response.output_text.delta', { item_id: id, output_index: 0, content_index: 0, delta: text })
  send('response.output_item.done', { output_index: 0, item: { type: 'message', id, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] } })
}

function call(send: (type: string, data: object) => void, id: string, cmd: string): void {
  callTool(send, id, 'exec_command', { cmd })
}

function callTool(send: (type: string, data: object) => void, id: string, name: string, args: object, namespace: string | null = null): void {
  const item = { type: 'function_call', id, call_id: id, name, ...(namespace ? { namespace } : {}), arguments: JSON.stringify(args) }
  send('response.output_item.added', { output_index: 0, item: { ...item, arguments: '' } })
  send('response.output_item.done', { output_index: 0, item })
}

type Offered = { namespace: string | null; name: string; parameters?: unknown }

/**
 * The function tools Codex offers the model in a request, also those in a namespace: in the
 * tools of the request, or at the start of its input for models on Responses Lite, such as GPT-6.2 Sol.
 */
function offered(body: Body): Offered[] {
  const tools: Offered[] = []
  const additional = (body.input ?? []).filter((i) => i.type === 'additional_tools').flatMap((i) => i.tools ?? [])
  for (const raw of [...(body.tools ?? []), ...additional]) {
    const tool = raw as { type?: string; name?: string; parameters?: unknown; tools?: { name?: string; parameters?: unknown }[] }
    if (tool.type === 'namespace') {
      for (const inner of tool.tools ?? []) tools.push({ namespace: tool.name ?? null, name: String(inner.name), parameters: inner.parameters })
    } else if (tool.name) tools.push({ namespace: null, name: tool.name, parameters: tool.parameters })
  }
  return tools
}

/** Calls the tool the way Codex offered it, or says that it has none. */
function callOffered(body: Body, send: (type: string, data: object) => void, id: string, name: string, args: object): void {
  const tool = offered(body).find((t) => t.name === name)
  if (tool) callTool(send, id, name, args, tool.namespace)
  else say(send, `${id}-none`, `I have no tool called ${name}.`)
}

function persona(changes: Partial<Persona> = {}): Persona {
  return { ...defaultPersonaInput('Nova'), provider: 'openai', id: 'nova', memoryPath: '', extra: '', ...changes }
}

function turn(params: Partial<CodexTurnParams> & { persona?: Persona }, ask?: (a: PermissionAsk) => PermissionResult) {
  const seen = { text: '', tokens: null as TokenCounts | null, tools: [] as string[], asked: [] as PermissionAsk[] }
  const handlers: CodexTurnHandlers = {
    onStart: () => undefined,
    onTextDelta: (t) => (seen.text += t),
    onText: () => undefined,
    onToolUse: (_id, name, input) => seen.tools.push(`${name} ${JSON.stringify(input)}`),
    onToolResult: () => undefined,
    onTokens: (t) => (seen.tokens = t),
    onLimits: () => undefined,
    limitsStale: () => false,
    onActivity: () => undefined,
    askPermission: async (a) => {
      seen.asked.push(a)
      return ask ? ask(a) : { behavior: 'deny', message: 'no' }
    }
  }
  const p = params.persona ?? persona()
  const codexTurn = new CodexTurn(
    spawnCodexProcess(binary!),
    {
      cwd: path.join(dir, 'work'),
      model: 'mock-model',
      effort: 'low',
      setup: codexSetup(p, false),
      instructions: { developer: 'PERSONA-PROMPT' },
      update: null,
      prompt: 'Hello',
      resume: null,
      allowedRules: [],
      locked: [],
      appTools: [],
      env: { ...codexEnv({ PATH: process.env.PATH, HOME: path.join(dir, 'home') }, path.join(dir, 'codex')), MOCK_API_KEY: 'k' },
      version: '0.0.0',
      platform: process.platform,
      ...params
    },
    handlers,
    [
      '-c',
      'model_provider="mock"',
      '-c',
      `model_providers.mock={ name = "mock", base_url = "http://127.0.0.1:${port}/v1", wire_api = "responses", env_key = "MOCK_API_KEY", supports_websockets = false }`
    ]
  )
  return { codexTurn, seen }
}

describe.skipIf(!enabled)('Codex turn with the real program', { timeout: 30_000 }, () => {
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'opergent-real-codex-'))
    const { mkdir } = await import('node:fs/promises')
    for (const d of ['work', 'home', 'codex']) await mkdir(path.join(dir, d))
    let step = 0
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        if (!(req.method === 'POST' && req.url?.includes('/responses'))) {
          res.writeHead(404).end('{}')
          return
        }
        bodies.push(body)
        step++
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
        send('response.created', { response: { id: `r${step}`, status: 'in_progress' } })
        if (respond(JSON.parse(body), send) === false) return
        send('response.completed', {
          response: { id: `r${step}`, status: 'completed', usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 20, total_tokens: 1020 } }
        })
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

  it('answers in a new session and goes on in it with the changed instructions', async () => {
    respond = (_body, send) => say(send, 'm1', 'Hi from Codex.')
    const first = turn({})
    const result = await first.codexTurn.run()
    expect(result.error).toBeNull()
    expect(result.text).toBe('Hi from Codex.')
    expect(result.sessionId).toBeTruthy()
    expect(result.tokens).toMatchObject({ input: 600, output: 20, cache: 400 })

    const second = turn({ resume: result.sessionId, update: 'UPDATE-MARKER', prompt: 'Again' })
    const again = await second.codexTurn.run()
    expect(again.error).toBeNull()
    expect(again.sessionId).toBe(result.sessionId)
    // Only the tokens of this turn, not of the whole session.
    expect(again.tokens).toMatchObject({ input: 600, output: 20, cache: 400 })
    const last = JSON.parse(bodies.at(-1)!) as { input: { role?: string; content?: { text?: string }[] }[] }
    const texts = last.input.map((i) => `${i.role}:${(i.content ?? []).map((c) => c.text ?? '').join('')}`)
    expect(texts.some((t) => t.startsWith('developer:PERSONA-PROMPT'))).toBe(true)
    expect(texts).toContain('developer:UPDATE-MARKER')
    expect(texts.at(-1)).toBe('user:Again')
  })

  it('reports a session Codex does not know', async () => {
    respond = (_body, send) => say(send, 'm2', 'never')
    const { codexTurn } = turn({ resume: '01a23308-0000-7000-8000-000000000000' })
    const result = await codexTurn.run()
    expect(result.error?.kind).toBe('session')
  })

  it('asks before a command without sandbox and runs it once allowed', async () => {
    let n = 0
    respond = (_body, send) => {
      n++
      if (n === 1) call(send, 'c1', 'touch made-by-codex.txt')
      else say(send, 'm3', 'Made it.')
    }
    const { codexTurn, seen } = turn({ persona: persona({ sandbox: false }), setup: codexSetup(persona({ sandbox: false }), false) }, (a) => ({
      behavior: 'allow',
      updatedInput: a.input
    }))
    const result = await codexTurn.run()
    expect(result.error).toBeNull()
    expect(seen.asked[0]).toMatchObject({ toolName: 'Bash', input: { command: 'touch made-by-codex.txt' } })
    expect(seen.asked[0].suggestions[0]).toMatchObject({ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'touch made-by-codex.txt:*' }] })
    expect(existsSync(path.join(dir, 'work', 'made-by-codex.txt'))).toBe(true)
    expect(result.text).toBe('Made it.')
  })

  it('stops a turn that is still writing', async () => {
    respond = (_body, send) => {
      send('response.output_item.added', { output_index: 0, item: { type: 'message', id: 'slow', role: 'assistant', status: 'in_progress', content: [] } })
      send('response.output_text.delta', { item_id: 'slow', output_index: 0, content_index: 0, delta: 'Working slowly ' })
      return false
    }
    const { codexTurn, seen } = turn({})
    const running = codexTurn.run()
    for (let i = 0; i < 200 && !seen.text; i++) await new Promise((r) => setTimeout(r, 20))
    await codexTurn.stop()
    const result = await running
    expect(result.stopped).toBe(true)
    expect(result.error).toBeNull()
  })

  it('calls a tool of the app, also in a resumed session', async () => {
    const calls: unknown[] = []
    const remember: AppTool = {
      name: 'remember',
      description: 'Keep a note.',
      shape: { note: z.string().describe('The note.') },
      run: async (input) => {
        calls.push(input)
        return { text: 'Noted in your memory.', isError: false }
      }
    }
    let n = 0
    respond = (body, send) => {
      n++
      // In every turn: first the call, then the answer once the tool's output came back.
      const last = (body.input ?? []).at(-1)
      if (last?.type !== 'function_call_output') callOffered(body, send, `t${n}`, 'remember', { note: `note ${n}` })
      else say(send, `m${n}`, 'Kept it.')
    }
    const first = turn({ appTools: [remember] })
    const result = await first.codexTurn.run()
    expect(result.error).toBeNull()
    expect(result.text).toBe('Kept it.')
    expect(calls).toEqual([{ note: 'note 1' }])
    expect(first.seen.tools[0]).toBe('mcp__opergent__remember {"note":"note 1"}')
    const tools = offered(JSON.parse(bodies.at(-1)!) as Body)
    expect(tools.find((t) => t.name === 'remember')).toMatchObject({ namespace: 'opergent', parameters: { type: 'object', properties: { note: { type: 'string' } } } })

    // A resumed session keeps the tools it started with.
    const second = turn({ resume: result.sessionId, prompt: 'Again', appTools: [remember] })
    const again = await second.codexTurn.run()
    expect(again.error).toBeNull()
    expect(again.text).toBe('Kept it.')
    expect(calls).toHaveLength(2)
    expect(offered(JSON.parse(bodies.at(-1)!) as Body).some((t) => t.name === 'remember')).toBe(true)
  })

  // GPT-6.2 Sol, GPT-6.3 Astra and other new models of OpenAI call tools in Codex only from scripts
  // (code mode), which need commands. The tools of the app must reach them also without: the supervisor
  // decides with them, the archivist keeps the memories, a persona that may only talk remembers.
  it.each([
    ['GPT-6.2 Sol', 'the supervisor and the archivist', 'gpt-6.2-sol', CODEX_SETUP, { base: 'You are the supervisor.' }],
    ['GPT-6.2 Sol', 'a persona that may only talk', 'gpt-6.2-sol', codexSetup(persona({ rights: 'talk' }), false), { developer: 'PERSONA-PROMPT' }],
    ['GPT-6.2 Sol', 'a persona with commands in the sandbox', 'gpt-6.2-sol', codexSetup(persona(), false), { developer: 'PERSONA-PROMPT' }],
    ['GPT-6.3 Astra', 'the supervisor and the archivist', 'gpt-6.3-astra', CODEX_SETUP, { base: 'You are the supervisor.' }],
    ['GPT-6.3 Astra', 'a persona with commands in the sandbox', 'gpt-6.3-astra', codexSetup(persona(), false), { developer: 'PERSONA-PROMPT' }]
  ] as const)('gives %s the tools of the app as calls of their own: %s', async (_name, _who, model, setup, instructions) => {
    const calls: unknown[] = []
    const decide: AppTool = {
      name: 'decide',
      description: 'Decide on the card.',
      shape: { choice: z.string().describe('The option you choose.') },
      run: async (input) => {
        calls.push(input)
        return { text: 'Decided.', isError: false }
      }
    }
    const offers: Offered[][] = []
    let n = 0
    respond = (body, send) => {
      n++
      offers.push(offered(body))
      const last = (body.input ?? []).at(-1)
      if (last?.type !== 'function_call_output') callOffered(body, send, `d${n}`, 'decide', { choice: 'yes' })
      else say(send, `m${n}`, 'Done.')
    }
    const { codexTurn } = turn({ model, setup, instructions, appTools: [decide] })
    const result = await codexTurn.run()
    expect(result.error).toBeNull()
    expect(offers[0].map((t) => (t.namespace ? `${t.namespace}.${t.name}` : t.name))).toContain('opergent.decide')
    expect(calls).toEqual([{ choice: 'yes' }])
    expect(result.text).toBe('Done.')
  })

  it('keeps the locked folders from the commands in the sandbox, also in a resumed session', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises')
    const secret = path.join(dir, 'data', 'secret.txt')
    await mkdir(path.dirname(secret), { recursive: true })
    await writeFile(secret, 'SECRET-CONTENT')
    await writeFile(path.join(dir, 'work', 'own.txt'), 'OWN-CONTENT')
    let n = 0
    const outputs: string[] = []
    respond = (body, send) => {
      n++
      const last = (body.input ?? []).at(-1) as { type?: string; output?: unknown } | undefined
      if (last?.type === 'function_call_output') {
        outputs.push(JSON.stringify(last.output))
        say(send, `m${n}`, 'Read what I could.')
      } else call(send, `c${n}`, `cat own.txt; cat ${secret}`)
    }
    const first = turn({ locked: [path.join(dir, 'data')] })
    const result = await first.codexTurn.run()
    expect(result.error).toBeNull()
    expect(first.seen.asked).toHaveLength(0)
    expect(outputs[0]).toContain('OWN-CONTENT')
    expect(outputs[0]).not.toContain('SECRET-CONTENT')
    expect(outputs[0]).toMatch(/Permission denied|No such file/)

    const second = turn({ locked: [path.join(dir, 'data')], resume: result.sessionId, prompt: 'Again' })
    const again = await second.codexTurn.run()
    expect(again.error).toBeNull()
    expect(outputs[1]).toContain('OWN-CONTENT')
    expect(outputs[1]).not.toContain('SECRET-CONTENT')
  })

  // Since 0.175, Codex can have a model of its own review such a request; the app keeps it, for you or the supervisor.
  it('asks the app when a command in the sandbox wants to run outside it', async () => {
    let n = 0
    respond = (_body, send) => {
      n++
      if (n === 1) {
        callTool(send, 'e1', 'exec_command', {
          cmd: 'touch ../escalated.txt',
          sandbox_permissions: 'require_escalated',
          justification: 'May I create a file next to the work folder?'
        })
      } else say(send, `m-e${n}`, 'Understood.')
    }
    const { codexTurn, seen } = turn({})
    const result = await codexTurn.run()
    expect(result.error).toBeNull()
    expect(seen.asked).toHaveLength(1)
    expect(seen.asked[0]).toMatchObject({
      toolName: 'Bash',
      input: { command: 'touch ../escalated.txt' },
      decisionReason: 'May I create a file next to the work folder?'
    })
    // Denied: the command did not run.
    expect(existsSync(path.join(dir, 'escalated.txt'))).toBe(false)
  })

  it('gives a black box only its name', async () => {
    respond = (_body, send) => say(send, 'm4', 'Box here.')
    const box = persona()
    const { codexTurn } = turn({ setup: codexSetup(box, true), instructions: { base: 'You are Box.' } })
    const result = await codexTurn.run()
    expect(result.text).toBe('Box here.')
    const last = JSON.parse(bodies.at(-1)!) as { input: { type?: string; role?: string; content?: { text?: string }[] }[]; tools?: unknown[] }
    const developer = last.input.filter((i) => i.role === 'developer').map((i) => (i.content ?? []).map((c) => c.text).join(''))
    expect(developer).toEqual(['You are Box.'])
    expect(JSON.stringify(last.input)).not.toContain('environment_context')
    expect(last.tools ?? []).toEqual([])
  })
})
