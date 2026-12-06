// What the turns on an API key cost: list prices in US dollars per million
// tokens, as Anthropic and OpenAI published them on 2 December 2026. The app
// shows the cost of a turn as an estimate; the bill comes from the provider.

import type { Provider, TokenCounts } from './types'

export interface ModelPrice {
  /** New input tokens. */
  input: number
  output: number
  /** Input tokens read from the cache. */
  cacheRead: number
  /** Input tokens written to the cache; Anthropic charges extra for them, OpenAI does not. */
  cacheWrite: number
  /** Input tokens written to the cache for an hour rather than five minutes: twice the input with Anthropic. */
  cacheWriteHour: number
  /** A higher price when a request is larger than this many input tokens. */
  longContext?: { above: number; input: number; output: number; cacheRead: number; cacheWrite: number; cacheWriteHour: number }
}

/** The day of the prices below. */
export const PRICES_DATE = '2026-12-02'

const claude = (input: number, output: number, cacheRead: number): ModelPrice => ({
  input,
  output,
  cacheRead,
  cacheWrite: input * 1.25,
  cacheWriteHour: input * 2
})

const gpt = (input: number, cacheRead: number, output: number, longContext = false): ModelPrice => ({
  input,
  output,
  cacheRead,
  cacheWrite: input,
  cacheWriteHour: input,
  // Above 272K input tokens, a request costs twice the input and 1.5 times the output.
  ...(longContext
    ? { longContext: { above: 272_000, input: input * 2, output: output * 1.5, cacheRead: cacheRead * 2, cacheWrite: input * 2, cacheWriteHour: input * 2 } }
    : {})
})

export const PRICES: Record<Provider, Record<string, ModelPrice>> = {
  anthropic: {
    'claude-fable-5-2': claude(8, 40, 0.2),
    'claude-opus-5-5': claude(4, 20, 0.2),
    'claude-sonnet-5-5': claude(2, 10, 0.1),
    // Above 100K input tokens a request costs five times as much.
    'claude-haiku-5-5': {
      ...claude(0.1, 0.5, 0.01),
      longContext: { above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625, cacheWriteHour: 1 }
    }
  },
  openai: {
    'gpt-6.2-astra': gpt(8, 0.4, 40, true),
    'gpt-6.2-sol': gpt(2, 0.1, 10, true),
    'gpt-6.1-terra': gpt(1, 0.05, 5, true),
    'gpt-6.1-sol': gpt(2, 0.1, 10, true),
    'gpt-6-astra': gpt(10, 1, 50, true),
    'gpt-6-sol': gpt(2, 0.2, 10, true),
    'gpt-6-luna': gpt(0.1, 0.01, 0.5, true),
    'gpt-5.5': gpt(5, 0.5, 30)
  }
}

export function priceOf(provider: Provider, model: string): ModelPrice | null {
  const list = PRICES[provider]
  return Object.hasOwn(list, model) ? list[model] : null
}

/**
 * The cost of a turn in US dollars, from its tokens; null for a model without
 * a price. The size of the last request decides whether the higher price for
 * long requests applies.
 */
export function costOf(provider: Provider, model: string, tokens: TokenCounts): number | null {
  const listed = priceOf(provider, model)
  if (!listed) return null
  const long = listed.longContext && tokens.context > listed.longContext.above ? listed.longContext : null
  const price = long ?? listed
  const written = Math.min(tokens.cacheWrite ?? 0, tokens.input)
  const hour = Math.min(tokens.cacheWriteHour ?? 0, written)
  const dollars =
    (tokens.input - written) * price.input +
    (written - hour) * price.cacheWrite +
    hour * price.cacheWriteHour +
    tokens.cache * price.cacheRead +
    tokens.output * price.output
  return dollars / 1_000_000
}

/** A cost as the app shows it, in dollars and cents. */
export function formatCost(dollars: number): string {
  if (dollars <= 0) return '$0.00'
  if (dollars < 0.01) return '< $0.01'
  return `$${dollars.toFixed(2)}`
}
