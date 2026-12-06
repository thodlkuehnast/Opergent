import { describe, expect, it } from 'vitest'
import { compactCount, fileSize, nameWithTitle, percentLeft, totalTokens } from '../../src/shared/labels'

describe('labels', () => {
  it('shows a name with its title', () => {
    expect(nameWithTitle('Mira', 'Admin')).toBe('Mira, Admin')
    expect(nameWithTitle('Mira', '  ')).toBe('Mira')
    expect(nameWithTitle('Mira')).toBe('Mira')
  })

  it('shortens token counts', () => {
    expect(compactCount(950)).toBe('950')
    expect(compactCount(1234)).toBe('1,234')
    expect(compactCount(12_345)).toBe('12.3k')
    expect(compactCount(99_960)).toBe('100k')
    expect(compactCount(456_000)).toBe('456k')
    expect(compactCount(999_600)).toBe('1.00M')
    expect(compactCount(1_234_567)).toBe('1.23M')
    expect(compactCount(-5)).toBe('0')
  })

  it('gives sizes as Explorer does, in steps of 1024', () => {
    expect(fileSize(0)).toBe('0 bytes')
    expect(fileSize(1)).toBe('1 byte')
    expect(fileSize(1023)).toBe('1,023 bytes')
    expect(fileSize(1024)).toBe('1.00 KB')
    expect(fileSize(1536)).toBe('1.50 KB')
    expect(fileSize(13_002_342)).toBe('12.4 MB')
    expect(fileSize(130_023_424)).toBe('124 MB')
    expect(fileSize(1_299_227_607)).toBe('1.21 GB')
    // Never 1000 KB or 100.0 MB
    expect(fileSize(1_048_064)).toBe('1.00 MB')
    expect(fileSize(104_815_657)).toBe('100 MB')
    expect(fileSize(-5)).toBe('0 bytes')
  })

  it('adds up tokens and what is left of a limit', () => {
    expect(totalTokens({ input: 800, output: 50, cache: 3000, context: 3850 })).toBe(3850)
    expect(percentLeft({ used: 34, resetsAt: '' })).toBe(66)
    expect(percentLeft({ used: 12.4, resetsAt: '' })).toBe(88)
    expect(percentLeft({ used: 120, resetsAt: '' })).toBe(0)
  })
})
