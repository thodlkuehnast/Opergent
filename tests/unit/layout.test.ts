// The windows of a topic: which one takes the rest of the width, which one a
// line resizes, and collapsing and opening them.

import { describe, expect, it } from 'vitest'
import {
  COLLAPSED_WIDTH,
  flexPane,
  maxPaneWidth,
  PANE_MIN,
  paneColumns,
  resizeTarget,
  toggleCollapsed,
  type PaneId,
  type PaneLayout
} from '../../src/renderer/src/layout'

const DIVIDER = 6

function layout(order: PaneId[], collapsed: PaneId[] = [], widths = { rooms: 240, files: 460 }): PaneLayout {
  return { order, widths, collapsed }
}

describe('the windows of a topic', () => {
  it('gives the rest of the width to the chat, or while it is collapsed to the work folder, then the rooms', () => {
    expect(flexPane(layout(['rooms', 'files', 'chat']))).toBe('chat')
    expect(flexPane(layout(['rooms', 'files', 'chat'], ['chat']))).toBe('files')
    expect(flexPane(layout(['rooms', 'files', 'chat'], ['chat', 'files']))).toBe('rooms')
    expect(paneColumns(layout(['rooms', 'files', 'chat']), DIVIDER)).toBe('240px 6px 460px 6px minmax(380px, 1fr)')
    expect(paneColumns(layout(['chat', 'rooms', 'files'], ['rooms']), DIVIDER)).toBe(`minmax(380px, 1fr) 6px ${COLLAPSED_WIDTH}px 6px 460px`)
    expect(paneColumns(layout(['rooms', 'files', 'chat'], ['chat']), DIVIDER)).toBe(`240px 6px minmax(220px, 1fr) 6px ${COLLAPSED_WIDTH}px`)
  })

  it('resizes with a line the nearest open window on the side away from the one that takes the rest', () => {
    // As before: the window next to the line that is not the chat
    expect(resizeTarget(layout(['rooms', 'files', 'chat']), 1)).toEqual({ pane: 'rooms', sign: 1 })
    expect(resizeTarget(layout(['rooms', 'files', 'chat']), 2)).toEqual({ pane: 'files', sign: 1 })
    expect(resizeTarget(layout(['chat', 'rooms', 'files']), 1)).toEqual({ pane: 'rooms', sign: -1 })
    // With the chat on the left, the second line moves with the work folder on its right
    expect(resizeTarget(layout(['chat', 'rooms', 'files']), 2)).toEqual({ pane: 'files', sign: -1 })
    // A collapsed window in between: both lines move the rooms
    expect(resizeTarget(layout(['rooms', 'files', 'chat'], ['files']), 1)).toEqual({ pane: 'rooms', sign: 1 })
    expect(resizeTarget(layout(['rooms', 'files', 'chat'], ['files']), 2)).toEqual({ pane: 'rooms', sign: 1 })
    // The chat collapsed: the work folder takes the rest, the line before it moves the rooms
    expect(resizeTarget(layout(['rooms', 'files', 'chat'], ['chat']), 1)).toEqual({ pane: 'rooms', sign: 1 })
    expect(resizeTarget(layout(['rooms', 'files', 'chat'], ['chat']), 2)).toBeNull()
    // One window open: nothing to resize
    expect(resizeTarget(layout(['rooms', 'files', 'chat'], ['rooms', 'files']), 1)).toBeNull()
    expect(resizeTarget(layout(['rooms', 'files', 'chat'], ['rooms', 'files']), 2)).toBeNull()
  })

  it('keeps the least width of the window that takes the rest', () => {
    expect(maxPaneWidth(layout(['rooms', 'files', 'chat']), 'rooms', 1400, DIVIDER)).toBe(1400 - 460 - PANE_MIN.chat - 12)
    expect(maxPaneWidth(layout(['rooms', 'files', 'chat'], ['files']), 'rooms', 1400, DIVIDER)).toBe(1400 - COLLAPSED_WIDTH - PANE_MIN.chat - 12)
    expect(maxPaneWidth(layout(['rooms', 'files', 'chat'], ['chat']), 'rooms', 1400, DIVIDER)).toBe(1400 - COLLAPSED_WIDTH - PANE_MIN.files - 12)
    // Never less than its own least width
    expect(maxPaneWidth(layout(['rooms', 'files', 'chat']), 'rooms', 600, DIVIDER)).toBe(PANE_MIN.rooms)
  })

  it('collapses windows, but not the last open one, and opens them again', () => {
    const start = layout(['rooms', 'files', 'chat'])
    const one = toggleCollapsed(start, 'files', 1400, DIVIDER)
    expect(one.collapsed).toEqual(['files'])
    const two = toggleCollapsed(one, 'rooms', 1400, DIVIDER)
    expect(two.collapsed).toEqual(['files', 'rooms'])
    expect(toggleCollapsed(two, 'chat', 1400, DIVIDER)).toBe(two)
    expect(toggleCollapsed(two, 'files', 1400, DIVIDER)).toEqual({ ...start, collapsed: ['rooms'] })
  })

  it('makes the widest open windows narrower when an opened window would leave the rest too little', () => {
    // The rooms grew while the work folder was collapsed; opening it again leaves the chat its least width
    const wide = layout(['rooms', 'files', 'chat'], ['files'], { rooms: 900, files: 460 })
    const opened = toggleCollapsed(wide, 'files', 1400, DIVIDER)
    expect(opened.collapsed).toEqual([])
    expect(opened.widths.rooms + opened.widths.files + PANE_MIN.chat + 2 * DIVIDER).toBe(1400)
    expect(opened.widths).toEqual({ rooms: 548, files: 460 })
    // With too little room for both, each gets no less than its least width
    const tight = toggleCollapsed(wide, 'files', 700, DIVIDER)
    expect(tight.widths).toEqual({ rooms: PANE_MIN.rooms, files: PANE_MIN.files })
    // With room enough, the widths stay
    expect(toggleCollapsed(layout(['rooms', 'files', 'chat'], ['files']), 'files', 1400, DIVIDER).widths).toEqual({ rooms: 240, files: 460 })
  })
})
