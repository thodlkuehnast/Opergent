// The decisions of a topic, as the AIs and you read them: DECISIONS.md
// without the comment lines with which the app finds each decision again.

const MARKER = /^<!-- \/?decision:[A-Za-z0-9_-]+ -->[ \t]*\n?/gm

/** What the AIs read: the decisions without the comment lines of the app. */
export function withoutMarkers(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(MARKER, '')
    .replace(/\n{3,}/g, '\n\n')
}
