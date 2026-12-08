// The green lamp next to a room or a topic names the AIs at work there.

import { describe, expect, it } from 'vitest'
import { workingLabel, workingNames } from '../../src/renderer/src/working'
import type { LiveTurn } from '../../src/shared/types'

const turn = (topicId: string, roomId: string, personaName: string) => ({ topicId, roomId, personaName }) as LiveTurn

describe('the AIs at work', () => {
  const turns = [turn('web', 'main', 'Mira'), turn('web', 'design', 'Kim'), turn('web', 'design', 'Mira'), turn('shop', 'main', 'Lena')]

  it('names the AIs of a room, and of all rooms of a topic once each', () => {
    expect(workingNames(turns, 'web', 'design')).toEqual(['Kim', 'Mira'])
    expect(workingNames(turns, 'web', 'main')).toEqual(['Mira'])
    expect(workingNames(turns, 'web')).toEqual(['Mira', 'Kim'])
    expect(workingNames(turns, 'shop', 'design')).toEqual([])
  })

  it('says who is at work', () => {
    expect(workingLabel(['Mira'])).toBe('Mira is at work')
    expect(workingLabel(['Mira', 'Kim', 'Lena'])).toBe('Mira, Kim and Lena are at work')
  })
})
