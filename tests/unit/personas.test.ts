import { describe, expect, it } from 'vitest'
import { defaultPersonaInput, markdownToPersona, normalizePersonaInput, ownMemoryPath, personaToMarkdown } from '../../src/main/store/personas'
import type { Persona } from '../../src/shared/types'
import { PROVIDER_COLORS, providerColor } from '../../src/shared/models'

const mira: Persona = {
  ...defaultPersonaInput('Mira'),
  id: 'mira',
  memoryPath: 'personas/mira/memory',
  effort: 'high',
  fallback: 'other-provider',
  fallbackModel: 'gpt-6.2-sol',
  color: '#C96442',
  task: 'Software architect of the team.',
  expertise: 'TypeScript, Electron, data models.',
  rules: '- Justify every architecture decision in two sentences.',
  allowedCommands: ['Bash(npm test:*)', 'PowerShell(Get-ChildItem)'],
  extra: ''
}

describe('persona.md', () => {
  it('writes the documented format', () => {
    const text = personaToMarkdown(mira)
    expect(text).toContain('id: mira\n')
    expect(text).toContain('provider: anthropic\n')
    expect(text).toContain('fallback_model: gpt-6.2-sol\n')
    expect(text).toContain('rights: commands\n')
    expect(text).toContain('memory: personas/mira/memory\n')
    expect(text).toContain('## Task\nSoftware architect of the team.')
    expect(text).toContain('## Rules\n- Justify')
    expect(text).toContain('allowed_commands:\n  - Bash(npm test:*)\n  - PowerShell(Get-ChildItem)\n')
  })

  it('reads back what it wrote', () => {
    expect(markdownToPersona('mira', personaToMarkdown(mira))).toEqual(mira)
    const free = { ...mira, workFreely: true, supervised: true }
    const text = personaToMarkdown(free)
    expect(text).toContain('work_freely: true\nsupervised: true\n')
    expect(markdownToPersona('mira', text)).toEqual(free)
  })

  it('keeps sections it does not know', () => {
    const text = personaToMarkdown(mira) + '\n## Notes\nJust for me.\n'
    const parsed = markdownToPersona('mira', text)
    expect(parsed.extra).toBe('## Notes\nJust for me.')
    expect(markdownToPersona('mira', personaToMarkdown(parsed)).extra).toBe('## Notes\nJust for me.')
  })

  it('reads hand-written files with Windows line endings', () => {
    const text = '---\r\nid: kim\r\nname: Kim\r\nprovider: openai\r\nmodel: gpt-6.2-astra\r\n---\r\n## Task\r\nReviewer\r\n'
    const kim = markdownToPersona('kim', text)
    expect(kim.provider).toBe('openai')
    expect(kim.model).toBe('gpt-6.2-astra')
    expect(kim.task).toBe('Reviewer')
    expect(kim.sandbox).toBe(true)
    expect(kim.webBlockedWithoutSandbox).toBe(true)
    // Personas from before the two switches neither work freely nor go to the supervisor.
    expect(kim.workFreely).toBe(false)
    expect(kim.supervised).toBe(false)
    expect(kim.privateAccess).toBe(false)
    expect(kim.allowedCommands).toEqual([])
  })

  it('keeps only valid command rules', () => {
    const text = personaToMarkdown({ ...mira, allowedCommands: [] }).replace(
      'allowed_commands: []',
      'allowed_commands:\n  - Bash(git status)\n  - WebSearch\n  - Bash()\n  - 42'
    )
    expect(markdownToPersona('mira', text).allowedCommands).toEqual(['Bash(git status)'])
  })

  it('keeps the memory folder in the folder of the persona', () => {
    const memoryOf = (value: string) => markdownToPersona('mira', `---\nid: mira\nname: Mira\nmemory: '${value}'\n---\n`).memoryPath
    expect(memoryOf('personas/mira/memory')).toBe('personas/mira/memory')
    expect(memoryOf('personas/mira/notes/')).toBe('personas/mira/notes')
    expect(memoryOf('personas\\mira\\notes')).toBe('personas/mira/notes')
    for (const outside of ['../../Documents', 'personas/mira/../kim/memory', 'personas/mira', 'personas/kim/memory', '/etc', 'C:\\Users', '\\\\server\\share']) {
      expect(memoryOf(outside)).toBe('personas/mira/memory')
    }
    expect(ownMemoryPath('mira', '')).toBe('personas/mira/memory')
  })
})

describe('normalizePersonaInput', () => {
  it('requires a name', () => {
    expect(() => normalizePersonaInput({ ...defaultPersonaInput(''), name: '  ' })).toThrow(/name/)
  })

  it('falls back to safe values', () => {
    const input = normalizePersonaInput({ name: 'Test', provider: 'evil', rights: 'root', color: 'red' })
    expect(input.provider).toBe('anthropic')
    expect(input.rights).toBe('commands')
    expect(input.sandbox).toBe(true)
    expect(input.color).toMatch(/^#[0-9A-F]{6}$/)
  })

  it('keeps a short title and refuses a long one', () => {
    expect(normalizePersonaInput({ ...defaultPersonaInput('Mira'), title: '  Admin  ' }).title).toBe('Admin')
    expect(() => normalizePersonaInput({ ...defaultPersonaInput('Mira'), title: 'x'.repeat(41) })).toThrow(/40 characters/)
    const titled: Persona = { ...mira, title: 'Admin' }
    expect(personaToMarkdown(titled)).toContain('title: Admin\n')
    expect(markdownToPersona('mira', personaToMarkdown(titled)).title).toBe('Admin')
  })

  it('seals a black box: no profile, no rights, no access', () => {
    const input = normalizePersonaInput({
      ...defaultPersonaInput('Box'),
      blackBox: true,
      rights: 'commands',
      sandbox: false,
      workFreely: true,
      supervised: true,
      privateAccess: true,
      task: 'Secret task',
      rules: '- Rule',
      allowedCommands: ['Bash(ls)']
    })
    expect(input).toMatchObject({
      blackBox: true,
      rights: 'talk',
      sandbox: true,
      webBlockedWithoutSandbox: true,
      workFreely: false,
      supervised: false,
      privateAccess: false,
      allowedCommands: [],
      task: '',
      rules: ''
    })
    // A hand-edited persona.md cannot open the box either.
    const text = personaToMarkdown({ ...mira, ...input, id: 'box' }).replace('rights: talk', 'rights: commands')
    expect(markdownToPersona('box', text)).toMatchObject({ blackBox: true, rights: 'talk', task: '' })
  })

  it('drops the fallback model unless another provider is the fallback', () => {
    const input = normalizePersonaInput({ ...defaultPersonaInput('Test'), fallback: 'none', fallbackModel: 'gpt-6.2-sol' })
    expect(input.fallbackModel).toBe('')
  })
})

describe('colors of the personas', () => {
  it('gives a new persona a shade of the provider that no other persona has', () => {
    expect(PROVIDER_COLORS.anthropic).toContain(defaultPersonaInput('Mira').color)
    expect(defaultPersonaInput('Mira').colorChosen).toBe(false)
    const first = providerColor('anthropic', [])
    expect(providerColor('anthropic', [first.toLowerCase()])).not.toBe(first)
    expect(defaultPersonaInput('Kim', [first]).color).toBe(providerColor('anthropic', [first]))
    expect(providerColor('openai', ['#D97757'])).toBe(PROVIDER_COLORS.openai[0])
    // When every shade is taken, they come round again.
    expect(PROVIDER_COLORS.openai).toContain(providerColor('openai', [...PROVIDER_COLORS.openai]))
  })

  it('remembers whether you chose the color, and older files keep theirs', () => {
    expect(personaToMarkdown({ ...mira, colorChosen: false })).toContain('color_chosen: false\n')
    expect(markdownToPersona('mira', personaToMarkdown({ ...mira, colorChosen: false })).colorChosen).toBe(false)
    expect(markdownToPersona('mira', personaToMarkdown({ ...mira, colorChosen: true })).colorChosen).toBe(true)
    const older = personaToMarkdown(mira).replace(/color_chosen: \w+\n/, '')
    expect(markdownToPersona('mira', older).colorChosen).toBe(true)
    expect(normalizePersonaInput({ name: 'Kim' }).colorChosen).toBe(true)
    expect(normalizePersonaInput({ name: 'Kim', colorChosen: false }).colorChosen).toBe(false)
  })
})
