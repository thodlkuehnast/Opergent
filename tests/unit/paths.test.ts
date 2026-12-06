// Links in a work folder (symbolic links, on Windows also junctions) that lead
// outside of it: the app treats them as outside, for the AIs and for the explorer.

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HookCallback, HookCallbackMatcher, Options, Query } from '@anthropic-ai/claude-agent-sdk'
import { ClaudeTurn, FILE_HOOK_TOOLS, type ClaudeTurnHandlers, type QueryFn } from '../../src/main/agents/claude'
import { leavesWorkFolder, lockedReason, toolPaths, type Locks } from '../../src/main/agents/tools'
import { isInside, isReallyInside, realPath } from '../../src/main/store/fsutil'
import { Store } from '../../src/main/store/store'

let dir: string
let work: string
let outside: string

/** A link to a folder; Windows makes a junction, which needs no administrator rights. */
const linkFolder = (target: string, link: string) => symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')

/** A copy of the chat as earlier versions of the app wrote it into a work folder: three files of the app. */
async function plantCopy(workFolder: string): Promise<void> {
  const copy = path.join(workFolder, 'Log')
  for (const room of ['main', 'design']) {
    await mkdir(path.join(copy, room), { recursive: true })
    await writeFile(path.join(copy, room, '2026-12.md'), `# Log · ${room} · Site · December 2026\n\n### 2026-12-01 12:00 · Alex\n\nHello team\n`)
  }
  await writeFile(path.join(copy, '.rgignore'), '*\n')
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'opergent-paths-'))
  work = path.join(dir, 'work')
  outside = path.join(dir, 'outside')
  await mkdir(path.join(work, 'docs'), { recursive: true })
  await mkdir(outside)
  await writeFile(path.join(outside, 'secret.txt'), 'secret')
  await writeFile(path.join(outside, 'secret.md'), '# Secret')
  await writeFile(path.join(work, 'notes.md'), '# Notes')
  await linkFolder(outside, path.join(work, 'link'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('real paths', () => {
  it('follows links, also for files that do not exist yet', async () => {
    expect(await realPath(path.join(work, 'link', 'secret.txt'))).toBe(path.join(await realPath(outside), 'secret.txt'))
    expect(await realPath(path.join(work, 'link', 'new', 'file.txt'))).toBe(path.join(await realPath(outside), 'new', 'file.txt'))
    expect(await realPath(path.join(work, 'new.txt'))).toBe(path.join(await realPath(work), 'new.txt'))
  })

  it('counts a link inside that leads outside as outside', async () => {
    const secret = path.join(work, 'link', 'secret.txt')
    expect(isInside(work, secret)).toBe(true)
    expect(await isReallyInside(work, secret)).toBe(false)
    expect(await isReallyInside(work, path.join(work, 'link', 'new.txt'))).toBe(false)
    expect(await isReallyInside(work, path.join(work, 'notes.md'))).toBe(true)
    expect(await isReallyInside(work, path.join(work, 'docs', 'new', 'file.md'))).toBe(true)
    expect(await isReallyInside(work, path.join(outside, 'secret.txt'))).toBe(false)
  })

  it('works when the work folder itself is reached through a link', async () => {
    const alias = path.join(dir, 'alias')
    await linkFolder(work, alias)
    expect(await isReallyInside(alias, path.join(alias, 'notes.md'))).toBe(true)
    expect(await isReallyInside(alias, path.join(alias, 'link', 'secret.txt'))).toBe(false)
  })
})

describe('file tools of the AIs', () => {
  const leaves = (tool: string, input: Record<string, unknown>, extra: (string | null)[] = []) =>
    leavesWorkFolder(work, tool, input, extra)

  it('stay inside for files and searches in the work folder', async () => {
    expect(await leaves('Read', { file_path: 'notes.md' })).toBe(false)
    expect(await leaves('Read', { file_path: path.join(work, 'docs', 'a.md') })).toBe(false)
    expect(await leaves('Write', { file_path: 'docs/new.md' })).toBe(false)
    expect(await leaves('Glob', { pattern: '**/*.md' })).toBe(false)
    expect(await leaves('Glob', { pattern: 'docs/**/*.md', path: work })).toBe(false)
    expect(await leaves('Glob', { pattern: '../*.md', path: 'docs' })).toBe(false)
    expect(await leaves('Grep', { pattern: 'password' })).toBe(false)
    expect(await leaves('Grep', { pattern: 'password', path: 'docs', glob: '*.md' })).toBe(false)
  })

  it('leave through a link, a path outside, the home folder or a pattern that climbs out', async () => {
    expect(await leaves('Read', { file_path: 'link/secret.txt' })).toBe(true)
    expect(await leaves('Write', { file_path: 'link/new.txt' })).toBe(true)
    expect(await leaves('Edit', { file_path: path.join(outside, 'secret.md') })).toBe(true)
    expect(await leaves('Read', { file_path: '~/.ssh/id_ed25519' })).toBe(true)
    expect(await leaves('Glob', { pattern: '*', path: 'link' })).toBe(true)
    expect(await leaves('Glob', { pattern: path.join(outside, '**', '*') })).toBe(true)
    expect(await leaves('Glob', { pattern: '../outside/*' })).toBe(true)
    expect(await leaves('Glob', { pattern: '../../*', path: 'docs' })).toBe(true)
    expect(await leaves('Glob', { pattern: '{../outside,docs}/*' })).toBe(true)
    expect(await leaves('Glob', { pattern: '~/*' })).toBe(true)
    expect(await leaves('Grep', { pattern: 'password', path: 'link' })).toBe(true)
    expect(await leaves('Grep', { pattern: 'password', glob: '../**' })).toBe(true)
    // The path Claude Code names when it asks counts too.
    expect(await leaves('Read', { file_path: 'notes.md' }, [path.join(outside, 'secret.txt')])).toBe(true)
  })

  it('name the paths of a search from the folder it searches', () => {
    expect(toolPaths('Glob', { pattern: '../x/*', path: 'docs' })).toEqual([`docs`, path.join('docs', '../x/')])
    expect(toolPaths('Glob', { pattern: '*.md' })).toEqual(['.'])
    expect(toolPaths('Read', { file_path: '~' })).toEqual([os.homedir()])
  })

  it('come to the app as a question when Claude Code would read through a link', async () => {
    let options: Options | undefined
    const queryFn: QueryFn = (params) => {
      options = params.options
      const empty = (async function* () {})()
      return Object.assign(empty, { interrupt: async () => undefined, close: () => undefined }) as unknown as Query
    }
    const handlers = new Proxy({}, { get: (_t, name) => (name === 'limitsStale' ? () => false : () => undefined) }) as ClaudeTurnHandlers
    await new ClaudeTurn(
      queryFn,
      {
        cwd: work,
        model: 'claude-opus-5-5',
        effort: 'low',
        tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'],
        appTools: [],
        allowedRules: [],
        systemPrompt: { append: '' },
        prompt: 'Hi',
        resume: null,
        env: {}
      },
      handlers
    ).run()
    const matcher = options?.hooks?.PreToolUse?.find((m: HookCallbackMatcher) => m.matcher === FILE_HOOK_TOOLS)
    const hook = matcher?.hooks[0] as HookCallback
    const call = (tool_name: string, tool_input: Record<string, unknown>) =>
      hook(
        { hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 'toolu_1', session_id: 's', transcript_path: '', cwd: work },
        'toolu_1',
        { signal: new AbortController().signal }
      )
    expect(await call('Read', { file_path: path.join(work, 'link', 'secret.txt') })).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' }
    })
    expect(await call('Grep', { pattern: 'x', path: 'link' })).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } })
    expect(await call('Read', { file_path: path.join(work, 'notes.md') })).toEqual({})
  })
})

describe('explorer and work folders', () => {
  let base: string
  let store: Store

  beforeEach(async () => {
    base = path.join(dir, 'base')
    store = new Store(base)
    await store.init()
    await store.saveSettings({ userName: 'Alex' })
  })

  it('does not show, open or edit what a link leads to outside', async () => {
    const topic = await store.createTopic({ title: 'Links', description: '', participants: [], workFolder: work })
    await linkFolder(outside, path.join(work, 'away'))
    await symlink(path.join(outside, 'secret.md'), path.join(work, 'secret-link.md'), 'file').catch(() => undefined)
    const names = (await store.listWorkFolder(topic.id, '')).map((e) => e.name)
    expect(names).toContain('away')
    await expect(store.listWorkFolder(topic.id, 'away')).rejects.toThrow(/outside/)
    await expect(store.resolveWorkPath(topic.id, 'away/secret.txt')).rejects.toThrow(/outside/)
    await expect(store.readWorkText(topic.id, 'away/secret.md')).rejects.toThrow(/outside/)
    await expect(store.writeWorkText(topic.id, 'away/secret.md', 'changed')).rejects.toThrow(/outside/)
    if (names.includes('secret-link.md')) {
      await expect(store.readWorkText(topic.id, 'secret-link.md')).rejects.toThrow(/outside/)
    }
    expect((await store.readWorkText(topic.id, 'notes.md')).text).toBe('# Notes')
  })

  it('refuses a work folder that leads into the data or private folder through a link', async () => {
    await linkFolder(path.join(base, 'data'), path.join(dir, 'data-link'))
    await linkFolder(path.join(base, 'data', 'private'), path.join(dir, 'private-link'))
    await expect(
      store.createTopic({ title: 'X', description: '', participants: [], workFolder: path.join(dir, 'data-link', 'x') })
    ).rejects.toThrow(/data folder/)
    await expect(
      store.createTopic({ title: 'X', description: '', participants: [], workFolder: path.join(dir, 'private-link') })
    ).rejects.toThrow(/data folder/)
  })
})

describe('folders no AI may reach', () => {
  let base: string
  let program: string
  let store: Store
  const reader = { privateAccess: false }
  const allowed = { privateAccess: true }
  const locks = (persona: { privateAccess: boolean }): Locks => ({
    of: (target) => store.protectedFolderOf(target, persona),
    within: (target) => store.protectedFolderWithin(target),
    copyWithin: (target) => store.chatCopyWithin(target)
  })
  const locked = (tool: string, input: Record<string, unknown>, persona = reader) => lockedReason(work, tool, input, locks(persona))

  beforeEach(async () => {
    base = path.join(dir, 'base')
    program = path.join(dir, 'program')
    await mkdir(program)
    store = new Store(base, [{ folder: program, name: 'the program folder of the app' }])
    await store.init()
    await writeFile(path.join(base, 'data', 'private', 'diary.md'), '# Diary')
  })

  it('are refused for files, links and searches, also with an approval', async () => {
    const data = path.join(base, 'data')
    expect(await locked('Read', { file_path: path.join(data, 'settings.json') })).toMatch(/data folder of the app.*also not with the approval/)
    expect(await locked('Write', { file_path: path.join(data, 'topics', 'x.md') })).toMatch(/data folder/)
    expect(await locked('Read', { file_path: path.join(data, 'private', 'diary.md') })).toMatch(/data folder/)
    expect(await locked('Edit', { file_path: path.join(program, 'package.json') })).toMatch(/program folder/)
    // Through a link in the work folder
    await linkFolder(data, path.join(work, 'data-link'))
    expect(await locked('Read', { file_path: 'data-link/settings.json' })).toMatch(/data folder/)
    expect(await locked('Glob', { pattern: '*', path: 'data-link' })).toMatch(/data folder/)
    // A search that would go through a protected folder
    expect(await locked('Grep', { pattern: 'password', path: base })).toMatch(/would go through the data folder/)
    expect(await locked('Glob', { pattern: path.join(dir, '**', '*.md') })).toMatch(/would go through/)
    expect(await locked('Glob', { pattern: '{docs,../base/data}/*' })).toMatch(/braces/)
    // The work folder itself and other folders stay as they were
    expect(await locked('Read', { file_path: 'notes.md' })).toBeNull()
    expect(await locked('Grep', { pattern: 'x', path: 'docs' })).toBeNull()
    expect(await locked('Read', { file_path: path.join(outside, 'secret.txt') })).toBeNull()
    // The path Claude Code names when it asks counts too
    expect(await lockedReason(work, 'Read', { file_path: 'notes.md' }, locks(reader), [path.join(data, 'GENERAL_RULES.md')])).toMatch(/data folder/)
  })

  it('open the private folder to a persona that may read it, and only that', async () => {
    const data = path.join(base, 'data')
    expect(await locked('Read', { file_path: path.join(data, 'private', 'diary.md') }, allowed)).toBeNull()
    expect(await locked('Grep', { pattern: 'x', path: path.join(data, 'private') }, allowed)).toBeNull()
    expect(await locked('Read', { file_path: path.join(data, 'settings.json') }, allowed)).toMatch(/data folder/)
    // A link in the private folder that leads elsewhere in data
    await linkFolder(path.join(data, 'topics'), path.join(data, 'private', 'topics-link'))
    expect(await locked('Read', { file_path: path.join(data, 'private', 'topics-link', 'x.md') }, allowed)).toMatch(/data folder/)
  })

  it('keep every AI from an old copy of the chat in a work folder, while searches there go on', async () => {
    const topic = await store.createTopic({ title: 'Site', description: '', participants: [], workFolder: work })
    await store.openTopic(topic.id)
    await store.postUserMessage(topic.id, 'main', 'Hello team')
    const copy = path.join(work, 'Log')
    // The app writes no copy any more.
    expect(existsSync(copy)).toBe(false)
    expect(await store.chatCopies()).toEqual([])
    expect(await locked('Read', { file_path: 'Log/main/2026-12.md' })).toBeNull()
    // One that an earlier version wrote: the month file of a room and the file that keeps ripgrep out.
    await plantCopy(work)
    expect((await store.chatCopies()).map((c) => c.folder)).toEqual([copy])
    expect(await locked('Read', { file_path: 'Log/main/2026-12.md' })).toMatch(/old copy of the chat in the work folder.*also not with the approval/)
    expect(await locked('Grep', { pattern: 'Hello', path: 'Log' })).toMatch(/copy of the chat/)
    expect(await locked('Read', { file_path: 'Log/main/2026-12.md' }, allowed)).toMatch(/copy of the chat/)
    // A search in the whole work folder goes on; the explorer does not show the file for the searches.
    expect(await locked('Grep', { pattern: 'Hello', path: '.' })).toBeNull()
    // A file filter that would match the room folders in the copy would override that file.
    for (const glob of ['*', '**', '**/*', '*/**', 'docs/**', '*.md *', '{*.md,*}', '[a-z]*']) {
      expect(await locked('Grep', { pattern: 'Hello', glob }), glob).toMatch(/copy of the chat.*file filter could reach into it/)
    }
    expect(await locked('Grep', { pattern: 'Hello', path: work, glob: '*' })).toMatch(/copy of the chat/)
    for (const glob of ['*.md', '**/*.md', '*.{ts,tsx}', 'src/**/*.ts', '*.*', '!*.ts', '*.md,*.txt', 'docs/*.[mt]d']) {
      expect(await locked('Grep', { pattern: 'Hello', glob }), glob).toBeNull()
    }
    // Elsewhere any filter
    expect(await locked('Grep', { pattern: 'Hello', path: 'docs', glob: '*' })).toBeNull()
    expect((await store.listWorkFolder(topic.id, 'Log')).map((e) => e.name)).toEqual(['design', 'main'])
    // Also when the topic is archived
    await store.archiveTopic(topic.id)
    expect((await store.chatCopies()).map((c) => c.folder)).toEqual([copy])
    expect(await store.logCopies()).toEqual([
      expect.objectContaining({ topicTitle: 'Site', archived: true, folder: copy, files: 3, link: false })
    ])
  })

  it('removes an old copy of the chat: only the files of the app, then the lock is gone', async () => {
    const topic = await store.createTopic({ title: 'Site', description: '', participants: [], workFolder: work })
    await plantCopy(work)
    // A file of yours and a month file that the app did not write
    await writeFile(path.join(work, 'Log', 'main', 'notes.md'), '# My notes')
    await mkdir(path.join(work, 'Log', 'Build'))
    await writeFile(path.join(work, 'Log', 'Build', '2026-12.md'), '# Build log')
    const [listed] = await store.logCopies()
    expect(listed).toMatchObject({ key: topic.id, topicTitle: 'Site', archived: false, files: 3, link: false })
    expect(await store.removeLogCopy(listed.key)).toEqual({ removed: 3, folderLeft: true })
    expect(existsSync(path.join(work, 'Log', '.rgignore'))).toBe(false)
    expect(existsSync(path.join(work, 'Log', 'main', '2026-12.md'))).toBe(false)
    expect(existsSync(path.join(work, 'Log', 'design'))).toBe(false)
    expect(await readFile(path.join(work, 'Log', 'main', 'notes.md'), 'utf8')).toBe('# My notes')
    expect(await readFile(path.join(work, 'Log', 'Build', '2026-12.md'), 'utf8')).toBe('# Build log')
    expect(await store.logCopies()).toEqual([])
    expect(await locked('Read', { file_path: 'Log/main/notes.md' })).toBeNull()
    // Without files of yours the folder goes too.
    await rm(path.join(work, 'Log'), { recursive: true })
    await plantCopy(work)
    expect(await store.removeLogCopy(topic.id)).toEqual({ removed: 3, folderLeft: false })
    expect(existsSync(path.join(work, 'Log'))).toBe(false)
    await expect(store.removeLogCopy('gone')).rejects.toThrow(/no longer exists/)
  })

  it('does not delete through a link in place of the copy', async () => {
    const topic = await store.createTopic({ title: 'Site', description: '', participants: [], workFolder: work })
    await plantCopy(outside)
    await rm(path.join(work, 'link'))
    await linkFolder(path.join(outside, 'Log'), path.join(work, 'Log'))
    expect(await store.logCopies()).toEqual([expect.objectContaining({ link: true, files: 0 })])
    // It stays locked, and the app leaves it to you.
    expect(await locked('Read', { file_path: 'Log/main/2026-12.md' })).toMatch(/old copy of the chat/)
    await expect(store.removeLogCopy(topic.id)).rejects.toThrow(/is a link/)
    expect(existsSync(path.join(outside, 'Log', 'main', '2026-12.md'))).toBe(true)
  })

  it('may not hold or contain a work folder', async () => {
    const create = (workFolder: string) => store.createTopic({ title: 'X', description: '', participants: [], workFolder })
    await expect(create(base)).rejects.toThrow(/may not contain the data folder of the app/)
    await expect(create(dir)).rejects.toThrow(/may not contain/)
    await expect(create(path.join(program, 'src'))).rejects.toThrow(/may not be inside the program folder/)
    await expect(create(path.join(base, 'work', 'blank'))).rejects.toThrow(/black box/)
    expect((await create(path.join(base, 'work', 'site'))).workFolder).toBe(path.join(base, 'work', 'site'))
  })

  it('stop the turns of a topic whose work folder was chosen before the lock', async () => {
    const topic = await store.createTopic({ title: 'Old', description: '', participants: [], workFolder: '' })
    expect(await store.aiWorkFolder(topic.id)).toBe(topic.workFolder)
    // As it was possible before: the base folder as the work folder
    const file = path.join(base, 'data', 'topics', topic.id, 'topic.md')
    await writeFile(file, (await readFile(file, 'utf8')).replace(topic.workFolder, base))
    await expect(store.aiWorkFolder(topic.id)).rejects.toThrow(/may not contain the data folder of the app.*Edit topic/)
    // The explorer of the app still shows it
    expect(await store.workFolder(topic.id)).toBe(base)
  })

  it('are refused by Claude Code itself before any question', async () => {
    let options: Options | undefined
    const queryFn: QueryFn = (params) => {
      options = params.options
      const empty = (async function* () {})()
      return Object.assign(empty, { interrupt: async () => undefined, close: () => undefined }) as unknown as Query
    }
    const handlers = new Proxy({}, { get: (_t, name) => (name === 'limitsStale' ? () => false : () => undefined) }) as ClaudeTurnHandlers
    await new ClaudeTurn(
      queryFn,
      {
        cwd: work,
        model: 'claude-opus-5-5',
        effort: 'low',
        tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'],
        appTools: [],
        allowedRules: [],
        systemPrompt: { append: '' },
        prompt: 'Hi',
        resume: null,
        env: {},
        locked: (tool, input) => lockedReason(work, tool, input, locks(reader))
      },
      handlers
    ).run()
    const matcher = options?.hooks?.PreToolUse?.find((m: HookCallbackMatcher) => m.matcher === FILE_HOOK_TOOLS)
    const hook = matcher?.hooks[0] as HookCallback
    const call = (tool_name: string, tool_input: Record<string, unknown>) =>
      hook(
        { hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 'toolu_1', session_id: 's', transcript_path: '', cwd: work },
        'toolu_1',
        { signal: new AbortController().signal }
      )
    expect(await call('Read', { file_path: path.join(base, 'data', 'settings.json') })).toMatchObject({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: expect.stringMatching(/data folder/) }
    })
    expect(await call('Read', { file_path: path.join(work, 'link', 'secret.txt') })).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } })
    expect(await call('Read', { file_path: path.join(work, 'notes.md') })).toEqual({})
  })
})
