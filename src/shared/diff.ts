// What changes from one text to another, line by line, for the cards of the
// archivist's proposals: the lines that go, the lines that come, and around
// them a few lines that stay; longer runs of lines that stay fold away.

export type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string }

/** A run of lines that stay, folded away. */
export type DiffItem = DiffLine | { kind: 'gap'; count: number }

/** Beyond this many cells the middle part is not compared line by line, only shown as gone and new. */
const MAX_CELLS = 4_000_000

/** The lines of two texts: those that stay, those that go and those that come. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.replace(/\r\n?/g, '\n').split('\n') : []
  const b = after ? after.replace(/\r\n?/g, '\n').split('\n') : []
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const head = a.slice(0, start).map((text): DiffLine => ({ kind: 'same', text }))
  const tail = a.slice(endA).map((text): DiffLine => ({ kind: 'same', text }))
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  return [...head, ...middle(midA, midB), ...tail]
}

/** The longest run of lines both have in common decides what stays. */
function middle(a: string[], b: string[]): DiffLine[] {
  const gone = a.map((text): DiffLine => ({ kind: 'removed', text }))
  const come = b.map((text): DiffLine => ({ kind: 'added', text }))
  if (!a.length || !b.length || (a.length + 1) * (b.length + 1) > MAX_CELLS) return [...gone, ...come]
  const width = b.length + 1
  // lengths[i * width + j]: the common lines of a[i..] and b[j..]
  const lengths = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i * width + j] = a[i] === b[j] ? lengths[(i + 1) * width + j + 1] + 1 : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1])
    }
  }
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i] })
      i++
      j++
    } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) {
      lines.push({ kind: 'removed', text: a[i++] })
    } else {
      lines.push({ kind: 'added', text: b[j++] })
    }
  }
  while (i < a.length) lines.push({ kind: 'removed', text: a[i++] })
  while (j < b.length) lines.push({ kind: 'added', text: b[j++] })
  return lines
}

/** Folds the lines that stay, except `context` lines next to a change. */
export function foldDiff(lines: DiffLine[], context = 2): DiffItem[] {
  const near = lines.map(() => false)
  lines.forEach((line, i) => {
    if (line.kind === 'same') return
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) near[k] = true
  })
  const items: DiffItem[] = []
  let folded = 0
  lines.forEach((line, i) => {
    if (line.kind !== 'same' || near[i]) {
      if (folded) items.push({ kind: 'gap', count: folded })
      folded = 0
      items.push(line)
    } else {
      folded++
    }
  })
  if (folded) items.push({ kind: 'gap', count: folded })
  return items
}
