// One entry point for everything stored on disk. Knows nothing about Electron,
// so the tests can use it directly.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import type {
  AccessId,
  AccessUsage,
  ArchivistProposal,
  ArchivistSettings,
  FileEntry,
  LogEntry,
  LogCopy,
  LogCopyRemoval,
  LogEntryKind,
  LogEvent,
  LogTail,
  MemoryFile,
  MemoryFolder,
  MemoryKind,
  MemoryTarget,
  OpenTopicResult,
  Overview,
  ParticipantData,
  Persona,
  ProviderLimits,
  Room,
  Settings,
  SupervisorSettings,
  TextFile,
  TokenTotals,
  Topic,
  TopicFolder,
  TopicIconChoice,
  TurnContextView
} from '../../shared/types'
import { ACCESS_ORDER, personaAccess } from '../../shared/agents'
import { DEFAULT_THEME, DEFAULT_USER_COLOR, DEFAULT_VOICE, isThemeChoice, isVoiceChoice } from '../../shared/defaults'
import { totalTokens } from '../../shared/labels'
import { isValidId } from '../../shared/ids'
import { normalizeNewlines } from './frontmatter'
import { deleteFolder, exists, isDirectory, listSubdirectories, localIso, readTextIfExists, withLock, writeFileAtomic } from './fsutil'
import { DEFAULT_RULES, ensureLayout, layoutFor, type Layout } from './layout'
import { protectedFolderOf, protectedFolders, protectedFolderWithin, workFolderProblem, type ProtectedFolder } from './protect'
import * as personas from './personas'
import * as topics from './topics'
import { appendEntry, entriesUntil, findEntry, hasRoomNote, monthLabel, newEntryId, readEntries, readTail, replaceAccess, setKeywords } from './log'
import { findChatCopy, removeChatCopy } from './chatcopy'
import { addDecision, pinnedIds, removeDecision, replaceDecisionTexts, withoutMarkers } from './decisions'
import { removeSessions, sessionPersonas } from './sessions'
import { listFolder, readTextFile, resolveReallyInside, writeTextFile } from './explorer'
import { readFileAt, readFileHistory, withHistory, type HistoryAuthor, type HistoryScope, type HistoryStep } from './history'
import { addNote, changedNoteEntryText, changeNote, corePath, keepLineEnds, MEMORY_TARGETS, noteDate, noteEntryText, targetForAI } from './memory'
import { lookUpEntries, parseLookUp, type LookUpResult } from './lookup'
import { partTexts, readContextRecords, removePersonaContext } from './contextlog'
import { findModel } from '../../shared/models'
import {
  appTexts,
  cleanPassWord,
  DEFAULT_PASS,
  isTextKey,
  parseSavedTexts,
  TEXTS,
  type AppTexts,
  type SavedTexts,
  type TextDef
} from '../../shared/texts'
import {
  ARCHIVIST_ID,
  ARCHIVIST_NAME,
  appendArchivistChat,
  appendArchivistRun,
  archivistChatDir,
  archivistLogDir,
  readArchivistChat,
  readArchivistRuns,
  readArchivistSettings,
  readArchivistState,
  readRecap,
  saveArchivistSettings,
  saveArchivistState,
  saveRecap,
  type ArchivistState,
  type Recap
} from './archivist'
import {
  SUPERVISOR_ID,
  SUPERVISOR_NAME,
  appendSupervisorDecision,
  readSupervisorDecisions,
  readSupervisorSettings,
  saveSupervisorSettings,
  supervisorLogDir
} from './supervisor'

export const USER_AUTHOR = 'user'
export const APP_AUTHOR = 'app'
export const APP_NAME = 'Opergent'
const MAX_POST_LENGTH = 100_000
const COLOR = /^#[0-9a-fA-F]{6}$/
const ROOM_RULES_FILE = 'RULES.md'
const MAX_RULES_LENGTH = 200_000
/** A text of the app is a line or a paragraph; this is far more than any needs. */
const MAX_APP_TEXT_LENGTH = 8000
const MAX_NOTE_LENGTH = 2000
/** A piece of a note by which an AI names the note it changes. */
const MAX_NOTE_PIECE_LENGTH = 500
const MAX_REASON_LENGTH = 200
const MAX_DECISION_LENGTH = 4000
/** Files of the memory core an AI can read, at most. */
const MAX_CORE_FILES = 200
/**
 * The version of the data, in settings.json. 2: the turns that older versions
 * counted under the Anthropic API key by mistake are corrected.
 */
const DATA_VERSION = 2

type LogListener = (event: LogEvent) => void

/** Who changed a memory: an AI with its tools, you in the editor or with a pin, or the archivist. */
export type MemoryChanger = 'ai' | 'user' | 'archivist'

/**
 * A memory as the archivist knows it, by a key that holds everywhere:
 * persona:<persona>, topic:<topic>:<persona>, room:<topic>:<room> or decisions:<topic>.
 */
export interface ArchivistMemory {
  key: string
  kind: 'persona' | 'topic' | 'room' | 'decisions'
  /** For the archivist and its log, e.g. “the own memory of Mira”. */
  label: string
  /** Who reads it, for the archivist. */
  readers: string
  personaId: string | null
  topicId: string | null
  roomId: string | null
}

/** A text the archivist adds to a file of a persona's memory core. */
export interface CoreAddition {
  file: string
  text: string
}

/** The author of the archivist's steps in the history of the memories. */
const ARCHIVIST_AUTHOR: HistoryAuthor = { name: ARCHIVIST_NAME, email: 'archivist@opergent.local' }

export type NewEntry = Pick<LogEntry, 'kind' | 'author' | 'authorName' | 'text'> &
  Partial<
    Pick<
      LogEntry,
      'authorTitle' | 'model' | 'effort' | 'tokens' | 'limits' | 'access' | 'cost' | 'persona' | 'memory' | 'fromRoom' | 'turn' | 'proposal' | 'outcome'
    >
  >

/** A memory file and the folder whose Git history keeps it. */
interface MemoryPlace {
  file: string
  repo: string
  scope: HistoryScope
}

/** What an AI can read of its memories: its own, for the topic, of the room, the decisions and its memory core. */
export interface MemoryOverviewItem {
  name: string
  chars: number
}

/** The model and effort of the AI an entry is from, as the chat and the log show them. */
export interface AuthorLabel {
  model?: string
  effort?: string
}

export interface RoomTarget {
  topic: Topic
  room: Room
  /** Personas in the room that exist. */
  participants: Persona[]
}

export class Store {
  readonly layout: Layout
  private listeners = new Set<LogListener>()
  /** Per room: the newest entry written since the start, where a round of the AIs begins. */
  private latestEntries = new Map<string, string>()
  /** Per topic: all tokens of each AI so far, for the “Topic” line of new posts. Counted from the logs once. */
  private topicTokens = new Map<string, Promise<Map<string, number>>>()
  private memoryListeners = new Set<(key: string, by: MemoryChanger) => void>()

  /**
   * @param protect folders outside the base folder that no AI may reach: the
   *   program of the app, its folder in AppData and Claude Code's folder
   */
  constructor(
    baseFolder: string,
    private readonly protect: ProtectedFolder[] = []
  ) {
    this.layout = layoutFor(baseFolder)
  }

  /** A store for another base folder, with the same folders of the app out of reach of the AIs. */
  withBase(baseFolder: string): Store {
    return new Store(baseFolder, this.protect)
  }

  /** Every folder no AI may reach: data with the backup and the private folder, and those of the app. */
  protectedFolders(): ProtectedFolder[] {
    return protectedFolders(this.layout, this.protect)
  }

  /**
   * The protected folder a file or folder lies in, also through a link, or
   * the copy of the chat in a work folder; null when none. A persona that may
   * read the private folder gets no lock for it.
   */
  async protectedFolderOf(target: string, persona: Pick<Persona, 'privateAccess'>): Promise<ProtectedFolder | null> {
    const folders = [...this.protectedFolders(), ...(await this.chatCopies())]
    return protectedFolderOf(target, folders, persona.privateAccess ? [this.layout.privateDir] : [])
  }

  /** The work folders of all topics, archived ones too, with the folder of the topic in data as key. */
  private async allWorkFolders(): Promise<{ key: string; title: string; archived: boolean; workFolder: string }[]> {
    const found: { key: string; title: string; archived: boolean; workFolder: string }[] = []
    for (const archived of [false, true]) {
      const folder = archived ? path.join(this.layout.archive, 'topics') : this.layout.topics
      for (const name of await listSubdirectories(folder)) {
        const text = await readTextIfExists(path.join(folder, name, 'topic.md'))
        if (text === null) continue
        try {
          // An archived topic's folder is named <id>_<time>.
          const { title, workFolder } = topics.markdownToTopic(name.split('_')[0], text)
          if (workFolder) found.push({ key: archived ? `archive/${name}` : name, title, archived, workFolder })
        } catch {
          // An unreadable topic has no work folder.
        }
      }
    }
    return found
  }

  /**
   * The old copies of the chat in the work folders, which earlier versions of
   * the app wrote (see chatcopy.ts). No AI reads them while they are there: an
   * AI would see the answers the others already gave in a round in which all
   * answer at the same time. A search in the work folder may go on: the file
   * .rgignore in the copy keeps ripgrep out (see lockedReason for filters).
   */
  async chatCopies(): Promise<ProtectedFolder[]> {
    const copies: ProtectedFolder[] = []
    for (const { workFolder } of await this.allWorkFolders()) {
      const copy = await findChatCopy(workFolder)
      if (copy) copies.push({ folder: copy.folder, name: 'the old copy of the chat in the work folder' })
    }
    return copies
  }

  /** The old copies of the chat, for Settings. */
  async logCopies(): Promise<LogCopy[]> {
    const list: LogCopy[] = []
    for (const { key, title, archived, workFolder } of await this.allWorkFolders()) {
      const copy = await findChatCopy(workFolder)
      if (copy) list.push({ key, topicTitle: title, archived, folder: copy.folder, files: copy.files.length, link: copy.link })
    }
    return list
  }

  /** Removes an old copy of the chat: only the files the app wrote, and the folders they leave empty. */
  async removeLogCopy(key: string): Promise<LogCopyRemoval> {
    const target = (await this.allWorkFolders()).find((t) => t.key === key)
    if (!target) throw new Error('This topic no longer exists.')
    return removeChatCopy(target.workFolder)
  }

  /** A copy of the chat inside a folder, which a search there leaves out; null when none. */
  async chatCopyWithin(target: string): Promise<ProtectedFolder | null> {
    return protectedFolderWithin(target, await this.chatCopies())
  }

  /** Your private folder, which only a persona that may read it reaches. */
  privateFolder(): string {
    return this.layout.privateDir
  }

  /** A protected folder inside the given folder, so that a search there would go through it; null when none. */
  async protectedFolderWithin(target: string): Promise<ProtectedFolder | null> {
    return protectedFolderWithin(target, this.protectedFolders())
  }

  async init(): Promise<void> {
    for (const problem of await ensureLayout(this.layout)) console.warn(problem)
    await this.upgrade()
    // What was deleted for good but still held open by Windows last time.
    await fs.rm(this.layout.trash, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined)
  }

  /** Brings data of an older version of the app up to date, once. */
  private async upgrade(): Promise<void> {
    const version = (await this.readSettingsFile()).version
    if (typeof version === 'number' && version >= DATA_VERSION) return
    // Up to version 1, a Claude turn whose usage limits Claude Code did not
    // report counted under the Anthropic API key. The app had no way through an
    // API key then: these turns ran on the Claude subscription.
    let corrected = 0
    for (const dir of await this.allRoomFolders()) corrected += await replaceAccess(dir, 'anthropic-api', 'claude-subscription')
    if (corrected) console.info(`${corrected} earlier turns now count under the Claude subscription instead of the Anthropic API key.`)
    await withLock(path.resolve(this.layout.settingsFile), async () => {
      const next = { ...(await this.readSettingsFile()), version: DATA_VERSION }
      await writeFileAtomic(this.layout.settingsFile, `${JSON.stringify(next, null, 2)}\n`)
    })
  }

  onLogEntry(listener: LogListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Hears every change of a memory, with the key the archivist knows it by. */
  onMemoryChange(listener: (key: string, by: MemoryChanger) => void): () => void {
    this.memoryListeners.add(listener)
    return () => this.memoryListeners.delete(listener)
  }

  private memoryChanged(key: string, by: MemoryChanger): void {
    for (const listener of this.memoryListeners) {
      try {
        listener(key, by)
      } catch (err) {
        console.warn('Error in a memory listener:', err)
      }
    }
  }

  // ------------------------------------------------------------ settings

  async getSettings(): Promise<Settings> {
    return settingsFrom(await this.readSettingsFile())
  }

  /** Saves the settings that are given; the others stay as they are. */
  async saveSettings(raw: unknown): Promise<Settings> {
    const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const changes: Record<string, unknown> = {}
    if (r.userName !== undefined) {
      if (typeof r.userName !== 'string') throw new Error('Invalid name.')
      changes.userName = r.userName.trim().slice(0, 60)
    }
    if (r.userColor !== undefined) {
      if (typeof r.userColor !== 'string' || !COLOR.test(r.userColor)) throw new Error('Invalid color.')
      changes.userColor = r.userColor.toUpperCase()
    }
    if (r.voice !== undefined) {
      if (!isVoiceChoice(r.voice)) throw new Error('Invalid choice for voice input.')
      changes.voice = r.voice
    }
    if (r.notificationButtons !== undefined) {
      if (typeof r.notificationButtons !== 'boolean') throw new Error('Invalid choice for the notification buttons.')
      changes.notificationButtons = r.notificationButtons
    }
    if (r.stepSentences !== undefined) {
      if (typeof r.stepSentences !== 'boolean') throw new Error('Invalid choice for the sentence before each step.')
      changes.stepSentences = r.stepSentences
    }
    if (r.theme !== undefined) {
      if (!isThemeChoice(r.theme)) throw new Error('Invalid choice for the theme.')
      changes.theme = r.theme
    }
    return withLock(path.resolve(this.layout.settingsFile), async () => {
      const current = await this.readSettingsFile()
      const next = { ...current, version: typeof current.version === 'number' ? current.version : 1, ...changes }
      await writeFileAtomic(this.layout.settingsFile, `${JSON.stringify(next, null, 2)}\n`)
      return settingsFrom(next)
    })
  }

  private async readSettingsFile(): Promise<Record<string, unknown>> {
    const text = await readTextIfExists(this.layout.settingsFile)
    if (!text) return {}
    try {
      const parsed: unknown = JSON.parse(text)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
    } catch {
      console.warn('settings.json is invalid; using the defaults.')
      return {}
    }
  }

  private async userName(): Promise<string> {
    return (await this.getSettings()).userName || 'You'
  }

  // ------------------------------------------------------------ rules

  async getRules(): Promise<string> {
    return (await readTextIfExists(this.layout.rulesFile)) ?? DEFAULT_RULES
  }

  async saveRules(text: unknown): Promise<void> {
    if (typeof text !== 'string') throw new Error('Invalid text.')
    if (text.length > MAX_RULES_LENGTH) throw new Error('The General Rules are too long.')
    await writeFileAtomic(this.layout.rulesFile, normalizeNewlines(text).replace(/\s*$/, '\n'))
  }

  // ------------------------------------------------------------ texts of the app

  /** The texts of the app with your changes, as the AIs get them. */
  async getAppTexts(): Promise<AppTexts> {
    return appTexts(await this.getSavedTexts())
  }

  /** Your changes to the texts of the app; the file holds nothing else. */
  async getSavedTexts(): Promise<SavedTexts> {
    const text = await readTextIfExists(this.layout.textsFile)
    if (!text) return { version: 1, texts: {} }
    try {
      return parseSavedTexts(JSON.parse(text))
    } catch {
      console.warn('APP_TEXTS.json is invalid; using the texts of the app.')
      return { version: 1, texts: {} }
    }
  }

  /** Saves your text for a key, with the text of the app it replaces. Null, or the text of the app, takes yours back. */
  async saveAppText(key: unknown, text: unknown): Promise<SavedTexts> {
    if (typeof key !== 'string' || !isTextKey(key)) throw new Error('This text is not one of the app.')
    if (text !== null && typeof text !== 'string') throw new Error('Invalid text.')
    if (typeof text === 'string' && text.length > MAX_APP_TEXT_LENGTH) throw new Error('The text is too long.')
    const def: TextDef = TEXTS[key]
    const clean = text === null ? null : normalizeNewlines(text).trim()
    if (clean === '' && def.required) throw new Error('This text may not be empty.')
    return this.changeTexts((saved) => {
      if (clean === null || clean === def.text) delete saved.texts[key]
      else saved.texts[key] = { text: clean, base: def.text }
    })
  }

  /** Saves the pass word; an empty one is the app's again. */
  async savePassWord(word: unknown): Promise<SavedTexts> {
    if (typeof word !== 'string') throw new Error('Invalid pass word.')
    const clean = word.trim() ? cleanPassWord(word) : DEFAULT_PASS
    if (!clean) throw new Error('The pass word must be one line of at most 40 characters.')
    return this.changeTexts((saved) => {
      if (clean === DEFAULT_PASS) delete saved.passWord
      else saved.passWord = clean
    })
  }

  private changeTexts(change: (saved: SavedTexts) => void): Promise<SavedTexts> {
    return withLock(path.resolve(this.layout.textsFile), async () => {
      const saved = await this.getSavedTexts()
      change(saved)
      if (!Object.keys(saved.texts).length && !saved.passWord) await fs.rm(this.layout.textsFile, { force: true })
      else await writeFileAtomic(this.layout.textsFile, `${JSON.stringify(saved, null, 2)}\n`)
      return saved
    })
  }

  // ------------------------------------------------------------ personas

  listPersonas(): Promise<Persona[]> {
    return personas.listPersonas(this.layout)
  }

  /** One persona as its file says now. */
  getPersona(id: string): Promise<Persona> {
    return personas.getPersona(this.layout, id)
  }

  createPersona(raw: unknown): Promise<Persona> {
    return personas.createPersona(this.layout, raw)
  }

  async updatePersona(id: string, raw: unknown): Promise<Persona> {
    this.checkId(id)
    const before = await personas.getPersona(this.layout, id)
    const persona = await personas.updatePersona(this.layout, id, raw)
    if (persona.name !== before.name) await this.renamedPersona(before.name, persona)
    return persona
  }

  /** The headings of the memories of a renamed persona follow its name: its own and those for the topics. */
  private async renamedPersona(old: string, persona: Persona): Promise<void> {
    const author = await this.userAuthor()
    await this.renameHeading(this.personaPlace(persona), `Memory of ${old}`, `Memory of ${persona.name}`, author)
    const prefix = `${old} in the topic `
    for (const topicId of (await listSubdirectories(path.join(personas.memoryDir(this.layout, persona), 'topics'))).filter(isValidId)) {
      const place = this.topicPlace(persona, topicId)
      const heading = firstHeading((await readTextIfExists(place.file)) ?? '')
      if (heading?.startsWith(prefix)) {
        await this.renameHeading(place, heading, `${persona.name} in the topic ${heading.slice(prefix.length)}`, author)
      }
    }
  }

  /**
   * Gives a memory the heading for a new name, as a step of its history:
   * only when its heading is still the one the app wrote for the old name.
   */
  private async renameHeading(place: MemoryPlace, from: string, to: string, author: HistoryAuthor): Promise<void> {
    if (from === to || firstHeading((await readTextIfExists(place.file)) ?? '') !== from) return
    await withHistory(place.repo, place.scope, `Renamed: ${from} → ${to}`, author, () =>
      withLock(path.resolve(place.file), async () => {
        const raw = await readTextIfExists(place.file)
        const line = raw === null ? null : /^# [^\r\n]*/.exec(raw)
        if (raw === null || !line || firstHeading(raw) !== from) return
        await writeFileAtomic(place.file, `# ${to}${raw.slice(line[0].length)}`)
      })
    )
  }

  async archivePersona(id: string): Promise<void> {
    this.checkId(id)
    checkUnused(id, await topics.listTopics(this.layout))
    await personas.archivePersona(this.layout, id)
  }

  /**
   * Deletes a persona for good, with its memory, its memory for every topic
   * and its sessions. Its posts stay in the logs. Not while it is in a topic.
   */
  async deletePersona(id: string): Promise<void> {
    this.checkId(id)
    await personas.getPersona(this.layout, id)
    const all = await topics.listTopics(this.layout)
    checkUnused(id, all)
    for (const topic of all) {
      for (const room of await topics.listRooms(this.layout, topic)) {
        const dir = topics.roomDir(this.layout, topic.id, room.id)
        await removeSessions(dir, [id])
        // What it saw holds its memory too.
        await removePersonaContext(dir, id)
      }
      await topics.dropFormerParticipant(this.layout, topic.id, id)
    }
    await deleteFolder(path.join(this.layout.personas, id), this.layout.trash)
  }

  /** Adds commands a persona may always run (from "Always allow" on an approval card). */
  async addPersonaCommandRules(id: string, rules: string[]): Promise<Persona> {
    this.checkId(id)
    return personas.addCommandRules(this.layout, id, rules)
  }

  private async personaNames(): Promise<Map<string, string>> {
    return new Map((await this.listPersonas()).map((p) => [p.id, p.name]))
  }

  // ------------------------------------------------------------ topics

  listTopics(): Promise<Topic[]> {
    return topics.listTopics(this.layout)
  }

  async createTopic(raw: unknown): Promise<Topic> {
    const personaIds = (await this.listPersonas()).map((p) => p.id)
    const topic = await topics.createTopic(this.layout, raw, { personaIds, protect: this.protectedFolders() })
    for (const id of topic.participants) await personas.ensureTopicMemory(this.layout, id, topic.id, topic.title)
    return topic
  }

  async updateTopic(id: string, raw: unknown): Promise<Topic> {
    this.checkId(id)
    const all = await this.listPersonas()
    const personaIds = all.map((p) => p.id)
    const before = await topics.getTopic(this.layout, id)
    const { topic, change, deleteData } = await topics.updateTopic(this.layout, id, raw, { personaIds, protect: this.protectedFolders() }, async (personaId) =>
      hasParticipantData(await this.participantDataOf(before, [personaId]))
    )
    for (const personaId of change.added) {
      await personas.ensureTopicMemory(this.layout, personaId, topic.id, topic.title)
    }
    if (topic.title !== before.title) {
      // The headings of the memories for the topic follow its title.
      const author = await this.userAuthor()
      for (const persona of all) {
        const heading = (title: string) => `${persona.name} in the topic ${title}`
        await this.renameHeading(this.topicPlace(persona, topic.id), heading(before.title), heading(topic.title), author)
      }
    }
    const names = await this.personaNames()
    const rooms = await topics.listRooms(this.layout, topic)
    const main = rooms.find((r) => r.isMain)
    if (change.added.length || change.removed.length) {
      if (main) {
        await this.appendAppEntry(topic, main, 'room', `Topic participants changed. ${describeChange(change, names)}`)
      }
      const changedRooms = await topics.removeFromRooms(this.layout, topic, change.removed)
      for (const room of changedRooms) {
        const gone = change.removed.filter((p) => room.participants.includes(p))
        await this.appendAppEntry(
          topic,
          room,
          'room',
          `No longer in this room because they left the topic: ${gone.map((p) => names.get(p) ?? p).join(', ')}.`
        )
      }
    }
    if (deleteData.length) {
      await this.deleteParticipantData(topic, rooms, all.filter((p) => deleteData.includes(p.id)))
      if (main) {
        const who = deleteData.map((p) => names.get(p) ?? p).join(', ')
        await this.appendAppEntry(topic, main, 'room', `Memory and sessions in this topic deleted for good: ${who}. Their posts stay in the log.`)
      }
    }
    return topic
  }

  /** What the participants and former participants of a topic left behind in it. */
  async participantData(topicId: string): Promise<ParticipantData[]> {
    this.checkId(topicId)
    const topic = await topics.getTopic(this.layout, topicId)
    return this.participantDataOf(topic, [...topic.participants, ...topic.formerParticipants])
  }

  private async participantDataOf(topic: Topic, personaIds: string[]): Promise<ParticipantData[]> {
    const all = await this.listPersonas()
    const rooms = await topics.listRooms(this.layout, topic)
    const result = new Map<string, ParticipantData>()
    for (const id of personaIds) {
      const persona = all.find((p) => p.id === id)
      const memory = persona ? await topicMemoryHasContent(path.join(personas.memoryDir(this.layout, persona), 'topics', topic.id)) : false
      result.set(id, { personaId: id, memory, sessions: 0, posts: 0 })
    }
    for (const room of rooms) {
      const dir = topics.roomDir(this.layout, topic.id, room.id)
      for (const id of await sessionPersonas(dir)) {
        const data = result.get(id)
        if (data) data.sessions++
      }
      for (const entry of await readEntries(dir, Number.POSITIVE_INFINITY)) {
        const data = entry.kind === 'message' ? result.get(entry.author) : undefined
        if (data) data.posts++
      }
    }
    return [...result.values()]
  }

  /**
   * The folders of a topic, for the overview Topics: its work folder, its
   * folder in data (rooms, logs, decisions), the memory of each AI for it and
   * its copy in the backup, each with whether it is there now. A former
   * participant counts while its memory is still there.
   */
  async topicFolders(topicId: string): Promise<TopicFolder[]> {
    this.checkId(topicId)
    const topic = await topics.getTopic(this.layout, topicId)
    const all = await this.listPersonas()
    const folder = async (key: string, kind: TopicFolder['kind'], dir: string, personaId = ''): Promise<TopicFolder> => ({
      key,
      kind,
      personaId,
      path: dir,
      exists: await isDirectory(dir)
    })
    const found = [await folder('work', 'work', topic.workFolder), await folder('data', 'data', topics.topicDir(this.layout, topic.id))]
    for (const id of [...topic.participants, ...topic.formerParticipants]) {
      const persona = all.find((p) => p.id === id)
      if (!persona) continue
      const memory = await folder(`memory:${id}`, 'memory', path.join(personas.memoryDir(this.layout, persona), 'topics', topic.id), id)
      if (memory.exists || topic.participants.includes(id)) found.push(memory)
    }
    found.push(await folder('backup', 'backup', path.join(this.layout.backup, 'topics', topic.id)))
    return found
  }

  /** The full path of a folder of the topic, by its key, to open it in Explorer. */
  async topicFolderPath(topicId: string, key: string): Promise<string> {
    const found = (await this.topicFolders(topicId)).find((f) => f.key === key)
    if (!found) throw new Error('Unknown folder.')
    if (!found.exists) throw new Error('This folder does not exist.')
    return found.path
  }

  /** Deletes the memory of these personas for the topic and their sessions in its rooms. Posts stay. */
  private async deleteParticipantData(topic: Topic, rooms: Room[], gone: Persona[]): Promise<void> {
    for (const persona of gone) {
      await fs.rm(path.join(personas.memoryDir(this.layout, persona), 'topics', topic.id), { recursive: true, force: true })
    }
    for (const room of rooms) {
      await removeSessions(
        topics.roomDir(this.layout, topic.id, room.id),
        gone.map((p) => p.id)
      )
    }
  }

  /** Whether the persona is still a participant of the room (it may have left during a turn). */
  async isInRoom(topicId: string, roomId: string, personaId: string): Promise<boolean> {
    try {
      const { room } = await this.roomTarget(topicId, roomId)
      return room.participants.includes(personaId)
    } catch {
      return false
    }
  }

  async openTopic(id: string): Promise<OpenTopicResult> {
    this.checkId(id)
    const topic = await topics.getTopic(this.layout, id)
    const { room, created } = await topics.ensureMainRoom(this.layout, topic)
    if (created) {
      const names = await this.personaNames()
      const who = topic.participants.map((p) => names.get(p) ?? p)
      const text = who.length
        ? `Main room created. All participants of the topic are here: ${who.join(', ')}.`
        : 'Main room created. The topic has no personas yet.'
      await this.appendAppEntry(topic, room, 'room', text)
    }
    return { topic, rooms: await topics.listRooms(this.layout, topic) }
  }

  async archiveTopic(id: string): Promise<void> {
    this.checkId(id)
    await topics.archiveTopic(this.layout, id)
    this.topicTokens.delete(id)
  }

  /**
   * Deletes a topic for good: its rooms with their logs, sessions and memories,
   * its decisions and every persona's memory for it. The work folder stays.
   */
  async deleteTopic(id: string): Promise<void> {
    this.checkId(id)
    await topics.withTopicLock(this.layout, id, async () => {
      await topics.getTopic(this.layout, id)
      // The topic goes first, so it is gone even if a memory cannot be deleted yet.
      await deleteFolder(topics.topicDir(this.layout, id), this.layout.trash)
    })
    this.topicTokens.delete(id)
    for (const persona of await this.listPersonas()) {
      await deleteFolder(path.join(personas.memoryDir(this.layout, persona), 'topics', id), this.layout.trash)
    }
  }

  /** Adds actions every persona in the topic may always take (from "Always allow" on an approval card). */
  async addTopicRules(id: string, rules: string[]): Promise<Topic> {
    this.checkId(id)
    return topics.addTopicRules(this.layout, id, rules)
  }

  /** Gives a topic an icon; with onlyIfNone only when it has none yet. Null when it kept its icon. */
  async setTopicIcon(id: string, icon: TopicIconChoice, onlyIfNone: boolean): Promise<Topic | null> {
    this.checkId(id)
    return topics.setTopicIcon(this.layout, id, icon, onlyIfNone)
  }

  // ------------------------------------------------------------ rooms

  async listRooms(topicId: string): Promise<Room[]> {
    this.checkId(topicId)
    return topics.listRooms(this.layout, await topics.getTopic(this.layout, topicId))
  }

  async createRoom(topicId: string, raw: unknown): Promise<Room> {
    this.checkId(topicId)
    const topic = await topics.getTopic(this.layout, topicId)
    const room = await topics.createRoom(this.layout, topic, raw)
    const names = await this.personaNames()
    const who = room.participants.map((p) => names.get(p) ?? p)
    const text = who.length
      ? `Room “${room.name}” created. Participants: ${who.join(', ')}.`
      : `Room “${room.name}” created, no participants yet.`
    await this.appendAppEntry(topic, room, 'room', text)
    return room
  }

  /** How many reaction rounds the AIs of a room take after your post, for all and for single AIs. */
  async setRoomReactions(topicId: string, roomId: string, raw: unknown): Promise<Room> {
    this.checkId(topicId)
    this.checkId(roomId)
    return topics.setRoomReactions(this.layout, topicId, roomId, raw)
  }

  /** The course of a room after a post: all at once, or a circle with its order, the AIs that sit out and how many times it goes round. */
  async setRoomCourse(topicId: string, roomId: string, raw: unknown): Promise<Room> {
    this.checkId(topicId)
    this.checkId(roomId)
    return topics.setRoomCourse(this.layout, topicId, roomId, raw)
  }

  async updateRoom(topicId: string, roomId: string, raw: unknown): Promise<Room> {
    this.checkId(topicId)
    this.checkId(roomId)
    const topic = await topics.getTopic(this.layout, topicId)
    const before = await topics.getRoom(this.layout, topic, roomId)
    const { room, change } = await topics.updateRoom(this.layout, topic, roomId, raw)
    const notes: string[] = []
    if (room.name !== before.name) {
      notes.push(`Room renamed to “${room.name}”.`)
      const heading = (name: string) => `Memory of the room ${name}`
      await this.renameHeading(this.roomPlace(topic.id, room.id), heading(before.name), heading(room.name), await this.userAuthor())
    }
    if (change.added.length || change.removed.length) {
      notes.push(`Participants changed. ${describeChange(change, await this.personaNames())}`)
    }
    if (room.hasMemory && !before.hasMemory) notes.push('Room memory created.')
    if (notes.length) await this.appendAppEntry(topic, room, 'room', notes.join(' '))
    return room
  }

  /** A room with its topic and the personas in it, as a turn needs them. */
  async roomTarget(topicId: string, roomId: string): Promise<RoomTarget> {
    this.checkId(topicId)
    this.checkId(roomId)
    const topic = await topics.getTopic(this.layout, topicId)
    const room = await topics.getRoom(this.layout, topic, roomId)
    const all = await this.listPersonas()
    const participants = room.participants
      .map((id) => all.find((p) => p.id === id))
      .filter((p): p is Persona => p !== undefined)
    return { topic, room, participants }
  }

  /** Rules of a room; the AIs in the room read them. Empty when the room has none. */
  async getRoomRules(topicId: string, roomId: string): Promise<string> {
    return (await readTextIfExists(path.join(this.roomFolder(topicId, roomId), ROOM_RULES_FILE))) ?? ''
  }

  async saveRoomRules(topicId: string, roomId: string, text: unknown): Promise<string> {
    const dir = this.roomFolder(topicId, roomId)
    if (typeof text !== 'string') throw new Error('Invalid text.')
    if (text.length > MAX_RULES_LENGTH) throw new Error('The rules are too long.')
    const topic = await topics.getTopic(this.layout, topicId)
    await topics.getRoom(this.layout, topic, roomId)
    const clean = normalizeNewlines(text).replace(/\s+$/, '')
    const content = clean ? `${clean}\n` : ''
    await writeFileAtomic(path.join(dir, ROOM_RULES_FILE), content)
    return content
  }

  /** The empty folder a black box AI works in, so its folder tells it nothing. */
  async blackBoxFolder(): Promise<string> {
    await fs.mkdir(this.layout.blank, { recursive: true })
    return this.layout.blank
  }

  /** The room folder in the data folder (log, sessions.json, Memory.md). */
  roomFolder(topicId: string, roomId: string): string {
    this.checkId(topicId)
    this.checkId(roomId)
    return topics.roomDir(this.layout, topicId, roomId)
  }

  // ------------------------------------------------------------ log

  /** The end of the newest month of a room's log, for the live view below the files. */
  async logTail(topicId: string, roomId: string): Promise<LogTail | null> {
    this.checkId(topicId)
    this.checkId(roomId)
    return readTail(topics.roomDir(this.layout, topicId, roomId))
  }

  async readLog(topicId: string, roomId: string, limit = 200): Promise<LogEntry[]> {
    this.checkId(topicId)
    this.checkId(roomId)
    const safeLimit = Math.max(1, Math.min(2000, Math.floor(Number(limit) || 200)))
    const entries = await readEntries(topics.roomDir(this.layout, topicId, roomId), safeLimit)
    if (entries.some((e) => e.tokens)) {
      const { byEntry } = await this.countTopicTokens(topicId)
      for (const entry of entries) {
        const sum = byEntry.get(entry.id)
        if (sum !== undefined) entry.topicTokens = sum
      }
    }
    return entries
  }

  /**
   * All tokens of each AI in a topic, in all its rooms, in the order of time:
   * the totals now, and for each entry with tokens the total of its AI up to it.
   */
  private async countTopicTokens(topicId: string): Promise<{ totals: Map<string, number>; byEntry: Map<string, number> }> {
    const roomsDir = path.join(topics.topicDir(this.layout, topicId), 'rooms')
    const counted: { time: number; order: number; id: string; persona: string; sum: number }[] = []
    for (const roomId of await listSubdirectories(roomsDir)) {
      for (const entry of await readEntries(path.join(roomsDir, roomId), Number.POSITIVE_INFINITY)) {
        const persona = tokenOwner(entry)
        if (!entry.tokens || !persona) continue
        counted.push({ time: Date.parse(entry.time) || 0, order: counted.length, id: entry.id, persona, sum: totalTokens(entry.tokens) })
      }
    }
    counted.sort((a, b) => a.time - b.time || a.order - b.order)
    const totals = new Map<string, number>()
    const byEntry = new Map<string, number>()
    for (const item of counted) {
      const total = (totals.get(item.persona) ?? 0) + item.sum
      totals.set(item.persona, total)
      byEntry.set(item.id, total)
    }
    return { totals, byEntry }
  }

  /** The totals of a topic for new entries; counted from the logs the first time. */
  private runningTopicTokens(topicId: string): Promise<Map<string, number>> {
    let totals = this.topicTokens.get(topicId)
    if (!totals) {
      totals = this.countTopicTokens(topicId).then((counted) => counted.totals)
      // A failed count is tried again next time.
      totals.catch(() => this.topicTokens.delete(topicId))
      this.topicTokens.set(topicId, totals)
    }
    return totals
  }

  async postUserMessage(topicId: string, roomId: string, text: unknown): Promise<LogEntry> {
    this.checkId(topicId)
    this.checkId(roomId)
    if (typeof text !== 'string' || !text.trim()) throw new Error('Empty message.')
    if (text.length > MAX_POST_LENGTH) throw new Error('The message is too long.')
    const topic = await topics.getTopic(this.layout, topicId)
    const room = await topics.getRoom(this.layout, topic, roomId)
    return this.append(topic, room, {
      kind: 'message',
      author: USER_AUTHOR,
      authorName: await this.userName(),
      text: normalizeNewlines(text).trim()
    })
  }

  private appendAppEntry(topic: Topic, room: Room, kind: LogEntryKind, text: string): Promise<LogEntry> {
    return this.append(topic, room, { kind, author: APP_AUTHOR, authorName: APP_NAME, text })
  }

  /** Writes an entry of an AI turn: its post, tools, approvals, usage or a note of the app. */
  appendToRoom(topic: Topic, room: Room, partial: NewEntry): Promise<LogEntry> {
    if (partial.text.length > MAX_POST_LENGTH) {
      partial = { ...partial, text: `${partial.text.slice(0, MAX_POST_LENGTH)}\n[…cut]` }
    }
    return this.append(topic, room, { ...partial, text: normalizeNewlines(partial.text) })
  }

  /** Writes an entry to the data folder and a copy to the topic's work folder. */
  private append(topic: Topic, room: Room, partial: NewEntry): Promise<LogEntry> {
    return this.writeEntry(topic, room, newLogEntry(room, partial))
  }

  private async writeEntry(topic: Topic, room: Room, entry: LogEntry): Promise<LogEntry> {
    // The total of the AI in the topic, with this entry; the counts before it are read first.
    const owner = tokenOwner(entry)
    if (entry.tokens && owner) {
      const totals = await this.runningTopicTokens(topic.id).catch(() => null)
      if (totals) {
        const total = (totals.get(owner) ?? 0) + totalTokens(entry.tokens)
        totals.set(owner, total)
        entry.topicTokens = total
      }
    }
    // The month of the entry's own local time, e.g. "2026-12".
    const month = entry.time.slice(0, 7)
    const fileName = `${month}.md`
    const title = `Log · ${room.name} · ${topic.title} · ${monthLabel(month)}`
    // The log is only in data: no copy goes into the work folder.
    await appendEntry(path.join(topics.roomDir(this.layout, topic.id, room.id), fileName), title, entry)
    this.latestEntries.set(`${topic.id}/${room.id}`, entry.id)
    const event: LogEvent = { topicId: topic.id, roomId: room.id, entry }
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (err) {
        console.warn('Error in a log listener:', err)
      }
    }
    return entry
  }

  // ------------------------------------------------------------ explorer

  async workFolder(topicId: string): Promise<string> {
    this.checkId(topicId)
    const topic = await topics.getTopic(this.layout, topicId)
    if (!(await isDirectory(topic.workFolder))) throw new Error(`The work folder does not exist: ${topic.workFolder}`)
    return topic.workFolder
  }

  /**
   * The work folder for a turn of an AI. A work folder chosen before the lock
   * that lies in a protected folder or holds one is refused until it changes.
   */
  async aiWorkFolder(topicId: string): Promise<string> {
    const folder = await this.workFolder(topicId)
    const problem = await workFolderProblem(folder, this.protectedFolders())
    if (problem) throw new Error(`${problem} Choose another one under Edit topic.`)
    return folder
  }

  async listWorkFolder(topicId: string, relPath: string): Promise<FileEntry[]> {
    return listFolder(await this.workFolder(topicId), relPath)
  }

  async resolveWorkPath(topicId: string, relPath: string): Promise<string> {
    return resolveReallyInside(await this.workFolder(topicId), relPath)
  }

  /** A Markdown file of the work folder for the editor. */
  async readWorkText(topicId: string, relPath: string): Promise<TextFile> {
    const root = await this.workFolder(topicId)
    return readTextFile(root, relPath)
  }

  /** Saves a Markdown file of the work folder from the editor. */
  async writeWorkText(topicId: string, relPath: string, text: unknown): Promise<TextFile> {
    const root = await this.workFolder(topicId)
    return writeTextFile(root, relPath, text)
  }

  // ------------------------------------------------------------ memory

  /** The memory files of a topic: its decisions, room memories and, per participant, its memory and its memory for the topic. */
  async listMemory(topicId: string): Promise<MemoryFile[]> {
    return (await this.memoryFiles(topicId)).map(({ file }) => file)
  }

  /** A memory file for the editor; empty when it does not exist yet. */
  async readMemory(topicId: string, key: string): Promise<TextFile> {
    const { file, place } = await this.memoryFile(topicId, key)
    try {
      return { ...(await readTextFile(path.dirname(place.file), path.basename(place.file))), relPath: file.path }
    } catch (err) {
      if ((err as { code?: string }).code === 'ENOENT') return { relPath: file.path, text: '', modified: '' }
      throw err
    }
  }

  /** Saves a memory from the editor; the change becomes a step in the memory's history. */
  async writeMemory(topicId: string, key: string, text: unknown): Promise<TextFile> {
    const { file, place } = await this.memoryFile(topicId, key)
    const author = await this.userAuthor()
    const saved = await withHistory(place.repo, place.scope, 'Edited in the app', author, async () => ({
      ...(await withLock(path.resolve(place.file), () => writeTextFile(path.dirname(place.file), path.basename(place.file), text))),
      relPath: file.path
    }))
    this.memoryChanged(globalMemoryKey(topicId, file), 'user')
    return saved
  }

  private async memoryFile(topicId: string, key: unknown): Promise<{ file: MemoryFile; place: MemoryPlace }> {
    const found = (await this.memoryFiles(topicId)).find(({ file }) => file.key === key)
    if (!found) throw new Error('This memory does not exist in the topic.')
    return found
  }

  private async memoryFiles(topicId: string): Promise<{ file: MemoryFile; place: MemoryPlace }[]> {
    this.checkId(topicId)
    const topic = await topics.getTopic(this.layout, topicId)
    const rooms = await topics.listRooms(this.layout, topic)
    const all = await this.listPersonas()
    const result: { file: MemoryFile; place: MemoryPlace }[] = []
    const add = (key: string, kind: MemoryKind, owner: string, place: MemoryPlace) =>
      result.push({ file: { key, kind, owner, path: path.relative(this.layout.base, place.file) }, place })
    add('decisions', 'decisions', '', this.decisionsPlace(topic.id))
    for (const room of rooms) {
      if (room.hasMemory) add(`room:${room.id}`, 'room', room.id, this.roomPlace(topic.id, room.id))
    }
    for (const id of topic.participants) {
      const persona = all.find((p) => p.id === id)
      if (!persona) continue
      add(`persona:${id}`, 'persona', id, this.personaPlace(persona))
      add(`topic:${id}`, 'topic', id, this.topicPlace(persona, topic.id))
    }
    return result
  }

  /**
   * The folders in which a persona keeps memories, for the page Personas: its
   * own memory, its memory core, its memory for each topic, an archived one too,
   * and the memories of the rooms it kept notes in.
   */
  async memoryFolders(personaId: string): Promise<MemoryFolder[]> {
    this.checkId(personaId)
    const persona = await personas.getPersona(this.layout, personaId)
    const root = personas.memoryDir(this.layout, persona)
    const folder = (kind: MemoryFolder['kind'], key: string, label: string, dir: string, archived = false): MemoryFolder => ({
      key,
      kind,
      label,
      archived,
      path: path.relative(this.layout.data, dir).split(path.sep).join('/')
    })
    const found = [folder('own', 'own', 'Own memory', root)]
    if (await isDirectory(path.join(root, 'core'))) found.push(folder('core', 'core', 'Memory core', path.join(root, 'core')))
    // Its memory for each topic: the topics first, then the archived ones.
    const active = await topics.listTopics(this.layout)
    const titles = new Map<string, { title: string; archived: boolean }>()
    for (const [id, title] of await this.archivedTopicTitles()) titles.set(id, { title, archived: true })
    for (const t of active) titles.set(t.id, { title: t.title, archived: false })
    const forTopics = (await listSubdirectories(path.join(root, 'topics')))
      .filter(isValidId)
      .map((id) => {
        const topic = titles.get(id)
        const label = topic ? `Topic “${topic.title}”` : `Topic ${id}`
        return folder('topic', `topic:${id}`, label, path.join(root, 'topics', id), topic?.archived ?? false)
      })
      .sort((a, b) => Number(a.archived) - Number(b.archived) || a.label.localeCompare(b.label))
    found.push(...forTopics)
    for (const topic of active) {
      for (const room of await topics.listRooms(this.layout, topic)) {
        const dir = topics.roomDir(this.layout, topic.id, room.id)
        if (room.hasMemory && (await hasRoomNote(dir, persona.id))) {
          found.push(folder('room', `room:${topic.id}:${room.id}`, `Room “${room.name}” in “${topic.title}”`, dir))
        }
      }
    }
    return found
  }

  /** The titles of the archived topics, by id. */
  private async archivedTopicTitles(): Promise<Map<string, string>> {
    const titles = new Map<string, string>()
    const folder = path.join(this.layout.archive, 'topics')
    for (const name of await listSubdirectories(folder)) {
      const text = await readTextIfExists(path.join(folder, name, 'topic.md'))
      if (text === null) continue
      // An archived topic's folder is named <id>_<time>.
      const id = name.split('_')[0]
      try {
        titles.set(id, topics.markdownToTopic(id, text).title)
      } catch {
        // An unreadable topic is named by its id.
      }
    }
    return titles
  }

  /** The full path of a memory folder of the persona, by its key, to open it in Explorer. */
  async memoryFolderPath(personaId: string, key: string): Promise<string> {
    this.checkId(personaId)
    const persona = await personas.getPersona(this.layout, personaId)
    const root = personas.memoryDir(this.layout, persona)
    const [kind, ...ids] = key.split(':')
    let dir: string | null = null
    if (kind === 'own' && ids.length === 0) dir = root
    if (kind === 'core' && ids.length === 0) dir = path.join(root, 'core')
    if (kind === 'topic' && ids.length === 1 && isValidId(ids[0])) dir = path.join(root, 'topics', ids[0])
    if (kind === 'room' && ids.length === 2 && ids.every(isValidId)) dir = topics.roomDir(this.layout, ids[0], ids[1])
    if (!dir) throw new Error('Unknown memory folder.')
    if (!(await isDirectory(dir))) throw new Error('This folder does not exist any more.')
    return dir
  }

  /** The persona's own memory; its history leaves out the topics, which keep their own. */
  private personaPlace(persona: Persona): MemoryPlace {
    const dir = personas.memoryDir(this.layout, persona)
    return { file: path.join(dir, 'Memory.md'), repo: dir, scope: 'persona' }
  }

  /** The persona's memory for a topic, with a history of its own that goes when the topic data is deleted for good. */
  private topicPlace(persona: Persona, topicId: string): MemoryPlace {
    const dir = path.join(personas.memoryDir(this.layout, persona), 'topics', topicId)
    return { file: path.join(dir, 'Memory.md'), repo: dir, scope: 'all' }
  }

  private roomPlace(topicId: string, roomId: string): MemoryPlace {
    return {
      file: path.join(topics.roomDir(this.layout, topicId, roomId), 'Memory.md'),
      repo: topics.topicDir(this.layout, topicId),
      scope: 'topic'
    }
  }

  private decisionsPlace(topicId: string): MemoryPlace {
    return { file: this.decisionsFile(topicId), repo: topics.topicDir(this.layout, topicId), scope: 'topic' }
  }

  private async userAuthor(): Promise<HistoryAuthor> {
    return { name: (await this.getSettings()).userName || 'User', email: 'user@opergent.local' }
  }

  /**
   * Empties memories of a persona: its memory for one topic or, without a
   * topic, for every topic; with own also its own memory and its memory core.
   * Its sessions in those topics start new. The old text stays in the
   * history of the memories.
   */
  async clearMemory(personaId: string, options: { topicId?: string; own: boolean }): Promise<void> {
    this.checkId(personaId)
    const persona = await personas.getPersona(this.layout, personaId)
    const all = await topics.listTopics(this.layout)
    const author = await this.userAuthor()
    const root = personas.memoryDir(this.layout, persona)
    let affected = all
    if (options.topicId !== undefined) {
      this.checkId(options.topicId)
      affected = all.filter((t) => t.id === options.topicId)
      if (affected.length === 0) throw new Error('This topic does not exist.')
    }
    // Also the memories for archived topics, when it is every topic.
    const topicIds = options.topicId !== undefined ? [options.topicId] : (await listSubdirectories(path.join(root, 'topics'))).filter(isValidId)
    for (const topicId of topicIds) {
      const dir = path.join(root, 'topics', topicId)
      if (!(await exists(path.join(dir, 'Memory.md')))) continue
      const title = all.find((t) => t.id === topicId)?.title
      await withHistory(dir, 'all', 'Memory cleared', author, () =>
        emptyMemory(path.join(dir, 'Memory.md'), title ? `${persona.name} in the topic ${title}` : null)
      )
    }
    if (options.own) {
      await withHistory(root, 'persona', 'Memory cleared', author, async () => {
        await emptyMemory(path.join(root, 'Memory.md'), `Memory of ${persona.name}`)
        const core = path.join(root, 'core')
        for (const name of await fs.readdir(core).catch(() => [])) await fs.rm(path.join(core, name), { recursive: true, force: true })
      })
    }
    const what =
      options.topicId === undefined
        ? `Memory of ${persona.name} cleared: its own and for every topic. Its sessions start new.`
        : options.own
          ? `Memory of ${persona.name} cleared: its own and for this topic. Its sessions in this topic start new.`
          : `Memory of ${persona.name} for this topic cleared. Its sessions in this topic start new.`
    for (const topic of affected) {
      for (const room of await topics.listRooms(this.layout, topic)) {
        await removeSessions(topics.roomDir(this.layout, topic.id, room.id), [persona.id])
        if (room.participants.includes(persona.id)) await this.appendAppEntry(topic, room, 'room', what)
      }
    }
  }

  // ------------------------------------------------------------ the tools of the AIs

  /** The room with its topic and the persona, as long as the persona is in the room. */
  private async member(topicId: string, roomId: string, personaId: string): Promise<{ topic: Topic; room: Room; persona: Persona }> {
    const { topic, room, participants } = await this.roomTarget(topicId, roomId)
    const persona = participants.find((p) => p.id === personaId)
    if (!persona) throw new Error('You are no longer in this room.')
    return { topic, room, persona }
  }

  /** A persona that took part in the topic, also one that has left it. */
  private async formerMember(topicId: string, roomId: string, personaId: string): Promise<{ topic: Topic; room: Room; persona: Persona }> {
    const { topic, room } = await this.roomTarget(topicId, roomId)
    const persona = (await this.listPersonas()).find((p) => p.id === personaId)
    if (!persona || ![...topic.participants, ...topic.formerParticipants].includes(personaId)) throw new Error('You are not in this topic.')
    return { topic, room, persona }
  }

  /** Where a note of the persona goes. */
  private notePlace(target: MemoryTarget, topic: Topic, room: Room, persona: Persona): { place: MemoryPlace; heading: string } {
    switch (target) {
      case 'personal':
        return { place: this.personaPlace(persona), heading: `Memory of ${persona.name}` }
      case 'topic':
        return { place: this.topicPlace(persona, topic.id), heading: `${persona.name} in the topic ${topic.title}` }
      case 'room':
        return { place: this.roomPlace(topic.id, room.id), heading: `Memory of the room ${room.name}` }
    }
  }

  /**
   * A note of an AI in its own memory, its memory for the topic or the memory
   * of the room: added with the date, committed with the reason and written to
   * the log of the room.
   */
  async noteMemory(
    topicId: string,
    roomId: string,
    personaId: string,
    target: unknown,
    note: unknown,
    reason: unknown,
    options: { left?: boolean; label?: AuthorLabel } = {}
  ): Promise<LogEntry> {
    // A persona that just left keeps its last notes, only in its own memories.
    const { topic, room, persona } = options.left ? await this.formerMember(topicId, roomId, personaId) : await this.member(topicId, roomId, personaId)
    if (!MEMORY_TARGETS.includes(target as MemoryTarget)) throw new Error('Unknown memory. Use personal, topic or room.')
    const where = target as MemoryTarget
    if (where === 'room' && options.left) throw new Error('You have left this room. Use topic or personal instead.')
    if (where === 'room' && !room.hasMemory) throw new Error('This room has no memory of its own. Use topic or personal instead.')
    const text = cleanText(note, MAX_NOTE_LENGTH, 'The note')
    const why = cleanLine(reason, MAX_REASON_LENGTH, 'The reason')
    const { place, heading } = this.notePlace(where, topic, room, persona)
    const date = noteDate(localIso())
    await withHistory(place.repo, place.scope, `Note: ${why}`, personaAuthor(persona), () =>
      withLock(path.resolve(place.file), async () => {
        const before = await readTextIfExists(place.file)
        await writeFileAtomic(place.file, keepLineEnds(before, addNote(before, heading, text, date)))
      })
    )
    this.memoryChanged(
      where === 'personal' ? `persona:${persona.id}` : where === 'topic' ? `topic:${topic.id}:${persona.id}` : `room:${topic.id}:${room.id}`,
      'ai'
    )
    return this.append(topic, room, {
      kind: 'memory',
      author: persona.id,
      authorName: persona.name,
      authorTitle: persona.title || undefined,
      model: options.label?.model,
      effort: options.label?.effort,
      memory: { action: 'note', target: where },
      text: noteEntryText(where, text, why)
    })
  }

  /**
   * An AI changes a note of its own memory or of its memory for the topic: the
   * note that contains the piece is replaced by the new one, dated and in its
   * place, or removed when there is no new one. Like a note, the change is a
   * step of the history with the reason and an entry in the log of the room.
   * The memory of a room belongs to everyone in it, so its notes stay.
   */
  async changeMemoryNote(
    topicId: string,
    roomId: string,
    personaId: string,
    target: unknown,
    piece: unknown,
    note: unknown,
    reason: unknown,
    options: { left?: boolean; label?: AuthorLabel } = {}
  ): Promise<LogEntry> {
    const { topic, room, persona } = options.left ? await this.formerMember(topicId, roomId, personaId) : await this.member(topicId, roomId, personaId)
    if (target === 'room') {
      throw new Error('The memory of the room belongs to everyone in it. You can change notes only in your own memories: personal or topic.')
    }
    if (target !== 'personal' && target !== 'topic') throw new Error('Unknown memory. Use personal or topic.')
    const where: MemoryTarget = target
    const wanted = cleanLine(piece, MAX_NOTE_PIECE_LENGTH, 'The piece of the note')
    const text = note === null || note === undefined ? null : cleanText(note, MAX_NOTE_LENGTH, 'The new text')
    const why = cleanLine(reason, MAX_REASON_LENGTH, 'The reason')
    const { place } = this.notePlace(where, topic, room, persona)
    const date = noteDate(localIso())
    const message = `${text === null ? 'Removed a note' : 'Changed a note'}: ${why}`
    const before = await withHistory(place.repo, place.scope, message, personaAuthor(persona), () =>
      withLock(path.resolve(place.file), async () => {
        const raw = (await readTextIfExists(place.file)) ?? ''
        const change = changeNote(raw, wanted, text, date)
        if ('problem' in change) {
          const memory = targetForAI(where)
          if (change.problem === 'short') throw new Error('Give a longer piece of the note, at least a few words.')
          if (change.problem === 'several') throw new Error(`${change.count} notes in ${memory} contain “${wanted}”. Give a piece that only one of them contains.`)
          throw new Error(`No note in ${memory} contains “${wanted}”. Give a piece of it as it is written there; read_memory shows the memory in full.`)
        }
        await writeFileAtomic(place.file, keepLineEnds(raw, change.text))
        return change.before
      })
    )
    this.memoryChanged(where === 'personal' ? `persona:${persona.id}` : `topic:${topic.id}:${persona.id}`, 'ai')
    return this.append(topic, room, {
      kind: 'memory',
      author: persona.id,
      authorName: persona.name,
      authorTitle: persona.title || undefined,
      model: options.label?.model,
      effort: options.label?.effort,
      memory: { action: 'note', target: where, change: text === null ? 'remove' : 'replace' },
      text: changedNoteEntryText(where, before, text, why)
    })
  }

  /** What the persona can read of its memories, with their sizes. */
  async memoryOverview(topicId: string, roomId: string, personaId: string): Promise<MemoryOverviewItem[]> {
    const { topic, room, persona } = await this.member(topicId, roomId, personaId)
    const items: MemoryOverviewItem[] = []
    const size = async (file: string) => ((await readTextIfExists(file)) ?? '').length
    items.push({ name: 'personal', chars: await size(this.personaPlace(persona).file) })
    items.push({ name: 'topic', chars: await size(this.topicPlace(persona, topic.id).file) })
    if (room.hasMemory) items.push({ name: 'room', chars: await size(this.roomPlace(topic.id, room.id).file) })
    items.push({ name: 'decisions', chars: await size(this.decisionsFile(topic.id)) })
    const core = path.join(personas.memoryDir(this.layout, persona), 'core')
    for (const name of await coreFiles(core)) items.push({ name: `core/${name}`, chars: await size(path.join(core, name)) })
    return items
  }

  /** One of the persona's memories in full, or a file of its memory core. */
  async readOwnMemory(topicId: string, roomId: string, personaId: string, name: unknown): Promise<{ name: string; text: string }> {
    const { topic, room, persona } = await this.member(topicId, roomId, personaId)
    const wanted = typeof name === 'string' ? name.trim() : ''
    let file: string
    if (wanted === 'personal') file = this.personaPlace(persona).file
    else if (wanted === 'topic') file = this.topicPlace(persona, topic.id).file
    else if (wanted === 'decisions') file = this.decisionsFile(topic.id)
    else if (wanted === 'room') {
      if (!room.hasMemory) throw new Error('This room has no memory of its own.')
      file = this.roomPlace(topic.id, room.id).file
    } else {
      const rel = corePath(wanted.replace(/^core[\\/]/, ''))
      if (!rel) throw new Error(`Unknown memory “${wanted}”. Use personal, topic, room, decisions or a file of your memory core such as core/notes.md.`)
      file = path.join(personas.memoryDir(this.layout, persona), 'core', ...rel.split('/'))
      if ((await readTextIfExists(file)) === null) throw new Error(`Your memory core has no file “core/${rel}”.`)
      return { name: `core/${rel}`, text: normalizeNewlines((await readTextIfExists(file)) ?? '') }
    }
    return { name: wanted, text: normalizeNewlines((await readTextIfExists(file)) ?? '') }
  }

  /** The newest entry of a room written since the start; null before the first. */
  latestEntryId(topicId: string, roomId: string): string | null {
    return this.latestEntries.get(`${topicId}/${roomId}`) ?? null
  }

  /**
   * Earlier posts for an AI: the newest that match the words and the time,
   * oldest first. In its own room up to until, the entry its round began
   * with; rooms names other rooms of the topic to look in as well, or instead.
   */
  async lookUp(
    topicId: string,
    roomId: string,
    personaId: string,
    raw: { query?: unknown; from?: unknown; to?: unknown; limit?: unknown },
    until?: string | null,
    rooms: string[] = [roomId]
  ): Promise<LookUpResult> {
    await this.member(topicId, roomId, personaId)
    const query = parseLookUp(raw)
    const entries: LogEntry[] = []
    for (const id of rooms) {
      this.checkId(id)
      const all = await readEntries(topics.roomDir(this.layout, topicId, id), Number.POSITIVE_INFINITY)
      entries.push(...(id === roomId ? entriesUntil(all, until) : all))
    }
    // The posts of several rooms in the order they were written.
    if (rooms.length > 1) entries.sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
    return lookUpEntries(entries, query)
  }

  /**
   * A decision an AI records for the topic: it goes to DECISIONS.md, which every
   * AI of the topic reads, and to the log of the room, where you can take it
   * out again like a pinned post.
   */
  async recordDecision(topicId: string, roomId: string, personaId: string, text: unknown, label: AuthorLabel = {}): Promise<LogEntry> {
    const { topic, room, persona } = await this.member(topicId, roomId, personaId)
    const body = cleanText(text, MAX_DECISION_LENGTH, 'The decision')
    const entry = newLogEntry(room, {
      kind: 'memory',
      author: persona.id,
      authorName: persona.name,
      authorTitle: persona.title || undefined,
      model: label.model,
      effort: label.effort,
      memory: { action: 'decision' },
      text: body
    })
    // The file first: when the window learns about the entry, the decision is in it.
    await this.changeDecisions(topic.id, (t) => addDecision(t, entry, room.name), 'Decision recorded', personaAuthor(persona))
    this.memoryChanged(`decisions:${topic.id}`, 'ai')
    return this.writeEntry(topic, room, entry)
  }

  /** A post of an AI to the main room of its topic, from another room. It starts no turns there. */
  async postToMainRoom(topicId: string, roomId: string, personaId: string, text: unknown, label: AuthorLabel = {}): Promise<LogEntry> {
    const { topic, room, persona } = await this.member(topicId, roomId, personaId)
    if (room.isMain) throw new Error('You are in the main room already; your reply is posted here.')
    const body = cleanText(text, MAX_POST_LENGTH, 'The post')
    const main = (await this.openTopic(topic.id)).rooms.find((r) => r.isMain)
    if (!main) throw new Error('The topic has no main room.')
    const post = await this.append(topic, main, {
      kind: 'message',
      author: persona.id,
      authorName: persona.name,
      authorTitle: persona.title || undefined,
      model: label.model,
      effort: label.effort,
      fromRoom: room.id,
      text: body
    })
    await this.append(topic, room, {
      kind: 'tool',
      author: persona.id,
      authorName: persona.name,
      authorTitle: persona.title || undefined,
      model: label.model,
      effort: label.effort,
      text: `Wrote to the main room:\n\n${body}`
    })
    return post
  }

  /**
   * A post of an AI to another room of its topic that it takes part in, with
   * inter-room work. The engine starts the round there; the room the AI wrote
   * from keeps a line about it.
   */
  async postToRoom(
    topicId: string,
    fromRoomId: string,
    toRoomId: string,
    personaId: string,
    text: unknown,
    label: AuthorLabel = {}
  ): Promise<LogEntry> {
    const { topic, room, persona } = await this.member(topicId, fromRoomId, personaId)
    if (toRoomId === room.id) throw new Error('You are in this room already; your reply is posted here.')
    const target = (await this.listRooms(topic.id)).find((r) => r.id === toRoomId)
    if (!target || !target.participants.includes(persona.id)) throw new Error('You do not take part in that room.')
    const body = cleanText(text, MAX_POST_LENGTH, 'The post')
    const author = {
      author: persona.id,
      authorName: persona.name,
      authorTitle: persona.title || undefined,
      model: label.model,
      effort: label.effort
    }
    const post = await this.append(topic, target, { kind: 'message', ...author, fromRoom: room.id, text: body })
    await this.append(topic, room, { kind: 'tool', ...author, text: `Wrote to the room “${target.name}”:\n\n${body}` })
    return post
  }

  /**
   * What an AI got for a turn, for “What did … see?”: the instructions of the
   * app, the message, its tools and tokens, and the earlier turns of the same
   * session with the posts they led to.
   */
  async turnContext(topicId: string, roomId: string, turnId: unknown): Promise<TurnContextView> {
    this.checkId(topicId)
    this.checkId(roomId)
    if (typeof turnId !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(turnId)) throw new Error('Invalid turn.')
    const dir = topics.roomDir(this.layout, topicId, roomId)
    const records = await readContextRecords(dir)
    const record = records.find((r) => r.turn === turnId)
    if (!record) throw new Error('The app did not keep what the AI saw for this turn.')
    const before = record.session ? records.filter((r) => r.persona === record.persona && r.session === record.session && r.time < record.time) : []
    const entries = new Map((await readEntries(dir, Number.POSITIVE_INFINITY)).map((e) => [e.id, e]))
    const answer = (id: string | null) => {
      const entry = id ? entries.get(id) : undefined
      return entry?.kind === 'message' ? entry.text : null
    }
    return {
      turn: record.turn,
      personaName: record.personaName,
      provider: record.provider,
      model: findModel(record.provider, record.model)?.name ?? record.model,
      effort: record.effort,
      time: record.time,
      reason: record.reason,
      mode: record.mode,
      instructions: await partTexts(dir, record),
      update: record.update,
      prompt: record.prompt,
      tools: record.tools,
      appTools: record.appTools,
      tokens: record.tokens,
      resumed: record.resumed,
      earlier: before.map((r) => ({ time: r.time, reason: r.reason, prompt: r.prompt, answer: answer(r.entry) })),
      // The first turn of the session that the app kept went on in an older one.
      earlierMissing: record.resumed && (before[0]?.resumed ?? true)
    }
  }

  // ------------------------------------------------------------ decisions

  /** The ids of the posts pinned as decisions in a topic. */
  async pinnedDecisions(topicId: string): Promise<string[]> {
    return pinnedIds((await readTextIfExists(this.decisionsFile(topicId))) ?? '')
  }

  /** Pins a post of a room as a decision: it is added to DECISIONS.md, which every AI of the topic reads. */
  async pinDecision(topicId: string, roomId: string, entryId: unknown): Promise<string[]> {
    this.checkId(topicId)
    this.checkId(roomId)
    if (typeof entryId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(entryId)) throw new Error('Invalid post.')
    const topic = await topics.getTopic(this.layout, topicId)
    const room = await topics.getRoom(this.layout, topic, roomId)
    const entry = await findEntry(topics.roomDir(this.layout, topicId, roomId), entryId)
    const pinnable = entry && (entry.kind === 'message' || (entry.kind === 'memory' && entry.memory?.action === 'decision'))
    if (!entry || !pinnable) throw new Error('Only posts can be pinned as decisions.')
    const ids = await this.changeDecisions(topicId, (text) => addDecision(text, entry, room.name), 'Decision pinned', await this.userAuthor())
    this.memoryChanged(`decisions:${topicId}`, 'user')
    return ids
  }

  /** Takes a decision out of DECISIONS.md again. */
  async unpinDecision(topicId: string, entryId: unknown): Promise<string[]> {
    this.checkId(topicId)
    if (typeof entryId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(entryId)) throw new Error('Invalid post.')
    await topics.getTopic(this.layout, topicId)
    return this.changeDecisions(topicId, (text) => removeDecision(text, entryId), 'Decision taken out', await this.userAuthor())
  }

  private decisionsFile(topicId: string): string {
    this.checkId(topicId)
    return path.join(topics.topicDir(this.layout, topicId), 'DECISIONS.md')
  }

  private changeDecisions(topicId: string, change: (text: string) => string, message: string, author: HistoryAuthor): Promise<string[]> {
    const place = this.decisionsPlace(topicId)
    return withHistory(place.repo, place.scope, message, author, () =>
      withLock(path.resolve(place.file), async () => {
        const before = (await readTextIfExists(place.file)) ?? '# Decisions\n\n'
        const after = change(before)
        // Keep the line ends of the file, e.g. after an edit in Notepad.
        if (after !== before.replace(/\r\n?/g, '\n')) await writeFileAtomic(place.file, keepLineEnds(before, after))
        return pinnedIds(after)
      })
    )
  }

  // ------------------------------------------------------------ the archivist

  archivistSettings(): Promise<ArchivistSettings> {
    return readArchivistSettings(this.layout)
  }

  saveArchivistSettings(raw: unknown): Promise<ArchivistSettings> {
    return saveArchivistSettings(this.layout, raw)
  }

  archivistState(now: Date = new Date()): Promise<ArchivistState> {
    return readArchivistState(this.layout, now)
  }

  saveArchivistState(state: ArchivistState): Promise<void> {
    return saveArchivistState(this.layout, state)
  }

  /** Writes a run of the archivist to its log. */
  async logArchivistRun(partial: Omit<NewEntry, 'author' | 'authorName'>, now: Date = new Date()): Promise<LogEntry> {
    const entry: LogEntry = {
      id: newEntryId(now),
      time: localIso(now),
      room: '',
      keywords: [],
      author: ARCHIVIST_ID,
      authorName: ARCHIVIST_NAME,
      persona: ARCHIVIST_ID,
      ...partial
    }
    await appendArchivistRun(this.layout, entry)
    return entry
  }

  archivistRuns(limit = 20): Promise<LogEntry[]> {
    return readArchivistRuns(this.layout, limit)
  }

  // ------------------------------------------------------------ supervisor

  supervisorSettings(): Promise<SupervisorSettings> {
    return readSupervisorSettings(this.layout)
  }

  saveSupervisorSettings(raw: unknown): Promise<SupervisorSettings> {
    return saveSupervisorSettings(this.layout, raw)
  }

  /** Writes a decision of the supervisor to its log. */
  async logSupervisorDecision(partial: Omit<NewEntry, 'author' | 'authorName'>, now: Date = new Date()): Promise<LogEntry> {
    const entry: LogEntry = {
      id: newEntryId(now),
      time: localIso(now),
      room: '',
      keywords: [],
      author: SUPERVISOR_ID,
      authorName: SUPERVISOR_NAME,
      persona: SUPERVISOR_ID,
      ...partial
    }
    await appendSupervisorDecision(this.layout, entry)
    return entry
  }

  supervisorDecisions(limit = 20): Promise<LogEntry[]> {
    return readSupervisorDecisions(this.layout, limit)
  }

  /**
   * The memories the archivist looks after: those of the personas that are
   * not black boxes, in the topics that are not, with the decisions and the
   * room memories. Archived topics are left alone.
   */
  async archivistMemories(): Promise<ArchivistMemory[]> {
    const all = (await this.listPersonas()).filter((p) => !p.blackBox)
    const result: ArchivistMemory[] = all.map((p) => ({
      key: `persona:${p.id}`,
      kind: 'persona',
      label: `the own memory of ${p.name}`,
      readers: `${p.name} reads it in every topic.`,
      personaId: p.id,
      topicId: null,
      roomId: null
    }))
    for (const topic of await topics.listTopics(this.layout)) {
      if (topic.blackBox) continue
      result.push({
        key: `decisions:${topic.id}`,
        kind: 'decisions',
        label: `the decisions of the topic “${topic.title}”`,
        readers: 'Every AI in the topic reads them.',
        personaId: null,
        topicId: topic.id,
        roomId: null
      })
      for (const room of await topics.listRooms(this.layout, topic)) {
        if (!room.hasMemory) continue
        result.push({
          key: `room:${topic.id}:${room.id}`,
          kind: 'room',
          label: `the memory of the room “${room.name}” in the topic “${topic.title}”`,
          readers: `Every AI in the room “${room.name}” reads it.`,
          personaId: null,
          topicId: topic.id,
          roomId: room.id
        })
      }
      for (const id of topic.participants) {
        const persona = all.find((p) => p.id === id)
        if (!persona) continue
        result.push({
          key: `topic:${topic.id}:${persona.id}`,
          kind: 'topic',
          label: `the memory of ${persona.name} for the topic “${topic.title}”`,
          readers: `${persona.name} reads it only in this topic.`,
          personaId: persona.id,
          topicId: topic.id,
          roomId: null
        })
      }
    }
    return result
  }

  private async archivistPlace(memory: ArchivistMemory): Promise<MemoryPlace> {
    switch (memory.kind) {
      case 'persona':
        return this.personaPlace(await personas.getPersona(this.layout, memory.personaId ?? ''))
      case 'topic':
        return this.topicPlace(await personas.getPersona(this.layout, memory.personaId ?? ''), memory.topicId ?? '')
      case 'room':
        return this.roomPlace(memory.topicId ?? '', memory.roomId ?? '')
      case 'decisions':
        return this.decisionsPlace(memory.topicId ?? '')
    }
  }

  /** The text of a memory, with plain line ends; empty when the file does not exist yet. */
  async readArchivistMemory(memory: ArchivistMemory): Promise<string> {
    const place = await this.archivistPlace(memory)
    return normalizeNewlines((await readTextIfExists(place.file)) ?? '')
  }

  /** The names of the files in a persona's memory core, for the archivist. */
  async coreFileNames(personaId: string): Promise<string[]> {
    const persona = await personas.getPersona(this.layout, personaId)
    return coreFiles(path.join(personas.memoryDir(this.layout, persona), 'core'))
  }

  /**
   * The archivist's new text of a memory, with what it moved to the memory
   * core, as one step of the memory's history. Notes added at the end
   * meanwhile stay; when the memory changed in another way, nothing is
   * written and the result is null. Otherwise the sizes before and after.
   */
  async saveCondensed(
    memory: ArchivistMemory,
    before: string,
    after: string,
    how: 'condense' | 'tidy',
    core: CoreAddition[] = [],
    label: AuthorLabel = {}
  ): Promise<{ before: number; after: number } | null> {
    if (memory.kind === 'decisions') throw new Error('Decisions are shortened one by one.')
    const place = await this.archivistPlace(memory)
    const message = how === 'condense' ? 'Condensed by the archivist' : 'Tidied up by the archivist'
    const sizes = await withHistory(place.repo, place.scope, message, ARCHIVIST_AUTHOR, () =>
      withLock(path.resolve(place.file), async () => {
        const raw = await readTextIfExists(place.file)
        const current = normalizeNewlines(raw ?? '')
        const stem = normalizeNewlines(before).replace(/\s+$/, '')
        if (current.replace(/\s+$/, '') !== stem && !current.startsWith(`${stem}\n`)) return null
        // Notes that came in while the archivist worked go at the end.
        const added = current.slice(stem.length).trim()
        let next = keepHeading(before, normalizeNewlines(after).trim())
        if (added) next = `${next}\n${/^\s*[-*] /.test(added) ? '' : '\n'}${added}`
        next = `${next}\n`
        if (memory.kind === 'persona' && core.length) {
          const dir = path.join(path.dirname(place.file), 'core')
          for (const addition of core) {
            const rel = corePath(addition.file)
            if (!rel) continue
            const file = path.join(dir, ...rel.split('/'))
            const old = await readTextIfExists(file)
            const text = addition.text.trim()
            await writeFileAtomic(file, old && old.trim() ? keepLineEnds(old, `${normalizeNewlines(old).replace(/\s+$/, '')}\n\n${text}\n`) : `${text}\n`)
          }
        }
        await writeFileAtomic(place.file, keepLineEnds(raw, next))
        return { before: current.length, after: next.length }
      })
    )
    if (sizes) {
      await this.logCondensed(memory, how, sizes, label)
      this.memoryChanged(memory.key, 'archivist')
    }
    return sizes
  }

  /**
   * Shorter texts for decisions of a topic; their markers and headings stay,
   * so a pinned post stays pinned. Returns the sizes before and after, or
   * null when nothing changed.
   */
  async saveDecisionTexts(memory: ArchivistMemory, texts: Map<string, string>, label: AuthorLabel = {}): Promise<{ before: number; after: number } | null> {
    if (memory.kind !== 'decisions' || !memory.topicId) throw new Error('Not a decisions file.')
    const place = this.decisionsPlace(memory.topicId)
    const sizes = await withHistory(place.repo, place.scope, 'Decisions shortened by the archivist', ARCHIVIST_AUTHOR, () =>
      withLock(path.resolve(place.file), async () => {
        const raw = await readTextIfExists(place.file)
        if (raw === null) return null
        const current = normalizeNewlines(raw)
        const next = replaceDecisionTexts(current, texts)
        if (next === current) return null
        await writeFileAtomic(place.file, keepLineEnds(raw, next))
        return { before: withoutMarkers(current).length, after: withoutMarkers(next).length }
      })
    )
    if (sizes) {
      await this.logCondensed(memory, 'condense', sizes, label, texts.size)
      this.memoryChanged(memory.key, 'archivist')
    }
    return sizes
  }

  /** A line in the log of the room the memory belongs to; a persona's own memory belongs to no room. */
  private async logCondensed(
    memory: ArchivistMemory,
    how: 'condense' | 'tidy',
    sizes: { before: number; after: number },
    label: AuthorLabel,
    decisions = 0
  ): Promise<void> {
    if (memory.kind === 'persona' || !memory.topicId) return
    try {
      const topic = await topics.getTopic(this.layout, memory.topicId)
      const rooms = await topics.listRooms(this.layout, topic)
      const room = memory.kind === 'room' ? rooms.find((r) => r.id === memory.roomId) : rooms.find((r) => r.isMain)
      if (!room) return
      const name = memory.personaId ? (await personas.getPersona(this.layout, memory.personaId).catch(() => null))?.name ?? memory.personaId : ''
      const what =
        memory.kind === 'room' ? 'the memory of this room' : memory.kind === 'topic' ? `the memory of ${name} for this topic` : 'the decisions of this topic'
      const head =
        memory.kind === 'decisions'
          ? `Shortened ${decisions === 1 ? 'a decision' : `${decisions} decisions`} of this topic`
          : how === 'condense'
            ? `Condensed ${what}`
            : `Removed what was noted twice in ${what}`
      const count = (n: number) => n.toLocaleString('en-US')
      const where = memory.kind === 'decisions' ? 'The posts stay in the log, the earlier text in the history of the decisions.' : 'The earlier text is in the history of the memory.'
      await this.append(topic, room, {
        kind: 'memory',
        author: ARCHIVIST_ID,
        authorName: ARCHIVIST_NAME,
        model: label.model,
        effort: label.effort,
        memory: { action: 'condense', target: memory.kind === 'topic' ? 'topic' : memory.kind, owner: memory.personaId ?? undefined },
        text: `${head}\n\nFrom ${count(sizes.before)} to ${count(sizes.after)} characters. ${where}`
      })
    } catch (err) {
      console.warn('Could not write the archivist’s step to the log:', err)
    }
  }

  // ------------------------------------------------------------ the chat with the archivist

  /** Your chat with the archivist since the last “New chat”, oldest first. */
  archivistChat(): Promise<LogEntry[]> {
    return readArchivistChat(this.layout)
  }

  /** A new id for a chat with the archivist. */
  newArchivistChatId(now: Date = new Date()): string {
    return newEntryId(now).replace(/^e-/, 'chat-')
  }

  /** Your message to the archivist, in the chat with the id. */
  async postToArchivistChat(chatId: string, text: unknown, now: Date = new Date()): Promise<LogEntry> {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Empty message.')
    if (text.length > MAX_POST_LENGTH) throw new Error('The message is too long.')
    return this.appendArchivistChat(chatId, { kind: 'message', author: USER_AUTHOR, authorName: await this.userName(), text: normalizeNewlines(text).trim() }, now)
  }

  /** An entry of the archivist in the chat with the id: its answer, a proposal, what became of one, or a note of the app. */
  async appendArchivistChat(chatId: string, partial: NewEntry, now: Date = new Date()): Promise<LogEntry> {
    if (!/^chat-[\w-]+$/.test(chatId)) throw new Error('Invalid chat.')
    const entry: LogEntry = { id: newEntryId(now), time: localIso(now), room: chatId, keywords: [], ...partial, text: normalizeNewlines(partial.text) }
    await appendArchivistChat(this.layout, entry)
    return entry
  }

  /** A memory the archivist looks after, by its key; null when there is none, e.g. of a black box. */
  async archivistMemory(key: string): Promise<ArchivistMemory | null> {
    return (await this.archivistMemories()).find((m) => m.key === key) ?? null
  }

  /** Where a memory or a file of its memory core is, and its path in the memory's history. */
  private async archivistFile(memory: ArchivistMemory, file: string): Promise<{ place: MemoryPlace; path: string; rel: string }> {
    const place = await this.archivistPlace(memory)
    let target = place.file
    if (file) {
      if (memory.kind !== 'persona') throw new Error('Only the own memory of a persona has a memory core.')
      const rel = corePath(file)
      if (!rel) throw new Error(`“${file}” is not a file of a memory core.`)
      target = path.join(path.dirname(place.file), 'core', ...rel.split('/'))
    }
    return { place, path: target, rel: path.relative(place.repo, target).split(path.sep).join('/') }
  }

  /** The text of a memory or of a file of a persona's memory core, with plain line ends; null for a file that does not exist. */
  async readArchivistFile(memory: ArchivistMemory, file: string): Promise<string | null> {
    const target = await this.archivistFile(memory, file)
    const raw = await readTextIfExists(target.path)
    return raw === null ? null : normalizeNewlines(raw)
  }

  /** The steps of the history of a memory or of a file of its memory core, newest first. */
  async archivistFileHistory(memory: ArchivistMemory, file: string, limit: number): Promise<HistoryStep[]> {
    const target = await this.archivistFile(memory, file)
    return readFileHistory(target.place.repo, target.rel, limit)
  }

  /** A memory or a file of its memory core as it was at a step of its history; null when it was not there. */
  async archivistFileAt(memory: ArchivistMemory, file: string, hash: string): Promise<string | null> {
    const target = await this.archivistFile(memory, file)
    const text = await readFileAt(target.place.repo, hash, target.rel)
    return text === null ? null : normalizeNewlines(text)
  }

  /**
   * Applies a change the archivist proposed in its chat, as one step of the
   * memory's history with the reason, and only when the text is still the one
   * it proposed the change for. Then a line in its logbook and, for a memory
   * of a topic, in the room. 'outdated' when the text changed meanwhile or the
   * memory is no longer the archivist's to change.
   */
  async applyArchivistProposal(proposal: ArchivistProposal, now: Date = new Date(), label: AuthorLabel = {}): Promise<'applied' | 'outdated'> {
    const memory = await this.archivistMemory(proposal.key)
    if (!memory) return 'outdated'
    const target = await this.archivistFile(memory, proposal.file)
    const trimmed = (text: string) => normalizeNewlines(text).replace(/\s+$/, '')
    const after = trimmed(proposal.after)
    if (!after) throw new Error('The archivist does not empty a memory. Use “Clear memory” for that.')
    const applied = await withHistory(target.place.repo, target.place.scope, `On your request: ${proposal.reason}`, ARCHIVIST_AUTHOR, () =>
      withLock(path.resolve(target.path), async () => {
        const raw = await readTextIfExists(target.path)
        if (trimmed(raw ?? '') !== trimmed(proposal.before)) return false
        await writeFileAtomic(target.path, keepLineEnds(raw, `${after}\n`))
        return true
      })
    )
    if (!applied) return 'outdated'
    const size = (text: string) => (memory.kind === 'decisions' ? withoutMarkers(text) : text).trim().length
    const sizes = { before: size(proposal.before), after: size(after) }
    const count = (n: number) => n.toLocaleString('en-US')
    const what = proposal.file ? `core/${corePath(proposal.file) ?? proposal.file} of ${memory.label}` : memory.label
    await this.logArchivistRun(
      {
        kind: 'system',
        model: label.model,
        effort: label.effort,
        text: `On your request: ${proposal.reason}\n- Changed ${what}: ${count(sizes.before)} → ${count(sizes.after)} characters`
      },
      now
    ).catch((err) => console.warn('Could not write the archivist’s change to its logbook:', err))
    await this.logChanged(memory, proposal.reason, sizes, label)
    this.memoryChanged(memory.key, 'archivist')
    return 'applied'
  }

  /** A line in the room a memory of a topic belongs to, for a change you asked the archivist for. */
  private async logChanged(memory: ArchivistMemory, reason: string, sizes: { before: number; after: number }, label: AuthorLabel): Promise<void> {
    if (memory.kind === 'persona' || !memory.topicId) return
    try {
      const topic = await topics.getTopic(this.layout, memory.topicId)
      const rooms = await topics.listRooms(this.layout, topic)
      const room = memory.kind === 'room' ? rooms.find((r) => r.id === memory.roomId) : rooms.find((r) => r.isMain)
      if (!room) return
      const name = memory.personaId ? (await personas.getPersona(this.layout, memory.personaId).catch(() => null))?.name ?? memory.personaId : ''
      const what =
        memory.kind === 'room' ? 'the memory of this room' : memory.kind === 'topic' ? `the memory of ${name} for this topic` : 'the decisions of this topic'
      const count = (n: number) => n.toLocaleString('en-US')
      const where = memory.kind === 'decisions' ? 'The earlier text is in the history of the decisions.' : 'The earlier text is in the history of the memory.'
      await this.append(topic, room, {
        kind: 'memory',
        author: ARCHIVIST_ID,
        authorName: ARCHIVIST_NAME,
        model: label.model,
        effort: label.effort,
        memory: { action: 'change', target: memory.kind === 'topic' ? 'topic' : memory.kind, owner: memory.personaId ?? undefined },
        text: `Changed ${what} on your request\n\n${reason}\n\nFrom ${count(sizes.before)} to ${count(sizes.after)} characters. ${where}`
      })
    } catch (err) {
      console.warn('Could not write the archivist’s change to the log:', err)
    }
  }

  /** The rooms whose posts get keywords: those of the topics that are not black boxes. */
  async archivistRooms(): Promise<{ topic: Topic; room: Room }[]> {
    const result: { topic: Topic; room: Room }[] = []
    for (const topic of await topics.listTopics(this.layout)) {
      if (topic.blackBox) continue
      for (const room of await topics.listRooms(this.layout, topic)) result.push({ topic, room })
    }
    return result
  }

  /** The archivist's recap of the earlier posts of a room, for new sessions; null when there is none. */
  readRecap(topicId: string, roomId: string): Promise<Recap | null> {
    return readRecap(this.roomFolder(topicId, roomId))
  }

  saveRecap(topicId: string, roomId: string, recap: Recap): Promise<void> {
    return saveRecap(this.roomFolder(topicId, roomId), recap)
  }

  /** Keywords for posts of a room, for “look up”. */
  setPostKeywords(topicId: string, roomId: string, keywords: Map<string, string[]>): Promise<number> {
    this.checkId(topicId)
    this.checkId(roomId)
    return setKeywords(topics.roomDir(this.layout, topicId, roomId), keywords)
  }

  // ------------------------------------------------------------ overview

  /** Topics with their rooms, the personas, and what each access used so far by the logs. */
  async overview(): Promise<Overview> {
    const all = await this.listPersonas()
    const structure: OpenTopicResult[] = []
    for (const topic of await this.listTopics()) structure.push({ topic, rooms: await topics.listRooms(this.layout, topic) })

    const usage = new Map<AccessId, AccessUsage>()
    for (const access of ACCESS_ORDER) {
      usage.set(access, { access, personas: [], tokens: noTokens(), byPersona: [], limits: null, lastUsed: null })
    }
    for (const persona of all) usage.get(personaAccess(persona))!.personas.push(persona.id)

    const limitsAt = new Map<AccessId, number>()
    // The archivist's runs and its chat count as well, and the decisions of the supervisor.
    const helpers = [archivistLogDir(this.layout), archivistChatDir(this.layout), supervisorLogDir(this.layout)]
    for (const dir of [...(await this.allRoomFolders()), ...helpers]) {
      for (const entry of await readEntries(dir, Number.POSITIVE_INFINITY)) {
        if (!entry.tokens) continue
        const personaId = tokenOwner(entry)
        const access = entry.access ?? guessAccess(entry)
        const target = usage.get(access)!
        addTokens(target.tokens, entry)
        let row = target.byPersona.find((r) => r.personaId === personaId)
        if (!row) {
          const name = all.find((p) => p.id === personaId)?.name ?? (entry.author === personaId ? entry.authorName : personaId)
          row = { personaId, name: name || 'Turns without a post', tokens: noTokens() }
          target.byPersona.push(row)
        }
        addTokens(row.tokens, entry)
        const time = Date.parse(entry.time)
        if (Number.isFinite(time)) {
          if (!target.lastUsed || time > Date.parse(target.lastUsed)) target.lastUsed = entry.time
          if (entry.limits && time >= (limitsAt.get(access) ?? 0)) {
            target.limits = entry.limits
            limitsAt.set(access, time)
          }
        }
      }
    }
    for (const item of usage.values()) item.byPersona.sort((a, b) => sum(b.tokens) - sum(a.tokens))
    return { topics: structure, personas: all, usage: [...usage.values()], counted: new Date().toISOString() }
  }

  /** The newest usage limits in the logs, of the Claude and the ChatGPT subscription. */
  async newestLimits(): Promise<ProviderLimits> {
    const found: ProviderLimits = {}
    for (const usage of (await this.overview()).usage) {
      if (!usage.limits) continue
      if (usage.access === 'claude-subscription') found.anthropic = usage.limits
      if (usage.access === 'chatgpt-subscription') found.openai = usage.limits
    }
    return found
  }

  /** Every room folder, of the topics and of the archived topics. */
  private async allRoomFolders(): Promise<string[]> {
    const folders: string[] = []
    for (const topicsFolder of [this.layout.topics, path.join(this.layout.archive, 'topics')]) {
      for (const topicId of await listSubdirectories(topicsFolder)) {
        const rooms = path.join(topicsFolder, topicId, 'rooms')
        for (const roomId of await listSubdirectories(rooms)) folders.push(path.join(rooms, roomId))
      }
    }
    return folders
  }

  private checkId(id: string): void {
    if (!isValidId(id)) throw new Error('Invalid ID.')
  }
}

function noTokens(): TokenTotals {
  return { turns: 0, input: 0, output: 0, cache: 0, cost: 0 }
}

function addTokens(target: TokenTotals, entry: LogEntry): void {
  if (!entry.tokens) return
  target.turns++
  target.input += entry.tokens.input
  target.output += entry.tokens.output
  target.cache += entry.tokens.cache
  target.cost += entry.cost ?? 0
}

function sum(t: TokenTotals): number {
  return t.input + t.output + t.cache
}

/** The AI whose tokens an entry carries: its author, or the persona of a note of the app. */
function tokenOwner(entry: LogEntry): string {
  return entry.persona ?? (entry.author !== APP_AUTHOR && entry.author !== USER_AUTHOR ? entry.author : '')
}

/** Entries from before the access was written down: only Claude subscriptions could answer then. */
function guessAccess(entry: LogEntry): AccessId {
  return entry.model && /^gpt/i.test(entry.model) ? 'chatgpt-subscription' : 'claude-subscription'
}

function hasParticipantData(list: ParticipantData[]): boolean {
  return list.some((d) => d.memory || d.sessions > 0 || d.posts > 0)
}

/** True when the persona's memory folder for a topic holds more than the empty Memory.md with its heading. */
/** The persona must have left every topic before it is archived or deleted. */
function checkUnused(personaId: string, all: Topic[]): void {
  const usedIn = all.filter((t) => t.participants.includes(personaId))
  if (usedIn.length === 0) return
  const names = usedIn.map((t) => `“${t.title}”`).join(', ')
  throw new Error(`The persona is still in ${names}. Remove it there first.`)
}

/** Empties a memory file down to its heading; without a new heading it keeps the old one. */
async function emptyMemory(file: string, heading: string | null): Promise<void> {
  await withLock(path.resolve(file), async () => {
    const before = await readTextIfExists(file)
    if (before === null) return
    const old = /^#\s.*$/m.exec(normalizeNewlines(before).split('\n', 1)[0])?.[0]
    const head = heading ? `# ${heading}` : old ?? '# Memory'
    await writeFileAtomic(file, keepLineEnds(before, `${head}\n\n`))
  })
}

async function topicMemoryHasContent(dir: string): Promise<boolean> {
  let names: string[]
  try {
    names = await fs.readdir(dir)
  } catch {
    return false
  }
  for (const name of names) {
    // The history of the memory is no content of its own.
    if (name === '.git' || name === '.gitignore') continue
    if (name !== 'Memory.md') return true
    const text = (await readTextIfExists(path.join(dir, name))) ?? ''
    const lines = normalizeNewlines(text).split('\n')
    if (lines.length && /^#\s/.test(lines[0])) lines.shift()
    if (lines.join('\n').trim()) return true
  }
  return false
}

/** A new entry of the log, with its id and time; written with writeEntry. */
function newLogEntry(room: Room, partial: NewEntry): LogEntry {
  const now = new Date()
  return { id: newEntryId(now), time: localIso(now), room: room.id, keywords: [], ...partial }
}

/** Who changed a memory, for its history. */
function personaAuthor(persona: Persona): HistoryAuthor {
  return { name: persona.name, email: `${persona.id}@opergent.local` }
}

/** Text an AI gives a tool: not empty and not too long. */
function cleanText(value: unknown, max: number, what: string): string {
  const text = typeof value === 'string' ? normalizeNewlines(value).trim() : ''
  if (!text) throw new Error(`${what} is empty.`)
  if (text.length > max) throw new Error(`${what} is too long (${max.toLocaleString('en-US')} characters at most).`)
  return text
}

/** One line an AI gives a tool, e.g. a reason. */
function cleanLine(value: unknown, max: number, what: string): string {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (!text) throw new Error(`${what} is empty.`)
  if (text.length > max) throw new Error(`${what} is too long (${max} characters at most).`)
  return text
}

/** The Markdown files of a memory core, as paths below it, at most a few levels deep. */
async function coreFiles(core: string, prefix = '', depth = 0): Promise<string[]> {
  if (depth > 3) return []
  let names: import('node:fs').Dirent[]
  try {
    names = await fs.readdir(path.join(core, prefix), { withFileTypes: true })
  } catch {
    return []
  }
  const found: string[] = []
  for (const entry of names.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (entry.name.startsWith('.')) continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) found.push(...(await coreFiles(core, rel, depth + 1)))
    else if (entry.isFile() && corePath(rel)) found.push(rel)
    if (found.length >= MAX_CORE_FILES) break
  }
  return found.slice(0, MAX_CORE_FILES)
}

function settingsFrom(data: Record<string, unknown>): Settings {
  const color = typeof data.userColor === 'string' && COLOR.test(data.userColor) ? data.userColor.toUpperCase() : DEFAULT_USER_COLOR
  return {
    userName: typeof data.userName === 'string' ? data.userName : '',
    userColor: color,
    voice: isVoiceChoice(data.voice) ? data.voice : DEFAULT_VOICE,
    notificationButtons: data.notificationButtons === true,
    stepSentences: data.stepSentences !== false,
    theme: isThemeChoice(data.theme) ? data.theme : DEFAULT_THEME
  }
}

function describeChange(change: topics.ParticipantChange, names: Map<string, string>): string {
  const name = (id: string) => names.get(id) ?? id
  const parts: string[] = []
  if (change.added.length) parts.push(`Added: ${change.added.map(name).join(', ')}.`)
  if (change.removed.length) parts.push(`Removed: ${change.removed.map(name).join(', ')}.`)
  return parts.join(' ')
}

/** The key a memory of the editor has for the archivist. */
function globalMemoryKey(topicId: string, file: MemoryFile): string {
  switch (file.kind) {
    case 'persona':
      return `persona:${file.owner}`
    case 'topic':
      return `topic:${topicId}:${file.owner}`
    case 'room':
      return `room:${topicId}:${file.owner}`
    case 'decisions':
      return `decisions:${topicId}`
  }
}

/** The text of the heading in the first line of a memory, such as “Memory of Mira”; null without one. */
function firstHeading(text: string): string | null {
  return /^# ([^\r\n]*)/.exec(text)?.[1].trim() ?? null
}

/** The first line of a memory stays its heading, also when the archivist leaves it out. */
function keepHeading(before: string, after: string): string {
  const heading = normalizeNewlines(before).split('\n', 1)[0]
  if (!/^#\s/.test(heading) || after.startsWith(heading)) return after
  const rest = /^#\s/.test(after) ? after.split('\n').slice(1).join('\n').trim() : after
  return `${heading}\n\n${rest}`
}
