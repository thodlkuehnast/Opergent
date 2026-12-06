import type { InterRoomRounds, PersonaInput, ThemeChoice, VoiceChoice } from './types'
import { DEFAULT_MODEL, defaultEffortFor, providerColor } from './models'

/** Your color in the chat until you pick another one. */
export const DEFAULT_USER_COLOR = '#FACC15'

/** Voice input is on with the faster speech model until you choose otherwise. */
export const DEFAULT_VOICE: VoiceChoice = 'turbo'

export function isVoiceChoice(value: unknown): value is VoiceChoice {
  return value === 'turbo' || value === 'large' || value === 'off'
}

/** The colors of the system until you choose light or dark. */
export const DEFAULT_THEME: ThemeChoice = 'system'

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === 'system' || value === 'light' || value === 'dark'
}

/** Colors to pick from for your circle in the chat. */
export const USER_COLORS = ['#FACC15', '#F59E0B', '#F97316', '#EF4444', '#EC4899', '#A855F7', '#3B82F6', '#06B6D4', '#22C55E', '#64748B']

/** Reaction rounds after your post, unless the room says otherwise; and the most a room allows. */
export const DEFAULT_REACTIONS = 1
export const MAX_REACTIONS = 5

/** How many times a circle goes round, unless the room says otherwise; and the most a room allows. */
export const DEFAULT_CIRCLES = 1
export const MAX_CIRCLES = 5

/** The choices for the rounds the AIs of a topic may start without you, null for no limit, and the one a topic starts with. */
export const INTER_ROOM_ROUNDS: readonly InterRoomRounds[] = [1, 2, 5, 10, null]
export const DEFAULT_INTER_ROOM_ROUNDS: InterRoomRounds = 5

/** A choice of rounds as it comes from the window or a file; anything else is the default. “unlimited” is no limit. */
export function interRoomRounds(value: unknown): InterRoomRounds {
  if (value === null || value === 'unlimited') return null
  return INTER_ROOM_ROUNDS.find((n) => n !== null && n === value) ?? DEFAULT_INTER_ROOM_ROUNDS
}

/** Longest persona title. */
export const MAX_TITLE_LENGTH = 40

/** The newest runs of the archivist that its page shows at first; “Show older runs” loads more. */
export const ARCHIVIST_RUNS_SHOWN = 20

/** The fixed size of each kind of memory, in tokens, which the archivist keeps it to: what the instructions of a turn have room for. */
export const MEMORY_SIZES = { persona: 2250, topic: 2250, room: 600, decisions: 5000 } as const

/** Starting values for a new persona: Claude via Claude Code, sandbox on, a shade of Claude's orange that no other persona has. */
export function defaultPersonaInput(name = '', usedColors: readonly string[] = []): PersonaInput {
  const model = DEFAULT_MODEL.anthropic
  return {
    name,
    title: '',
    blackBox: false,
    provider: 'anthropic',
    mode: 'agent',
    auth: 'subscription',
    fallback: 'none',
    fallbackModel: '',
    model,
    effort: defaultEffortFor('anthropic', model),
    rights: 'commands',
    sandbox: true,
    webBlockedWithoutSandbox: true,
    workFreely: false,
    supervised: false,
    privateAccess: false,
    allowedCommands: [],
    color: providerColor('anthropic', usedColors),
    colorChosen: false,
    task: '',
    expertise: '',
    rules: ''
  }
}
