// The live list of the Anthropic models: how the entries of the Models API
// become the list of the persona form, when the app asks again, and how a
// model without effort levels runs.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeAnthropicModelList } from '../../src/main/agents/apichat/fake'
import { anthropicModels, LiveAnthropicModels } from '../../src/main/agents/apichat/models'
import { effortsFor, findModel, MODELS, modelsFor, setLiveModels, withTurnEffort, type ModelInfo } from '../../src/shared/models'

const ALL = ['low', 'medium', 'high', 'xhigh', 'max']

function entry(id: string, changes: Record<string, unknown> = {}): Record<string, unknown> {
  const effort = { supported: true, ...Object.fromEntries(ALL.map((level) => [level, { supported: true }])) }
  return { type: 'model', id, display_name: `Name of ${id}`, lifecycle: 'active', capabilities: { effort }, ...changes }
}

afterEach(() => {
  setLiveModels('anthropic', null)
  setLiveModels('openai', null)
  vi.useRealTimers()
})

describe('the Anthropic models of the Models API', () => {
  it('lists the active models first and the deprecated ones under More models, without retired ones and duplicates', () => {
    const models = anthropicModels([
      entry('claude-new'),
      entry('claude-old', { lifecycle: 'deprecated' }),
      entry('claude-gone', { lifecycle: 'retired' }),
      entry('claude-new', { display_name: 'Again' }),
      entry('claude-plain', { display_name: '  ' }),
      null,
      'nonsense',
      { display_name: 'No id' }
    ])
    expect(models.map((m) => [m.id, m.name, m.more ?? false])).toEqual([
      ['claude-new', 'Name of claude-new', false],
      ['claude-plain', 'claude-plain', false],
      ['claude-old', 'Name of claude-old (deprecated)', true]
    ])
  })

  it('takes the effort levels the API names, none for a model without effort, and the app’s own when the API says nothing', () => {
    const some = { supported: true, low: { supported: true }, medium: { supported: false }, high: { supported: true }, xhigh: null, max: { supported: false } }
    const [chosen, none, unknown, known] = anthropicModels([
      entry('claude-some', { capabilities: { effort: some } }),
      entry('claude-none', { capabilities: { effort: { supported: false } } }),
      entry('claude-unknown', { capabilities: null }),
      entry('claude-fable-5-2', { capabilities: null })
    ])
    expect(chosen).toMatchObject({ efforts: ['low', 'high'], defaultEffort: 'low' })
    expect(none).toMatchObject({ efforts: [], defaultEffort: 'medium' })
    expect(unknown).toMatchObject({ efforts: ALL, defaultEffort: 'medium' })
    // A model of the app's own list keeps its default.
    const fable = MODELS.anthropic.find((m) => m.id === 'claude-fable-5-2')!
    expect(known).toMatchObject({ name: 'Name of claude-fable-5-2', efforts: fable.efforts, defaultEffort: fable.defaultEffort })
  })

  it('takes the output limit the API names, else the app’s own for a model it knows', () => {
    const [named, unknown, known, broken] = anthropicModels([
      entry('claude-big', { max_tokens: 300_000 }),
      entry('claude-unknown'),
      entry('claude-fable-5-2'),
      entry('claude-odd', { max_tokens: 'a lot' })
    ])
    expect(named.maxOutput).toBe(300_000)
    expect(unknown.maxOutput).toBeUndefined()
    expect(known.maxOutput).toBe(128_000)
    expect(broken.maxOutput).toBeUndefined()
  })

  it('replaces the app’s list while it holds, and a model without effort runs without one', async () => {
    const live = anthropicModels(await fakeAnthropicModelList())
    setLiveModels('anthropic', live)
    expect(modelsFor('anthropic')).toBe(live)
    expect(findModel('anthropic', 'claude-opus-5')?.name).toBe('Claude Opus 5')
    expect(findModel('anthropic', 'claude-sonnet-4-5')).toMatchObject({ name: 'Claude Sonnet 4.5 (deprecated)', more: true })
    expect(effortsFor('anthropic', 'claude-haiku-4-5')).toEqual([])
    const persona = { provider: 'anthropic' as const, model: 'claude-haiku-4-5', effort: 'medium' }
    expect(withTurnEffort(persona)).toEqual({ ...persona, effort: '' })
    const other = { ...persona, model: 'claude-opus-5-5' }
    expect(withTurnEffort(other)).toBe(other)
    // A model ID by hand keeps its effort: the app does not know what it takes.
    expect(withTurnEffort({ ...persona, model: 'claude-by-hand' }).effort).toBe('medium')
    // The OpenAI list stays as it is.
    expect(modelsFor('openai')).toBe(MODELS.openai)
    setLiveModels('anthropic', null)
    expect(modelsFor('anthropic')).toBe(MODELS.anthropic)
  })
})

describe('the live list for the saved key', () => {
  function setup(key: string | null = 'sk-ant-one') {
    const state = { key, loads: [] as string[], told: [] as (ModelInfo[] | null)[], fail: false, entries: [entry('claude-a')] as unknown[] }
    const list = new LiveAnthropicModels({
      key: async () => state.key,
      load: async (k) => {
        state.loads.push(k)
        if (state.fail) throw new Error('No answer')
        return state.entries
      },
      onModels: (models) => state.told.push(models)
    })
    return { state, list }
  }

  it('asks nothing without a key', async () => {
    const { state, list } = setup(null)
    expect(await list.models()).toBeNull()
    expect(state.loads).toEqual([])
    expect(state.told).toEqual([])
  })

  it('asks once for callers at the same time, keeps the list for half an hour and asks again after that', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { state, list } = setup()
    const [first, second] = await Promise.all([list.models(), list.models()])
    expect(first?.map((m) => m.id)).toEqual(['claude-a'])
    expect(second).toBe(first)
    expect(state.loads).toEqual(['sk-ant-one'])
    expect(state.told).toEqual([first])
    await list.models()
    expect(state.loads).toHaveLength(1)
    vi.setSystemTime(Date.now() + 31 * 60_000)
    state.entries = [entry('claude-b')]
    expect((await list.models())?.map((m) => m.id)).toEqual(['claude-b'])
    expect(state.loads).toHaveLength(2)
  })

  it('keeps the last list when Anthropic does not answer or lists nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { state, list } = setup()
    const first = await list.models()
    state.fail = true
    vi.setSystemTime(Date.now() + 31 * 60_000)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(await list.models()).toBe(first)
    state.fail = false
    state.entries = []
    expect(await list.models()).toBe(first)
    expect(state.told).toEqual([first])
  })

  it('asks anew for the check for new models, also within the half hour, and says when Anthropic does not answer', async () => {
    const { state, list } = setup()
    const first = await list.models()
    state.entries = [entry('claude-a'), entry('claude-new')]
    const fresh = await list.fresh()
    expect(fresh?.map((m) => m.id)).toEqual(['claude-a', 'claude-new'])
    expect(state.loads).toHaveLength(2)
    expect(state.told).toEqual([first, fresh])
    // The list it got holds for the model fields from then on.
    expect(await list.models()).toBe(fresh)
    state.fail = true
    await expect(list.fresh()).rejects.toThrow('No answer')
    state.fail = false
    state.entries = []
    await expect(list.fresh()).rejects.toThrow('Anthropic listed no models.')
    expect(await setup(null).list.fresh()).toBeNull()
  })

  it('forgets the list of the old key and drops an answer that comes after the key changed', async () => {
    const { state, list } = setup()
    await list.models()
    state.key = 'sk-ant-two'
    list.reset()
    expect(state.told.at(-1)).toBeNull()
    let release!: () => void
    const waiting = new Promise<void>((resolve) => (release = resolve))
    const slow = new LiveAnthropicModels({
      key: async () => state.key,
      load: async () => {
        await waiting
        return [entry('claude-old-key')]
      },
      onModels: (models) => state.told.push(models)
    })
    const pending = slow.models()
    slow.reset()
    release()
    expect(await pending).toBeNull()
    expect(state.told.at(-1)).toBeNull()
    expect((await list.models())?.map((m) => m.id)).toEqual(['claude-a'])
    expect(state.loads).toEqual(['sk-ant-one', 'sk-ant-two'])
  })
})
