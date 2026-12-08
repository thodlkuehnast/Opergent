// The ⓘ next to each folder of a topic in the overview Topics: what is in it,
// why it is a folder of its own, and who reaches it.

import { describe, expect, it } from 'vitest'
import { DATA_LOCK, folderInfo, folderLabel } from '../../src/renderer/src/topicFolders'
import { defaultPersonaInput } from '../../src/shared/defaults'
import type { Persona, PersonaInput, Topic, TopicFolder } from '../../src/shared/types'

const persona = (name: string, change: Partial<PersonaInput> = {}): Persona => {
  const id = name.toLowerCase()
  return { ...defaultPersonaInput(name), ...change, id, memoryPath: `personas/${id}/memory`, extra: '' }
}

const personas = [
  persona('Mira'),
  persona('Kim'),
  persona('Nova', { rights: 'write' }),
  persona('Lea', { rights: 'read' }),
  persona('Tom', { rights: 'talk' }),
  persona('Ana', { mode: 'api-chat' }),
  persona('Box', { blackBox: true }),
  persona('Old')
]

const topic = (change: Partial<Topic> = {}): Topic =>
  ({ id: 'k7qx9m2p4wza', title: 'Website', participants: [], formerParticipants: [], blackBox: false, ...change }) as Topic

const folder = (kind: TopicFolder['kind'], personaId = '', exists = true): TopicFolder => ({
  key: personaId ? `memory:${personaId}` : kind,
  kind,
  personaId,
  path: `C:\\Opergent\\${kind}`,
  exists
})

describe('the folders of a topic', () => {
  it('names each link', () => {
    expect(['work', 'data', 'backup'].map((kind) => folderLabel(folder(kind as TopicFolder['kind']), personas))).toEqual([
      'Work folder',
      'Logs and decisions',
      'Backup'
    ])
    expect(folderLabel(folder('memory', 'mira'), personas)).toBe('Mira')
    expect(folderLabel(folder('memory', 'gone'), personas)).toBe('gone')
  })

  it('says who works in the work folder, by the rights of each AI, and who does not', () => {
    const all = topic({ participants: ['mira', 'kim', 'nova', 'lea', 'tom', 'ana', 'box'] })
    const work = folderInfo(folder('work'), all, personas, [])
    expect(work.title).toBe('Work folder')
    expect(work.who).toBe(
      'You, and the AIs of the topic by their rights: Mira and Kim (read, write, commands), Nova (read, write), Lea (read). Their profiles ' +
        'set which steps need your approval first. No access: Tom (may only talk), Ana (API chat: no files), Box (black box: works in an ' +
        'empty folder).'
    )
    expect(work.why).toContain('the one folder in which the AIs of the topic work')
    expect(folderInfo(folder('work'), topic({ participants: ['tom'] }), personas, []).who).toBe('Only you. No access: Tom (may only talk).')
    expect(folderInfo(folder('work'), topic(), personas, []).who).toBe('Only you, while no AI is in the topic.')
    // In a black box topic the AIs work in an empty folder
    const box = folderInfo(folder('work'), topic({ blackBox: true, participants: ['mira'] }), personas, [])
    expect(box.who).toBe('Only you. The AIs of this black box topic work in an empty folder (`work\\blank`) and do not see this one.')
    expect(box.what[0]).toBe('Your files for the topic. The workspace shows them in the window Work folder.')
    // A folder that is gone says so
    expect(folderInfo(folder('work', '', false), all, personas, []).what).toContain('The folder is not there now.')
  })

  it('explains the folder in data and the memories, which no AI reaches with its files', () => {
    const t = topic({ participants: ['mira', 'box'], formerParticipants: ['old'] })
    const folders = [folder('work'), folder('data'), folder('memory', 'mira'), folder('memory', 'box'), folder('memory', 'old'), folder('backup')]
    const data = folderInfo(folders[1], t, personas, folders)
    expect(data.what.join(' ')).toContain('`rooms`: a folder for each room with its log (one file per month)')
    expect(data.why).toContain('none reads the answers of the others before its turn')
    expect(data.who.endsWith(DATA_LOCK)).toBe(true)

    const memory = folderInfo(folders[2], t, personas, folders)
    expect(memory.title).toBe('Memories of the AIs for this topic')
    expect(memory.why).toContain('belongs to its AI, not to the topic')
    expect(memory.who).toContain('You, and each AI only its own, through the app')
    expect(memory.who).toContain('Box is a black box and does not read its memory.')
    expect(memory.who).toContain('Old left the topic; its memory stays until × in Edit topic deletes it.')
    expect(memory.who.endsWith(DATA_LOCK)).toBe(true)
    // A black box topic: its AIs read none of it
    const box = topic({ blackBox: true, participants: ['mira'] })
    expect(folderInfo(folders[2], box, personas, folders).who).toContain('The AIs of this black box topic do not read these files')
    expect(folderInfo(folders[1], box, personas, folders).who).toContain('get only the posts of their room')
  })

  it('explains the backup, also before it has a copy of the topic', () => {
    expect(folderInfo(folder('backup'), topic(), personas, []).what[0]).toContain('The copy of this topic from the daily backup')
    expect(folderInfo(folder('backup', '', false), topic(), personas, []).what).toEqual([
      'No copy yet: no backup has run since the topic was created. Settings → Backup → Back up now makes one at once.'
    ])
    expect(folderInfo(folder('backup'), topic(), personas, []).who).toBe(`You and the app, which renews it once a day. ${DATA_LOCK}`)
  })
})
