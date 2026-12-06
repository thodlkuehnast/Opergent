import { useEffect, useState, type ReactNode } from 'react'
import type { InstructionsMode, TurnContextView, TurnReason } from '../../../shared/types'
import { api } from '../api'
import { Dialog } from './Dialog'

interface Props {
  topicId: string
  roomId: string
  turnId: string
  /** The AI, for the title. */
  name: string
  onClose(): void
}

const CHARS_PER_TOKEN = 4
const timeFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function full(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** Tokens of a text, estimated the way the app sizes the instructions. */
function about(text: string): string {
  return `≈ ${full(Math.ceil(text.length / CHARS_PER_TOKEN))} tokens`
}

function reasonText(reason: TurnReason): string {
  switch (reason) {
    case 'post':
      return 'Answer to a post'
    case 'reaction':
      return 'Reaction round'
    case 'handover':
      return 'Called with @Name'
    case 'summary':
      return 'Summary'
    case 'lead':
      return 'The round it started is over: it goes on or finishes'
    case 'session-end':
      return 'End of the session: notes for later'
    case 'circle':
      return 'Its turn in the circle'
  }
}

function modeText(mode: InstructionsMode, resumed: boolean): string {
  switch (mode) {
    case 'append':
      return 'Claude Code puts these instructions after its own system prompt, which the app does not see.'
    case 'replace':
      return 'These replace the system prompt of Claude Code. Claude Code still adds a few lines of its own, such as the date.'
    case 'developer':
      return resumed
        ? 'The developer instructions of the Codex session as they hold at this turn. Codex keeps the ones the session started with; what changed since comes with a message.'
        : 'The developer instructions the Codex session started with. Codex adds its own instructions before them.'
    case 'base':
      return 'These replace the instructions of Codex.'
    case 'system':
      return resumed
        ? 'The system prompt of the API chat as it holds at this turn. The session keeps the one it started with; what changed since comes with the message.'
        : 'The whole system prompt of the API chat: the app talks to the model directly, without Claude Code or Codex.'
  }
}

function Part({ title, note, open, children }: { title: string; note?: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="inspector-part" open={open}>
      <summary>
        <span className="inspector-title">{title}</span>
        {note && <span className="inspector-note">{note}</span>}
      </summary>
      <div className="inspector-body">{children}</div>
    </details>
  )
}

/** “What did Mira see?”: everything the app gave an AI for one turn, and its tokens. */
export function ContextInspector({ topicId, roomId, turnId, name, onClose }: Props) {
  const [view, setView] = useState<TurnContextView | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    api.agents
      .context(topicId, roomId, turnId)
      .then((v) => active && setView(v))
      .catch((err: unknown) => {
        const text = err instanceof Error ? err.message : String(err)
        if (active) setError(text.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, ''))
      })
    return () => {
      active = false
    }
  }, [topicId, roomId, turnId])

  const tokens = view?.tokens
  const instructions = view ? view.instructions.map((p) => p.text).join('\n\n') : ''
  const claude = view?.provider === 'anthropic'
  // In API chat the app talks to the model itself: there is no Claude Code or Codex in between.
  const apiChat = view?.mode === 'system'

  return (
    <Dialog title={`What ${name} saw`} onClose={onClose} wide>
      {error && <p className="hint">{error}</p>}
      {!view && !error && <p className="hint">Loading …</p>}
      {view && (
        <div className="inspector" data-testid="context-inspector">
          <p className="inspector-head">
            {view.model} · {view.effort ? `${view.effort} · ` : ''}
            {timeFormat.format(new Date(view.time))} · {reasonText(view.reason)} ·{' '}
            {view.resumed
              ? view.earlierMissing
                ? 'Session continued'
                : `Session continued, turn ${view.earlier.length + 1}`
              : 'New session'}
          </p>
          {tokens && (
            <dl className="inspector-tokens" aria-label="Tokens of this turn">
              <div title="New input tokens, including the ones written to the cache.">
                <dt>In</dt>
                <dd>{full(tokens.input)}</dd>
              </div>
              <div title="Output tokens, including thinking.">
                <dt>Out</dt>
                <dd>{full(tokens.output)}</dd>
              </div>
              <div title="Input tokens read from the cache.">
                <dt>Cache</dt>
                <dd>{full(tokens.cache)}</dd>
              </div>
              <div title="All tokens of the turn.">
                <dt>Σ</dt>
                <dd>{full(tokens.input + tokens.output + tokens.cache)}</dd>
              </div>
              <div title="The size of the session's context after this turn.">
                <dt>Context</dt>
                <dd>
                  {full(tokens.context)}
                  {tokens.contextWindow ? ` of ${full(tokens.contextWindow)} (${Math.round((tokens.context / tokens.contextWindow) * 100)} %)` : ''}
                </dd>
              </div>
            </dl>
          )}
          <Part title="Instructions from the app" note={about(instructions)}>
            <p className="hint">{modeText(view.mode, view.resumed)}</p>
            {view.instructions.map((part) => (
              <Part key={part.title} title={part.title} note={about(part.text)}>
                <pre className="inspector-text">{part.text}</pre>
              </Part>
            ))}
          </Part>
          {view.update && (
            <Part title="Changes to the instructions, sent with the message" note={about(view.update)}>
              <pre className="inspector-text">{view.update}</pre>
            </Part>
          )}
          <Part title="Message of this turn" note={about(view.prompt)} open>
            <pre className="inspector-text">{view.prompt}</pre>
          </Part>
          {(view.earlier.length > 0 || view.earlierMissing) && (
            <Part
              title="Earlier in this session"
              note={view.earlier.length === 1 ? '1 turn' : `${view.earlier.length} turns`}
            >
              {view.earlierMissing && (
                <p className="hint">The session began before the app kept what the AIs see, so its first turns are not shown.</p>
              )}
              {view.earlier.map((turn, i) => (
                <Part key={`${i}-${turn.time}`} title={`${timeFormat.format(new Date(turn.time))} · ${reasonText(turn.reason)}`} note={about(turn.prompt)}>
                  <pre className="inspector-text">{turn.prompt}</pre>
                  {turn.answer && (
                    <>
                      <div className="inspector-label">Answer of {view.personaName}</div>
                      <pre className="inspector-text">{turn.answer}</pre>
                    </>
                  )}
                </Part>
              ))}
            </Part>
          )}
          <Part title="Tools" note={`${view.tools.length + view.appTools.length}`}>
            {!apiChat && (
              <p>
                <span className="inspector-label">{claude ? 'Claude Code:' : 'Codex:'}</span> {view.tools.length ? view.tools.join(', ') : 'none'}
              </p>
            )}
            <p>
              <span className="inspector-label">The app:</span> {view.appTools.length ? view.appTools.join(', ') : 'none'}
            </p>
            <p className="hint">
              {apiChat
                ? 'In API chat these are the only tools: the app sends their descriptions to the model.'
                : claude
                  ? 'Claude Code also sends the descriptions of its tools to the model.'
                  : 'Codex also sends the descriptions of its tools to the model.'}
            </p>
          </Part>
        </div>
      )}
      <div className="form-actions">
        <button className="btn" onClick={onClose} autoFocus>
          Close
        </button>
      </div>
    </Dialog>
  )
}
