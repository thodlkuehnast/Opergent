// The check for new models under Settings → Models. It asks Codex and, with
// an Anthropic API key, the Models API of Anthropic anew, also within the half
// hour for which the app keeps their lists, so that every model field offers
// the new lists at once. It names what is new or gone since the last check,
// and asks npm for the newest Codex and Claude Code: new models of OpenAI come
// with a newer Codex, in its own list. The last check is kept in
// data\models.json.

import { createRequire } from 'node:module'
import path from 'node:path'
import { liveModels, MODELS, type ModelCheck, type ModelCheckList, type ModelInfo, type ModelSource, type ProgramCheck } from '../../shared/models'
import type { Provider } from '../../shared/types'
import { localIso, readTextIfExists, writeFileAtomic } from '../store/fsutil'

/** The packages that bring Codex and Claude Code with the app. */
export const CODEX_PACKAGE = '@openai/codex'
export const CLAUDE_PACKAGE = '@anthropic-ai/claude-agent-sdk'

export interface ModelCheckDeps {
  /** Codex's list anew; throws when Codex is missing or does not answer. */
  codexModels(): Promise<ModelInfo[]>
  /** The list of the Models API of Anthropic for the saved key, anew; null without a key, throws when Anthropic does not answer. */
  anthropicModels(): Promise<ModelInfo[] | null>
  /** The versions of Codex and Claude Code that come with the app; empty when the app cannot read one. */
  installed(): { codex: string; claudeCode: string }
  /** The package file of the newest version of a package on npm; throws when npm does not answer. */
  npmLatest(name: string): Promise<Record<string, unknown>>
  /** data\models.json */
  file: string
  /** The tests set their own clock. */
  now?(): Date
}

/** A list as the last check read it anew: the one to compare the next one with. */
export interface SeenList {
  source: ModelSource
  models: ModelInfo[]
}

/** What data\models.json holds: the last check as the page shows it, and the lists it read anew. */
interface Saved {
  check: ModelCheck
  seen: Partial<Record<Provider, SeenList>>
}

/** The last check, as the page shows it; null before the first one. */
export async function lastModelCheck(file: string): Promise<ModelCheck | null> {
  return (await readSaved(file))?.check ?? null
}

/** Checks for new models, keeps the result and returns it. */
export async function checkModels(deps: ModelCheckDeps): Promise<ModelCheck> {
  const saved = await readSaved(deps.file)
  const [openai, anthropic, programs] = await Promise.all([
    read(() => deps.codexModels().then((models) => ({ source: 'codex' as const, models }))),
    read(async () => {
      const models = await deps.anthropicModels()
      return models ? { source: 'anthropic-api' as const, models } : { source: 'app' as const, models: MODELS.anthropic }
    }),
    programChecks(deps)
  ])
  const seen: Partial<Record<Provider, SeenList>> = { ...saved?.seen }
  const lists = (
    [
      ['openai', openai],
      ['anthropic', anthropic]
    ] as const
  ).map(([provider, result]) => {
    const list = checkedList(provider, result, saved?.seen[provider])
    // A list that could not be read anew keeps the last one to compare with.
    if (!list.problem) seen[provider] = { source: list.source, models: list.models }
    return list
  })
  const check: ModelCheck = { at: localIso(deps.now?.() ?? new Date()), lists, programs }
  await writeFileAtomic(deps.file, `${JSON.stringify({ check, seen } satisfies Saved, null, 2)}\n`)
  return check
}

/** A list read anew, or why it could not be read. */
export type Read = { source: ModelSource; models: ModelInfo[] } | { problem: string }

async function read(load: () => Promise<{ source: ModelSource; models: ModelInfo[] }>): Promise<Read> {
  try {
    return await load()
  } catch (err) {
    return { problem: err instanceof Error ? err.message : String(err) }
  }
}

/** One list of the check: what is new and gone since the last check of the same list, or the list the app has when it could not ask. */
export function checkedList(provider: Provider, result: Read, last: SeenList | undefined): ModelCheckList {
  if ('problem' in result) {
    // The model fields keep what they had: the last list of Codex or Anthropic, or the app's own list.
    const kept = liveModels(provider)
    const source: ModelSource = kept ? (provider === 'openai' ? 'codex' : 'anthropic-api') : 'app'
    const problem = result.problem || 'It did not answer.'
    return { provider, source, models: kept ?? MODELS[provider], compared: false, added: [], removed: [], problem }
  }
  const { source, models } = result
  if (!last || last.source !== source) return { provider, source, models, compared: false, added: [], removed: [], problem: '' }
  const before = new Set(last.models.map((m) => m.id))
  const now = new Set(models.map((m) => m.id))
  return {
    provider,
    source,
    models,
    compared: true,
    added: models.filter((m) => !before.has(m.id)),
    removed: last.models.filter((m) => !now.has(m.id)),
    problem: ''
  }
}

/** Codex and Claude Code: the version that comes with the app, and the newest one on npm. */
async function programChecks(deps: ModelCheckDeps): Promise<ProgramCheck[]> {
  const installed = deps.installed()
  const latest = async (name: string, field: string): Promise<string> => {
    try {
      const value = (await deps.npmLatest(name))[field]
      return typeof value === 'string' && /^\d+(\.\d+)*$/.test(value.trim()) ? value.trim() : ''
    } catch {
      return ''
    }
  }
  const [codex, claudeCode] = await Promise.all([
    latest(CODEX_PACKAGE, 'version'),
    // The Agent SDK names the Claude Code it brings.
    latest(CLAUDE_PACKAGE, 'claudeCodeVersion')
  ])
  return [
    { name: 'Codex', installed: installed.codex, latest: codex },
    { name: 'Claude Code', installed: installed.claudeCode, latest: claudeCode }
  ]
}

/** The package file of the newest version of a package, from the registry of npm; no more than its name goes there. */
export async function npmLatest(fetch: (url: string, init: RequestInit) => Promise<Response>, name: string): Promise<Record<string, unknown>> {
  const response = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}/latest`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15_000)
  })
  if (!response.ok) throw new Error(`npm answered ${response.status}.`)
  const body: unknown = await response.json()
  if (!body || typeof body !== 'object') throw new Error('npm gave no package file.')
  return body as Record<string, unknown>
}

/** The version of the Codex that comes with the app; empty when it cannot be read. */
export function bundledCodexVersion(): string {
  try {
    const require = createRequire(typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.js'))
    const pkg = require(`${CODEX_PACKAGE}/package.json`) as { version?: unknown }
    return typeof pkg.version === 'string' ? pkg.version : ''
  } catch {
    return ''
  }
}

async function readSaved(file: string): Promise<Saved | null> {
  const text = await readTextIfExists(file)
  if (!text) return null
  let saved: { check?: Partial<ModelCheck>; seen?: Partial<Record<Provider, Partial<SeenList>>> }
  try {
    saved = JSON.parse(text) as typeof saved
  } catch {
    saved = {}
  }
  // A broken file counts as no check: the next one starts anew.
  const check = saved?.check
  if (!check || typeof check.at !== 'string' || !Array.isArray(check.lists) || !Array.isArray(check.programs)) return null
  const listsOk = check.lists.every((list) => !!list && isModelList(list.models) && isModelList(list.added) && isModelList(list.removed))
  const programsOk = check.programs.every((p) => !!p && typeof p.installed === 'string' && typeof p.latest === 'string')
  if (!listsOk || !programsOk) return null
  const seen: Partial<Record<Provider, SeenList>> = {}
  for (const provider of ['openai', 'anthropic'] as const) {
    const list = saved.seen?.[provider]
    if (list && SOURCES.includes(list.source as ModelSource) && isModelList(list.models)) seen[provider] = list as SeenList
  }
  return { check: check as ModelCheck, seen }
}

const SOURCES: ModelSource[] = ['codex', 'anthropic-api', 'app']

function isModelList(value: unknown): value is ModelInfo[] {
  return Array.isArray(value) && value.every((m) => !!m && typeof m === 'object' && typeof m.id === 'string' && typeof m.name === 'string')
}
