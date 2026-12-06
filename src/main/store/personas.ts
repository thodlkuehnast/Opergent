// Personas live in data/personas/<id>/persona.md, their memory next to it.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { FallbackKind, Persona, PersonaInput, Provider, Rights, AuthMethod, WorkMode } from '../../shared/types'
import { DEFAULT_MODEL, PROVIDER_COLORS, defaultEffortFor } from '../../shared/models'
import { MAX_TITLE_LENGTH } from '../../shared/defaults'
export { defaultPersonaInput } from '../../shared/defaults'
import { isValidId, slugify, uniqueId } from '../../shared/ids'
import { cleanRules, isCommandRule } from '../../shared/rules'
import {
  asBoolean,
  asString,
  parseMarkdown,
  parseSections,
  stringifyMarkdown,
  trimBlankLines
} from './frontmatter'
import { exists, listSubdirectories, readTextIfExists, renameWithRetry, stamp, writeFileAtomic } from './fsutil'
import type { Layout } from './layout'

/** Ids personas may not take: the archivist comes later, the others mark you and the app in the log. */
export const RESERVED_PERSONA_IDS = ['archivist', 'user', 'app', 'archive']

/**
 * Ids a new persona does not get either: the supervisor's, in the usage of
 * the General page. A persona that has it from before keeps it.
 */
const TAKEN_BY_THE_APP = [...RESERVED_PERSONA_IDS, 'supervisor']

const PROVIDERS: Provider[] = ['anthropic', 'openai']
const MODES: WorkMode[] = ['agent', 'api-chat']
const AUTH: AuthMethod[] = ['subscription', 'api-key']
const FALLBACKS: FallbackKind[] = ['none', 'api-key', 'other-provider']
const RIGHTS: Rights[] = ['talk', 'read', 'write', 'commands']
const COLOR = /^#[0-9a-fA-F]{6}$/

const SECTION_TITLES = { task: 'Task', expertise: 'Expertise', rules: 'Rules' } as const

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

/** One line without extra spaces. */
function cleanTitle(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** Checks and cleans input that arrives from the window. */
export function normalizePersonaInput(raw: unknown): PersonaInput {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid persona data.')
  const r = raw as Record<string, unknown>
  const name = asString(r.name).trim()
  if (!name) throw new Error('Please give the persona a name.')
  if (name.length > 60) throw new Error('The name is too long (60 characters at most).')
  const title = cleanTitle(asString(r.title))
  if (title.length > MAX_TITLE_LENGTH) throw new Error(`The title is too long (${MAX_TITLE_LENGTH} characters at most).`)
  const provider = pick(r.provider, PROVIDERS, 'anthropic')
  const model = asString(r.model).trim() || DEFAULT_MODEL[provider]
  if (!/^[\w.:/-]{1,80}$/.test(model)) throw new Error('The model ID contains invalid characters.')
  const fallback = pick(r.fallback, FALLBACKS, 'none')
  const fallbackModel = fallback === 'other-provider' ? asString(r.fallbackModel).trim() : ''
  if (fallbackModel && !/^[\w.:/-]{1,80}$/.test(fallbackModel)) throw new Error('The fallback model ID contains invalid characters.')
  const effort = asString(r.effort).trim() || defaultEffortFor(provider, model)
  if (!/^[a-z]{1,20}$/.test(effort)) throw new Error('Invalid effort level.')
  const color = asString(r.color).trim()
  const input: PersonaInput = {
    name,
    title,
    blackBox: r.blackBox === true,
    provider,
    mode: pick(r.mode, MODES, 'agent'),
    auth: pick(r.auth, AUTH, 'subscription'),
    fallback,
    fallbackModel,
    model,
    effort,
    rights: pick(r.rights, RIGHTS, 'commands'),
    sandbox: typeof r.sandbox === 'boolean' ? r.sandbox : true,
    webBlockedWithoutSandbox: typeof r.webBlockedWithoutSandbox === 'boolean' ? r.webBlockedWithoutSandbox : true,
    workFreely: r.workFreely === true,
    supervised: r.supervised === true,
    privateAccess: typeof r.privateAccess === 'boolean' ? r.privateAccess : false,
    allowedCommands: cleanRules(r.allowedCommands, isCommandRule),
    color: COLOR.test(color) ? color.toUpperCase() : PROVIDER_COLORS[provider][0],
    // Without word from the window, a color counts as yours and stays.
    colorChosen: typeof r.colorChosen === 'boolean' ? r.colorChosen : true,
    task: trimBlankLines(asString(r.task)),
    expertise: trimBlankLines(asString(r.expertise)),
    rules: trimBlankLines(asString(r.rules))
  }
  return input.blackBox ? sealBlackBox(input) : input
}

/** A black box has no profile, no rights and no access to anything. */
export function sealBlackBox<T extends PersonaInput>(input: T): T {
  return {
    ...input,
    blackBox: true,
    rights: 'talk',
    sandbox: true,
    webBlockedWithoutSandbox: true,
    workFreely: false,
    supervised: false,
    privateAccess: false,
    allowedCommands: [],
    task: '',
    expertise: '',
    rules: ''
  }
}

export function personaToMarkdown(p: Persona): string {
  const data: Record<string, unknown> = {
    id: p.id,
    name: p.name,
    title: p.title,
    black_box: p.blackBox,
    provider: p.provider,
    work_mode: p.mode,
    auth: p.auth,
    fallback: p.fallback
  }
  if (p.fallback === 'other-provider' && p.fallbackModel) data.fallback_model = p.fallbackModel
  Object.assign(data, {
    model: p.model,
    effort: p.effort,
    rights: p.rights,
    sandbox: p.sandbox,
    web_blocked_without_sandbox: p.webBlockedWithoutSandbox,
    work_freely: p.workFreely,
    supervised: p.supervised,
    private_access: p.privateAccess,
    allowed_commands: p.allowedCommands,
    memory: p.memoryPath,
    color: p.color,
    color_chosen: p.colorChosen
  })
  const parts = [
    `## ${SECTION_TITLES.task}\n${p.task}`,
    `## ${SECTION_TITLES.expertise}\n${p.expertise}`,
    `## ${SECTION_TITLES.rules}\n${p.rules}`
  ]
  if (p.extra.trim()) parts.push(p.extra.trim())
  return stringifyMarkdown(data, parts.map((s) => s.replace(/\n*$/, '')).join('\n\n'))
}

export function markdownToPersona(id: string, text: string): Persona {
  const { data, body } = parseMarkdown(text)
  const provider = pick(data.provider, PROVIDERS, 'anthropic')
  const model = asString(data.model) || DEFAULT_MODEL[provider]
  const { intro, sections } = parseSections(body)
  const known: Record<string, string> = {}
  const extra: string[] = intro ? [intro] : []
  for (const section of sections) {
    const key = (Object.keys(SECTION_TITLES) as (keyof typeof SECTION_TITLES)[]).find(
      (k) => SECTION_TITLES[k].toLowerCase() === section.title.trim().toLowerCase()
    )
    if (key && known[key] === undefined) known[key] = section.content
    else extra.push(`## ${section.title}\n${section.content}`)
  }
  const color = asString(data.color)
  const persona: Persona = {
    id,
    name: asString(data.name) || id,
    title: cleanTitle(asString(data.title)).slice(0, MAX_TITLE_LENGTH),
    blackBox: asBoolean(data.black_box, false),
    provider,
    mode: pick(data.work_mode, MODES, 'agent'),
    auth: pick(data.auth, AUTH, 'subscription'),
    fallback: pick(data.fallback, FALLBACKS, 'none'),
    fallbackModel: asString(data.fallback_model),
    model,
    effort: asString(data.effort) || defaultEffortFor(provider, model),
    rights: pick(data.rights, RIGHTS, 'commands'),
    sandbox: asBoolean(data.sandbox, true),
    webBlockedWithoutSandbox: asBoolean(data.web_blocked_without_sandbox, true),
    workFreely: asBoolean(data.work_freely, false),
    supervised: asBoolean(data.supervised, false),
    privateAccess: asBoolean(data.private_access, false),
    allowedCommands: cleanRules(Array.isArray(data.allowed_commands) ? data.allowed_commands : [], isCommandRule),
    color: COLOR.test(color) ? color : PROVIDER_COLORS[provider][0],
    // Personas from before this field keep the color they have.
    colorChosen: asBoolean(data.color_chosen, true),
    memoryPath: ownMemoryPath(id, asString(data.memory)),
    task: known.task ?? '',
    expertise: known.expertise ?? '',
    rules: known.rules ?? '',
    extra: extra.join('\n\n')
  }
  return persona.blackBox ? sealBlackBox(persona) : persona
}

/**
 * The memory folder from persona.md, relative to the data folder. It lies in
 * the persona's own folder; any other path counts as personas/<id>/memory.
 */
export function ownMemoryPath(id: string, value: string): string {
  const fallback = `personas/${id}/memory`
  if (!value || path.isAbsolute(value) || /^[a-zA-Z]:/.test(value)) return fallback
  const own = `personas/${id}/`
  const clean = path.posix.normalize(value.replace(/\\/g, '/'))
  return clean.startsWith(own) && clean.length > own.length ? clean.replace(/\/+$/, '') : fallback
}

function personaFile(layout: Layout, id: string): string {
  return path.join(layout.personas, id, 'persona.md')
}

/** Absolute path of a persona's memory folder. */
export function memoryDir(layout: Layout, persona: Persona): string {
  return path.resolve(layout.data, persona.memoryPath)
}

export async function listPersonas(layout: Layout): Promise<Persona[]> {
  const ids = (await listSubdirectories(layout.personas)).filter(
    (id) => isValidId(id) && !RESERVED_PERSONA_IDS.includes(id)
  )
  const personas: Persona[] = []
  for (const id of ids) {
    const text = await readTextIfExists(personaFile(layout, id))
    if (text === null) continue
    try {
      personas.push(markdownToPersona(id, text))
    } catch (err) {
      console.warn(`Skipping the invalid persona.md of ${id}:`, err)
    }
  }
  return personas.sort((a, b) => a.name.localeCompare(b.name, 'en'))
}

export async function getPersona(layout: Layout, id: string): Promise<Persona> {
  if (!isValidId(id)) throw new Error('Invalid persona ID.')
  const text = await readTextIfExists(personaFile(layout, id))
  if (text === null) throw new Error(`The persona “${id}” does not exist.`)
  return markdownToPersona(id, text)
}

async function ensureMemoryFolder(layout: Layout, persona: Persona): Promise<void> {
  const dir = memoryDir(layout, persona)
  await fs.mkdir(path.join(dir, 'core'), { recursive: true })
  await fs.mkdir(path.join(dir, 'topics'), { recursive: true })
  const memoryFile = path.join(dir, 'Memory.md')
  if (!(await exists(memoryFile))) await writeFileAtomic(memoryFile, `# Memory of ${persona.name}\n\n`)
}

export async function createPersona(layout: Layout, raw: unknown): Promise<Persona> {
  const input = normalizePersonaInput(raw)
  const taken = await listSubdirectories(layout.personas)
  const id = uniqueId(slugify(input.name), taken, TAKEN_BY_THE_APP)
  const persona: Persona = { ...input, id, memoryPath: `personas/${id}/memory`, extra: '' }
  await writeFileAtomic(personaFile(layout, id), personaToMarkdown(persona))
  await ensureMemoryFolder(layout, persona)
  return persona
}

export async function updatePersona(layout: Layout, id: string, raw: unknown): Promise<Persona> {
  const current = await getPersona(layout, id)
  // Black box or not is decided when the persona is created.
  const input = normalizePersonaInput(raw && typeof raw === 'object' ? { ...raw, blackBox: current.blackBox } : raw)
  const persona: Persona = { ...current, ...input, id, memoryPath: current.memoryPath, extra: current.extra }
  await writeFileAtomic(personaFile(layout, id), personaToMarkdown(persona))
  await ensureMemoryFolder(layout, persona)
  return persona
}

/** Adds commands the persona may always run. */
export async function addCommandRules(layout: Layout, id: string, rules: string[]): Promise<Persona> {
  const current = await getPersona(layout, id)
  const persona: Persona = { ...current, allowedCommands: cleanRules([...current.allowedCommands, ...rules], isCommandRule) }
  await writeFileAtomic(personaFile(layout, id), personaToMarkdown(persona))
  return persona
}

/** Creates the persona's memory for a topic when it is invited. */
export async function ensureTopicMemory(layout: Layout, personaId: string, topicId: string, topicTitle: string): Promise<void> {
  const persona = await getPersona(layout, personaId)
  const file = path.join(memoryDir(layout, persona), 'topics', topicId, 'Memory.md')
  if (!(await exists(file))) await writeFileAtomic(file, `# ${persona.name} in the topic ${topicTitle}\n\n`)
}

/** Archiving: the folder moves to data/archive/personas. */
export async function archivePersona(layout: Layout, id: string): Promise<string> {
  await getPersona(layout, id)
  const target = path.join(layout.archive, 'personas', `${id}_${stamp()}`)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await renameWithRetry(path.join(layout.personas, id), target)
  return target
}
