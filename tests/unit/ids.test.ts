import { describe, expect, it } from 'vitest'
import { isValidId, randomId, slugify, uniqueId } from '../../src/shared/ids'

describe('slugify', () => {
  it('turns titles into short ids', () => {
    expect(slugify('Website-Relaunch')).toBe('website-relaunch')
    expect(slugify('  Größe & Übermut  ')).toBe('groesse-uebermut')
    expect(slugify('Café Crème')).toBe('cafe-creme')
    expect(slugify('Mira')).toBe('mira')
  })

  it('never returns an empty or reserved Windows name', () => {
    expect(slugify('!!!')).toBe('x')
    expect(slugify('CON')).toBe('con-1')
    expect(slugify('lpt1')).toBe('lpt1-1')
  })

  it('limits the length', () => {
    const id = slugify('a'.repeat(30) + ' ' + 'b'.repeat(30))
    expect(id.length).toBeLessThanOrEqual(40)
    expect(id.endsWith('-')).toBe(false)
  })
})

describe('uniqueId', () => {
  it('adds a number when the id is taken', () => {
    expect(uniqueId('mira', [])).toBe('mira')
    expect(uniqueId('mira', ['mira'])).toBe('mira-2')
    expect(uniqueId('mira', ['mira', 'mira-2'])).toBe('mira-3')
    expect(uniqueId('archivist', [], ['archivist'])).toBe('archivist-2')
  })
})

describe('isValidId', () => {
  it('accepts slugs only', () => {
    expect(isValidId('website-relaunch')).toBe(true)
    expect(isValidId('../data')).toBe(false)
    expect(isValidId('Mira')).toBe(false)
    expect(isValidId('')).toBe(false)
    expect(isValidId('-a')).toBe(false)
  })
})

describe('randomId', () => {
  it('makes long random ids of lowercase letters and digits', () => {
    const ids = new Set(Array.from({ length: 200 }, () => randomId()))
    expect(ids.size).toBe(200)
    for (const id of ids) {
      expect(id).toMatch(/^[a-z0-9]{12}$/)
      expect(isValidId(id)).toBe(true)
    }
  })

  it('never returns a taken id', () => {
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('')
    const taken = alphabet.filter((c) => c !== 'q')
    for (let i = 0; i < 20; i++) expect(randomId(taken, 1)).toBe('q')
  })
})
