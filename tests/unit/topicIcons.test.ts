import tags from 'lucide-static/tags.json'
import { describe, expect, it } from 'vitest'
import { USER_COLORS } from '../../src/shared/defaults'
import { ICON_COLORS, ICON_NAMES, iconColor, iconIdeas, iconLabel, isIconName, MAX_ICON_IDEAS, searchIcons } from '../../src/shared/topicIcons'

describe('the icons of topics', () => {
  it('knows the icons of Lucide by name, and the colors of the app', () => {
    expect(ICON_NAMES.length).toBeGreaterThan(2000)
    expect(isIconName('globe')).toBe(true)
    expect(isIconName('toString')).toBe(false)
    expect(isIconName('')).toBe(false)
    expect(iconLabel('party-popper')).toBe('Party popper')
    expect(ICON_COLORS.map((c) => c.hex)).toEqual(USER_COLORS)
    expect(iconColor(' #3b82f6 ')).toBe('#3B82F6')
    expect(iconColor('blue')).toBe('')
  })

  it('keeps ideas that are icons, each once and without the icon itself', () => {
    expect(iconIdeas(['rocket', 'globe', 'nothing', 'rocket', 'palette'], 'globe')).toEqual(['rocket', 'palette'])
    expect(iconIdeas('rocket', 'globe')).toEqual([])
    expect(iconIdeas(ICON_NAMES.slice(0, 20), 'x')).toHaveLength(MAX_ICON_IDEAS)
  })

  it('finds icons by their names and English keywords, the best first', () => {
    expect(searchIcons('globe', tags, 5).names[0]).toBe('globe')
    expect(searchIcons('Piggy bank', tags, 5)).toEqual({ names: ['piggy-bank'], total: 1 })
    expect(searchIcons('money', tags, 60).names).toEqual(expect.arrayContaining(['wallet', 'piggy-bank', 'coins']))
    expect(searchIcons('Kochen', tags, 60)).toEqual({ names: [], total: 0 })
    expect(searchIcons('  ', tags, 60)).toEqual({ names: [], total: 0 })
    const many = searchIcons('arrow', tags, 60)
    expect(many.names).toHaveLength(60)
    expect(many.total).toBeGreaterThan(60)
  })
})
