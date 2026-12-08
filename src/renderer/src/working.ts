// Who is at work where: for the green lamp next to a room or a topic.

import { listNames } from '../../shared/labels'
import type { LiveTurn } from '../../shared/types'

/** The names of the AIs at work in a topic, or in one of its rooms, each once. */
export function workingNames(turns: LiveTurn[], topicId: string, roomId?: string): string[] {
  const names = turns.filter((t) => t.topicId === topicId && (roomId === undefined || t.roomId === roomId)).map((t) => t.personaName)
  return [...new Set(names)]
}

/** “Mira is at work”, “Mira and Kim are at work” */
export function workingLabel(names: string[]): string {
  return `${listNames(names)} ${names.length === 1 ? 'is' : 'are'} at work`
}
