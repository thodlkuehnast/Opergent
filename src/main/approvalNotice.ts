// The buttons of the Windows notification of an approval card, when the setting
// “Answer approvals from the notification” is on.

import type { ApprovalChoice } from '../shared/types'

/** What a button of the notification does: answer the card, or only open the room. */
export type NoticeChoice = Exclude<ApprovalChoice, 'always'> | 'open'

export interface NoticeButton {
  choice: NoticeChoice
  text: string
}

/**
 * The buttons, in the order the notification shows them. “Always allow” is never
 * among them. Deleting, a place outside the work folder and the network of the
 * sandbox you allow only on the card, so their notification only denies.
 */
export function approvalButtons(allowFromNotification: boolean): NoticeButton[] {
  const allow: NoticeButton[] = allowFromNotification ? [{ choice: 'allow', text: 'Allow' }] : []
  return [...allow, { choice: 'deny', text: 'Deny' }, { choice: 'open', text: 'Open' }]
}

/**
 * What a press of a button does. While Windows is locked, no button answers the
 * card: the room only opens, and the card waits for you.
 */
export function noticeAction(buttons: NoticeButton[], index: number, locked: boolean): NoticeChoice {
  const choice = buttons[index]?.choice ?? 'open'
  return locked ? 'open' : choice
}
