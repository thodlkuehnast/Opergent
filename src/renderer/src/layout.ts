// Order, widths and collapsed windows of a topic (rooms, work folder, chat).
// Kept on this computer for the next start.

export type PaneId = 'rooms' | 'files' | 'chat'

/** A window with a width of its own; the chat takes the rest. */
export type SizedPane = 'rooms' | 'files'

export interface PaneLayout {
  order: PaneId[]
  /** Widths in pixels; the chat takes the rest. */
  widths: { rooms: number; files: number }
  /** Windows collapsed to a narrow bar; one window always stays open. */
  collapsed: PaneId[]
}

export const PANE_MIN: Record<PaneId, number> = { rooms: 170, files: 220, chat: 380 }

/** The width of a collapsed window: a bar with its name. */
export const COLLAPSED_WIDTH = 34

const PANES: PaneId[] = ['rooms', 'files', 'chat']
const KEY = 'opergent.workspace-layout'
const DEFAULT: PaneLayout = { order: ['rooms', 'files', 'chat'], widths: { rooms: 240, files: 460 }, collapsed: [] }

function isOrder(value: unknown): value is PaneId[] {
  return Array.isArray(value) && value.length === 3 && PANES.every((id) => value.includes(id))
}

function width(value: unknown, pane: SizedPane): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(PANE_MIN[pane], Math.round(value)) : DEFAULT.widths[pane]
}

/** The collapsed windows as kept; all three collapsed is not a layout, so then all are open. */
function collapsedPanes(value: unknown): PaneId[] {
  if (!Array.isArray(value)) return []
  const panes = PANES.filter((id) => value.includes(id))
  return panes.length < PANES.length ? panes : []
}

export function loadPaneLayout(): PaneLayout {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (!raw || typeof raw !== 'object') return DEFAULT
    const r = raw as { order?: unknown; widths?: { rooms?: unknown; files?: unknown }; collapsed?: unknown }
    return {
      order: isOrder(r.order) ? r.order : DEFAULT.order,
      widths: { rooms: width(r.widths?.rooms, 'rooms'), files: width(r.widths?.files, 'files') },
      collapsed: collapsedPanes(r.collapsed)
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

/** The window that takes the rest of the width: the chat, or while it is collapsed the work folder, else the rooms. */
export function flexPane(layout: Pick<PaneLayout, 'collapsed'>): PaneId {
  return (['chat', 'files', 'rooms'] as const).find((id) => !layout.collapsed.includes(id)) ?? 'chat'
}

/** The columns of the grid, with a line of the given width between two windows. */
export function paneColumns(layout: PaneLayout, divider: number): string {
  const flex = flexPane(layout)
  return layout.order
    .map((pane) =>
      layout.collapsed.includes(pane)
        ? `${COLLAPSED_WIDTH}px`
        : pane === flex
          ? `minmax(${PANE_MIN[pane]}px, 1fr)`
          : `${layout.widths[pane as SizedPane]}px`
    )
    .join(` ${divider}px `)
}

/**
 * The window that the line before the window at index resizes, and in which
 * direction: the nearest open window on the side without the window that
 * takes the rest, so that the line follows the mouse. Null when there is none,
 * as when only one window is open.
 */
export function resizeTarget(layout: PaneLayout, index: number): { pane: SizedPane; sign: 1 | -1 } | null {
  const flex = layout.order.indexOf(flexPane(layout))
  const open = (i: number) => !layout.collapsed.includes(layout.order[i])
  if (flex >= index) {
    for (let i = index - 1; i >= 0; i--) if (open(i)) return { pane: layout.order[i] as SizedPane, sign: 1 }
  } else {
    for (let i = index; i < layout.order.length; i++) if (open(i)) return { pane: layout.order[i] as SizedPane, sign: -1 }
  }
  return null
}

/** The widest a window may get in a workspace of the given width: the window that takes the rest keeps its least width. */
export function maxPaneWidth(layout: PaneLayout, pane: SizedPane, total: number, divider: number): number {
  const flex = flexPane(layout)
  const others = layout.order
    .filter((p) => p !== pane && p !== flex)
    .reduce((sum, p) => sum + (layout.collapsed.includes(p) ? COLLAPSED_WIDTH : layout.widths[p as SizedPane]), 0)
  return Math.max(PANE_MIN[pane], total - others - PANE_MIN[flex] - 2 * divider)
}

/**
 * Collapses an open window to a narrow bar or opens a collapsed one; the last
 * open window stays open. A window that opens again may not leave the window
 * that takes the rest less than its least width: the widest open windows
 * become narrower, down to their own least width.
 */
export function toggleCollapsed(layout: PaneLayout, pane: PaneId, total: number, divider: number): PaneLayout {
  if (!layout.collapsed.includes(pane)) {
    const collapsed = [...layout.collapsed, pane]
    return collapsed.length < PANES.length ? { ...layout, collapsed } : layout
  }
  const next: PaneLayout = { ...layout, collapsed: layout.collapsed.filter((p) => p !== pane) }
  const flex = flexPane(next)
  const sized = next.order.filter((p): p is SizedPane => p !== flex && !next.collapsed.includes(p))
  const widths = { ...next.widths }
  let over = sized.reduce((sum, p) => sum + widths[p], 0) + next.collapsed.length * COLLAPSED_WIDTH + PANE_MIN[flex] + 2 * divider - total
  for (const p of [...sized].sort((a, b) => widths[b] - widths[a])) {
    if (over <= 0) break
    const cut = Math.min(over, widths[p] - PANE_MIN[p])
    widths[p] -= cut
    over -= cut
  }
  return { ...next, widths }
}
