// The folders of a topic in the overview Topics: what each one holds, why it
// is a folder of its own and who reaches it, for the ⓘ next to its link.

import { listNames } from '../../shared/labels'
import type { Persona, Topic, TopicFolder } from '../../shared/types'

/** What the ⓘ next to a folder says. Names of files are in `backticks`. */
export interface FolderInfo {
  /** The heading, such as “Work folder”. */
  title: string
  /** What is in it, one point per line. */
  what: string[]
  /** Why it is a folder of its own. */
  why: string
  /** Who reaches it. */
  who: string
}

/** Who reaches a folder in data, which no AI may reach. */
export const DATA_LOCK =
  'No AI reaches it with its file tools, nor with commands in a sandbox that locks it. Commands outside such a sandbox can: those you or ' +
  'the supervisor allow, those of a persona that works freely, and those Codex runs without asking.'

/** The text of a link: “Work folder”, “Logs and decisions”, the name of a persona for its memory, “Backup”. */
export function folderLabel(folder: TopicFolder, personas: Persona[]): string {
  if (folder.kind === 'work') return 'Work folder'
  if (folder.kind === 'data') return 'Logs and decisions'
  if (folder.kind === 'backup') return 'Backup'
  return personaName(folder.personaId, personas)
}

function personaName(id: string, personas: Persona[]): string {
  return personas.find((p) => p.id === id)?.name ?? id
}

/** Who works in the work folder: you, and every AI of the topic by its rights. */
function workWho(topic: Topic, personas: Persona[]): string {
  if (topic.blackBox) return 'Only you. The AIs of this black box topic work in an empty folder (`work\\blank`) and do not see this one.'
  const members = topic.participants.map((id) => personas.find((p) => p.id === id)).filter((p): p is Persona => p !== undefined)
  if (!members.length) return 'Only you, while no AI is in the topic.'
  const groups = { commands: [] as string[], write: [] as string[], read: [] as string[] }
  const without: string[] = []
  for (const p of members) {
    if (p.blackBox) without.push(`${p.name} (black box: works in an empty folder)`)
    else if (p.mode === 'api-chat') without.push(`${p.name} (API chat: no files)`)
    else if (p.rights === 'talk') without.push(`${p.name} (may only talk)`)
    else groups[p.rights].push(p.name)
  }
  const rights = [
    groups.commands.length ? `${listNames(groups.commands)} (read, write, commands)` : '',
    groups.write.length ? `${listNames(groups.write)} (read, write)` : '',
    groups.read.length ? `${listNames(groups.read)} (read)` : ''
  ].filter(Boolean)
  const parts = [
    rights.length
      ? `You, and the AIs of the topic by their rights: ${rights.join(', ')}. Their profiles set which steps need your approval first.`
      : 'Only you.'
  ]
  if (without.length) parts.push(`No access: ${without.join(', ')}.`)
  return parts.join(' ')
}

/** Who reads and changes the memories of the AIs for the topic. */
function memoryWho(topic: Topic, personas: Persona[], folders: TopicFolder[]): string {
  const ids = folders.filter((f) => f.kind === 'memory').map((f) => f.personaId)
  const parts: string[] = []
  if (topic.blackBox) {
    parts.push('You. The AIs of this black box topic do not read these files, and the archivist leaves them alone.')
  } else {
    parts.push(
      'You, and each AI only its own, through the app: it reads it with its instructions in this topic and changes it with its tools ' +
        '`remember` and `change_note`. No other AI reads it. The archivist condenses and tidies it.'
    )
    const boxes = ids
      .filter((id) => topic.participants.includes(id) && personas.find((p) => p.id === id)?.blackBox)
      .map((id) => personaName(id, personas))
    if (boxes.length === 1) parts.push(`${boxes[0]} is a black box and does not read its memory.`)
    if (boxes.length > 1) parts.push(`${listNames(boxes)} are black boxes and do not read their memories.`)
  }
  const former = ids.filter((id) => topic.formerParticipants.includes(id)).map((id) => personaName(id, personas))
  if (former.length === 1) parts.push(`${former[0]} left the topic; its memory stays until × in Edit topic deletes it.`)
  if (former.length > 1) parts.push(`${listNames(former)} left the topic; their memories stay until × in Edit topic deletes them.`)
  parts.push(DATA_LOCK)
  return parts.join(' ')
}

/** What the ⓘ next to a folder says: what is in it, why it is a folder of its own, and who reaches it. */
export function folderInfo(folder: TopicFolder, topic: Topic, personas: Persona[], folders: TopicFolder[]): FolderInfo {
  const gone = folder.exists ? [] : ['The folder is not there now.']
  if (folder.kind === 'work') {
    return {
      title: 'Work folder',
      what: [
        topic.blackBox
          ? 'Your files for the topic. The workspace shows them in the window Work folder.'
          : 'The files of the topic that you and the AIs work on, such as code, documents and downloads. The workspace shows them in the ' +
            'window Work folder.',
        ...gone
      ],
      why: topic.blackBox
        ? 'In a black box topic only you work here: the AIs work in an empty folder, so that their folder tells them nothing.'
        : 'It is the one folder in which the AIs of the topic work with their files and commands. What the app keeps of the topic, its logs, ' +
          'memories and decisions, lies in the data folder instead, out of their reach.',
      who: workWho(topic, personas)
    }
  }
  if (folder.kind === 'data') {
    return {
      title: 'Logs and decisions',
      what: [
        '`topic.md`: the settings of the topic. `DECISIONS.md`: its decisions.',
        '`rooms`: a folder for each room with its log (one file per month), `RULES.md`, `Memory.md`, `RECAP.md`, `sessions.json` (the ' +
          'session each AI continues) and, for API chat, `api-chat`.',
        '`.git`: the history of the decisions and the room memories.',
        'The sessions themselves are not here: Claude Code and Codex keep them in their own folders.',
        ...gone
      ],
      why:
        'It lies in the data folder of the app, out of reach of the AIs: none reads the answers of the others before its turn or changes the ' +
        'log, and memories and decisions change only through the tools of the app. What one AI keeps for itself lies in its own folder.',
      who: topic.blackBox
        ? 'You and the app, which writes it. The AIs of this black box topic get only the posts of their room, and the archivist leaves it ' +
          `alone. ${DATA_LOCK}`
        : 'You and the app, which writes it. The AIs get the decisions, the rules, the room memory and the recap from the app with their ' +
          'instructions; they add decisions and notes for the room only with its tools, and `look_up` searches the logs for them. The ' +
          `archivist condenses the decisions and room memories and writes the recaps. ${DATA_LOCK}`
    }
  }
  if (folder.kind === 'memory') {
    return {
      title: 'Memories of the AIs for this topic',
      what: [
        'A folder for each AI with `Memory.md`, its notes for this topic, and their history in `.git`.',
        'Its own memory, which it reads in every topic, is in `personas\\<id>\\memory`.'
      ],
      why:
        'Such a memory belongs to its AI, not to the topic, so it lies in the folder of the persona, next to its own memory. The folder of ' +
        'the topic holds what all its AIs share.',
      who: memoryWho(topic, personas, folders)
    }
  }
  return {
    title: 'Backup',
    what: folder.exists
      ? [
          'The copy of this topic from the daily backup of the data folder: its rooms, logs and decisions as they were then.',
          'The memories of the AIs for it are in `backup\\personas`, in the same places as in data.'
        ]
      : ['No copy yet: no backup has run since the topic was created. Settings → Backup → Back up now makes one at once.'],
    why: 'When a file of the topic is lost or broken, the copy from the last backup is still there. Each backup replaces the one before.',
    who: `You and the app, which renews it once a day. ${DATA_LOCK}`
  }
}
