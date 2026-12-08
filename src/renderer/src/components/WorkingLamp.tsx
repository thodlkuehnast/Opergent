// The green lamp of the AIs at work, as in the top bar: next to a room or a
// topic where an AI is thinking, with their names when you point at it. It
// follows the AIs itself, so that the list around it does not draw anew with
// every word they write.

import { useAgents } from '../agents'
import { workingLabel, workingNames } from '../working'

/** The lamp of a room, or of a whole topic without roomId. */
export function WorkingLamp({ topicId, roomId, testId }: { topicId: string; roomId?: string; testId: string }) {
  const { turns } = useAgents()
  const names = workingNames(turns, topicId, roomId)
  if (!names.length) return null
  const label = workingLabel(names)
  return <span className="pulse" role="img" aria-label={label} title={label} data-testid={testId} />
}
