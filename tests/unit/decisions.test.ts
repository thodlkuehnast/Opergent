import { describe, expect, it } from 'vitest'
import { addDecision, decisionBlock, pinnedIds, removeDecision, withoutMarkers } from '../../src/main/store/decisions'
import type { LogEntry } from '../../src/shared/types'

function post(id: string, text: string, partial: Partial<LogEntry> = {}): LogEntry {
  return {
    id,
    kind: 'message',
    time: '2026-12-01T18:48:11.123+01:00',
    room: 'main',
    author: 'mira',
    authorName: 'Mira',
    keywords: [],
    text,
    ...partial
  }
}

const EMPTY = '# Decisions\n\n'

describe('decisions', () => {
  it('writes who said it, when and where, then the post', () => {
    expect(decisionBlock(post('e-1', 'We use React.\n', { authorTitle: 'Admin' }), 'Main room')).toBe(
      '<!-- decision:e-1 -->\n### 2026-12-01 18:48 · Mira, Admin · # Main room\n\nWe use React.\n<!-- /decision:e-1 -->'
    )
  })

  it('adds decisions at the end, each post once', () => {
    let text = addDecision(EMPTY, post('e-1', 'We use React.'), 'Main room')
    text = addDecision(text, post('e-2', 'Blue logo.', { author: 'user', authorName: 'Alex' }), 'Design review')
    expect(addDecision(text, post('e-1', 'We use React.'), 'Main room')).toBe(text)
    expect(text.startsWith('# Decisions\n\n<!-- decision:e-1 -->\n')).toBe(true)
    expect(text).toContain('<!-- /decision:e-1 -->\n\n<!-- decision:e-2 -->\n### 2026-12-01 18:48 · Alex · # Design review')
    expect(text.endsWith('<!-- /decision:e-2 -->\n')).toBe(true)
    expect(pinnedIds(text)).toEqual(['e-1', 'e-2'])
  })

  it('keeps what you wrote by hand and removes only the decision', () => {
    let text = addDecision('# Decisions\n\n- Written by hand.\n', post('e-1', 'We use React.'), 'Main room')
    text = addDecision(text, post('e-2', 'Blue logo.'), 'Main room')
    text += '\n- Also by hand.\n'
    const without = removeDecision(text, 'e-1')
    expect(without).toBe(
      '# Decisions\n\n- Written by hand.\n\n<!-- decision:e-2 -->\n### 2026-12-01 18:48 · Mira · # Main room\n\nBlue logo.\n<!-- /decision:e-2 -->\n\n- Also by hand.\n'
    )
    expect(removeDecision(without, 'e-1')).toBe(without)
    expect(removeDecision(removeDecision(without, 'e-2'), 'e-2')).toBe('# Decisions\n\n- Written by hand.\n\n- Also by hand.\n')
  })

  it('removes a decision whose end line was deleted up to the next one', () => {
    const text = addDecision(addDecision(EMPTY, post('e-1', 'One.'), 'Main room'), post('e-2', 'Two.'), 'Main room').replace(
      '<!-- /decision:e-1 -->\n',
      ''
    )
    expect(pinnedIds(removeDecision(text, 'e-1'))).toEqual(['e-2'])
    expect(removeDecision(text, 'e-1')).not.toContain('One.')
    expect(pinnedIds(removeDecision(text.replace('<!-- /decision:e-2 -->\n', ''), 'e-2'))).toEqual(['e-1'])
  })

  it('reads files with Windows line ends', () => {
    const text = addDecision(EMPTY, post('e-1', 'One.'), 'Main room').replace(/\n/g, '\r\n')
    expect(pinnedIds(text)).toEqual(['e-1'])
    expect(removeDecision(text, 'e-1')).toBe('# Decisions\n')
  })

  it('gives the AIs the decisions without the lines of the app', () => {
    const text = addDecision(addDecision(EMPTY, post('e-1', 'One.'), 'Main room'), post('e-2', 'Two.'), 'Main room')
    expect(withoutMarkers(text)).toBe(
      '# Decisions\n\n### 2026-12-01 18:48 · Mira · # Main room\n\nOne.\n\n### 2026-12-01 18:48 · Mira · # Main room\n\nTwo.\n'
    )
  })
})
