// @Name in a post: who is called. Names may hold spaces; the longest name wins,
// so “@Mira Lee” does not also call “Mira”. Code is not searched.

export interface Mentionable {
  id: string
  name: string
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Code calls nobody: what is in backticks becomes spaces, line by line. */
function withoutCode(text: string): string {
  const blank = (code: string) => code.replace(/[^\n]/g, ' ')
  return text.replace(/```[\s\S]*?(```|$)/g, blank).replace(/`[^`\n]*`/g, blank)
}

/** Where a text calls these people, and the text with those calls blanked out. */
function calls(text: string, people: Mentionable[]): { rest: string; found: { id: string; at: number }[] } {
  let rest = withoutCode(text)
  const found: { id: string; at: number }[] = []
  const byLength = [...people].filter((p) => p.name.trim()).sort((a, b) => b.name.trim().length - a.name.trim().length)
  for (const person of byLength) {
    const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_@])@${escapeRegExp(person.name.trim())}(?![\\p{L}\\p{N}_])`, 'giu')
    let first = -1
    rest = rest.replace(pattern, (match, before: string, offset: number) => {
      if (first < 0) first = offset
      return before + ' '.repeat(match.length - before.length)
    })
    if (first >= 0 && !found.some((f) => f.id === person.id)) found.push({ id: person.id, at: first })
  }
  return { rest, found }
}

/** The ids of the people a text calls with @Name, in the order they first appear. */
export function findMentions(text: string, people: Mentionable[]): string[] {
  return calls(text, people)
    .found.sort((a, b) => a.at - b.at)
    .map((f) => f.id)
}

/** An @ that calls nobody of the room: the name as typed, and whom it may mean. */
export interface UnknownMention<T extends Mentionable = Mentionable> {
  typed: string
  /** People of the room whose name is close to it, for “Did you mean …?”. */
  meant: T[]
  /** Someone who is not in the room, with exactly this name. */
  elsewhere: T | null
}

/** An @ where a call may start: not inside a word or an e-mail address, with a letter after it. */
const CALL_START = /(^|[^\p{L}\p{N}_@])@(?=\p{L})/gu
/** The words after such an @ that may be the name: up to four, on the same line. */
const NAME_WORDS = /^[^\s@]+(?:[ \t]+[^\s@]+){0,3}/u

/**
 * The calls with @ in a text that fit nobody of the room, such as a name with
 * a typo, each with the names it is close to. People outside the room are
 * named when one of them was meant exactly.
 */
export function unknownMentions<T extends Mentionable>(text: string, people: T[], others: T[] = []): UnknownMention<T>[] {
  const { rest } = calls(text, people)
  const result: UnknownMention<T>[] = []
  for (const match of rest.matchAll(CALL_START)) {
    const at = (match.index ?? 0) + match[1].length
    const words = (NAME_WORDS.exec(rest.slice(at + 1))?.[0] ?? '').split(/[ \t]+/)
    // “@Kiim, please” tries “Kiim” and “Kiim, please”, without the punctuation at the end.
    const tries = words.map((_, i) => words.slice(0, i + 1).join(' ').replace(/[^\p{L}\p{N}]+$/u, '')).filter(Boolean)
    if (!tries.length) continue
    const unknown = closest(tries, people, others)
    if (!result.some((u) => u.typed.toLocaleLowerCase() === unknown.typed.toLocaleLowerCase())) result.push(unknown)
  }
  return result
}

/** The names closest to what was typed after @; a few letters off, or the first words of a longer name. */
function closest<T extends Mentionable>(tries: string[], people: T[], others: T[]): UnknownMention<T> {
  const lower = (text: string) => text.trim().toLocaleLowerCase()
  for (const typed of [...tries].reverse()) {
    const elsewhere = others.find((p) => p.name.trim() && lower(p.name) === lower(typed))
    if (elsewhere) return { typed, meant: [], elsewhere }
  }
  let best = Number.POSITIVE_INFINITY
  let typed = tries[0]
  let meant: T[] = []
  for (const attempt of tries) {
    const word = lower(attempt)
    for (const person of people) {
      const name = lower(person.name)
      if (!name) continue
      const distance = name.startsWith(`${word} `) ? 1 : editDistance(word, name)
      if (distance > Math.max(1, Math.floor(name.length / 4))) continue
      if (distance < best) {
        best = distance
        typed = attempt
        meant = [person]
      } else if (distance === best && !meant.includes(person)) {
        meant.push(person)
      }
    }
  }
  return { typed, meant, elsewhere: null }
}

/** How many letters to add, take away or change to turn one text into the other. */
function editDistance(a: string, b: string): number {
  const x = [...a]
  const y = [...b]
  let previous = Array.from({ length: y.length + 1 }, (_, j) => j)
  for (let i = 1; i <= x.length; i++) {
    const row = [i]
    for (let j = 1; j <= y.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1))
    }
    previous = row
  }
  return previous[y.length]
}

/** Names are at most 60 characters; a longer text after @ is no name being typed. */
const MAX_NAME_LENGTH = 60

/** The @Name being typed at the cursor: where its @ is and what follows it so far. */
export function mentionAt(text: string, cursor: number): { start: number; query: string } | null {
  const before = text.slice(0, cursor)
  const start = before.lastIndexOf('@')
  if (start < 0) return null
  // The same boundary as for a call: not in the middle of a word or an e-mail address.
  if (start > 0 && /[\p{L}\p{N}_@]/u.test(before[start - 1])) return null
  const query = before.slice(start + 1)
  if (query.includes('\n') || query.length > MAX_NAME_LENGTH) return null
  return { start, query }
}

/**
 * The people whose name fits what follows @: names that start with it come first,
 * then names with a later word that starts with it. A name typed out in full needs no list.
 */
export function mentionChoices<T extends Mentionable>(query: string, people: T[]): T[] {
  const typed = query.toLocaleLowerCase()
  const name = (p: T) => p.name.trim().toLocaleLowerCase()
  const first = people.filter((p) => name(p) && name(p).startsWith(typed))
  const later = people.filter(
    (p) => !first.includes(p) && typed.trim() !== '' && name(p).split(/\s+/).slice(1).some((word) => word.startsWith(typed))
  )
  const choices = [...first, ...later]
  if (choices.length === 1 && name(choices[0]) === typed) return []
  return choices
}
