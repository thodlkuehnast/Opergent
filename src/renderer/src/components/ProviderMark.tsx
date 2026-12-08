// The marks of the two AI providers, so you see at a glance through which an
// AI answers: a circle in the color of the provider with the first letter of
// its name, “C” for Claude and “O” for OpenAI. The app shows no logos of the
// providers, since they are their trademarks. The OpenAI circle is black, and
// light in the dark theme (--openai-mark in styles.css), with its letter in
// the other color (--openai-letter).

import type { Provider } from '../../../shared/types'

interface Mark {
  label: string
  letter: string
  color: string
  letterColor: string
}

const MARKS: Record<Provider, Mark> = {
  anthropic: { label: 'Claude', letter: 'C', color: '#D97757', letterColor: '#fff' },
  openai: { label: 'OpenAI', letter: 'O', color: 'var(--openai-mark)', letterColor: 'var(--openai-letter)' }
}

export function providerLabel(provider: Provider): string {
  return MARKS[provider].label
}

/** The mark alone, for a line of text; label says more than the name of the provider, e.g. who works through it. */
export function ProviderMark({ provider, size = 12, label }: { provider: Provider; size?: number; label?: string }) {
  const mark = MARKS[provider]
  const name = label ?? mark.label
  return (
    <svg className="provider-mark" viewBox="0 0 24 24" width={size} height={size} role="img" aria-label={name}>
      <title>{name}</title>
      <circle cx="12" cy="12" r="12" style={{ fill: mark.color }} />
      <text x="12" y="12.5" textAnchor="middle" dominantBaseline="central" fontSize="15" fontWeight="700" style={{ fill: mark.letterColor }}>
        {mark.letter}
      </text>
    </svg>
  )
}
