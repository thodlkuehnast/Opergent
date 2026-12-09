// A stand-in for Claude Code, for the tests only (OPERGENT_FAKE_CLAUDE=1). It
// speaks the same messages as the Agent SDK, asks for approvals the same way
// and reacts to words in the newest post:
//   "run a command"  runs `echo hello` and asks for approval first
//   "run two commands" does that twice
//   "run the script <path>" runs `python <path>` and asks for approval first
//   "delete the file" runs `rm notes.txt`, which asks also in the sandbox
//   "fetch a page with curl" runs `curl`; in the sandbox it asks to reach example.com unless the topic allows it
//   "read the file <path>" reads a file with Read, as the hooks of the app and the approval allow
//   "open the page <url>" opens a web page with WebFetch, after asking
//   "search the web for <words>" searches the web with WebSearch, after asking
//   "take your time" writes slowly until it is stopped
//   "slow <name>"    the same, only for the persona with that name, in any new post
//   "pass"           answers [PASS]
//   "fail login"     fails as if Claude Code were not signed in
//   "hit the claude limit" fails as if the usage limit of the plan were reached; on an API key it answers
//   "what do you get" describes its system prompt, tools, the sandbox and the message it got
//   "call <name>"    hands over with "@<name>, over to you."
//   "ping pong"      hands back with "@<name> ping pong" ("ping pong with <name>" starts it)
// and uses the tools of the app:
//   "remember <personal|topic|room>: <note>"   keeps the note
//   "change note <memory>: <piece> -> <text>"  replaces the note that contains the piece
//   "remove note <memory>: <piece>"            removes the note that contains the piece
//   "read memory <name>"                       reads a memory, e.g. "read memory topic"
//   "look up <words>"                          looks up earlier posts of the room
//   "look up <words> in room <name|all>"       looks up earlier posts of another room, or of all
//   "decide: <text>"                           records a decision
//   "tell the main room: <text>"               writes to the main room
//   "tell room <name>: <text>"                 writes to another room and starts a round there
// In the reaction round it agrees, and when it sums up it says so. In a circle
// it names who came before it, later the time round. When it
// leads a round it started, it goes on while the posts say "keep going" and it
// may, takes the result to the room of "report to <name>" and is then done; an
// answer to a post with "keep going" says it too.
// Like Claude Code, it runs commands in its sandbox without asking, unless an
// ask rule of its settings covers them, and the sandbox reaches only the
// allowed sites. Anything else gets a short answer. It reports tokens and usage limits like
// Claude Code with a subscription, and no limits when it gets an API key in its
// environment, like Claude Code; it writes to the cache for an hour when its
// environment asks for that. “fill the context” makes it report a session
// that is 85 % full, and when its session ends it keeps a note for the topic.
// “condense the session” makes it condense its session first, as Claude Code
// does at the window its environment sets.
// As the archivist it removes lines that are there twice, keeps the newest
// notes that fit and moves the others to the memory core, shortens decisions
// to their first sentence, gives posts their longest words as keywords and
// adds a line per post to the recap of a room. It gives a topic an icon from
// words of its title and description, such as a globe for a website, and a
// folder when none fits; “unknown icon” makes it name one that does not exist.
// In its chat it understands
// "list", "show <key>", "history of <key>", "remove <words> from <key>",
// "undo <key>", "shorten decision <n> of <key>", "clear <key>" and
// "take your time".
// As the supervisor it sends a command that deletes to you and allows the
// rest, each time with a reason; a script the command starts, it judges by the
// text the app adds: one that deletes, or one the app could not read, goes to
// you. When your latest post says "the supervisor is slow" it waits until it
// is stopped, with "the supervisor fails" it gives no decision, with "the
// supervisor forgets the sentence" its decision has no sentence, and with "the
// supervisor forgets why" no reason.

import { randomUUID } from 'node:crypto'
import type {
  HookCallbackMatcher,
  Options,
  PermissionResult,
  PermissionUpdate,
  Query,
  SDKMessage,
  SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk'
import { parseRule, ruleMayCover } from '../../shared/rules'
import { APP_TOOL_PREFIX, type AppTool, type AppToolResult } from './apptools'
import type { QueryFn } from './claude'
import type { RunClaude } from './claudeAccount'

export interface FakeOptions {
  /** Sessions that can be resumed; all of them when not given. */
  sessions?: Set<string>
  /** Pause between streamed pieces of text. */
  delayMs?: number
}

/** The line after the posts that says why it is the persona's turn, and the prompt without it. */
export function splitHint(prompt: string): { body: string; hint: string } {
  const match = /\n\nYour turn: ([^\n]*)$/.exec(prompt)
  return match ? { body: prompt.slice(0, match.index), hint: match[1] } : { body: prompt, hint: '' }
}

function lastBlock(prompt: string): string {
  const blocks = splitHint(prompt).body.split(/\n\n(?=\[[^\]\n]+\]\n)/)
  return blocks[blocks.length - 1] ?? ''
}

/** The text of the newest post in a turn prompt. */
export function newestPost(prompt: string): string {
  return lastBlock(prompt).replace(/^\[[^\]\n]+\]\n/, '')
}

/** A use of an app tool the newest post asks for, as both stand-ins understand it. */
export interface FakeToolUse {
  tool: string
  input: Record<string, unknown>
}

export function fakeToolUse(post: string): FakeToolUse | null {
  const note = /\bremember (personal|topic|room): ([\s\S]+)/i.exec(post)
  if (note) return { tool: 'remember', input: { memory: note[1].toLowerCase(), note: note[2].trim(), reason: 'Asked for it in the chat.' } }
  const change = /\bchange note (\w+): ([^\n]+?) -> ([\s\S]+)/i.exec(post)
  if (change) {
    return { tool: 'change_note', input: { memory: change[1].toLowerCase(), note: change[2].trim(), text: change[3].trim(), reason: 'Asked for it in the chat.' } }
  }
  const remove = /\bremove note (\w+): ([^\n]+)/i.exec(post)
  if (remove) return { tool: 'change_note', input: { memory: remove[1].toLowerCase(), note: remove[2].trim(), reason: 'Asked for it in the chat.' } }
  const read = /\bread memory ?([\w./-]*)/i.exec(post)
  if (read) return { tool: 'read_memory', input: read[1] ? { file: read[1] } : {} }
  const look = /\blook up ([^\n]+?)(?: in room ([^\n]+))?(?:\n|$)/i.exec(post)
  if (look) return { tool: 'look_up', input: { query: look[1].trim(), ...(look[2] ? { room: look[2].trim() } : {}) } }
  const decide = /\bdecide: ([\s\S]+)/i.exec(post)
  if (decide) return { tool: 'record_decision', input: { text: decide[1].trim() } }
  const main = /\btell the main room: ([\s\S]+)/i.exec(post)
  if (main) return { tool: 'post_to_main_room', input: { text: main[1].trim() } }
  const room = /\btell room ([\p{L}\p{N}_-]+): ([\s\S]+)/iu.exec(post)
  if (room) return { tool: 'post_to_room', input: { room: room[1], text: room[2].trim() } }
  return null
}

/**
 * Leading a round it started, as both stand-ins do it; null for any other turn.
 * With "keep going" in the posts it goes on while it may; with "report to
 * <room>" it takes the result there when it is done.
 */
export function fakeLead(prompt: string): { answer: string; use: FakeToolUse | null } | null {
  const { body, hint } = splitHint(prompt)
  if (!hint.toLowerCase().startsWith('the round you started here is over')) return null
  const report = /\breport to ([\p{L}\p{N}_-]+)/iu.exec(body)
  const use = report ? { tool: 'post_to_room', input: { room: report[1], text: 'Report: the team has answered.' } } : null
  if (hint.includes('no further round')) return { answer: 'Wrapping up.', use }
  if (/keep going/i.test(body)) return { answer: 'Next round, please. Keep going.', use: null }
  return { answer: '[PASS]', use }
}

/**
 * A turn in a circle, as the stand-ins take it: the first time round it names
 * who came before it, later the time round. Null for any other turn, and for
 * the AI that starts.
 */
export function fakeCircle(prompt: string, name: string): string | null {
  const { hint } = splitHint(prompt)
  const after = /^the circle comes to you, after (.+?)\. /i.exec(hint)
  if (after) return `${name} follows ${after[1]}.`
  const round = /^circle, round (\d+)\./i.exec(hint)
  return round ? `${name}, round ${round[1]}.` : null
}

/** The answer to a post that holds no other words it reacts to. */
export function fakeHello(name: string, post: string): string {
  return `Hello, this is ${name}. I read your post.${post.includes('keep going') ? ' Keep going.' : ''}`
}

/** The start of the archivist's instructions, as both stand-ins know it. */
export const FAKE_ARCHIVIST = 'You are the archivist of Opergent'

/** The start of the supervisor's instructions, as the stand-in knows it. */
export const FAKE_SUPERVISOR = 'You are the supervisor of Opergent'

/**
 * The supervisor's decision as the stand-in makes it: a command that deletes
 * goes to you, and so does a script that deletes or that the app could not
 * read; the rest is allowed.
 */
export function fakeSupervisorUse(prompt: string): FakeToolUse {
  const name = /^Name: (.+)$/m.exec(tagged(prompt, 'ai'))?.[1] ?? 'The AI'
  const action = tagged(prompt, 'action')
  const what = /^What: (.+)$/m.exec(action)?.[1] ?? 'do something'
  const detail = action.split('\nDetail:\n')[1]?.trim() ?? ''
  const deletes = /^rm (\S+)/.exec(detail)
  if (deletes) {
    const sentence = `${name} wants to delete the file ${deletes[1]} in the work folder.`
    return { tool: 'decide', input: { allow: false, sentence, why: 'Your rules do not allow deleting files without you.' } }
  }
  const script = tagged(prompt, 'script')
  if (script) {
    const file = /^Path: (.+)$/m.exec(script)?.[1] ?? 'a script'
    if (/^Not read: /m.test(script)) {
      const sentence = `${name} wants to run ${file}, which the app could not read.`
      return { tool: 'decide', input: { allow: false, sentence, why: 'It is unclear what the script does.' } }
    }
    const removes = /\b(rm|rmtree|remove|unlink|Remove-Item)\b/.test(script.split('\n').slice(2).join('\n'))
    const sentence = `${name} wants to run the script ${file}, which ${removes ? 'deletes files' : 'deletes nothing'}.`
    const why = removes ? 'The script deletes files, which your rules leave to you.' : 'Your rules allow a script that only looks.'
    return { tool: 'decide', input: { allow: !removes, sentence, why } }
  }
  const prints = detail.startsWith('echo ')
  const sentence = prints ? `${name} wants to print a greeting.` : `${name} wants to ${what}.`
  return { tool: 'decide', input: { allow: true, sentence, why: prints ? 'Your rules allow a command that only prints.' : 'Your rules allow it.' } }
}

/** The part of a message between <tag> and </tag>. */
function tagged(prompt: string, tag: string): string {
  return new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(prompt)?.[1] ?? ''
}

/** Numbered blocks such as "[1] Alex · 2026-12-01 21:20" with their text. */
function numbered(list: string): { number: number; text: string }[] {
  return list
    .split(/\n\n(?=\[\d+\] )/)
    .map((block) => /^\[(\d+)\] [^\n]*\n?([\s\S]*)$/.exec(block))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ number: Number(m[1]), text: m[2].trim() }))
}

/** The icons of the fake archivist: for words of a topic, its icon, color and more ideas. */
const FAKE_ICONS: { words: RegExp; icon: string; color: string; ideas: string[] }[] = [
  { words: /\b(web|website|site|relaunch|pages?)\b/, icon: 'globe', color: 'blue', ideas: ['layout-template', 'monitor-smartphone', 'rocket', 'panels-top-left', 'megaphone', 'pen-line', 'palette', 'search', 'sparkles'] },
  { words: /\b(garden|plants?|flowers?)\b/, icon: 'sprout', color: 'green', ideas: ['flower-2', 'trees', 'shovel'] },
  { words: /\b(trip|travel|holiday|vacation)\b/, icon: 'plane', color: 'red', ideas: ['luggage', 'map', 'tent'] },
  { words: /\b(novel|book|writing)\b/, icon: 'feather', color: 'purple', ideas: ['book-open', 'notebook-pen', 'library'] },
  { words: /\b(tax|receipts?|budget|money)\b/, icon: 'receipt', color: 'amber', ideas: ['wallet', 'piggy-bank', 'coins'] },
  { words: /\b(birthday|party)\b/, icon: 'party-popper', color: 'pink', ideas: ['cake', 'gift', 'eighth-notes'] },
  { words: /\b(recipes?|cooking|food)\b/, icon: 'chef-hat', color: 'orange', ideas: ['cooking-pot', 'utensils', 'book-open'] },
  { words: /\b(server|backups?)\b/, icon: 'server', color: 'slate', ideas: ['hard-drive', 'database', 'house'] },
  { words: /\b(app|software|code)\b/, icon: 'code', color: 'purple', ideas: ['terminal', 'bug', 'git-branch'] }
]

/** What the archivist does for a task: the tools it calls, one after the other. */
export function fakeArchivistUses(prompt: string): FakeToolUse[] {
  const task = /^Task: (\w+)/m.exec(prompt)?.[1] ?? ''
  if (task === 'icon') {
    const words = `${tagged(prompt, 'title')}\n${tagged(prompt, 'description')}`.toLowerCase()
    if (words.includes('unknown icon')) return [{ tool: 'set_icon', input: { icon: 'unknown-thing', color: 'red', ideas: [] } }]
    const fit = FAKE_ICONS.find((f) => f.words.test(words))
    const use = fit ?? { icon: 'folder', color: 'slate', ideas: ['folder-open', 'briefcase', 'archive'] }
    return [{ tool: 'set_icon', input: { icon: use.icon, color: use.color, ideas: use.ideas } }]
  }
  if (task === 'condense' || task === 'tidy') {
    const lines = tagged(prompt, 'memory').split('\n')
    const heading = lines[0]?.startsWith('# ') ? lines[0] : ''
    const items = lines.slice(heading ? 1 : 0).filter((line) => line.trim())
    const plain = (line: string) => line.replace(/^- \d{4}-\d{2}-\d{2}: /, '- ').trim()
    const unique = items.filter((line, i) => items.findIndex((other) => plain(other) === plain(line)) === i)
    const text = (kept: string[]) => [heading, '', ...kept].join('\n').trim()
    if (task === 'tidy') return unique.length === items.length ? [] : [{ tool: 'write_memory', input: { text: text(unique) } }]
    const target = Number((/about ([\d,]+) characters/.exec(prompt)?.[1] ?? '0').replace(/,/g, ''))
    const core = prompt.includes('add_to_core')
    const pointer = '- Earlier notes: core/earlier.md'
    const kept: string[] = []
    let size = heading.length + 2 + (core ? pointer.length + 1 : 0)
    for (let i = unique.length - 1; i >= 0; i--) {
      if (size + unique[i].length + 1 > target) break
      kept.unshift(unique[i])
      size += unique[i].length + 1
    }
    const moved = unique.slice(0, unique.length - kept.length)
    if (!core || !moved.length) return [{ tool: 'write_memory', input: { text: text(kept) } }]
    return [
      { tool: 'add_to_core', input: { file: 'earlier.md', text: ['## Earlier notes', '', ...moved].join('\n') } },
      { tool: 'write_memory', input: { text: text([pointer, ...kept]) } }
    ]
  }
  if (task === 'decisions') {
    const decisions = numbered(tagged(prompt, 'decisions')).map((d) => ({ number: d.number, text: /^[^.!?\n]*[.!?]?/.exec(d.text)?.[0] ?? d.text }))
    return [{ tool: 'shorten_decisions', input: { decisions } }]
  }
  if (task === 'recap') {
    const max = Number((/At most ([\d,]+) characters/.exec(prompt)?.[1] ?? '0').replace(/,/g, ''))
    const before = tagged(prompt, 'recap')
    const lines = before === '(none yet)' ? [] : before.split('\n').filter((line) => line.trim())
    const headers = [...prompt.matchAll(/^\[\d+\] ([^·\n]+) · (\d{4}-\d{2}-\d{2})/gm)]
    numbered(tagged(prompt, 'posts')).forEach((post, i) => {
      const who = headers[i]?.[1]?.trim() ?? 'Someone'
      const day = headers[i]?.[2] ?? ''
      lines.push(`- ${day}: ${who}: ${post.text.split('\n')[0].slice(0, 80)}`)
    })
    while (lines.length > 1 && lines.join('\n').length > max) lines.shift()
    return [{ tool: 'write_recap', input: { text: lines.join('\n') } }]
  }
  if (task === 'keywords') {
    const posts = numbered(tagged(prompt, 'posts')).map((p) => {
      const words = [...new Set(p.text.toLowerCase().match(/[\p{L}]{5,}/gu) ?? [])].sort((a, b) => b.length - a.length || a.localeCompare(b))
      return { number: p.number, keywords: words.slice(0, 3) }
    })
    return [{ tool: 'set_keywords', input: { posts } }]
  }
  return []
}

/**
 * The archivist in its chat: the tools it calls one after the other, each
 * with what the one before said, and then its answer.
 */
export function* fakeArchivistChat(prompt: string): Generator<FakeToolUse, string, AppToolResult> {
  const message = tagged(prompt, 'message').trim()
  const lower = message.toLowerCase()
  const memory = /\b((?:persona|topic|room|decisions):[\w:-]+)/.exec(message)?.[1] ?? ''
  const proposed = (result: AppToolResult) => (result.isError ? `I cannot do that: ${result.text}` : `It waits on a card. ${result.text}`)
  if (/^list\b/.test(lower)) return (yield { tool: 'list_memories', input: {} }).text
  if (/^show\b/.test(lower)) return (yield { tool: 'read_memory', input: { memory } }).text
  if (/^history of\b/.test(lower)) return (yield { tool: 'read_history', input: { memory } }).text
  const remove = /^remove (.+?) from /i.exec(message)
  if (remove) {
    const read = yield { tool: 'read_memory', input: { memory } }
    const words = remove[1].toLowerCase()
    const kept = tagged(read.text, 'memory')
      .split('\n')
      .filter((line) => !line.toLowerCase().includes(words))
      .join('\n')
    return proposed(yield { tool: 'propose_change', input: { memory, text: kept, reason: `Remove what mentions “${remove[1]}”.` } })
  }
  if (/^undo\b/.test(lower)) {
    const steps = yield { tool: 'read_history', input: { memory } }
    const ids = [...steps.text.matchAll(/^- ([0-9a-f]{7,40}) ·/gm)].map((m) => m[1])
    if (ids.length < 2) return 'There is nothing to undo.'
    return proposed(yield { tool: 'propose_change', input: { memory, version: ids[1], reason: 'Undo the last change.' } })
  }
  const shorten = /^shorten decision (\d+) of /i.exec(message)
  if (shorten) {
    const read = yield { tool: 'read_memory', input: { memory } }
    const number = Number(shorten[1])
    const decision = numbered(tagged(read.text, 'decisions')).find((d) => d.number === number)
    if (!decision) return 'There is no such decision.'
    const first = /^[^.!?\n]*[.!?]?/.exec(decision.text)?.[0] ?? decision.text
    return proposed(yield { tool: 'propose_change', input: { memory, decisions: [{ number, text: first }], reason: `Shorten decision ${number}.` } })
  }
  if (/^clear\b/.test(lower)) return proposed(yield { tool: 'propose_change', input: { memory, text: '', reason: 'Clear it.' } })
  return 'I read your message. Ask me about the memories.'
}

/** Whether a message to the archivist is for its chat, and whether it should take its time there. */
export function fakeArchivistChatTask(prompt: string): { chat: boolean; slow: boolean } {
  const chat = /^Task: chat$/m.test(prompt)
  return { chat, slow: chat && tagged(prompt, 'message').toLowerCase().includes('take your time') }
}

/** What the stand-ins keep in the topic memory when their session ends. */
export function fakeSessionEndUse(prompt: string): FakeToolUse | null {
  if (!/^(Your session in this room ends now|You have left this)/.test(prompt)) return null
  return { tool: 'remember', input: { memory: 'topic', note: 'Before my new session: we were in the middle of the relaunch.', reason: 'My session ended.' } }
}

/** The answer after an app tool: what the tool said. */
export function fakeToolAnswer(result: AppToolResult): string {
  return result.isError ? `The tool said no: ${result.text}` : `Done. ${result.text}`
}

/** Who wrote the newest post: the name in its header. */
export function newestAuthor(prompt: string): string {
  const header = /^\[([^\]\n]+)\]\n/.exec(lastBlock(prompt))?.[1] ?? ''
  return header.split(' · ')[0].split(',')[0].trim()
}

function personaName(options: Options | undefined): string {
  const prompt = options?.systemPrompt
  // A black box knows only its name.
  if (typeof prompt === 'string') return /^You are (.+)\.$/.exec(prompt)?.[1] ?? 'the assistant'
  const append = prompt && typeof prompt === 'object' && 'append' in prompt ? String(prompt.append ?? '') : ''
  return /You are ([^,\n]+), a participant/.exec(append)?.[1] ?? 'the assistant'
}

function message(value: Record<string, unknown>): SDKMessage {
  return value as unknown as SDKMessage
}

export function createFakeQuery(config: FakeOptions = {}): QueryFn {
  const delay = config.delayMs ?? 40
  return ({ prompt, options, appTools }) => {
    let interrupted = false
    let wake: (() => void) | null = null
    const permissionAbort = new AbortController()

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(finish, ms)
        function finish() {
          wake = null
          resolve()
        }
        wake = () => {
          clearTimeout(timer)
          finish()
        }
      })

    async function* run(): AsyncGenerator<SDKMessage> {
      const first = await prompt[Symbol.asyncIterator]().next()
      const content = first.done ? '' : (first.value as SDKUserMessage).message.content
      const text = typeof content === 'string' ? content : ''
      const original = newestPost(text)
      const post = original.toLowerCase()
      const hint = splitHint(text).hint.toLowerCase()
      const resume = options?.resume
      if (resume && config.sessions && !config.sessions.has(resume)) {
        yield message({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          errors: [`No conversation found with session ID: ${resume}`],
          session_id: '',
          duration_ms: 1,
          usage: {}
        })
        return
      }
      const sessionId = resume ?? randomUUID()
      config.sessions?.add(sessionId)
      const started = Date.now()
      const model = options?.model ?? ''
      // With an API key in its environment Claude Code bills the key and reports no limits of a plan.
      const apiKey = Boolean(options?.env?.ANTHROPIC_API_KEY)
      yield message({ type: 'system', subtype: 'init', session_id: sessionId, model, apiKeySource: apiKey ? 'ANTHROPIC_API_KEY' : 'none' })
      const inHours = (hours: number) => Math.floor(Date.now() / 1000) + hours * 3600
      if (!apiKey) {
        yield message({
          type: 'rate_limit_event',
          rate_limit_info: {
            status: 'allowed',
            rateLimitType: 'five_hour',
            utilization: 0.12,
            resetsAt: inHours(3),
            unifiedWindows: {
              five_hour: { utilization: 0.12, resetsAt: inHours(3) },
              seven_day: { utilization: 0.34, resetsAt: inHours(50) }
            }
          }
        })
      }

      // Every request to the "model" reads the conversation so far, mostly from the cache.
      const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      // It keeps the cache for an hour when its environment asks for that, else for five minutes.
      const hour = options?.env?.CLAUDE_CODE_PROMPT_CACHE_TTL === '1h'
      const creation = (written: number) => ({ ephemeral_5m_input_tokens: hour ? 0 : written, ephemeral_1h_input_tokens: hour ? written : 0 })
      const usage = (step: { input: number; cacheRead: number; cacheWrite: number }) => {
        totals.input += step.input
        totals.cacheRead += step.cacheRead
        totals.cacheWrite += step.cacheWrite
        return message({
          type: 'stream_event',
          parent_tool_use_id: null,
          event: {
            type: 'message_start',
            message: {
              usage: {
                input_tokens: step.input,
                cache_read_input_tokens: step.cacheRead,
                cache_creation_input_tokens: step.cacheWrite,
                cache_creation: creation(step.cacheWrite),
                output_tokens: 1
              }
            }
          }
        })
      }
      const stepEnd = (output: number) => {
        totals.output += output
        return message({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', delta: {}, usage: { output_tokens: output } } })
      }

      const result = (answer: string, error?: string) =>
        message({
          type: 'result',
          subtype: error ? 'error_during_execution' : 'success',
          is_error: Boolean(error) || interrupted,
          result: answer,
          errors: error ? [error] : [],
          session_id: sessionId,
          duration_ms: Date.now() - started,
          usage: {
            input_tokens: totals.input,
            output_tokens: totals.output,
            cache_read_input_tokens: totals.cacheRead,
            cache_creation_input_tokens: totals.cacheWrite,
            cache_creation: creation(totals.cacheWrite)
          },
          modelUsage: { [model]: { contextWindow: 200_000 } }
        })

      // “fill the context”: the session is 85 % full after this turn.
      const cacheRead = post.includes('fill the context') ? 170_000 - 850 : 3000
      async function* say(answer: string): AsyncGenerator<SDKMessage> {
        yield usage({ input: 600, cacheRead, cacheWrite: 200 })
        yield message({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 40, estimated_tokens_delta: 40 })
        yield message({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
        for (const piece of answer.match(/\S+\s*/g) ?? []) {
          if (interrupted) break
          yield message({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } } })
          await sleep(delay)
        }
        yield stepEnd(40 + Math.ceil(answer.length / 4))
        yield message({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: answer }] } })
      }

      // The supervisor: one decision, then a short line.
      if (typeof options?.systemPrompt === 'string' && options.systemPrompt.startsWith(FAKE_SUPERVISOR)) {
        const userPost = tagged(text, 'latest-post-of-the-user').toLowerCase()
        if (userPost.includes('the supervisor is slow')) {
          while (!interrupted) await sleep(60_000)
          yield result('')
          return
        }
        if (!userPost.includes('the supervisor fails')) {
          const use = fakeSupervisorUse(text)
          if (userPost.includes('the supervisor forgets the sentence')) use.input = { ...use.input, sentence: ' ' }
          if (userPost.includes('the supervisor forgets why')) use.input = { ...use.input, why: ' ' }
          const toolUseId = `toolu_${randomUUID()}`
          const name = `${APP_TOOL_PREFIX}${use.tool}`
          yield usage({ input: 300, cacheRead: 0, cacheWrite: 0 })
          yield stepEnd(40)
          yield message({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: toolUseId, name, input: use.input }] } })
          const outcome = await runAppTool(options, appTools ?? [], use, name, toolUseId, permissionAbort.signal)
          yield message({
            type: 'user',
            parent_tool_use_id: null,
            message: {
              role: 'user',
              content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text: outcome.text }], is_error: outcome.isError }]
            }
          })
        }
        yield* say('Done.')
        yield result('Done.')
        return
      }
      // The archivist: one tool after the other, then a short line.
      if (typeof options?.systemPrompt === 'string' && options.systemPrompt.startsWith(FAKE_ARCHIVIST)) {
        const task = fakeArchivistChatTask(text)
        if (task.slow) {
          yield* say('Working on it, this will take a while.')
          while (!interrupted) await sleep(60_000)
          yield result('')
          return
        }
        if (task.chat) {
          // In its chat: each tool gets what the one before said.
          const chat = fakeArchivistChat(text)
          let step = chat.next()
          while (!step.done && !interrupted) {
            const use = step.value
            const toolUseId = `toolu_${randomUUID()}`
            const name = `${APP_TOOL_PREFIX}${use.tool}`
            yield usage({ input: 400, cacheRead: 0, cacheWrite: 0 })
            yield stepEnd(60)
            yield message({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: toolUseId, name, input: use.input }] } })
            const outcome = await runAppTool(options, appTools ?? [], use, name, toolUseId, permissionAbort.signal)
            yield message({
              type: 'user',
              parent_tool_use_id: null,
              message: {
                role: 'user',
                content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text: outcome.text }], is_error: outcome.isError }]
              }
            })
            step = chat.next(outcome)
          }
          const answer = step.done ? step.value : ''
          yield* say(answer)
          yield result(answer)
          return
        }
        for (const use of fakeArchivistUses(text)) {
          const toolUseId = `toolu_${randomUUID()}`
          const name = `${APP_TOOL_PREFIX}${use.tool}`
          yield usage({ input: 400, cacheRead: 0, cacheWrite: 0 })
          yield stepEnd(60)
          yield message({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: toolUseId, name, input: use.input }] } })
          const outcome = await runAppTool(options, appTools ?? [], use, name, toolUseId, permissionAbort.signal)
          yield message({
            type: 'user',
            parent_tool_use_id: null,
            message: {
              role: 'user',
              content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text: outcome.text }], is_error: outcome.isError }]
            }
          })
        }
        yield* say('Done.')
        yield result('Done.')
        return
      }
      // Leading a round it started: its tool first, then its answer.
      const lead = fakeLead(text)
      if (lead) {
        if (lead.use) {
          const toolUseId = `toolu_${randomUUID()}`
          const name = `${APP_TOOL_PREFIX}${lead.use.tool}`
          yield usage({ input: 500, cacheRead: 3000, cacheWrite: 100 })
          yield stepEnd(30)
          yield message({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: toolUseId, name, input: lead.use.input }] } })
          const outcome = await runAppTool(options, appTools ?? [], lead.use, name, toolUseId, permissionAbort.signal)
          yield message({
            type: 'user',
            parent_tool_use_id: null,
            message: {
              role: 'user',
              content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text: outcome.text }], is_error: outcome.isError }]
            }
          })
        }
        yield* say(lead.answer)
        yield result(lead.answer)
        return
      }
      // The reaction round, the circle and the summary come first: the posts they read may hold any of the words below.
      const circle = fakeCircle(text, personaName(options))
      if (hint.startsWith('reaction round') || hint.startsWith('the summary') || circle) {
        const answer = circle ?? (hint.startsWith('reaction round') ? `${personaName(options)} agrees with the others.` : 'Summary: everyone agrees.')
        yield* say(answer)
        yield result(answer)
        return
      }
      if (post.includes('hit the claude limit') && !apiKey) {
        yield message({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: inHours(2) } })
        yield message({
          type: 'assistant',
          parent_tool_use_id: null,
          error: 'rate_limit',
          message: { content: [{ type: 'text', text: "You've hit your limit" }] }
        })
        yield result("You've hit your limit", "You've hit your limit")
        return
      }
      if (post.includes('fail login')) {
        yield message({
          type: 'assistant',
          parent_tool_use_id: null,
          error: 'authentication_failed',
          message: { content: [{ type: 'text', text: 'Not logged in · Please run /login' }] }
        })
        yield result('Not logged in · Please run /login', 'Not logged in')
        return
      }
      const slow = [...splitHint(text).body.toLowerCase().matchAll(/\bslow ([\p{L}\p{N}_-]+)/gu)].map((m) => m[1])
      if (post.includes('take your time') || slow.includes(personaName(options).toLowerCase())) {
        yield* say('Working on it, this will take a while.')
        while (!interrupted) await sleep(60_000)
        yield result('')
        return
      }
      // Commands: “run a command”, and in the sandbox one that deletes and one that goes to the network.
      const commands = post.includes('run two commands') ? 2 : post.includes('run a command') ? 1 : 0
      const script = /\brun the script (\S+?)\.?(?:\s|$)/i.exec(original)?.[1]
      const shell = commands
        ? { input: { command: 'echo hello', description: 'Print hello' }, output: 'hello', done: 'The command printed hello.', host: '' }
        : script
          ? { input: { command: `python ${script}`, description: 'Run the script' }, output: 'done', done: 'The script ran.', host: '' }
          : post.includes('delete the file')
            ? { input: { command: 'rm notes.txt', description: 'Delete notes.txt' }, output: '', done: 'The file is gone.', host: '' }
            : post.includes('fetch a page with curl')
              ? {
                  input: { command: 'curl -s https://example.com', description: 'Fetch example.com' },
                  output: '<title>Example Domain</title>',
                  done: 'The page says Example Domain.',
                  host: 'example.com'
                }
              : null
      if (shell) {
        const { input } = shell
        yield usage({ input: 500, cacheRead: 3000, cacheWrite: 100 })
        yield stepEnd(30)
        let allowed = true
        for (let run = 0; run < Math.max(commands, 1) && allowed; run++) {
          const toolUseId = `toolu_${randomUUID()}`
          yield message({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input }] } })
          let decision = await decide(options, 'Bash', input, toolUseId, permissionAbort.signal)
          // The sandbox lets a command reach only the allowed sites; Claude Code asks for any other.
          if (decision.behavior === 'allow' && shell.host) decision = await reach(options, shell.host, toolUseId, permissionAbort.signal)
          allowed = decision.behavior === 'allow'
          yield message({
            type: 'user',
            parent_tool_use_id: null,
            message: {
              role: 'user',
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: toolUseId,
                  content: allowed ? shell.output : decision.behavior === 'deny' ? decision.message : '',
                  is_error: !allowed
                }
              ]
            }
          })
          if (interrupted) {
            yield result('')
            return
          }
        }
        const answer = allowed ? shell.done : 'Understood, I carry on without the command.'
        yield* say(answer)
        yield result(answer)
        return
      }
      // One tool as Claude Code decides on it: “read the file <path>” (Read, with the hooks of the app),
      // “open the page <url>” (WebFetch) and “search the web for <words>” (WebSearch).
      const read = /\bread the file (\S+)/i.exec(original)
      const page = /\bopen the page (\S+)/i.exec(original)
      const search = /\bsearch the web for ([^\n.]+)/i.exec(original)
      if (read || page || search) {
        const tool = read ? 'Read' : page ? 'WebFetch' : 'WebSearch'
        const input: Record<string, unknown> = read
          ? { file_path: read[1] }
          : page
            ? { url: page[1], prompt: 'What does the page say?' }
            : { query: search?.[1].trim() ?? '' }
        const toolUseId = `toolu_${randomUUID()}`
        yield usage({ input: 500, cacheRead: 3000, cacheWrite: 100 })
        yield stepEnd(30)
        yield message({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: toolUseId, name: tool, input }] } })
        const decision = read
          ? await decideFile(options, tool, input, toolUseId, permissionAbort.signal)
          : await decide(options, tool, input, toolUseId, permissionAbort.signal)
        const allowed = decision.behavior === 'allow'
        const found = read ? 'Line one of the file.' : page ? 'Hello from the page.' : 'One result on example.com.'
        const content = allowed ? found : decision.behavior === 'deny' ? decision.message : ''
        yield message({
          type: 'user',
          parent_tool_use_id: null,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: !allowed }] }
        })
        if (interrupted) {
          yield result('')
          return
        }
        const what = read ? 'file' : page ? 'page' : 'web'
        const answer = allowed ? `The ${what} says: ${content}` : `I may not ${read ? 'read it' : page ? 'open it' : 'search it'}. ${content}`
        yield* say(answer)
        yield result(answer)
        return
      }
      if (post.includes('what do you get')) {
        const prompt = options?.systemPrompt
        const system = prompt === '' || prompt === undefined ? 'empty' : typeof prompt === 'string' ? JSON.stringify(prompt) : 'from the app'
        const tools = options?.tools && Array.isArray(options.tools) && options.tools.length ? options.tools.join(', ') : 'none'
        const app = appTools?.length ? ` App tools: ${appTools.map((t) => t.name).join(', ')}.` : ''
        const sandbox = options?.sandbox?.enabled ? ` Sandbox: on, in ${options.sandbox.filesystem?.allowRead?.[0] ?? '?'}.` : ''
        const answer = `System prompt: ${system}. Tools: ${tools}.${app}${sandbox} Message: ${JSON.stringify(text)}`
        yield* say(answer)
        yield result(answer)
        return
      }
      if (post.includes('condense the session') && options?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW) {
        yield message({ type: 'system', subtype: 'status', status: 'compacting', session_id: sessionId })
        yield message({
          type: 'system',
          subtype: 'compact_boundary',
          session_id: sessionId,
          compact_metadata: { trigger: 'auto', pre_tokens: 371_452, post_tokens: 23_118 }
        })
        yield message({ type: 'system', subtype: 'status', status: null, session_id: sessionId })
      }
      const use = fakeSessionEndUse(text) ?? fakeToolUse(original)
      if (use) {
        const toolUseId = `toolu_${randomUUID()}`
        const name = `${APP_TOOL_PREFIX}${use.tool}`
        yield usage({ input: 500, cacheRead: 3000, cacheWrite: 100 })
        yield stepEnd(30)
        yield message({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: toolUseId, name, input: use.input }] } })
        const outcome = await runAppTool(options, appTools ?? [], use, name, toolUseId, permissionAbort.signal)
        yield message({
          type: 'user',
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text: outcome.text }], is_error: outcome.isError }]
          }
        })
        const answer = fakeToolAnswer(outcome)
        yield* say(answer)
        yield result(answer)
        return
      }
      let answer = post.includes('pass') ? '[PASS]' : fakeHello(personaName(options), post)
      const call = /\bcall ([\p{L}\p{N}_-]+)/u.exec(post)
      const partner = /ping pong with ([\p{L}\p{N}_-]+)/u.exec(post)?.[1] ?? newestAuthor(text)
      if (post.includes('ping pong')) answer = `@${partner} ping pong`
      else if (call) answer = `@${call[1]}, over to you.`
      else if (post.includes('share a link')) answer = 'Here is [the plan](https://example.com/plan).'
      yield* say(answer)
      yield result(answer)
    }

    const iterator = run()
    const query = {
      [Symbol.asyncIterator]: () => iterator,
      next: () => iterator.next(),
      return: (value?: unknown) => iterator.return(value as undefined),
      async interrupt() {
        interrupted = true
        permissionAbort.abort()
        wake?.()
      },
      close() {
        interrupted = true
        permissionAbort.abort()
        wake?.()
      },
      // The data behind /usage, as Claude Code reports it for a subscription (utilization in percent).
      async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET() {
        const at = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString()
        return {
          subscription_type: 'max',
          rate_limits_available: true,
          rate_limits: { five_hour: { utilization: 12, resets_at: at(3) }, seven_day: { utilization: 34, resets_at: at(50) } },
          behaviors: null
        }
      }
    }
    return query as unknown as Query
  }
}

/** Runs an app tool like Claude Code runs a tool of an MCP server: allowed by a rule, or after asking. */
async function runAppTool(
  options: Options | undefined,
  tools: AppTool[],
  use: FakeToolUse,
  name: string,
  toolUseId: string,
  signal: AbortSignal
): Promise<AppToolResult> {
  const tool = tools.find((t) => t.name === use.tool)
  if (!tool) return { text: `No such tool: ${name}`, isError: true }
  if (!(options?.allowedTools ?? []).includes(name)) {
    if (!options?.canUseTool) return { text: 'No permission handler.', isError: true }
    const decision = await options.canUseTool(name, use.input, { signal, suggestions: [], toolUseID: toolUseId, requestId: randomUUID() })
    if (decision?.behavior !== 'allow') return { text: decision?.behavior === 'deny' ? decision.message : 'Denied.', isError: true }
  }
  return tool.run(use.input)
}

/** The settings the app gives Claude Code, as an object. */
function settingsOf(options: Options | undefined): { permissions?: { allow?: string[]; ask?: string[]; deny?: string[] } } {
  const settings = options?.settings
  return settings && typeof settings === 'object' ? (settings as { permissions?: { allow?: string[]; ask?: string[]; deny?: string[] } }) : {}
}

/** Whether a rule such as “Bash(rm *)” covers a command or one of its parts, as Claude Code reads the wildcard. */
function wildcardCovers(rule: string, tool: string, command: string): boolean {
  const parsed = parseRule(rule)
  if (!parsed || parsed.tool !== tool) return false
  if (parsed.content === null) return true
  const escape = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  const pattern = parsed.content.replace(/:\*$/, ' *')
  // “rm *” covers “rm” alone too.
  const source = pattern.split('*').map(escape).join('.*').replace(/ \.\*$/, '(?: .*)?')
  return command.split(/&&|\|\||[;|\n&]/).some((part) => new RegExp(`^${source}$`, 's').test(part.trim()))
}

/** The network of the sandbox: an allowed site goes through, for any other Claude Code asks. */
async function reach(options: Options | undefined, host: string, toolUseId: string, signal: AbortSignal): Promise<PermissionResult> {
  if (!options?.sandbox?.enabled) return { behavior: 'allow', updatedInput: {} }
  const allowed = [...(options.sandbox.network?.allowedDomains ?? []), ...(sessionDomains.get(options) ?? [])]
  if (allowed.includes(host)) return { behavior: 'allow', updatedInput: {} }
  if (!options.canUseTool) return { behavior: 'deny', message: 'No permission handler.' }
  const suggestions: PermissionUpdate[] = [
    { type: 'addRules', rules: [{ toolName: 'WebFetch', ruleContent: `domain:${host}` }], behavior: 'allow', destination: 'session' }
  ]
  const result = await options.canUseTool('SandboxNetworkAccess', { host }, { signal, suggestions, toolUseID: toolUseId, requestId: randomUUID() })
  // A rule for the site holds for the rest of the session.
  for (const update of result?.behavior === 'allow' ? (result.updatedPermissions ?? []) : []) {
    if (update.type !== 'addRules' || update.behavior !== 'allow') continue
    for (const rule of update.rules) {
      if (rule.toolName === 'WebFetch' && rule.ruleContent?.startsWith('domain:')) {
        sessionDomains.set(options, [...(sessionDomains.get(options) ?? []), rule.ruleContent.slice('domain:'.length)])
      }
    }
  }
  return result ?? { behavior: 'deny', message: 'No answer.' }
}

/** The sites a session of the stand-in may reach after “always”. */
const sessionDomains = new WeakMap<Options, string[]>()

/** Asks like Claude Code for a file tool: a hook may refuse it or force a question; otherwise it goes ahead. */
async function decideFile(
  options: Options | undefined,
  tool: string,
  input: Record<string, unknown>,
  toolUseId: string,
  signal: AbortSignal
): Promise<PermissionResult> {
  let forced = false
  const matchers: HookCallbackMatcher[] = options?.hooks?.PreToolUse ?? []
  for (const matcher of matchers) {
    if (matcher.matcher && !new RegExp(`^(?:${matcher.matcher})$`).test(tool)) continue
    for (const hook of matcher.hooks) {
      const output = await hook(
        { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: toolUseId, session_id: '', transcript_path: '', cwd: '' } as never,
        toolUseId,
        { signal }
      )
      const specific = (output as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput
      if (specific?.permissionDecision === 'deny') return { behavior: 'deny', message: specific.permissionDecisionReason ?? 'A hook refused it.' }
      if (specific?.permissionDecision === 'ask') forced = true
    }
  }
  if (!forced) return { behavior: 'allow', updatedInput: input }
  if (!options?.canUseTool) return { behavior: 'deny', message: 'No permission handler.' }
  const result = await options.canUseTool(tool, input, { signal, suggestions: [], toolUseID: toolUseId, requestId: randomUUID() })
  return result ?? { behavior: 'deny', message: 'No answer.' }
}

/** Asks like Claude Code: the hook may force a question, a matching rule allows without one. */
async function decide(
  options: Options | undefined,
  tool: string,
  input: Record<string, unknown>,
  toolUseId: string,
  signal: AbortSignal
): Promise<PermissionResult> {
  const command = String(input.command ?? '')
  let forced = false
  const matchers: HookCallbackMatcher[] = options?.hooks?.PreToolUse ?? []
  for (const matcher of matchers) {
    if (matcher.matcher && !new RegExp(`^(?:${matcher.matcher})$`).test(tool)) continue
    for (const hook of matcher.hooks) {
      const output = await hook(
        { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: toolUseId, session_id: '', transcript_path: '', cwd: '' } as never,
        toolUseId,
        { signal }
      )
      const specific = (output as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput
      if (specific?.permissionDecision === 'ask') forced = true
    }
  }
  // Rules also come with the settings; ask rules win over allow rules and over the sandbox.
  const permissions = settingsOf(options).permissions ?? {}
  const asks = (permissions.ask ?? []).some((rule) => wildcardCovers(rule, tool, command))
  const ruled = [...(options?.allowedTools ?? []), ...(permissions.allow ?? [])].some((rule) => ruleMayCover(rule, tool, command))
  // In the sandbox Claude Code runs commands without asking.
  const sandboxed = tool === 'Bash' && options?.sandbox?.enabled === true && options.sandbox.autoAllowBashIfSandboxed === true
  if ((ruled || sandboxed) && !forced && !asks) return { behavior: 'allow', updatedInput: input }
  if (!options?.canUseTool) return { behavior: 'deny', message: 'No permission handler.' }
  const result = await options.canUseTool(tool, input, {
    signal,
    suggestions: [
      { type: 'addRules', rules: [{ toolName: tool, ruleContent: 'echo:*' }], behavior: 'allow', destination: 'localSettings' }
    ],
    toolUseID: toolUseId,
    requestId: randomUUID()
  })
  return result ?? { behavior: 'deny', message: 'No answer.' }
}

/**
 * Claude Code's commands for the sign-in in the settings, as a stand-in: “auth
 * status --json” tells the state, “auth login” takes a moment as if someone
 * signed in in the browser, “auth logout” signs out. With needsCode, the
 * sign-in waits for the code of the sign-in page instead, as Claude Code in the
 * Claude sandbox does: “stand-in#code” signs in, any other code is refused.
 */
export function createFakeClaudeRunner(state: { signedIn: boolean }, options: { needsCode?: boolean } = {}): RunClaude {
  return (args) => {
    const listeners: ((text: string) => void)[] = []
    let finish: (code: number | null) => void = () => undefined
    const done = new Promise<number | null>((resolve) => (finish = resolve))
    // The account listens right after the start.
    const say = (text: string) => setTimeout(() => listeners.forEach((listener) => listener(text)), 0)
    let kill = () => finish(null)
    let input: ((text: string) => void) | undefined
    switch (args.join(' ')) {
      case 'auth status --json':
        say(
          JSON.stringify(
            state.signedIn
              ? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'someone@example.invalid', subscriptionType: 'max' }
              : { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' },
            null,
            2
          )
        )
        setTimeout(() => finish(state.signedIn ? 0 : 1), 5)
        break
      case 'auth login --claudeai': {
        say("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?stand-in=1\nPaste code here if prompted > ")
        if (options.needsCode) {
          let line = ''
          input = (text) => {
            line += text
            if (!line.includes('\n')) return
            if (line.trim() === 'stand-in#code') {
              state.signedIn = true
              say('Login successful.\n')
              setTimeout(() => finish(0), 5)
            } else {
              say("Couldn't log in: That code wasn't accepted. Sign in again to get a new code.\n")
              setTimeout(() => finish(1), 5)
            }
          }
          break
        }
        const timer = setTimeout(() => {
          state.signedIn = true
          say('Login successful.\n')
          setTimeout(() => finish(0), 5)
        }, 1500)
        kill = () => {
          clearTimeout(timer)
          finish(null)
        }
        break
      }
      case 'auth logout':
        state.signedIn = false
        say('Successfully logged out from your Anthropic account.\n')
        setTimeout(() => finish(0), 5)
        break
      default:
        say(`error: unknown command ${args.join(' ')}\n`)
        setTimeout(() => finish(1), 5)
    }
    return {
      onOutput: (listener) => listeners.push(listener),
      done,
      kill: () => kill(),
      ...(options.needsCode ? { input: (text: string) => input?.(text) } : {})
    }
  }
}
