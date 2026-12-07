// A stand-in for `codex app-server`, for the tests only (OPERGENT_FAKE_CLAUDE=1).
// It speaks the same JSON-RPC lines, asks for approvals the same way and
// reacts to the same words in the newest post as the stand-in for Claude Code
// (see ../fake.ts): "run a command", "take your time", "slow <name>", "pass",
// "fail login", "what do you get", "call <name>", "ping pong" and the words for
// the tools of the app; "hit the chatgpt limit" fails as if the usage limit of
// the plan were reached, and "search the web for <words>" searches the web,
// without asking, while its web search is on. Like Codex, a session keeps the tools
// it started with. On the provider for your API key it needs no sign-in and
// reports no limits of a plan. The sign-in and the Windows sandbox are pretend
// states the settings can change.

import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  FAKE_ARCHIVIST,
  fakeArchivistChat,
  fakeArchivistChatTask,
  fakeArchivistUses,
  fakeCircle,
  fakeSessionEndUse,
  fakeToolAnswer,
  fakeToolUse,
  newestAuthor,
  newestPost,
  splitHint,
  type FakeToolUse
} from '../fake'
import { API_PROVIDER, CODEX_KEY_VARIABLE, MXC_CHECK_FOLDER } from './config'
import type { CodexTransport, SpawnCodex, SpawnOptions } from './rpc'

export interface FakeCodexState {
  signedIn: boolean
  plan: string
  /** The Windows sandbox is set up in the Codex folder of the app. */
  sandboxReady: boolean
  /** How the Windows sandbox was set up, as Codex keeps it in its settings. */
  sandboxMode: 'elevated' | 'unelevated'
  /** Windows has its own process isolation (MXC), which Codex uses without a setup when the app prefers it. */
  mxc: boolean
  /** The paths the sandbox of the latest session keeps from the commands; null without the lock. */
  locked: string[] | null
  /** Whether a session takes the permission profile it is given, as Codex does. */
  takesProfiles: boolean
  /** Sessions Codex knows, with the instructions and tools they started with and what was added later. */
  threads: Map<string, { base: string | null; developer: string | null; updates: string[]; tools: { namespace: string | null; name: string }[] }>
  /** Tokens per session, as Codex counts them across turns. */
  usage: Map<string, { input: number; cached: number; output: number; last: Record<string, number> }>
  /** Pause between streamed pieces of text. */
  delayMs: number
}

export function fakeCodexState(values: Partial<FakeCodexState> = {}): FakeCodexState {
  return {
    signedIn: true,
    plan: 'plus',
    sandboxReady: true,
    sandboxMode: 'elevated',
    mxc: false,
    locked: null,
    takesProfiles: true,
    threads: new Map(),
    usage: new Map(),
    delayMs: 40,
    ...values
  }
}

type Json = Record<string, unknown>

function fakeModel(model: string, displayName: string, efforts: string[], defaultEffort: string, more: Json = {}): Json {
  const supportedReasoningEfforts = efforts.map((reasoningEffort) => ({ reasoningEffort, description: '' }))
  return { id: model, model, displayName, description: '', hidden: false, supportedReasoningEfforts, defaultReasoningEffort: defaultEffort, isDefault: false, ...more }
}

const ALL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']

/** The models as Codex lists them, names written the way Codex writes them. */
const FAKE_MODELS = [
  fakeModel('gpt-6.2-sol', 'GPT-6.2-Sol', ALL_EFFORTS, 'medium', { isDefault: true }),
  fakeModel('gpt-6.2-astra', 'GPT-6.2-Astra', ALL_EFFORTS, 'medium'),
  fakeModel('gpt-6.1-terra', 'GPT-6.1 Terra', ALL_EFFORTS, 'medium'),
  fakeModel('gpt-6-luna', 'GPT-6-Luna', ALL_EFFORTS.slice(0, 5), 'medium'),
  fakeModel('gpt-5.5', 'GPT-5.5', ALL_EFFORTS.slice(0, 4), 'medium', { upgrade: 'gpt-6.2-sol' }),
  fakeModel('codex-review', 'Codex Review', ['medium'], 'medium', { hidden: true })
]

/** The value of a `-c key=value` argument. */
function configValue(args: string[], key: string): string | null {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '-c' && args[i + 1].startsWith(`${key}=`)) return args[i + 1].slice(key.length + 1).replace(/^"|"$/g, '')
  }
  return null
}

function personaName(thread: { base: string | null; developer: string | null }): string {
  if (thread.base) return /^You are (.+)\.$/.exec(thread.base)?.[1] ?? 'the assistant'
  return /You are ([^,\n]+), a participant/.exec(thread.developer ?? '')?.[1] ?? 'the assistant'
}

export function createFakeCodex(state: FakeCodexState = fakeCodexState()): SpawnCodex {
  return (options) => new FakeProcess(state, options).transport()
}

class FakeProcess {
  private readonly lines: ((line: string) => void)[] = []
  private readonly exits: ((info: { code: number | null; stderr: string }) => void)[] = []
  private exited = false
  private nextRequest = 1
  private readonly answers = new Map<number, (result: Json | null) => void>()
  /** The thread this process works on and its settings. */
  private thread: { id: string; sandbox: string; approvalPolicy: string; cwd: string } | null = null
  private turn: { id: string; interrupted: boolean; wake: (() => void) | null } | null = null
  private loginId: string | null = null
  private readonly shell: boolean
  private readonly web: string
  /** Codex runs on the provider for your API key, with the key in its environment. */
  private readonly apiKey: boolean

  constructor(
    private readonly state: FakeCodexState,
    private readonly options: SpawnOptions
  ) {
    this.shell = configValue(options.args, 'features.shell_tool') !== 'false'
    this.web = configValue(options.args, 'web_search') ?? 'live'
    this.apiKey = configValue(options.args, 'model_provider') === API_PROVIDER && Boolean(options.env[CODEX_KEY_VARIABLE])
  }

  /** MXC needs no setup; in the new folder for the check of the app nothing is set up. */
  private sandboxReadiness(): string {
    const mxc = this.state.mxc && configValue(this.options.args, 'features.prefer_mxc') === 'true'
    const fresh = path.basename(this.options.env.CODEX_HOME ?? '').startsWith(MXC_CHECK_FOLDER)
    return mxc || (this.state.sandboxReady && !fresh) ? 'ready' : 'notConfigured'
  }

  transport(): CodexTransport {
    return {
      send: (line) => {
        if (!this.exited) void this.receive(line)
      },
      onLine: (callback) => this.lines.push(callback),
      onExit: (callback) => this.exits.push(callback),
      kill: () => this.exit(0)
    }
  }

  private exit(code: number): void {
    if (this.exited) return
    this.exited = true
    if (this.turn) {
      this.turn.interrupted = true
      this.turn.wake?.()
    }
    for (const answer of this.answers.values()) answer(null)
    setTimeout(() => {
      for (const callback of this.exits) callback({ code, stderr: '' })
    }, 0)
  }

  private emit(message: Json): void {
    if (this.exited) return
    const line = JSON.stringify(message)
    setTimeout(() => {
      if (!this.exited) for (const callback of this.lines) callback(line)
    }, 0)
  }

  private notify(method: string, params: Json): void {
    this.emit({ method, params })
  }

  /** The sandbox of a session: the sandbox mode, or a permission profile with paths no command may read. */
  private sandboxOf(p: Json): string {
    if (typeof p.sandbox === 'string') {
      this.state.locked = null
      return p.sandbox
    }
    const config = (p.config ?? {}) as { default_permissions?: unknown; permissions?: Record<string, { extends?: unknown; filesystem?: Record<string, unknown> }> }
    const profile = typeof config.default_permissions === 'string' ? config.permissions?.[config.default_permissions] : undefined
    if (!profile) {
      this.state.locked = null
      return ''
    }
    const filesystem = profile.filesystem ?? {}
    this.state.locked = Object.keys(filesystem).filter((key) => filesystem[key] === 'deny')
    return `${profile.extends === ':read-only' ? 'read-only' : 'workspace-write'}, ${this.state.locked.length} paths locked`
  }

  private profileOf(p: Json): { id: string; extends: string | null } {
    const config = (p.config ?? {}) as { default_permissions?: unknown; permissions?: Record<string, { extends?: unknown }> }
    const id = typeof config.default_permissions === 'string' && this.state.takesProfiles ? config.default_permissions : ':read-only'
    const parent = config.permissions?.[id]?.extends
    return { id, extends: typeof parent === 'string' ? parent : null }
  }

  /** Asks the app, like Codex asks for an approval; null when the process ends first. */
  private ask(method: string, params: Json): Promise<Json | null> {
    const id = this.nextRequest++
    return new Promise((resolve) => {
      this.answers.set(id, resolve)
      this.emit({ id, method, params })
    })
  }

  private async receive(line: string): Promise<void> {
    const message = JSON.parse(line) as { id?: number; method?: string; params?: Json; result?: Json; error?: Json }
    if (message.method === undefined && typeof message.id === 'number') {
      const answer = this.answers.get(message.id)
      this.answers.delete(message.id)
      answer?.(message.result ?? null)
      return
    }
    if (message.id === undefined) return
    const reply = (result: Json) => this.emit({ id: message.id, result })
    const fail = (text: string) => this.emit({ id: message.id, error: { code: -32600, message: text } })
    const p = message.params ?? {}
    switch (message.method) {
      case 'initialize':
        return reply({ userAgent: 'fake-codex', codexHome: this.options.env.CODEX_HOME ?? '', platformFamily: 'unix', platformOs: 'linux' })
      case 'account/read':
        return reply({
          account: this.state.signedIn ? { type: 'chatgpt', email: 'someone@example.invalid', planType: this.state.plan, workspaceName: null } : null,
          requiresOpenaiAuth: !this.apiKey
        })
      case 'account/rateLimits/read':
        if (!this.state.signedIn) return fail('codex account authentication required to read rate limits')
        return reply({ rateLimits: this.limits() })
      case 'account/login/start': {
        this.loginId = randomUUID()
        const loginId = this.loginId
        reply({ type: 'chatgpt', loginId, authUrl: 'https://auth.example.invalid/sign-in' })
        // The browser part takes a moment.
        setTimeout(() => {
          if (this.loginId !== loginId) return
          this.state.signedIn = true
          this.notify('account/login/completed', { loginId, success: true, error: null })
        }, 300)
        return
      }
      case 'account/login/cancel': {
        const loginId = this.loginId
        this.loginId = null
        reply({ status: 'canceled' })
        this.notify('account/login/completed', { loginId, success: false, error: 'Login was not completed' })
        return
      }
      case 'account/logout':
        this.state.signedIn = false
        return reply({})
      case 'model/list': {
        // In two pages; the last model is one Codex leaves out of its own list.
        const models = p.includeHidden === true ? FAKE_MODELS : FAKE_MODELS.filter((m) => !(m as { hidden?: boolean }).hidden)
        return reply(p.cursor === 'page-2' ? { data: models.slice(3), nextCursor: null } : { data: models.slice(0, 3), nextCursor: 'page-2' })
      }
      case 'windowsSandbox/readiness':
        return reply({ status: this.sandboxReadiness() })
      case 'windowsSandbox/setupStart':
        reply({ started: true })
        setTimeout(() => {
          this.state.sandboxReady = true
          this.state.sandboxMode = p.mode === 'unelevated' ? 'unelevated' : 'elevated'
          this.notify('windowsSandbox/setupCompleted', { mode: p.mode, success: true, error: null })
        }, 100)
        return
      case 'config/read':
        return reply({ config: { windows: this.state.sandboxReady ? { sandbox: this.state.sandboxMode } : null }, origins: {}, layers: null })
      case 'thread/start': {
        const id = randomUUID()
        // Tools on their own and in namespaces, as Codex takes them.
        const tools: { namespace: string | null; name: string }[] = []
        for (const spec of Array.isArray(p.dynamicTools) ? (p.dynamicTools as Json[]) : []) {
          if (spec.type !== 'namespace') tools.push({ namespace: null, name: String(spec.name ?? '') })
          else for (const t of (spec.tools as Json[] | undefined) ?? []) tools.push({ namespace: String(spec.name ?? ''), name: String(t.name ?? '') })
        }
        this.state.threads.set(id, {
          base: typeof p.baseInstructions === 'string' ? p.baseInstructions : null,
          developer: typeof p.developerInstructions === 'string' ? p.developerInstructions : null,
          updates: [],
          tools
        })
        this.thread = { id, sandbox: this.sandboxOf(p), approvalPolicy: String(p.approvalPolicy ?? ''), cwd: String(p.cwd ?? '') }
        return reply({ thread: { id }, activePermissionProfile: this.profileOf(p) })
      }
      case 'thread/resume': {
        const id = String(p.threadId ?? '')
        const known = this.state.threads.get(id)
        if (!known) return fail(`no rollout found for thread id ${id}`)
        if (typeof p.baseInstructions === 'string') known.base = p.baseInstructions
        this.thread = { id, sandbox: this.sandboxOf(p), approvalPolicy: String(p.approvalPolicy ?? ''), cwd: String(p.cwd ?? '') }
        return reply({ thread: { id }, activePermissionProfile: this.profileOf(p) })
      }
      case 'thread/inject_items': {
        const known = this.state.threads.get(String(p.threadId ?? ''))
        for (const item of (p.items as Json[] | undefined) ?? []) {
          const content = (item.content as { text?: string }[] | undefined) ?? []
          known?.updates.push(content.map((c) => c.text ?? '').join(''))
        }
        return reply({})
      }
      case 'turn/start': {
        if (!this.thread) return fail('no thread')
        const id = randomUUID()
        this.turn = { id, interrupted: false, wake: null }
        reply({ turn: { id, items: [], status: 'inProgress', error: null } })
        const input = (p.input as { text?: string }[] | undefined) ?? []
        void this.play(this.thread.id, id, input.map((i) => i.text ?? '').join(''))
        return
      }
      case 'turn/interrupt':
        if (this.turn && this.turn.id === p.turnId) {
          this.turn.interrupted = true
          this.turn.wake?.()
        }
        return reply({})
      default:
        return fail(`unknown method ${message.method}`)
    }
  }

  private limits(fiveHours = 21): Json {
    const inHours = (hours: number) => Math.floor(Date.now() / 1000) + hours * 3600
    return {
      limitId: 'codex',
      primary: { usedPercent: fiveHours, windowDurationMins: 300, resetsAt: inHours(2) },
      secondary: { usedPercent: 43, windowDurationMins: 10080, resetsAt: inHours(70) }
    }
  }

  private sleep(ms: number): Promise<void> {
    const turn = this.turn
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms)
      function done() {
        if (turn) turn.wake = null
        resolve()
      }
      if (turn) {
        turn.wake = () => {
          clearTimeout(timer)
          done()
        }
      }
    })
  }

  /** One turn: the answer, a command, tokens and the end. */
  private async play(threadId: string, turnId: string, prompt: string): Promise<void> {
    const turn = this.turn!
    const thread = this.state.threads.get(threadId)!
    const name = personaName(thread)
    const post = newestPost(prompt).toLowerCase()
    const hint = splitHint(prompt).hint.toLowerCase()
    const at = { threadId, turnId }
    const before = this.totals(threadId)
    this.notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
    // A resumed session reports what it used before, under the turn before.
    if (before) this.notify('thread/tokenUsage/updated', { ...at, turnId: 'earlier', tokenUsage: before })
    if (!this.apiKey) this.notify('account/rateLimits/updated', { rateLimits: this.limits() })

    const say = async (text: string) => {
      const itemId = `msg_${randomUUID()}`
      this.notify('item/started', { ...at, item: { type: 'agentMessage', id: itemId, text: '' } })
      for (const piece of text.match(/\S+\s*/g) ?? []) {
        if (turn.interrupted) break
        this.notify('item/agentMessage/delta', { ...at, itemId, delta: piece })
        await this.sleep(this.state.delayMs)
      }
      this.notify('item/completed', { ...at, item: { type: 'agentMessage', id: itemId, text } })
      // “fill the context”: the session is 85 % full after this turn.
      this.count(threadId, post.includes('fill the context') ? 231_200 - 30 - Math.ceil(text.length / 4) : 2400, 1800, 30 + Math.ceil(text.length / 4))
      this.notify('thread/tokenUsage/updated', { ...at, tokenUsage: this.totals(threadId) })
    }
    const end = (status = turn.interrupted ? 'interrupted' : 'completed', error: Json | null = null) => {
      this.notify('turn/completed', { threadId, turn: { id: turnId, status, items: [], error } })
      this.turn = null
    }

    const callTool = async (use: FakeToolUse): Promise<{ text: string; success: boolean }> => {
      const itemId = `tool_${randomUUID()}`
      const known = thread.tools.find((t) => t.name === use.tool)
      const namespace = known?.namespace ?? null
      const item = { type: 'dynamicToolCall', id: itemId, namespace, tool: use.tool, arguments: use.input, contentItems: null, success: null, durationMs: null }
      this.notify('item/started', { ...at, item: { ...item, status: 'inProgress' } })
      let answer: { contentItems?: { type?: string; text?: string }[]; success?: boolean } | null = null
      if (known) answer = await this.ask('item/tool/call', { ...at, callId: itemId, namespace, tool: use.tool, arguments: use.input })
      const text = answer ? (answer.contentItems ?? []).map((c) => c.text ?? '').join('\n') : `unsupported call: ${use.tool}`
      const success = answer?.success === true
      this.notify('item/completed', {
        ...at,
        item: { ...item, status: success ? 'completed' : 'failed', contentItems: [{ type: 'inputText', text }], success }
      })
      return { text, success }
    }

    // The archivist: one tool after the other, then a short line.
    if (thread.base?.startsWith(FAKE_ARCHIVIST)) {
      const task = fakeArchivistChatTask(prompt)
      if (task.slow) {
        await say('Working on it, this will take a while.')
        while (!turn.interrupted) await this.sleep(60_000)
        return end()
      }
      if (task.chat) {
        // In its chat: each tool gets what the one before said.
        const chat = fakeArchivistChat(prompt)
        let step = chat.next()
        while (!step.done && !turn.interrupted) {
          const { text, success } = await callTool(step.value)
          step = chat.next({ text, isError: !success })
        }
        if (turn.interrupted) return end()
        await say(step.done ? step.value : '')
        return end()
      }
      for (const use of fakeArchivistUses(prompt)) {
        await callTool(use)
        if (turn.interrupted) return end()
      }
      await say('Done.')
      return end()
    }
    const circle = fakeCircle(prompt, name)
    if (hint.startsWith('reaction round') || hint.startsWith('the summary') || circle) {
      await say(circle ?? (hint.startsWith('reaction round') ? `${name} agrees with the others.` : 'Summary: everyone agrees.'))
      return end()
    }
    if (post.includes('fail login')) {
      return end('failed', { message: 'Your access token could not be refreshed. Please sign in again.', codexErrorInfo: 'unauthorized' })
    }
    if (post.includes('hit the chatgpt limit') && !this.apiKey) {
      this.notify('account/rateLimits/updated', { rateLimits: this.limits(100) })
      return end('failed', { message: "You've hit your usage limit. Try again later.", codexErrorInfo: 'usageLimitExceeded' })
    }
    const slow = [...splitHint(prompt).body.toLowerCase().matchAll(/\bslow ([\p{L}\p{N}_-]+)/gu)].map((m) => m[1])
    if (post.includes('take your time') || slow.includes(name.toLowerCase())) {
      await say('Working on it, this will take a while.')
      while (!turn.interrupted) await this.sleep(60_000)
      return end()
    }
    if (post.includes('run a command') && this.shell) {
      const itemId = `call_${randomUUID()}`
      const command = '/bin/bash -lc \'echo hello\''
      const commandActions = [{ type: 'unknown', command: 'echo hello' }]
      this.notify('item/started', { ...at, item: { type: 'commandExecution', id: itemId, command, commandActions, status: 'inProgress', aggregatedOutput: null, exitCode: null } })
      let allowed = this.thread?.sandbox !== 'danger-full-access' && this.thread?.approvalPolicy !== 'untrusted'
      if (!allowed) {
        const answer = await this.ask('item/commandExecution/requestApproval', {
          kind: 'command',
          ...at,
          itemId,
          command,
          cwd: this.thread?.cwd ?? '',
          commandActions,
          proposedExecpolicyAmendment: ['echo', 'hello']
        })
        allowed = answer?.decision === 'accept'
      }
      this.notify('item/completed', {
        ...at,
        item: {
          type: 'commandExecution',
          id: itemId,
          command,
          commandActions,
          status: allowed ? 'completed' : 'declined',
          aggregatedOutput: allowed ? 'hello\n' : null,
          exitCode: allowed ? 0 : null
        }
      })
      if (turn.interrupted) return end()
      await say(allowed ? 'The command printed hello.' : 'Understood, I carry on without the command.')
      return end()
    }
    const search = /\bsearch the web for ([^\n.]+)/i.exec(newestPost(prompt))
    if (search && this.web !== 'disabled') {
      const itemId = `ws_${randomUUID()}`
      const query = search[1].trim()
      this.notify('item/started', { ...at, item: { type: 'webSearch', id: itemId, query: '', action: null } })
      this.notify('item/completed', { ...at, item: { type: 'webSearch', id: itemId, query, action: { type: 'search', query } } })
      await say('The web says: One result on example.com.')
      return end()
    }
    if (post.includes('what do you get')) {
      const instructions = thread.base !== null ? JSON.stringify(thread.base) : 'Codex and the app'
      const tools = this.shell ? `commands (${this.thread?.sandbox}, ${this.thread?.approvalPolicy})` : 'none'
      const app = thread.tools.length ? ` App tools: ${thread.tools.map((t) => t.name).join(', ')}.` : ''
      // Only the headings of the changed parts: the whole text would take long to stream.
      const headings = thread.updates.flatMap((update) => [...update.matchAll(/^## (.+)$/gm)].map((m) => m[1]))
      const updates = thread.updates.length ? ` Updates: ${headings.join(', ')}.` : ''
      await say(`Instructions: ${instructions}. Tools: ${tools}.${app} Web: ${this.web}.${updates} Message: ${JSON.stringify(prompt)}`)
      return end()
    }
    const use = fakeSessionEndUse(prompt) ?? fakeToolUse(newestPost(prompt))
    if (use) {
      const { text, success } = await callTool(use)
      if (turn.interrupted) return end()
      await say(fakeToolAnswer({ text, isError: !success }))
      return end()
    }
    let answer = post.includes('pass') ? '[PASS]' : `Hello, this is ${name}. I read your post.`
    const call = /\bcall ([\p{L}\p{N}_-]+)/u.exec(post)
    const partner = /ping pong with ([\p{L}\p{N}_-]+)/u.exec(post)?.[1] ?? newestAuthor(prompt)
    if (post.includes('ping pong')) answer = `@${partner} ping pong`
    else if (call) answer = `@${call[1]}, over to you.`
    await say(answer)
    end()
  }

  private count(threadId: string, input: number, cached: number, output: number): void {
    const now = this.state.usage.get(threadId) ?? { input: 0, cached: 0, output: 0, last: {} }
    now.input += input
    now.cached += cached
    now.output += output
    now.last = { totalTokens: input + output, inputTokens: input, cachedInputTokens: cached, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0 }
    this.state.usage.set(threadId, now)
  }

  private totals(threadId: string): Json | null {
    const now = this.state.usage.get(threadId)
    if (!now) return null
    return {
      total: {
        totalTokens: now.input + now.output,
        inputTokens: now.input,
        cachedInputTokens: now.cached,
        cacheWriteInputTokens: 0,
        outputTokens: now.output,
        reasoningOutputTokens: 0
      },
      last: now.last,
      modelContextWindow: 272_000
    }
  }
}
