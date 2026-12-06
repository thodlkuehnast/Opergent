import type { LogEntry } from '../../../shared/types'
import { compactCount, totalTokens } from '../../../shared/labels'

const stamp = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** A time as the logbooks show it, e.g. “3 Dec, 18:40”. */
export function when(iso: string): string {
  const time = Date.parse(iso)
  return Number.isFinite(time) ? stamp.format(new Date(time)) : ''
}

function full(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** One entry of the logbook of the archivist or the supervisor: when, what it did and what it cost. */
export function LogbookEntry({ entry, testId }: { entry: LogEntry; testId: string }) {
  const [head, ...lines] = entry.text.split('\n')
  const tokens = entry.tokens
  return (
    <li className="archivist-run" data-testid={testId}>
      <div className="archivist-run-meta small faint">
        <span>{when(entry.time)}</span>
        {tokens && (
          <span
            title={`${full(tokens.input)} new input tokens, ${full(tokens.output)} output tokens, ${full(tokens.cache)} input tokens read from the cache.`}
          >
            {entry.model}
            {entry.effort ? ` · ${entry.effort}` : ''} · Σ {compactCount(totalTokens(tokens))} tokens
          </span>
        )}
      </div>
      <div>{head}</div>
      {lines.length > 0 && (
        <ul>
          {lines.map((line, i) => (
            <li key={i}>{line.replace(/^- /, '')}</li>
          ))}
        </ul>
      )}
    </li>
  )
}

/** The entries of a logbook, newest first, each once. */
export function mergeEntries(...lists: LogEntry[][]): LogEntry[] {
  const byId = new Map<string, LogEntry>()
  for (const entry of lists.flat()) byId.set(entry.id, entry)
  return [...byId.values()].sort((a, b) => (a.time === b.time ? b.id.localeCompare(a.id) : b.time.localeCompare(a.time)))
}
