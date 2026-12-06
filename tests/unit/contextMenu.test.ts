import { describe, expect, it } from 'vitest'
import type { ContextMenuParams } from 'electron'
import { contextMenuItems } from '../../src/main/contextMenu'

const flags = (on: Partial<ContextMenuParams['editFlags']> = {}): ContextMenuParams['editFlags'] => ({
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canDelete: false,
  canSelectAll: false,
  canEditRichly: false,
  ...on
})

const shown = (params: Parameters<typeof contextMenuItems>[0]) =>
  contextMenuItems(params).map((item) => (item.type === 'separator' ? '—' : `${item.label}${item.enabled ? '' : ' (grey)'}`))

describe('the menu of the right mouse button', () => {
  it('offers Cut, Copy, Paste and Select all in a text field, grey where they cannot act', () => {
    expect(shown({ isEditable: true, editFlags: flags({ canPaste: true, canSelectAll: true }) })).toEqual([
      'Cut (grey)',
      'Copy (grey)',
      'Paste',
      '—',
      'Select all'
    ])
    expect(shown({ isEditable: true, editFlags: flags({ canCut: true, canCopy: true, canPaste: true, canSelectAll: true }) })).toEqual([
      'Cut',
      'Copy',
      'Paste',
      '—',
      'Select all'
    ])
  })

  it('offers Copy for selected text and Select all elsewhere', () => {
    expect(shown({ isEditable: false, editFlags: flags({ canCopy: true, canSelectAll: true }) })).toEqual(['Copy', '—', 'Select all'])
    expect(shown({ isEditable: false, editFlags: flags({ canSelectAll: true }) })).toEqual(['Copy (grey)', '—', 'Select all'])
  })

  it('leaves the work to the roles of Electron', () => {
    expect(contextMenuItems({ isEditable: true, editFlags: flags() }).map((item) => item.role ?? item.type)).toEqual([
      'cut',
      'copy',
      'paste',
      'separator',
      'selectAll'
    ])
  })
})
