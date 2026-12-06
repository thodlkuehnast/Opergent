// A stand-in for the APIs of Anthropic and OpenAI in the work mode API chat,
// for the tests only (OPERGENT_FAKE_CLAUDE=1). It holds the conversation in a
// simple form of its own and reacts to the same words as the stand-ins for
// Claude Code and Codex: "pass", "call <name>", "ping pong", "share a link",
// "take your time", "slow <name>", "what do you get", "fill the context" and
// the words for the tools of the app ("remember topic: …", "look up …", …).
// "fail login" fails as if the key were refused, "hit the key limit" as if
// it reached a rate limit. The limits of a plan do not apply to it, so
// "hit the claude limit" and "hit the chatgpt limit" get a normal answer.
// Its Models API of Anthropic lists the models of the app and three more:
// one that is not in the list of the app, one without effort levels and one
// that is deprecated.

import { randomUUID } from 'node:crypto'
import type { Provider } from '../../../shared/types'
import {
  FAKE_ARCHIVIST,
  fakeArchivistChat,
  fakeArchivistChatTask,
  fakeArchivistUses,
  fakeCircle,
  fakeHello,
  fakeLead,
  fakeSessionEndUse,
  fakeToolAnswer,
  fakeToolUse,
  newestAuthor,
  newestPost,
  splitHint,
  type FakeToolUse
} from '../fake'
import { ChatError, sessionWindow, type ChatProvider, type ChatProviderFactory, type ChatStep, type StepUsage } from './turn'

type FakeItem =
  | { role: 'user'; text: string; update: string | null }
  | { role: 'assistant'; text: string; calls: { id: string; name: string; input: unknown }[] }
  | { role: 'tool'; id: string; name: string; text: string; isError: boolean }

export interface FakeChatOptions {
  /** Pause between streamed pieces of text. */
  delayMs?: number
  /** Every request, for the tests: the provider, the model, the instructions and the conversation. */
  requests?: { provider: Provider; apiKey: string; model: string; effort: string; maxTokens: number; system: string; items: unknown[]; tools: string[] }[]
}

const ALL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

function fakeModel(id: string, name: string, efforts: string[], lifecycle: 'active' | 'deprecated' = 'active', maxTokens = 128_000): Record<string, unknown> {
  const levels = Object.fromEntries(ALL_EFFORTS.map((level) => [level, { supported: efforts.includes(level) }]))
  return {
    type: 'model',
    id,
    display_name: name,
    created_at: '2026-01-01T00:00:00Z',
    lifecycle,
    max_tokens: maxTokens,
    capabilities: { effort: { supported: efforts.length > 0, ...levels } }
  }
}

/** The stand-in for the Models API of Anthropic, as the SDK hands back its entries. */
export async function fakeAnthropicModelList(): Promise<unknown[]> {
  return [
    fakeModel('claude-fable-5-2', 'Claude Fable 5.2', ALL_EFFORTS),
    fakeModel('claude-opus-5-5', 'Claude Opus 5.5', ALL_EFFORTS),
    fakeModel('claude-sonnet-5-5', 'Claude Sonnet 5.5', ALL_EFFORTS),
    fakeModel('claude-haiku-5-5', 'Claude Haiku 5.5', ALL_EFFORTS),
    fakeModel('claude-opus-5', 'Claude Opus 5', ALL_EFFORTS),
    fakeModel('claude-haiku-4-5', 'Claude Haiku 4.5', [], 'active', 64_000),
    fakeModel('claude-sonnet-4-5', 'Claude Sonnet 4.5', ['low', 'medium', 'high'], 'deprecated')
  ]
}

function personaName(system: string): string {
  // A black box knows only its name.
  return /^You are (.+)\.$/.exec(system)?.[1] ?? /You are ([^,\n]+), a participant/.exec(system)?.[1] ?? 'the assistant'
}

export function createFakeChat(options: FakeChatOptions = {}): ChatProviderFactory {
  const delay = options.delayMs ?? 40
  return (provider, apiKey): ChatProvider => ({
    userItems: (text, update): FakeItem[] => [{ role: 'user', text, update }],
    resultItems: (results): FakeItem[] => results.map((r) => ({ role: 'tool', id: r.id, name: r.name, text: r.text, isError: r.isError })),
    async step(request, events, signal): Promise<ChatStep> {
      const items = request.items as FakeItem[]
      options.requests?.push({
        provider,
        apiKey,
        model: request.model,
        effort: request.effort,
        maxTokens: request.maxTokens,
        system: request.system,
        items: structuredClone(items),
        tools: request.tools.map((t) => t.name)
      })
      const sleep = (ms: number) =>
        new Promise<void>((resolve, reject) => {
          if (signal.aborted) return reject(new ChatError('aborted', 'The request was cancelled.'))
          const timer = setTimeout(done, ms)
          function done() {
            signal.removeEventListener('abort', cancel)
            resolve()
          }
          function cancel() {
            clearTimeout(timer)
            reject(new ChatError('aborted', 'The request was cancelled.'))
          }
          signal.addEventListener('abort', cancel, { once: true })
        })
      const lastUser = items.findLastIndex((item) => item.role === 'user')
      const user = items[lastUser] as Extract<FakeItem, { role: 'user' }> | undefined
      const text = user?.text ?? ''
      const original = newestPost(text)
      const post = original.toLowerCase()
      const hint = splitHint(text).hint.toLowerCase()
      const name = personaName(request.system)
      // Every request reads the conversation so far, mostly from the cache; "fill the context" fills 85 % of the session.
      const window = sessionWindow(provider, request.model)
      const cacheRead = post.includes('fill the context') ? Math.round(window * 0.85) : 3000
      const usage = (output: number): StepUsage => ({ input: 600, cacheWrite: 200, cacheRead, output })

      const say = async (answer: string, slow = false): Promise<ChatStep> => {
        events.onStart(usage(1))
        events.onBlock('text')
        for (const piece of answer.match(/\S+\s*/g) ?? []) {
          events.onTextDelta(piece)
          await sleep(delay)
        }
        while (slow) await sleep(60_000)
        const item: FakeItem = { role: 'assistant', text: answer, calls: [] }
        return { texts: [answer], calls: [], stop: 'end', usage: usage(40 + Math.ceil(answer.length / 4)), items: [item] }
      }
      const call = (use: FakeToolUse): ChatStep => {
        events.onStart(usage(1))
        events.onBlock('tool')
        const id = `call_${randomUUID()}`
        const item: FakeItem = { role: 'assistant', text: '', calls: [{ id, name: use.tool, input: use.input }] }
        return { texts: [], calls: [{ id, name: use.tool, input: use.input }], stop: 'tools', usage: usage(30), items: [item] }
      }

      // The archivist: one tool after the other, each with what the one before said, then its answer.
      if (request.system.startsWith(FAKE_ARCHIVIST)) {
        const task = fakeArchivistChatTask(text)
        if (task.slow) return say('Working on it, this will take a while.', true)
        const done = items.slice(lastUser + 1).filter((item): item is Extract<FakeItem, { role: 'tool' }> => item.role === 'tool')
        if (task.chat) {
          const chat = fakeArchivistChat(text)
          let next = chat.next()
          for (const r of done) {
            if (next.done) break
            next = chat.next({ text: r.text, isError: r.isError })
          }
          return next.done ? say(next.value) : call(next.value)
        }
        const uses = fakeArchivistUses(text)
        return done.length < uses.length ? call(uses[done.length]) : say('Done.')
      }

      // After a tool: the answer says what the tool said. Leading a round it started, it uses its tool first, then answers.
      const results = items.slice(lastUser + 1).filter((item): item is Extract<FakeItem, { role: 'tool' }> => item.role === 'tool')
      const result = results.at(-1)
      const lead = fakeLead(text)
      if (lead) return lead.use && !result ? call(lead.use) : say(lead.answer)
      if (result) return say(fakeToolAnswer({ text: result.text, isError: result.isError }))

      // The circle, the reaction round and the summary come first: the posts they read may hold any of the words below.
      const circle = fakeCircle(text, name)
      if (circle) return say(circle)
      if (hint.startsWith('reaction round')) return say(`${name} agrees with the others.`)
      if (hint.startsWith('the summary')) return say('Summary: everyone agrees.')
      if (post.includes('fail login')) throw new ChatError('auth', 'invalid x-api-key')
      if (post.includes('hit the key limit')) throw new ChatError('rate-limit', 'Number of requests per minute exceeded.')
      // An answer that reaches the output limit: with the text written until then, or still thinking.
      if (post.includes('write without end') || post.includes('think without end')) {
        events.onStart(usage(1))
        const wrote = post.includes('write without end') ? `${name} wrote this much, then the limit came.` : ''
        events.onBlock(wrote ? 'text' : 'thinking')
        if (wrote) events.onTextDelta(wrote)
        const item: FakeItem = { role: 'assistant', text: wrote, calls: [] }
        return { texts: wrote ? [wrote] : [], calls: [], stop: 'max-tokens', usage: usage(request.maxTokens), items: [item] }
      }
      const slow = [...splitHint(text).body.toLowerCase().matchAll(/\bslow ([\p{L}\p{N}_-]+)/gu)].map((m) => m[1])
      if (post.includes('take your time') || slow.includes(name.toLowerCase())) return say('Working on it, this will take a while.', true)
      if (post.includes('what do you get')) {
        const system = request.system.startsWith('# Opergent chatroom') ? 'from the app' : JSON.stringify(request.system)
        const tools = request.tools.length ? ` App tools: ${request.tools.map((t) => t.name).join(', ')}.` : ''
        const update = user?.update ? ` Update: ${JSON.stringify(user.update)}` : ''
        return say(`System prompt: ${system}. Tools: none.${tools} Message: ${JSON.stringify(text)}${update}`)
      }
      const use = fakeSessionEndUse(text) ?? fakeToolUse(original)
      if (use) return call(use)
      let answer = post.includes('pass') ? '[PASS]' : fakeHello(name, post)
      const called = /\bcall ([\p{L}\p{N}_-]+)/u.exec(post)
      const partner = /ping pong with ([\p{L}\p{N}_-]+)/u.exec(post)?.[1] ?? newestAuthor(text)
      if (post.includes('ping pong')) answer = `@${partner} ping pong`
      else if (called) answer = `@${called[1]}, over to you.`
      else if (post.includes('share a link')) answer = 'Here is [the plan](https://example.com/plan).'
      return say(answer)
    }
  })
}

/** The answers of the stand-in as the conversation holds them, oldest first; for the tests. */
export function fakeAnswers(items: unknown[]): string[] {
  return (items as FakeItem[]).filter((item) => item.role === 'assistant' && item.text).map((item) => (item as { text: string }).text)
}

