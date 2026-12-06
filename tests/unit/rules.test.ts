import { describe, expect, it } from 'vitest'
import {
  cleanRules,
  describeRule,
  formatRule,
  isCommandRule,
  isTopicRule,
  parseRule,
  ruleMayCover
} from '../../src/shared/rules'

describe('permission rules', () => {
  it('parses tool rules with and without content', () => {
    expect(parseRule('Bash(npm test:*)')).toEqual({ tool: 'Bash', content: 'npm test:*' })
    expect(parseRule('WebSearch')).toEqual({ tool: 'WebSearch', content: null })
    expect(parseRule('WebFetch(domain:example.com)')).toEqual({ tool: 'WebFetch', content: 'domain:example.com' })
    expect(parseRule('Bash()')).toBeNull()
    expect(parseRule('Bash( )')).toBeNull()
    expect(parseRule('Bash(echo a\necho b)')).toBeNull()
    expect(parseRule('not a rule!')).toBeNull()
    expect(parseRule(`Bash(${'x'.repeat(600)})`)).toBeNull()
    expect(formatRule('Bash', 'git status')).toBe('Bash(git status)')
    expect(formatRule('WebSearch')).toBe('WebSearch')
  })

  it('keeps commands with the persona and everything else with the topic', () => {
    expect(isCommandRule('Bash(npm test:*)')).toBe(true)
    expect(isCommandRule('PowerShell(Get-ChildItem)')).toBe(true)
    expect(isCommandRule('WebSearch')).toBe(false)
    expect(isTopicRule('WebFetch(domain:example.com)')).toBe(true)
    expect(isTopicRule('Bash(ls)')).toBe(false)
  })

  it('checks roughly whether a rule could cover a command', () => {
    expect(ruleMayCover('Bash(npm test:*)', 'Bash', 'npm test -- --watch')).toBe(true)
    expect(ruleMayCover('Bash(npm test:*)', 'Bash', 'npm install')).toBe(false)
    expect(ruleMayCover('Bash(npm test:*)', 'PowerShell', 'npm test')).toBe(false)
    expect(ruleMayCover('Bash(git status)', 'Bash', ' git status ')).toBe(true)
    expect(ruleMayCover('Bash(git status)', 'Bash', 'git status -s')).toBe(false)
    expect(ruleMayCover('Bash(:*)', 'Bash', 'anything')).toBe(false)
    expect(ruleMayCover('Bash', 'Bash', 'anything')).toBe(true)
  })

  it('describes rules in plain words', () => {
    expect(describeRule('Bash(npm test:*)')).toBe('commands that start with “npm test”')
    expect(describeRule('Bash(git status)')).toBe('the command “git status”')
    expect(describeRule('Bash')).toBe('every Bash command')
    expect(describeRule('WebFetch(domain:example.com)')).toBe('web pages on example.com')
    expect(describeRule('WebSearch')).toBe('web searches')
  })

  it('cleans lists from the window', () => {
    expect(cleanRules(['Bash(ls)', ' Bash(ls) ', 'WebSearch', 42, '', 'bad rule!'], isCommandRule)).toEqual(['Bash(ls)'])
    expect(cleanRules('Bash(ls)', isCommandRule)).toEqual([])
    expect(cleanRules(['WebSearch', 'Bash(ls)', 'WebFetch(domain:a.org)'], isTopicRule)).toEqual([
      'WebSearch',
      'WebFetch(domain:a.org)'
    ])
  })
})
