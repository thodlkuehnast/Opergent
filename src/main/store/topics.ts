// Topics live in data/topics/<id>/ with topic.md, DECISIONS.md and rooms/. The id
// is random and never changes, so renaming a topic moves no folder.
// Each room has a folder with room.md (name and participants) and its log files.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Room, RoomInput, Topic, TopicIconChoice, TopicInput } from '../../shared/types'
import { isValidId, randomId, slugify, uniqueId } from '../../shared/ids'
import { cleanRules, isTopicRule } from '../../shared/rules'
import { DEFAULT_CIRCLES, DEFAULT_INTER_ROOM_ROUNDS, DEFAULT_REACTIONS, interRoomRounds, MAX_CIRCLES, MAX_REACTIONS } from '../../shared/defaults'
import { iconColor, iconIdeas, isIconName } from '../../shared/topicIcons'
import { asBoolean, asString, asStringList, parseMarkdown, stringifyMarkdown, trimBlankLines } from './frontmatter'
import {
  exists,
  isInside,
  listSubdirectories,
  localIso,
  readTextIfExists,
  realPath,
  renameWithRetry,
  stamp,
  withLock,
  writeFileAtomic
} from './fsutil'
import type { Layout } from './layout'
import { workFolderProblem, type ProtectedFolder } from './protect'

export const MAIN_ROOM_ID = 'main'
export const MAIN_ROOM_NAME = 'Main room'

export function topicDir(layout: Layout, id: string): string {
  return path.join(layout.topics, id)
}

/** topic.md: changes to it come one after the other, so that none gets lost. */
function topicFile(layout: Layout, id: string): string {
  return path.resolve(topicDir(layout, id), 'topic.md')
}

/**
 * Runs fn while no other change to topic.md runs: a topic that is archived or
 * deleted meanwhile does not come back with a late change, such as its icon.
 */
export function withTopicLock<T>(layout: Layout, id: string, fn: () => Promise<T>): Promise<T> {
  return withLock(topicFile(layout, id), fn)
}

export function roomDir(layout: Layout, topicId: string, roomId: string): string {
  return path.join(layout.topics, topicId, 'rooms', roomId)
}

export function topicToMarkdown(t: Topic): string {
  const data = {
    id: t.id,
    title: t.title,
    participants: t.participants,
    former_participants: t.formerParticipants,
    black_box: t.blackBox,
    work_folder: t.workFolder,
    always_allowed: t.alwaysAllowed,
    ...(t.interRoom ? { inter_room: true } : {}),
    ...(t.interRoomRounds !== DEFAULT_INTER_ROOM_ROUNDS ? { inter_room_rounds: t.interRoomRounds ?? 'unlimited' } : {}),
    icon: t.icon,
    ...(t.icon ? { icon_color: t.iconColor, icon_by: t.iconBy, ...(t.iconIdeas.length ? { icon_ideas: t.iconIdeas } : {}) } : {}),
    created: t.created
  }
  return stringifyMarkdown(data, t.description)
}

export function markdownToTopic(id: string, text: string): Topic {
  const { data, body } = parseMarkdown(text)
  const participants = asStringList(data.participants).filter(isValidId)
  const icon = asString(data.icon).trim()
  return {
    id,
    title: asString(data.title) || id,
    description: trimBlankLines(body),
    participants,
    formerParticipants: asStringList(data.former_participants).filter((p) => isValidId(p) && !participants.includes(p)),
    blackBox: asBoolean(data.black_box, false),
    workFolder: asString(data.work_folder),
    alwaysAllowed: cleanRules(Array.isArray(data.always_allowed) ? data.always_allowed : [], isTopicRule),
    interRoom: asBoolean(data.inter_room, false),
    interRoomRounds: interRoomRounds(data.inter_room_rounds),
    icon,
    iconColor: icon ? iconColor(data.icon_color) : '',
    iconBy: !icon ? '' : data.icon_by === 'you' ? 'you' : 'archivist',
    // An idea of a name that no icon has any more stays out; the icon itself stays, the window shows the letter then.
    iconIdeas: icon ? iconIdeas(asStringList(data.icon_ideas), icon) : [],
    created: asString(data.created)
  }
}

function roomToMarkdown(r: Room): string {
  const data = {
    id: r.id,
    name: r.name,
    main_room: r.isMain,
    participants: r.isMain ? 'all' : r.participants,
    ...(r.summary ? { summary: r.summary } : {}),
    ...(r.reactions !== DEFAULT_REACTIONS ? { reactions: r.reactions } : {}),
    ...(Object.keys(r.reactionsBy).length ? { reactions_by: r.reactionsBy } : {}),
    ...(r.circle ? { circle: true } : {}),
    // The order is kept when it is not the order of the participants, also while the circle is off.
    ...(r.circleOrder.join(' ') !== r.participants.join(' ') ? { circle_order: r.circleOrder } : {}),
    ...(r.circleOut.length ? { circle_out: r.circleOut } : {}),
    ...(r.circles !== DEFAULT_CIRCLES ? { circles: r.circles } : {}),
    created: r.created
  }
  return stringifyMarkdown(data, '')
}

/** How many times a circle goes round, from a file or the window: a whole number from 1 to the most a room allows. */
function circleCount(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isInteger(n) && n >= 1 && n <= MAX_CIRCLES ? n : null
}

/** The order of the circle: the AIs of the room in the order given, then the others in the order of the room. */
export function circleOrderOf(order: string[], participants: string[]): string[] {
  const listed = [...new Set(order)].filter((id) => participants.includes(id))
  return [...listed, ...participants.filter((id) => !listed.includes(id))]
}

/** The circle of a room for these participants: the order and the AIs that sit out, each once and only the ones in the room. */
function circleFor(room: Pick<Room, 'circleOrder' | 'circleOut'>, participants: string[]): Pick<Room, 'circleOrder' | 'circleOut'> {
  return { circleOrder: circleOrderOf(room.circleOrder, participants), circleOut: [...new Set(room.circleOut)].filter((id) => participants.includes(id)) }
}

/** A number of reaction rounds from a file or the window: a whole number from 0 to the most a room allows. */
function reactionCount(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isInteger(n) && n >= 0 && n <= MAX_REACTIONS ? n : null
}

/** The numbers of single AIs of the room; the ones equal to the number for every AI are left out. */
function reactionsByOf(value: unknown, participants: string[], all: number): Record<string, number> {
  const by: Record<string, number> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return by
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const n = reactionCount(raw)
    if (n !== null && n !== all && participants.includes(id)) by[id] = n
  }
  return by
}

function markdownToRoom(id: string, text: string, topic: Topic, hasMemory: boolean): Room {
  const { data } = parseMarkdown(text)
  const isMain = asBoolean(data.main_room, id === MAIN_ROOM_ID)
  const participants = isMain ? [...topic.participants] : asStringList(data.participants).filter(isValidId)
  const summary = asString(data.summary)
  const reactions = reactionCount(data.reactions) ?? DEFAULT_REACTIONS
  return {
    id,
    name: asString(data.name) || id,
    isMain,
    participants,
    hasMemory,
    // Only a participant of the room can sum up.
    summary: participants.includes(summary) ? summary : '',
    reactions,
    reactionsBy: reactionsByOf(data.reactions_by, participants, reactions),
    circle: asBoolean(data.circle, false),
    ...circleFor({ circleOrder: asStringList(data.circle_order), circleOut: asStringList(data.circle_out) }, participants),
    circles: circleCount(data.circles) ?? DEFAULT_CIRCLES,
    created: asString(data.created)
  }
}

export interface TopicDeps {
  /** Ids of all existing personas. */
  personaIds: string[]
  /** The folders no AI may reach; a work folder may neither lie in one nor hold one. */
  protect: ProtectedFolder[]
}

/** Persona ids from the window; ids of personas that no longer exist are left out. */
function cleanIds(raw: unknown, deps: TopicDeps): string[] {
  const list = Array.isArray(raw) ? raw : []
  const result: string[] = []
  for (const value of list) {
    if (typeof value === 'string' && deps.personaIds.includes(value) && !result.includes(value)) result.push(value)
  }
  return result
}

function cleanParticipants(raw: unknown, deps: TopicDeps): string[] {
  const list = Array.isArray(raw) ? raw : []
  const result: string[] = []
  for (const value of list) {
    if (typeof value !== 'string' || !isValidId(value)) throw new Error('Invalid persona in the participant list.')
    if (!deps.personaIds.includes(value)) throw new Error(`The persona “${value}” does not exist.`)
    if (!result.includes(value)) result.push(value)
  }
  return result
}

/** An icon from the window: one of the icons by name, in a color. */
function iconChoice(raw: unknown): TopicIconChoice | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object') throw new Error('Invalid icon.')
  const r = raw as Record<string, unknown>
  const name = asString(r.name).trim()
  if (!isIconName(name)) throw new Error(`There is no icon “${name}”.`)
  const color = iconColor(r.color)
  if (!color) throw new Error('Invalid color of the icon.')
  return { name, color, by: r.by === 'archivist' ? 'archivist' : 'you', ideas: iconIdeas(r.ideas, name) }
}

/** A topic with this icon. */
function withIcon(topic: Topic, icon: TopicIconChoice): Topic {
  return { ...topic, icon: icon.name, iconColor: icon.color, iconBy: icon.by, iconIdeas: iconIdeas(icon.ideas, icon.name) }
}

export function normalizeTopicInput(raw: unknown, deps: TopicDeps): TopicInput {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid topic data.')
  const r = raw as Record<string, unknown>
  const title = asString(r.title).trim()
  if (!title) throw new Error('Please give the topic a title.')
  if (title.length > 80) throw new Error('The title is too long (80 characters at most).')
  const participants = cleanParticipants(r.participants, deps)
  return {
    title,
    description: trimBlankLines(asString(r.description)),
    participants,
    formerParticipants: cleanIds(r.formerParticipants, deps).filter((p) => !participants.includes(p)),
    deleteData: cleanIds(r.deleteData, deps).filter((p) => !participants.includes(p)),
    blackBox: r.blackBox === true,
    workFolder: asString(r.workFolder).trim(),
    alwaysAllowed: cleanRules(r.alwaysAllowed, isTopicRule),
    interRoom: r.interRoom === true,
    interRoomRounds: interRoomRounds(r.interRoomRounds),
    ...(r.iconChoice !== undefined && r.iconChoice !== null ? { iconChoice: iconChoice(r.iconChoice) } : {})
  }
}

/** Checks a chosen work folder and creates it if needed. Returns the absolute path. */
async function prepareWorkFolder(layout: Layout, chosen: string, fallback: string, protect: ProtectedFolder[]): Promise<string> {
  const folder = chosen ? chosen : fallback
  if (!path.isAbsolute(folder)) throw new Error('The work folder must be a full path.')
  const resolved = path.resolve(folder)
  // Also through a link: the folder as it is named and where it really leads.
  const problem = await workFolderProblem(resolved, protect)
  if (problem) throw new Error(problem)
  const real = await realPath(resolved)
  if (isInside(layout.blank, resolved) || isInside(await realPath(layout.blank), real)) {
    throw new Error('The work folder may not be the empty folder of the black box AIs.')
  }
  await fs.mkdir(resolved, { recursive: true })
  return resolved
}

export async function listTopics(layout: Layout): Promise<Topic[]> {
  const topics: Topic[] = []
  for (const id of await listSubdirectories(layout.topics)) {
    if (!isValidId(id)) continue
    const text = await readTextIfExists(path.join(topicDir(layout, id), 'topic.md'))
    if (text === null) continue
    try {
      topics.push(markdownToTopic(id, text))
    } catch (err) {
      console.warn(`Skipping the invalid topic.md of ${id}:`, err)
    }
  }
  return topics.sort((a, b) => a.title.localeCompare(b.title, 'en'))
}

export async function getTopic(layout: Layout, id: string): Promise<Topic> {
  if (!isValidId(id)) throw new Error('Invalid topic ID.')
  const text = await readTextIfExists(path.join(topicDir(layout, id), 'topic.md'))
  if (text === null) throw new Error(`The topic “${id}” does not exist.`)
  return markdownToTopic(id, text)
}

export async function saveTopic(layout: Layout, topic: Topic): Promise<void> {
  await writeFileAtomic(path.join(topicDir(layout, topic.id), 'topic.md'), topicToMarkdown(topic))
}

export async function createTopic(layout: Layout, raw: unknown, deps: TopicDeps): Promise<Topic> {
  const input = normalizeTopicInput(raw, deps)
  const id = randomId(await listSubdirectories(layout.topics))
  const workFolder = await prepareWorkFolder(layout, input.workFolder, path.join(layout.workRoot, id), deps.protect)
  const blank: Topic = {
    id,
    title: input.title,
    description: input.description,
    participants: input.participants,
    formerParticipants: [],
    blackBox: input.blackBox,
    workFolder,
    alwaysAllowed: input.alwaysAllowed,
    interRoom: input.interRoom,
    interRoomRounds: input.interRoomRounds,
    icon: '',
    iconColor: '',
    iconBy: '',
    iconIdeas: [],
    created: localIso()
  }
  const topic = input.iconChoice ? withIcon(blank, input.iconChoice) : blank
  const dir = topicDir(layout, id)
  await fs.mkdir(path.join(dir, 'rooms'), { recursive: true })
  await saveTopic(layout, topic)
  await writeFileAtomic(path.join(dir, 'DECISIONS.md'), '# Decisions\n\n')
  return topic
}

export interface ParticipantChange {
  added: string[]
  removed: string[]
}

export function diffParticipants(before: string[], after: string[]): ParticipantChange {
  return {
    added: after.filter((id) => !before.includes(id)),
    removed: before.filter((id) => !after.includes(id))
  }
}

export interface TopicUpdate {
  topic: Topic
  change: ParticipantChange
  /** Former participants whose memory and sessions in the topic are to be deleted. */
  deleteData: string[]
}

/**
 * Saves a topic. A participant that leaves becomes a former participant when
 * hasData says it left something behind, so nothing is lost by accident; its
 * data goes only when deleteData names it.
 */
export async function updateTopic(
  layout: Layout,
  id: string,
  raw: unknown,
  deps: TopicDeps,
  hasData: (personaId: string) => Promise<boolean>
): Promise<TopicUpdate> {
  if (!isValidId(id)) throw new Error('Invalid topic ID.')
  return withTopicLock(layout, id, () => updateTopicNow(layout, id, raw, deps, hasData))
}

async function updateTopicNow(
  layout: Layout,
  id: string,
  raw: unknown,
  deps: TopicDeps,
  hasData: (personaId: string) => Promise<boolean>
): Promise<TopicUpdate> {
  const current = await getTopic(layout, id)
  const input = normalizeTopicInput(raw, deps)
  const workFolder =
    input.workFolder && path.resolve(input.workFolder) !== path.resolve(current.workFolder)
      ? await prepareWorkFolder(layout, input.workFolder, current.workFolder, deps.protect)
      : current.workFolder
  const known = [...current.participants, ...current.formerParticipants]
  const deleteData = input.deleteData.filter((p) => known.includes(p))
  const former: string[] = []
  const keep = (p: string) => {
    if (!input.participants.includes(p) && !deleteData.includes(p) && !former.includes(p) && deps.personaIds.includes(p)) former.push(p)
  }
  for (const p of current.formerParticipants) keep(p)
  for (const p of current.participants) {
    if (input.participants.includes(p) || deleteData.includes(p)) continue
    if (input.formerParticipants.includes(p) || (await hasData(p))) keep(p)
  }
  const changed: Topic = {
    ...current,
    title: input.title,
    description: input.description,
    participants: input.participants,
    formerParticipants: former,
    workFolder,
    alwaysAllowed: input.alwaysAllowed,
    interRoom: input.interRoom,
    interRoomRounds: input.interRoomRounds
  }
  // Without an icon from the window the topic keeps its own, also one the archivist gave it meanwhile.
  const topic = input.iconChoice ? withIcon(changed, input.iconChoice) : changed
  await saveTopic(layout, topic)
  return { topic, change: diffParticipants(current.participants, topic.participants), deleteData }
}

/**
 * Gives a topic an icon. With onlyIfNone, only a topic that has none yet gets
 * it, so an icon you chose meanwhile stays. Returns the topic, or null when it
 * kept its icon.
 */
export async function setTopicIcon(layout: Layout, id: string, icon: TopicIconChoice, onlyIfNone: boolean): Promise<Topic | null> {
  if (!isValidId(id)) throw new Error('Invalid topic ID.')
  const choice = iconChoice(icon)
  if (!choice) throw new Error('Invalid icon.')
  return withTopicLock(layout, id, async () => {
    const current = await getTopic(layout, id)
    if (onlyIfNone && current.icon) return null
    const topic = withIcon(current, choice)
    await saveTopic(layout, topic)
    return topic
  })
}

/** Adds rules that every persona in the topic may use without asking. */
export async function addTopicRules(layout: Layout, id: string, rules: string[]): Promise<Topic> {
  if (!isValidId(id)) throw new Error('Invalid topic ID.')
  return withTopicLock(layout, id, async () => {
    const current = await getTopic(layout, id)
    const alwaysAllowed = cleanRules([...current.alwaysAllowed, ...rules], isTopicRule)
    const topic: Topic = { ...current, alwaysAllowed }
    await saveTopic(layout, topic)
    return topic
  })
}

/** A persona deleted for good is no former participant any more. */
export async function dropFormerParticipant(layout: Layout, id: string, personaId: string): Promise<void> {
  if (!isValidId(id)) throw new Error('Invalid topic ID.')
  await withTopicLock(layout, id, async () => {
    const current = await getTopic(layout, id)
    if (!current.formerParticipants.includes(personaId)) return
    await saveTopic(layout, { ...current, formerParticipants: current.formerParticipants.filter((p) => p !== personaId) })
  })
}

/** Archiving: the topic folder moves to data/archive/topics. The work folder stays. */
export async function archiveTopic(layout: Layout, id: string): Promise<string> {
  if (!isValidId(id)) throw new Error('Invalid topic ID.')
  return withTopicLock(layout, id, async () => {
    await getTopic(layout, id)
    const target = path.join(layout.archive, 'topics', `${id}_${stamp()}`)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await renameWithRetry(topicDir(layout, id), target)
    return target
  })
}

// ---------------------------------------------------------------- rooms

export async function listRooms(layout: Layout, topic: Topic): Promise<Room[]> {
  const base = path.join(topicDir(layout, topic.id), 'rooms')
  const rooms: Room[] = []
  for (const id of await listSubdirectories(base)) {
    if (!isValidId(id)) continue
    const text = await readTextIfExists(path.join(base, id, 'room.md'))
    if (text === null) continue
    const hasMemory = await exists(path.join(base, id, 'Memory.md'))
    try {
      rooms.push(markdownToRoom(id, text, topic, hasMemory))
    } catch (err) {
      console.warn(`Skipping the invalid room.md of ${topic.id}/${id}:`, err)
    }
  }
  return rooms.sort((a, b) => {
    if (a.isMain !== b.isMain) return a.isMain ? -1 : 1
    return a.created.localeCompare(b.created) || a.name.localeCompare(b.name, 'en')
  })
}

export async function getRoom(layout: Layout, topic: Topic, roomId: string): Promise<Room> {
  if (!isValidId(roomId)) throw new Error('Invalid room ID.')
  const dir = roomDir(layout, topic.id, roomId)
  const text = await readTextIfExists(path.join(dir, 'room.md'))
  if (text === null) throw new Error(`The room “${roomId}” does not exist.`)
  return markdownToRoom(roomId, text, topic, await exists(path.join(dir, 'Memory.md')))
}

/** Creates the main room on the first open. Returns it, and whether it is new. */
export async function ensureMainRoom(layout: Layout, topic: Topic): Promise<{ room: Room; created: boolean }> {
  const dir = roomDir(layout, topic.id, MAIN_ROOM_ID)
  const existing = await readTextIfExists(path.join(dir, 'room.md'))
  if (existing !== null) {
    return { room: markdownToRoom(MAIN_ROOM_ID, existing, topic, await exists(path.join(dir, 'Memory.md'))), created: false }
  }
  const room: Room = {
    id: MAIN_ROOM_ID,
    name: MAIN_ROOM_NAME,
    isMain: true,
    participants: [...topic.participants],
    hasMemory: false,
    summary: '',
    reactions: DEFAULT_REACTIONS,
    reactionsBy: {},
    circle: false,
    circleOrder: [...topic.participants],
    circleOut: [],
    circles: DEFAULT_CIRCLES,
    created: localIso()
  }
  await writeFileAtomic(path.join(dir, 'room.md'), roomToMarkdown(room))
  return { room, created: true }
}

export function normalizeRoomInput(raw: unknown, topic: Topic): RoomInput {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid room data.')
  const r = raw as Record<string, unknown>
  const name = asString(r.name).trim()
  if (!name) throw new Error('Please give the room a name.')
  if (name.length > 60) throw new Error('The name is too long (60 characters at most).')
  const list = Array.isArray(r.participants) ? r.participants : []
  const participants: string[] = []
  for (const value of list) {
    if (typeof value !== 'string' || !isValidId(value)) throw new Error('Invalid persona in the participant list.')
    if (!topic.participants.includes(value)) {
      throw new Error(`“${value}” is not in the topic. Invite the persona to the topic first.`)
    }
    if (!participants.includes(value)) participants.push(value)
  }
  const summary = typeof r.summary === 'string' && topic.participants.includes(r.summary) ? r.summary : ''
  return { name, participants, memory: r.memory === true, summary }
}

async function ensureRoomMemory(dir: string, name: string): Promise<void> {
  const file = path.join(dir, 'Memory.md')
  if (!(await exists(file))) await writeFileAtomic(file, `# Memory of the room ${name}\n\n`)
}

export async function createRoom(layout: Layout, topic: Topic, raw: unknown): Promise<Room> {
  const input = normalizeRoomInput(raw, topic)
  const base = path.join(topicDir(layout, topic.id), 'rooms')
  const id = uniqueId(slugify(input.name), await listSubdirectories(base), [MAIN_ROOM_ID])
  const dir = path.join(base, id)
  const room: Room = {
    id,
    name: input.name,
    isMain: false,
    participants: input.participants,
    hasMemory: input.memory,
    summary: input.participants.includes(input.summary) ? input.summary : '',
    reactions: DEFAULT_REACTIONS,
    reactionsBy: {},
    circle: false,
    circleOrder: [...input.participants],
    circleOut: [],
    circles: DEFAULT_CIRCLES,
    created: localIso()
  }
  await writeFileAtomic(path.join(dir, 'room.md'), roomToMarkdown(room))
  if (input.memory) await ensureRoomMemory(dir, room.name)
  return room
}

/**
 * How many reaction rounds the AIs of a room take after your post: one number for every AI,
 * and numbers of their own for single AIs. A new number for every AI replaces those of single AIs.
 */
export async function setRoomReactions(layout: Layout, topicId: string, roomId: string, raw: unknown): Promise<Room> {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid reaction rounds.')
  const r = raw as Record<string, unknown>
  const all = reactionCount(r.all)
  if (all === null) throw new Error(`The reaction rounds must be a whole number from 0 to ${MAX_REACTIONS}.`)
  const file = path.join(roomDir(layout, topicId, roomId), 'room.md')
  // Quick clicks on ▲▼ save one after the other, in the order of the clicks, so the last click stays.
  // The lock comes before anything is read, since reads may end in another order.
  return withLock(path.resolve(file), async () => {
    const topic = await getTopic(layout, topicId)
    const current = await getRoom(layout, topic, roomId)
    const room: Room = { ...current, reactions: all, reactionsBy: reactionsByOf(r.by, current.participants, all) }
    await writeFileAtomic(file, roomToMarkdown(room))
    return room
  })
}

/**
 * The course of a room after a post: all at once with reaction rounds, or a
 * circle, with its order, the AIs that sit out and how many times it goes
 * round. What is not given stays as it is.
 */
export async function setRoomCourse(layout: Layout, topicId: string, roomId: string, raw: unknown): Promise<Room> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid course of the room.')
  const r = raw as Record<string, unknown>
  if (r.circle !== undefined && typeof r.circle !== 'boolean') throw new Error('Invalid choice for the circle.')
  const list = (value: unknown, what: string): string[] | undefined => {
    if (value === undefined) return undefined
    if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) throw new Error(`Invalid ${what} of the circle.`)
    return value as string[]
  }
  const order = list(r.order, 'order')
  const out = list(r.out, 'list of the AIs that sit out')
  const circles = r.circles === undefined ? undefined : circleCount(r.circles)
  if (circles === null) throw new Error(`The circle goes round a whole number of times from 1 to ${MAX_CIRCLES}.`)
  const file = path.join(roomDir(layout, topicId, roomId), 'room.md')
  // The same lock as the reaction rounds and the settings of the room, so no change is lost.
  return withLock(path.resolve(file), async () => {
    const topic = await getTopic(layout, topicId)
    const current = await getRoom(layout, topic, roomId)
    const room: Room = {
      ...current,
      circle: typeof r.circle === 'boolean' ? r.circle : current.circle,
      ...circleFor({ circleOrder: order ?? current.circleOrder, circleOut: out ?? current.circleOut }, current.participants),
      circles: circles ?? current.circles
    }
    if (room.circle && room.participants.length > 0 && room.participants.every((id) => room.circleOut.includes(id))) {
      throw new Error('At least one AI of the room takes part in the circle.')
    }
    await writeFileAtomic(file, roomToMarkdown(room))
    return room
  })
}

export async function updateRoom(
  layout: Layout,
  topic: Topic,
  roomId: string,
  raw: unknown
): Promise<{ room: Room; change: ParticipantChange }> {
  const input = normalizeRoomInput(raw, topic)
  const dir = roomDir(layout, topic.id, roomId)
  const file = path.join(dir, 'room.md')
  // The same lock as the reaction rounds, so neither change is lost.
  const { current, room } = await withLock(path.resolve(file), async () => {
    const current = await getRoom(layout, topic, roomId)
    const participants = current.isMain ? [...topic.participants] : input.participants
    const room: Room = {
      ...current,
      name: current.isMain ? MAIN_ROOM_NAME : input.name,
      participants,
      hasMemory: current.hasMemory || input.memory,
      summary: participants.includes(input.summary) ? input.summary : '',
      // Numbers of AIs that left the room go with them, and so do their places in the circle.
      reactionsBy: Object.fromEntries(Object.entries(current.reactionsBy).filter(([id]) => participants.includes(id))),
      ...circleFor(current, participants)
    }
    await writeFileAtomic(file, roomToMarkdown(room))
    return { current, room }
  })
  if (input.memory) await ensureRoomMemory(dir, room.name)
  const change = current.isMain ? { added: [], removed: [] } : diffParticipants(current.participants, room.participants)
  return { room, change }
}

/** Removes personas that left the topic from all its rooms. Returns the rooms that changed. */
export async function removeFromRooms(layout: Layout, topic: Topic, removed: string[]): Promise<Room[]> {
  if (removed.length === 0) return []
  const changed: Room[] = []
  for (const listed of await listRooms(layout, topic)) {
    if (listed.isMain) continue
    const file = path.join(roomDir(layout, topic.id, listed.id), 'room.md')
    const room = await withLock(path.resolve(file), async () => {
      const room = await getRoom(layout, topic, listed.id)
      const remaining = room.participants.filter((id) => !removed.includes(id))
      if (remaining.length === room.participants.length) return null
      const updated: Room = {
        ...room,
        participants: remaining,
        summary: remaining.includes(room.summary) ? room.summary : '',
        reactionsBy: Object.fromEntries(Object.entries(room.reactionsBy).filter(([id]) => remaining.includes(id))),
        ...circleFor(room, remaining)
      }
      await writeFileAtomic(file, roomToMarkdown(updated))
      return room
    })
    if (room) changed.push(room)
  }
  return changed
}
