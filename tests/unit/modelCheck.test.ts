import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkModels, lastModelCheck, npmLatest, type ModelCheckDeps } from '../../src/main/agents/modelCheck'
import { isNewerVersion, MODELS, setLiveModels, type ModelInfo } from '../../src/shared/models'

const model = (id: string, more = false): ModelInfo => ({
  id,
  name: id.toUpperCase(),
  efforts: ['medium'],
  defaultEffort: 'medium',
  ...(more ? { more } : {})
})

describe('the check for new models', () => {
  let folder: string
  let file: string
  let state: {
    codex: ModelInfo[] | Error
    anthropic: ModelInfo[] | null | Error
    npm: Record<string, Record<string, unknown> | Error>
    asked: string[]
    clock: number
  }

  const deps = (): ModelCheckDeps => ({
    codexModels: async () => {
      if (state.codex instanceof Error) throw state.codex
      return state.codex
    },
    anthropicModels: async () => {
      if (state.anthropic instanceof Error) throw state.anthropic
      return state.anthropic
    },
    installed: () => ({ codex: '0.172.0', claudeCode: '2.1.333' }),
    npmLatest: async (name) => {
      state.asked.push(name)
      const answer = state.npm[name]
      if (!answer || answer instanceof Error) throw answer ?? new Error('Not found')
      return answer
    },
    file,
    now: () => new Date(state.clock)
  })

  beforeEach(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'opergent-models-'))
    file = path.join(folder, 'models.json')
    state = {
      codex: [model('gpt-6.2-sol'), model('gpt-6.2-astra'), model('codex-review', true)],
      anthropic: null,
      npm: { '@openai/codex': { version: '0.177.3' }, '@anthropic-ai/claude-agent-sdk': { version: '0.3.346', claudeCodeVersion: '2.1.346' } },
      asked: [],
      clock: Date.parse('2026-12-12T07:00:00Z')
    }
    setLiveModels('openai', null)
    setLiveModels('anthropic', null)
  })

  afterEach(async () => {
    setLiveModels('openai', null)
    setLiveModels('anthropic', null)
    await rm(folder, { recursive: true, force: true })
  })

  it('reads the lists anew, names the newest Codex and Claude Code, and keeps the check', async () => {
    expect(await lastModelCheck(file)).toBeNull()
    const check = await checkModels(deps())
    expect(check.lists).toEqual([
      { provider: 'openai', source: 'codex', models: state.codex, compared: false, added: [], removed: [], problem: '' },
      // Without a key: the app's own list of Claude models.
      { provider: 'anthropic', source: 'app', models: MODELS.anthropic, compared: false, added: [], removed: [], problem: '' }
    ])
    expect(check.programs).toEqual([
      { name: 'Codex', installed: '0.172.0', latest: '0.177.3' },
      { name: 'Claude Code', installed: '2.1.333', latest: '2.1.346' }
    ])
    // Only the names of the two packages go to npm.
    expect(state.asked.sort()).toEqual(['@anthropic-ai/claude-agent-sdk', '@openai/codex'])
    expect(await lastModelCheck(file)).toEqual(check)
  })

  it('names what is new and what is gone since the last check of the same list', async () => {
    const first = await checkModels(deps())
    state.clock += 60_000
    state.codex = [model('gpt-6.3-astra'), model('gpt-6.2-sol'), model('codex-review', true)]
    const second = await checkModels(deps())
    expect(second.at).not.toBe(first.at)
    expect(second.lists[0]).toMatchObject({ compared: true, added: [model('gpt-6.3-astra')], removed: [model('gpt-6.2-astra')], problem: '' })
    expect(second.lists[1]).toMatchObject({ compared: true, added: [], removed: [] })
    // Nothing changed: compared, nothing new.
    const third = await checkModels(deps())
    expect(third.lists[0]).toMatchObject({ compared: true, added: [], removed: [] })
  })

  it('keeps the last list to compare with when Codex does not answer, and the model fields keep theirs', async () => {
    await checkModels(deps())
    state.codex = new Error('Codex did not answer in time.')
    setLiveModels('openai', [model('gpt-6.2-sol')])
    const failed = await checkModels(deps())
    expect(failed.lists[0]).toEqual({
      provider: 'openai',
      source: 'codex',
      models: [model('gpt-6.2-sol')],
      compared: false,
      added: [],
      removed: [],
      problem: 'Codex did not answer in time.'
    })
    // Without a list of Codex at all, the app's own list holds.
    setLiveModels('openai', null)
    expect((await checkModels(deps())).lists[0]).toMatchObject({ source: 'app', models: MODELS.openai })
    // The next answer is compared with the last list Codex gave, not with the failed checks.
    state.codex = [model('gpt-6.2-sol'), model('gpt-6.2-astra'), model('gpt-6.3-astra'), model('codex-review', true)]
    expect((await checkModels(deps())).lists[0]).toMatchObject({ compared: true, added: [model('gpt-6.3-astra')], removed: [] })
  })

  it('starts a new comparison when a list comes from another source, and says when npm does not answer', async () => {
    await checkModels(deps())
    state.anthropic = [model('claude-opus-5-5'), model('claude-new')]
    state.npm = { '@openai/codex': new Error('offline') }
    const check = await checkModels(deps())
    expect(check.lists[1]).toMatchObject({ source: 'anthropic-api', models: state.anthropic, compared: false, added: [] })
    expect(check.programs).toEqual([
      { name: 'Codex', installed: '0.172.0', latest: '' },
      { name: 'Claude Code', installed: '2.1.333', latest: '' }
    ])
    // A key with a problem: the list the fields have, and why.
    state.anthropic = new Error('Connection error.')
    expect((await checkModels(deps())).lists[1]).toMatchObject({ source: 'app', problem: 'Connection error.' })
  })

  it('starts anew after a broken file', async () => {
    await writeFile(file, '{ broken')
    expect(await lastModelCheck(file)).toBeNull()
    const check = await checkModels(deps())
    expect(JSON.parse(await readFile(file, 'utf8')).check).toEqual(check)
    // A file of another form counts as no check, and a list from a source the app does not know is not compared with.
    await writeFile(file, JSON.stringify({ check: { at: check.at, lists: 'none', programs: [] }, seen: {} }))
    expect(await lastModelCheck(file)).toBeNull()
    await writeFile(file, JSON.stringify({ check, seen: { openai: { source: 'elsewhere', models: state.codex } } }))
    expect(await lastModelCheck(file)).toEqual(check)
    expect((await checkModels(deps())).lists[0]).toMatchObject({ source: 'codex', compared: false })
  })
})

describe('versions and npm', () => {
  it('tells a newer version', () => {
    expect(isNewerVersion('0.177.3', '0.172.0')).toBe(true)
    expect(isNewerVersion('0.172.10', '0.172.9')).toBe(true)
    expect(isNewerVersion('0.172.0', '0.172.0')).toBe(false)
    expect(isNewerVersion('0.171.9', '0.172.0')).toBe(false)
    expect(isNewerVersion('1.0', '0.999.999')).toBe(true)
    expect(isNewerVersion('', '0.172.0')).toBe(false)
    expect(isNewerVersion('0.178.0-alpha.3', '0.172.0')).toBe(false)
  })

  it('asks the registry of npm for the newest version of a package, by its name only', async () => {
    const urls: string[] = []
    const fetch = async (url: string) => {
      urls.push(url)
      return new Response(JSON.stringify({ name: '@openai/codex', version: '0.177.3' }), { status: 200 })
    }
    expect(await npmLatest(fetch, '@openai/codex')).toMatchObject({ version: '0.177.3' })
    expect(urls).toEqual(['https://registry.npmjs.org/@openai%2fcodex/latest'])
    const missing = async () => new Response('Not found', { status: 404 })
    await expect(npmLatest(missing, '@openai/codex')).rejects.toThrow('npm answered 404.')
  })
})
