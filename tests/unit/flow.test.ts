import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_HANDOVERS, RoomFlows, type CircleTurn, type EndedTurn } from '../../src/main/agents/flow'
import type { RoomFlowState, TurnReason } from '../../src/shared/types'

interface Request {
  personaId: string
  reason: TurnReason
  round: number
  calledBy?: string
  reactionRound?: number
  circle?: CircleTurn
}

let requests: Request[]
let notes: string[]
let states: RoomFlowState[]
let led: string[]
let flows: RoomFlows

const NAMES: Record<string, string> = { mira: 'Mira', kim: 'Kim', lena: 'Lena' }

beforeEach(() => {
  requests = []
  notes = []
  states = []
  led = []
  flows = new RoomFlows({
    request: (_t, _r, personaId, reason, round, calledBy, reactionRound, circle) =>
      requests.push({ personaId, reason, round, calledBy, reactionRound, circle }),
    note: (_t, _r, text) => notes.push(text),
    led: (_t, _r, personaId, mentions) => led.push(`${personaId}>${mentions.join(',')}`),
    nameOf: (id) => NAMES[id] ?? id,
    changed: (state) => states.push(state)
  })
})

function ended(personaId: string, reason: TurnReason, round: number, outcome: EndedTurn['outcome'] = 'answer', mentions: string[] = []): void {
  flows.turnEnded('t', 'r', { personaId, reason, round, outcome, mentions })
}

const phase = () => flows.state('t', 'r').phase
const taken = () => requests.splice(0).map((r) => `${r.personaId}:${r.reason}`)
/** The reactions asked for, with their reaction round: “mira:2”. */
const reactions = () =>
  requests
    .splice(0)
    .filter((r) => r.reason === 'reaction')
    .map((r) => `${r.personaId}:${r.reactionRound}`)

describe('course of a room', () => {
  it('lets everyone answer, then react once, then it is quiet', () => {
    flows.userPost('t', 'r', ['mira', 'kim', 'lena'], '')
    expect(taken()).toEqual(['mira:post', 'kim:post', 'lena:post'])
    expect(phase()).toBe('answers')
    ended('mira', 'post', 1)
    ended('kim', 'post', 1)
    expect(taken()).toEqual([])
    ended('lena', 'post', 1)
    expect(taken()).toEqual(['mira:reaction', 'kim:reaction', 'lena:reaction'])
    expect(notes).toEqual(['Reaction round: Mira, Kim and Lena.'])
    expect(phase()).toBe('reactions')
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1, 'pass')
    ended('lena', 'reaction', 1)
    expect(taken()).toEqual([])
    expect(phase()).toBe('idle')
  })

  it('sums up after the reaction round when the room names someone', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], 'lena')
    taken()
    ended('mira', 'post', 1)
    ended('kim', 'post', 1)
    taken()
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1)
    expect(taken()).toEqual(['lena:summary'])
    expect(phase()).toBe('summary')
    ended('lena', 'summary', 1)
    expect(phase()).toBe('idle')
  })

  it('has no reaction round with a single answer, and failed answers do not react', () => {
    flows.userPost('t', 'r', ['mira'], 'lena')
    taken()
    ended('mira', 'post', 1)
    expect(taken()).toEqual([])
    expect(phase()).toBe('idle')

    flows.userPost('t', 'r', ['mira', 'kim', 'lena'], '')
    taken()
    ended('mira', 'post', 2, 'error')
    ended('kim', 'post', 2, 'pass')
    ended('lena', 'post', 2)
    // Kim passed but reads Lena's answer; Lena has nothing to react to; Mira failed.
    expect(taken()).toEqual(['kim:reaction'])
  })

  it('lets a new post of yours replace the reaction round', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], '')
    ended('mira', 'post', 1)
    ended('kim', 'post', 1)
    taken()
    flows.userPost('t', 'r', ['mira', 'kim'], '')
    expect(taken()).toEqual(['mira:post', 'kim:post'])
    expect(requests).toEqual([])
    // The reaction turns of the earlier post end; they do not count for the new one.
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1)
    expect(phase()).toBe('answers')
    // Nor does an answer to the earlier post that was still running.
    ended('mira', 'post', 1)
    expect(phase()).toBe('answers')
    ended('mira', 'post', 2)
    ended('kim', 'post', 2)
    expect(taken()).toEqual(['mira:reaction', 'kim:reaction'])
  })

  it('offers “Continue without …” once someone is done, and starts the reaction round without the slow one', () => {
    flows.userPost('t', 'r', ['mira', 'kim', 'lena'], '')
    taken()
    expect(flows.canSkip('t', 'r', 'lena')).toBe(false)
    ended('mira', 'post', 1)
    expect(flows.canSkip('t', 'r', 'lena')).toBe(true)
    expect(flows.canSkip('t', 'r', 'mira')).toBe(false)
    ended('kim', 'post', 1)
    flows.skip('t', 'r', 'lena')
    expect(notes).toEqual(['Continuing without Lena.', 'Reaction round: Mira and Kim.'])
    expect(taken()).toEqual(['mira:reaction', 'kim:reaction'])
    expect(flows.canSkip('t', 'r', 'lena')).toBe(false)
    // The late answer comes, but gets no reaction round of its own.
    ended('lena', 'post', 1)
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1)
    expect(taken()).toEqual([])
    expect(phase()).toBe('idle')
  })

  it('hands over with @Name, and while answers come in only to AIs outside the round', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], '')
    taken()
    ended('mira', 'post', 1, 'answer', ['kim', 'lena'])
    expect(requests).toEqual([{ personaId: 'lena', reason: 'handover', round: 1, calledBy: 'mira' }])
    requests = []
    ended('kim', 'post', 1)
    expect(taken()).toEqual(['mira:reaction', 'kim:reaction'])
    // A pass or a failed turn hands over nothing.
    ended('mira', 'reaction', 1, 'pass', ['lena'])
    ended('kim', 'reaction', 1, 'error', ['lena'])
    expect(taken()).toEqual([])
  })

  it('hands over with @Name to an AI of the round that gets no reaction round', () => {
    // A room with 0 reaction rounds: Kim answered first, then Mira calls Kim.
    flows.userPost('t', 'r', ['mira', 'kim'], '', { all: 0, by: {} })
    taken()
    ended('kim', 'post', 1)
    ended('mira', 'post', 1, 'answer', ['kim'])
    expect(taken()).toEqual(['kim:handover'])
    expect(phase()).toBe('idle')

    // Its own number counts too, also while it still answers; the others react as before.
    flows.userPost('t', 'r', ['mira', 'kim'], '', { all: 1, by: { kim: 0 } })
    taken()
    ended('mira', 'post', 2, 'answer', ['kim'])
    expect(taken()).toEqual(['kim:handover'])
    ended('kim', 'post', 2)
    expect(taken()).toEqual(['mira:reaction'])
  })

  it(`asks you after ${MAX_HANDOVERS} handovers and goes on only when you say so`, () => {
    flows.userPost('t', 'r', ['mira'], '')
    taken()
    let from = 'mira'
    let to = 'kim'
    ended(from, 'post', 1, 'answer', [to])
    for (let i = 1; i < MAX_HANDOVERS; i++) {
      ;[from, to] = [to, from]
      ended(from, 'handover', 1, 'answer', [to])
    }
    expect(requests).toHaveLength(MAX_HANDOVERS)
    expect(flows.state('t', 'r').handovers).toBe(MAX_HANDOVERS)
    requests = []
    // The sixth handover waits for you.
    ended(to, 'handover', 1, 'answer', [from])
    expect(requests).toEqual([])
    expect(flows.state('t', 'r').held).toEqual([from])
    expect(notes).toEqual([`The AIs handed over ${MAX_HANDOVERS} times without you. Mira waits until you continue.`])
    flows.release('t', 'r', true)
    expect(taken()).toEqual(['mira:handover'])
    expect(flows.state('t', 'r')).toMatchObject({ held: [], handovers: 1 })

    // Stop here: nobody is called, and your next post starts fresh.
    for (let i = 0; i < MAX_HANDOVERS; i++) {
      ended(from, 'handover', 1, 'answer', [to])
      ;[from, to] = [to, from]
    }
    expect(flows.state('t', 'r').held).toHaveLength(1)
    requests = []
    flows.release('t', 'r', false)
    expect(requests).toEqual([])
    expect(notes.at(-1)).toBe('The handovers stop here.')
    expect(flows.state('t', 'r').held).toEqual([])
    flows.userPost('t', 'r', ['kim'], '')
    expect(flows.state('t', 'r')).toMatchObject({ handovers: 0, held: [], phase: 'answers' })
  })

  it('hands over nothing from a round that is over, after a new post of yours or a stop', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], '')
    taken()
    flows.userPost('t', 'r', ['kim'], '')
    taken()
    // Mira still answered your first post, with @Lena: the post stays, but Lena is not called.
    ended('mira', 'post', 1, 'answer', ['lena'])
    expect(taken()).toEqual([])
    ended('kim', 'post', 2, 'answer', ['lena'])
    expect(taken()).toEqual(['lena:handover'])
    // An answer that still comes after the stop button calls no one either.
    flows.stopAll()
    ended('lena', 'handover', 2, 'answer', ['mira'])
    expect(taken()).toEqual([])
    expect(phase()).toBe('idle')
  })

  it('ends every round with the stop button', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], '')
    ended('mira', 'post', 1)
    flows.stopAll()
    expect(phase()).toBe('idle')
    ended('kim', 'post', 1, 'stopped')
    taken()
    expect(requests).toEqual([])
    expect(phase()).toBe('idle')
    expect(states.at(-1)).toMatchObject({ topicId: 't', roomId: 'r', phase: 'idle' })
  })

  it('forgets the rooms of a topic that is gone', () => {
    flows.userPost('t', 'r', ['mira'], '')
    flows.userPost('other', 'r', ['kim'], '')
    flows.forget('t')
    expect(states.at(-1)).toMatchObject({ topicId: 't', roomId: 'r', phase: 'idle', held: [] })
    expect(flows.states().map((s) => s.topicId)).toEqual(['other'])
  })
})

describe('reaction rounds', () => {
  it('goes on as often as the room allows, and only while someone wrote something new', () => {
    flows.userPost('t', 'r', ['mira', 'kim', 'lena'], '', { all: 3, by: {} })
    taken()
    ended('mira', 'post', 1)
    ended('kim', 'post', 1)
    ended('lena', 'post', 1)
    expect(reactions()).toEqual(['mira:1', 'kim:1', 'lena:1'])
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1, 'pass')
    ended('lena', 'reaction', 1, 'pass')
    // Only Mira wrote something new: the others read it, she does not react to herself.
    expect(reactions()).toEqual(['kim:2', 'lena:2'])
    expect(flows.state('t', 'r').phase).toBe('reactions')
    ended('kim', 'reaction', 1)
    ended('lena', 'reaction', 1, 'pass')
    expect(reactions()).toEqual(['mira:3', 'lena:3'])
    ended('mira', 'reaction', 1)
    ended('lena', 'reaction', 1)
    // Three rounds are the limit.
    expect(taken()).toEqual([])
    expect(phase()).toBe('idle')
    expect(notes).toEqual(['Reaction round: Mira, Kim and Lena.', 'Reaction round 2: Kim and Lena.', 'Reaction round 3: Mira and Lena.'])
  })

  it('ends early when everyone passes', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], '', { all: 5, by: {} })
    ended('mira', 'post', 1)
    ended('kim', 'post', 1)
    taken()
    ended('mira', 'reaction', 1, 'pass')
    ended('kim', 'reaction', 1, 'pass')
    expect(taken()).toEqual([])
    expect(phase()).toBe('idle')
  })

  it('lets each AI have a number of its own', () => {
    flows.userPost('t', 'r', ['mira', 'kim', 'lena'], '', { all: 1, by: { mira: 2, lena: 0 } })
    ended('mira', 'post', 1)
    ended('kim', 'post', 1)
    ended('lena', 'post', 1)
    expect(reactions()).toEqual(['mira:1', 'kim:1'])
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1)
    expect(reactions()).toEqual(['mira:2'])
    ended('mira', 'reaction', 1)
    expect(taken()).toEqual([])
    expect(phase()).toBe('idle')
  })

  it('goes straight to the summary with no reaction rounds', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], 'lena', { all: 0, by: {} })
    ended('mira', 'post', 1)
    ended('kim', 'post', 1)
    expect(taken()).toEqual(['mira:post', 'kim:post', 'lena:summary'])
    expect(notes).toEqual([])
    expect(phase()).toBe('summary')
  })

  it('sums up after the last reaction round', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], 'lena', { all: 2, by: {} })
    ended('mira', 'post', 1)
    ended('kim', 'post', 1)
    taken()
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1)
    expect(taken()).toEqual(['mira:reaction', 'kim:reaction'])
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1, 'pass')
    expect(taken()).toEqual(['lena:summary'])
  })

  it('counts new numbers from the next round on, also in a round under way', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], '', { all: 1, by: {} })
    ended('mira', 'post', 1)
    ended('kim', 'post', 1)
    expect(reactions()).toEqual(['mira:1', 'kim:1'])
    flows.setReactions('t', 'r', { all: 2, by: {} })
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1)
    expect(reactions()).toEqual(['mira:2', 'kim:2'])
    // Fewer rounds: the one under way ends as it is, no new one starts.
    flows.setReactions('t', 'r', { all: 1, by: {} })
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1)
    expect(taken()).toEqual([])
    expect(phase()).toBe('idle')
    // The next post of yours starts with the numbers the room has then.
    flows.userPost('t', 'r', ['mira', 'kim'], '', { all: 0, by: {} })
    ended('mira', 'post', 2)
    ended('kim', 'post', 2)
    expect(taken()).toEqual(['mira:post', 'kim:post'])
    expect(phase()).toBe('idle')
  })

  it('does not count a reaction of an earlier post for the new round', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], '', { all: 2, by: {} })
    ended('mira', 'post', 1)
    ended('kim', 'post', 1)
    taken()
    flows.userPost('t', 'r', ['mira', 'kim'], '', { all: 2, by: {} })
    taken()
    ended('mira', 'reaction', 1)
    ended('kim', 'reaction', 1)
    expect(taken()).toEqual([])
    expect(phase()).toBe('answers')
  })
})

describe('a round an AI started', () => {
  it('runs like one of yours, then the AI leads on and its answer goes to the engine', () => {
    flows.aiPost('t', 'r', 'mira', ['kim', 'lena'], '')
    expect(taken()).toEqual(['kim:post', 'lena:post'])
    ended('kim', 'post', 1)
    ended('lena', 'post', 1)
    expect(taken()).toEqual(['kim:reaction', 'lena:reaction'])
    ended('kim', 'reaction', 1)
    ended('lena', 'reaction', 1, 'pass')
    expect(taken()).toEqual(['mira:lead'])
    expect(phase()).toBe('lead')
    expect(flows.isIdle('t', 'r')).toBe(false)
    // @Name in its answer names who answers next; it hands over to no one.
    ended('mira', 'lead', 1, 'answer', ['kim'])
    expect(led).toEqual(['mira>kim'])
    expect(taken()).toEqual([])
    expect(phase()).toBe('idle')
    expect(flows.isIdle('t', 'r')).toBe(true)
  })

  it('ends when the AI that leads passes', () => {
    flows.aiPost('t', 'r', 'mira', ['kim'], '')
    ended('kim', 'post', 1)
    expect(taken()).toEqual(['kim:post', 'mira:lead'])
    ended('mira', 'lead', 1, 'pass')
    expect(led).toEqual([])
    expect(phase()).toBe('idle')
  })

  it('lets another AI sum up first, and the AI that leads sums up itself', () => {
    flows.aiPost('t', 'r', 'mira', ['kim', 'lena'], 'lena', { all: 0, by: {} })
    ended('kim', 'post', 1)
    ended('lena', 'post', 1)
    expect(taken()).toEqual(['kim:post', 'lena:post', 'lena:summary'])
    ended('lena', 'summary', 1)
    expect(taken()).toEqual(['mira:lead'])
    flows.aiPost('t', 'r', 'mira', ['kim', 'lena'], 'mira', { all: 0, by: {} })
    ended('kim', 'post', 2)
    ended('lena', 'post', 2)
    expect(taken()).toEqual(['kim:post', 'lena:post', 'mira:lead'])
  })

  it('gives way to your post: the AI no longer leads', () => {
    flows.aiPost('t', 'r', 'mira', ['kim'], '')
    flows.userPost('t', 'r', ['kim'], '')
    ended('kim', 'post', 1)
    ended('kim', 'post', 2)
    expect(taken()).toEqual(['kim:post', 'kim:post'])
    expect(phase()).toBe('idle')
    ended('mira', 'lead', 1, 'answer')
    expect(led).toEqual([])
  })

  it('stops with Stop all', () => {
    flows.aiPost('t', 'r', 'mira', ['kim'], '')
    flows.stopAll()
    ended('kim', 'post', 1)
    expect(taken()).toEqual(['kim:post'])
    expect(phase()).toBe('idle')
  })

  it('counts handovers on, as the AIs go on without you', () => {
    flows.userPost('t', 'r', ['mira'], '')
    ended('mira', 'post', 1, 'answer', ['kim'])
    ended('kim', 'handover', 1)
    expect(flows.state('t', 'r').handovers).toBe(1)
    flows.aiPost('t', 'r', 'lena', ['mira'], '')
    expect(flows.state('t', 'r').handovers).toBe(1)
    flows.userPost('t', 'r', ['mira'], '')
    expect(flows.state('t', 'r').handovers).toBe(0)
  })

  it('is not idle while AIs wait for you after the handovers', () => {
    expect(flows.isIdle('t', 'r')).toBe(true)
    flows.userPost('t', 'r', ['mira'], '')
    expect(flows.isIdle('t', 'r')).toBe(false)
    ended('mira', 'post', 1, 'answer', ['kim'])
    for (let i = 0; i < MAX_HANDOVERS; i++) ended(i % 2 ? 'mira' : 'kim', 'handover', 1, 'answer', [i % 2 ? 'kim' : 'mira'])
    expect(flows.state('t', 'r').held.length).toBe(1)
    expect(phase()).toBe('idle')
    expect(flows.isIdle('t', 'r')).toBe(false)
  })
})

describe('a circle', () => {
  /** The turns of the circle asked for: “kim:1:mira+lena” is Kim, the first time round, after Mira and Lena. */
  const circle = () =>
    requests.splice(0).map((r) => (r.reason === 'circle' ? `${r.personaId}:${r.circle?.round}:${r.circle?.before.join('+')}` : `${r.personaId}:${r.reason}`))

  it('lets the AIs answer one after another, each after the ones before it, then it is quiet', () => {
    flows.userPost('t', 'r', ['kim', 'mira', 'lena'], '', undefined, 1)
    expect(notes).toEqual(['Circle: Kim, Mira and Lena, in this order.'])
    expect(phase()).toBe('circle')
    expect(circle()).toEqual(['kim:1:'])
    ended('kim', 'circle', 1)
    expect(circle()).toEqual(['mira:1:kim'])
    // A pass is no answer the next ones come after.
    ended('mira', 'circle', 1, 'pass')
    expect(circle()).toEqual(['lena:1:kim'])
    ended('lena', 'circle', 1)
    expect(requests).toEqual([])
    expect(phase()).toBe('idle')
  })

  it('goes round as often as the room says, while an AI has something new to read, and ends early', () => {
    flows.userPost('t', 'r', ['mira', 'kim', 'lena'], '', undefined, 3)
    expect(notes).toEqual(['Circle: Mira, Kim and Lena, in this order. It goes round 3 times.'])
    ended('mira', 'circle', 1)
    ended('kim', 'circle', 1)
    expect(circle()).toEqual(['mira:1:', 'kim:1:mira', 'lena:1:mira+kim'])
    ended('lena', 'circle', 1, 'pass')
    // Mira has not read Kim yet; Kim and Lena have read everything after the round.
    expect(notes.at(-1)).toBe('Circle, round 2 of 3.')
    expect(circle()).toEqual(['mira:2:'])
    ended('mira', 'circle', 1, 'pass')
    expect(requests).toEqual([])
    expect(notes).not.toContain('Circle, round 3 of 3.')
    expect(phase()).toBe('idle')
  })

  it('goes round in full while the AIs post', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], '', undefined, 2)
    ended('mira', 'circle', 1)
    ended('kim', 'circle', 1)
    ended('mira', 'circle', 1)
    ended('kim', 'circle', 1)
    expect(circle()).toEqual(['mira:1:', 'kim:1:mira', 'mira:2:', 'kim:2:mira'])
    expect(notes).toEqual(['Circle: Mira and Kim, in this order. It goes round 2 times.', 'Circle, round 2 of 2.'])
    expect(phase()).toBe('idle')
  })

  it('leaves out AIs that failed, and goes on without a slow one when you say so', () => {
    flows.userPost('t', 'r', ['mira', 'kim', 'lena'], '', undefined, 2)
    expect(circle()).toEqual(['mira:1:'])
    expect(flows.canSkip('t', 'r', 'mira')).toBe(true)
    expect(flows.canSkip('t', 'r', 'kim')).toBe(false)
    ended('mira', 'circle', 1, 'error')
    expect(circle()).toEqual(['kim:1:'])
    flows.skip('t', 'r', 'kim')
    expect(notes.at(-1)).toBe('Continuing without Kim.')
    expect(flows.canSkip('t', 'r', 'kim')).toBe(false)
    expect(circle()).toEqual(['lena:1:'])
    ended('lena', 'circle', 1)
    // The second time round: Mira failed, Kim is still busy, and Lena has nothing new to read.
    expect(requests).toEqual([])
    expect(phase()).toBe('idle')
    // Kim's late answer stays a post; it starts nothing.
    ended('kim', 'circle', 1)
    expect(requests).toEqual([])
  })

  it('lets @Name of an AI start no one, sums up after the circle and gives way to a new post of yours', () => {
    flows.userPost('t', 'r', ['mira', 'kim'], 'lena', undefined, 1)
    ended('mira', 'circle', 1, 'answer', ['lena'])
    ended('kim', 'circle', 1, 'answer', ['mira'])
    expect(circle()).toEqual(['mira:1:', 'kim:1:mira', 'lena:summary'])
    expect(phase()).toBe('summary')
    ended('lena', 'summary', 1, 'answer', ['kim'])
    expect(requests).toEqual([])
    expect(phase()).toBe('idle')

    flows.userPost('t', 'r', ['mira', 'kim'], '', undefined, 1)
    expect(circle()).toEqual(['mira:1:'])
    flows.userPost('t', 'r', ['kim', 'mira'], '', undefined, 1)
    expect(circle()).toEqual(['kim:1:'])
    // The turn of the earlier post ends; it does not move the new circle on.
    ended('mira', 'circle', 2)
    expect(requests).toEqual([])
    ended('kim', 'circle', 3)
    expect(circle()).toEqual(['mira:1:kim'])
  })

  it('runs for the post of an AI from another room, then the AI leads on, and ends with Stop all', () => {
    flows.aiPost('t', 'r', 'lena', ['mira', 'kim'], '', undefined, 1)
    ended('mira', 'circle', 1)
    ended('kim', 'circle', 1)
    expect(circle()).toEqual(['mira:1:', 'kim:1:mira', 'lena:lead'])
    ended('lena', 'lead', 1, 'answer', ['kim'])
    expect(led).toEqual(['lena>kim'])

    flows.userPost('t', 'r', ['mira', 'kim'], '', undefined, 2)
    circle()
    flows.stopAll()
    expect(phase()).toBe('idle')
    ended('mira', 'circle', 2)
    expect(requests).toEqual([])
  })
})
