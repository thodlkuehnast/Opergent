import { describe, expect, it } from 'vitest'
import { approvalButtons, noticeAction } from '../../src/main/approvalNotice'

describe('buttons of the approval notification', () => {
  it('offers Allow, Deny and Open, never “Always allow”', () => {
    expect(approvalButtons(true).map((b) => b.text)).toEqual(['Allow', 'Deny', 'Open'])
  })

  it('only denies or opens for deleting, outside the work folder and the network of the sandbox', () => {
    expect(approvalButtons(false).map((b) => b.choice)).toEqual(['deny', 'open'])
  })

  it('answers with the pressed button, and only opens the room while Windows is locked', () => {
    const buttons = approvalButtons(true)
    expect(noticeAction(buttons, 0, false)).toBe('allow')
    expect(noticeAction(buttons, 1, false)).toBe('deny')
    expect(noticeAction(buttons, 2, false)).toBe('open')
    expect(noticeAction(buttons, 0, true)).toBe('open')
    expect(noticeAction(buttons, 1, true)).toBe('open')
    expect(noticeAction(buttons, 7, false)).toBe('open')
  })
})
