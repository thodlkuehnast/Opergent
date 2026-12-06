import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendEntry, formatEntry, headingTime, monthLabel, parseLog, readEntries, readTail } from '../../src/main/store/log'
import type { LogEntry } from '../../src/shared/types'

function entry(id: string, text: string, extra: Partial<LogEntry> = {}): LogEntry {
  return {
    id,
    kind: 'message',
    time: '2026-12-01T11:26:19.123+01:00',
    room: 'main',
    author: 'user',
    authorName: 'Alex',
    keywords: [],
    text,
    ...extra
  }
}

describe('log format', () => {
  it('starts each entry with a readable line after the hidden metadata', () => {
    const text = formatEntry(entry('e-1', 'Hello team'))
    expect(text).toMatch(/^<!-- opergent:entry \{"id":"e-1","kind":"message".* -->\n##> 2026-12-01 11:26:19 · Alex\n\nHello team\n/)
  })

  it('shows title, model and effort for personas', () => {
    const text = formatEntry(entry('e-2', 'Answer', { author: 'mira', authorName: 'Mira', authorTitle: 'Architect', model: 'Claude Opus 5.5', effort: 'high' }))
    expect(text).toContain('\n##> 2026-12-01 11:26:19 · Mira, Architect · Claude Opus 5.5 · effort high\n')
  })

  it('reads entries of earlier versions, whose line starts with ###', () => {
    const old = '# Log\n\n<!-- opergent:entry {"id":"e-1","kind":"message","time":"2026-12-01T11:26:19.123+01:00","room":"main","author":"user","name":"Alex","keywords":[]} -->\n### 2026-12-01 11:26:19 · Alex\n\nHello team\n\n'
    const now = formatEntry(entry('e-2', '### A heading of its own'))
    expect(parseLog(old + now).map((e) => [e.id, e.text])).toEqual([
      ['e-1', 'Hello team'],
      ['e-2', '### A heading of its own']
    ])
  })

  it('round-trips tricky text', () => {
    const tricky = [
      'Line one',
      '',
      '### A heading of its own',
      '##> 2026-12-01 11:26:19 · looks like the start of an entry',
      '\\##> already escaped',
      '<!-- opergent:entry {"id":"fake"} -->',
      '\\<!-- opergent: already escaped',
      '--> and a comment end',
      '\\\\server\\share stays'
    ].join('\n')
    const entries = [entry('e-1', tricky), entry('e-2', 'Second message', { authorName: 'A --> B' })]
    const file = '# Log\n\n' + entries.map(formatEntry).join('')
    // Only the start of an entry starts with ##> in the file.
    expect(file.split('\n').filter((line) => line.startsWith('##>'))).toHaveLength(2)
    const parsed = parseLog(file)
    expect(parsed).toHaveLength(2)
    expect(parsed[0].text).toBe(tricky)
    expect(parsed[1]).toEqual(entries[1])
  })

  it('keeps title, tokens and limits of a post', () => {
    const post = entry('e-3', 'Answer', {
      author: 'mira',
      authorName: 'Mira',
      authorTitle: 'Admin',
      model: 'Claude Opus 5.5',
      tokens: { input: 800, output: 50, cache: 3000, context: 3850, contextWindow: 200_000 },
      limits: { weekly: { used: 34, resetsAt: '2026-12-03T10:00:00.000Z' }, fiveHour: { used: 12, resetsAt: '' } }
    })
    const text = formatEntry(post)
    expect(text).toContain('\n##> 2026-12-01 11:26:19 · Mira, Admin · Claude Opus 5.5\n')
    expect(parseLog('# Log\n\n' + text)).toEqual([post])
  })

  it('keeps the access and persona the tokens belong to', () => {
    const note = entry('e-5', 'Mira has nothing to add.', {
      kind: 'system',
      author: 'app',
      authorName: 'Opergent',
      tokens: { input: 10, output: 2, cache: 0, context: 12 },
      access: 'claude-subscription',
      persona: 'mira'
    })
    expect(parseLog('# Log\n\n' + formatEntry(note))).toEqual([note])
    const unknown = formatEntry(note).replace('"access":"claude-subscription"', '"access":"somewhere"')
    expect(parseLog('# Log\n\n' + unknown)[0].access).toBeUndefined()
  })

  it('drops broken token and limit data from hand-edited logs', () => {
    const text = formatEntry(entry('e-4', 'Hi'))
      .replace('"keywords"', '"tokens":{"input":"many","output":1,"cache":0},"limits":{"weekly":{"used":"x"}},"keywords"')
    const [parsed] = parseLog('# Log\n\n' + text)
    expect(parsed.tokens).toBeUndefined()
    expect(parsed.limits).toBeUndefined()
  })

  it('formats times and months', () => {
    expect(headingTime('2026-03-09T07:05:01.000+01:00')).toBe('2026-03-09 07:05:01')
    expect(monthLabel('2026-12')).toBe('December 2026')
    expect(monthLabel('2027-03')).toBe('March 2027')
  })
})

describe('log files', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'opergent-log-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('appends in order, even when called at the same time', async () => {
    const file = path.join(dir, '2026-12.md')
    await Promise.all(Array.from({ length: 20 }, (_, i) => appendEntry(file, 'Log · Test', entry(`e-${i}`, `Message ${i}`))))
    const text = await readFile(file, 'utf8')
    expect(text.startsWith('# Log · Test\n\n')).toBe(true)
    const parsed = parseLog(text)
    expect(parsed.map((e) => e.id)).toEqual(Array.from({ length: 20 }, (_, i) => `e-${i}`))
  })

  it('reads the newest entries across months', async () => {
    await writeFile(path.join(dir, '2026-11.md'), [entry('a', 'old 1'), entry('b', 'old 2')].map(formatEntry).join(''))
    await writeFile(path.join(dir, '2026-12.md'), [entry('c', 'new 1'), entry('d', 'new 2')].map(formatEntry).join(''))
    await writeFile(path.join(dir, 'Memory.md'), '# not a log\n')
    expect((await readEntries(dir, 10)).map((e) => e.id)).toEqual(['a', 'b', 'c', 'd'])
    expect((await readEntries(dir, 3)).map((e) => e.id)).toEqual(['b', 'c', 'd'])
    expect(await readEntries(path.join(dir, 'missing'), 10)).toEqual([])
  })

  it('reads the end of the newest month for the live view, from the start of a line', async () => {
    expect(await readTail(dir)).toBeNull()
    expect(await readTail(path.join(dir, 'missing'))).toBeNull()
    await writeFile(path.join(dir, '2026-11.md'), formatEntry(entry('a', 'old')))
    await writeFile(path.join(dir, 'Memory.md'), '# not a log\n')
    const file = path.join(dir, '2026-12.md')
    await appendEntry(file, 'Log · Test', entry('b', 'Grüße, ¡hola!, 你好'))
    const whole = await readTail(dir)
    expect(whole).toMatchObject({ month: '2026-12', cut: false, text: await readFile(file, 'utf8') })
    expect(whole?.text).not.toContain('old')

    await appendEntry(file, 'Log · Test', entry('c', 'ä'.repeat(500)))
    await appendEntry(file, 'Log · Test', entry('d', 'Line one\r\nLine two'))
    const end = await readTail(dir, 900)
    expect(end?.cut).toBe(true)
    expect(end?.text).toContain('Line one\nLine two')
    expect(end?.text).not.toContain('Grüße')
    expect(end?.text).not.toContain('\uFFFD')
    expect(Buffer.byteLength(end?.text ?? '')).toBeLessThanOrEqual(900)
    expect((await readFile(file, 'utf8')).endsWith(end?.text ?? '-')).toBe(true)
  })
})
