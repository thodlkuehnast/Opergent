// Order and widths of the three windows of a topic (rooms, work folder, chat).
// Kept on this computer for the next start.

export type PaneId = 'rooms' | 'files' | 'chat'

export interface PaneLayout {
  order: PaneId[]
  /** Widths in pixels; the chat takes the rest. */
  widths: { rooms: number; files: number }
}

export const PANE_MIN: Record<PaneId, number> = { rooms: 170, files: 220, chat: 380 }

const KEY = 'opergent.workspace-layout'
const DEFAULT: PaneLayout = { order: ['rooms', 'files', 'chat'], widths: { rooms: 240, files: 460 } }

function isOrder(value: unknown): value is PaneId[] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    ['rooms', 'files', 'chat'].every((id) => value.includes(id))
  )
}

function width(value: unknown, pane: 'rooms' | 'files'): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(PANE_MIN[pane], Math.round(value)) : DEFAULT.widths[pane]
}

export function loadPaneLayout(): PaneLayout {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (!raw || typeof raw !== 'object') return DEFAULT
    const r = raw as { order?: unknown; widths?: { rooms?: unknown; files?: unknown } }
    return {
      order: isOrder(r.order) ? r.order : DEFAULT.order,
      widths: { rooms: width(r.widths?.rooms, 'rooms'), files: width(r.widths?.files, 'files') }
    }
  } catch {
    return DEFAULT
  }
}

export function savePaneLayout(layout: PaneLayout): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(layout))
  } catch {
    // Not kept; the next start uses the defaults.
  }
}
