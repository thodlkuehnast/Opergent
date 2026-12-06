// The menu of the right mouse button. The app has no menu bar, and Electron
// shows no menu of its own, so without this the right mouse button does
// nothing. In a text field it offers Cut, Copy, Paste and Select all, as
// Windows does; elsewhere Copy for the text you selected, and Select all.

import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'

type Params = Pick<ContextMenuParams, 'isEditable' | 'editFlags'>

/** The items for a click with the right mouse button; an item that cannot act right now is grey. */
export function contextMenuItems(params: Params): MenuItemConstructorOptions[] {
  const { editFlags } = params
  if (params.isEditable) {
    return [
      { role: 'cut', label: 'Cut', enabled: editFlags.canCut },
      { role: 'copy', label: 'Copy', enabled: editFlags.canCopy },
      { role: 'paste', label: 'Paste', enabled: editFlags.canPaste },
      { type: 'separator' },
      { role: 'selectAll', label: 'Select all', enabled: editFlags.canSelectAll }
    ]
  }
  return [
    { role: 'copy', label: 'Copy', enabled: editFlags.canCopy },
    { type: 'separator' },
    { role: 'selectAll', label: 'Select all', enabled: editFlags.canSelectAll }
  ]
}
