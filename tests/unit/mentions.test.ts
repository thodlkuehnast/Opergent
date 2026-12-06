import { describe, expect, it } from 'vitest'
import { findMentions, mentionAt, mentionChoices, unknownMentions } from '../../src/shared/mentions'

const people = [
  { id: 'mira', name: 'Mira' },
  { id: 'mira-lee', name: 'Mira Lee' },
  { id: 'kim', name: 'Kim' },
  { id: 'jose', name: 'José' }
]

describe('@Name', () => {
  it('finds the people a post calls, in the order they appear', () => {
    expect(findMentions('@Kim and @Mira, please look.', people)).toEqual(['kim', 'mira'])
    expect(findMentions('@kim what do you think? Thanks @KIM', people)).toEqual(['kim'])
    expect(findMentions('Over to you, @José.', people)).toEqual(['jose'])
  })

  it('lets the longest name win', () => {
    expect(findMentions('@Mira Lee please check', people)).toEqual(['mira-lee'])
    expect(findMentions('@Mira Lee and @Mira', people)).toEqual(['mira-lee', 'mira'])
  })

  it('needs a whole name with a boundary before and after', () => {
    expect(findMentions('@Miranda is not here', people)).toEqual([])
    expect(findMentions('write to team@Kim.com', people)).toEqual([])
    expect(findMentions('@@Kim', people)).toEqual([])
    expect(findMentions('Mira without an at sign', people)).toEqual([])
  })

  it('does not search code', () => {
    expect(findMentions('Run `npm run @kim` first', people)).toEqual([])
    expect(findMentions('```\n@Mira inside a block\n```\nnothing else', people)).toEqual([])
    expect(findMentions('```ts\n@Mira unclosed block', people)).toEqual([])
    expect(findMentions('`@Kim` but @Mira', people)).toEqual(['mira'])
  })
})

describe('an @Name that calls nobody', () => {
  const room = [
    { id: 'e1', name: 'Existence 1' },
    { id: 'e2', name: 'Existence 2' },
    { id: 'kim', name: 'Kim' },
    { id: 'mira-lee', name: 'Mira Lee' }
  ]
  const others = [{ id: 'nova', name: 'Nova' }]
  const check = (text: string) =>
    unknownMentions(text, room, others).map((u) => ({ typed: u.typed, meant: u.meant.map((p) => p.id), elsewhere: u.elsewhere?.id ?? null }))

  it('finds a name with a typo and the names it is close to', () => {
    expect(check('@Existance 2 please answer')).toEqual([{ typed: 'Existance 2', meant: ['e2'], elsewhere: null }])
    expect(check('Thanks @Kiim, go on.')).toEqual([{ typed: 'Kiim', meant: ['kim'], elsewhere: null }])
    expect(check('@Existence, what do you think?')).toEqual([{ typed: 'Existence', meant: ['e1', 'e2'], elsewhere: null }])
    expect(check('@Mira please')).toEqual([{ typed: 'Mira', meant: ['mira-lee'], elsewhere: null }])
  })

  it('names someone who is not in the room', () => {
    expect(check('@Nova, are you there?')).toEqual([{ typed: 'Nova', meant: [], elsewhere: 'nova' }])
  })

  it('says so also when no name is close', () => {
    expect(check('@everyone look')).toEqual([{ typed: 'everyone', meant: [], elsewhere: null }])
  })

  it('leaves calls that fit, e-mail addresses, code and a lone @ alone', () => {
    expect(check('@Existence 2 and @Kim, please')).toEqual([])
    expect(check("@Kim's idea")).toEqual([])
    expect(check('write to team@example.com')).toEqual([])
    expect(check('Run `npm i @types/node` first')).toEqual([])
    expect(check('```\n@Someone in code\n```')).toEqual([])
    expect(check('Meet @ 5, @@Kim, @5pm')).toEqual([])
  })

  it('names each one once, next to the calls that fit', () => {
    expect(check('@Kim and @Kiim and @kiim')).toEqual([{ typed: 'Kiim', meant: ['kim'], elsewhere: null }])
  })
})

describe('the list of names after @', () => {
  const room = [
    { id: 'e1', name: 'Existence 1' },
    { id: 'e2', name: 'Existence 2' },
    { id: 'mira', name: 'Mira' },
    { id: 'mira-lee', name: 'Mira Lee' }
  ]
  const ids = (query: string) => mentionChoices(query, room).map((p) => p.id)

  it('finds the @Name being typed at the cursor', () => {
    expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionAt('Hello @Exi', 10)).toEqual({ start: 6, query: 'Exi' })
    expect(mentionAt('@Existence 2', 12)).toEqual({ start: 0, query: 'Existence 2' })
    expect(mentionAt('@Mira and @K', 12)).toEqual({ start: 10, query: 'K' })
    // Only the text before the cursor counts.
    expect(mentionAt('@Mira, please', 3)).toEqual({ start: 0, query: 'Mi' })
  })

  it('stays out of words, e-mail addresses and other lines', () => {
    expect(mentionAt('no at sign', 10)).toBeNull()
    expect(mentionAt('team@Kim', 8)).toBeNull()
    expect(mentionAt('@@', 2)).toBeNull()
    expect(mentionAt('@Mira\nnext line', 15)).toBeNull()
    expect(mentionAt(`@${'x'.repeat(61)}`, 62)).toBeNull()
  })

  it('narrows the names down with every letter', () => {
    expect(ids('')).toEqual(['e1', 'e2', 'mira', 'mira-lee'])
    expect(ids('e')).toEqual(['e1', 'e2'])
    expect(ids('EXISTENCE ')).toEqual(['e1', 'e2'])
    expect(ids('existence 2')).toEqual([])
    expect(ids('existance')).toEqual([])
    expect(ids(' ')).toEqual([])
  })

  it('also finds a later word of a name, after the names that start with it', () => {
    expect(ids('l')).toEqual(['mira-lee'])
    expect(ids('2')).toEqual(['e2'])
  })

  it('shows no list for a name typed out in full, unless a longer one fits too', () => {
    expect(ids('Existence 1')).toEqual([])
    expect(ids('mira')).toEqual(['mira', 'mira-lee'])
    expect(ids('Mira Lee')).toEqual([])
  })
})
