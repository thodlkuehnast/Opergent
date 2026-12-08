// How a conversation runs in a room (concept: “Ablauf im Raum”). Only three
// things start a turn: your post, the reaction round and @Name from an AI.
//
// - Your post goes to every AI of the room at once, or with @Name only to the
//   ones named. They answer blind, with the same state.
// - When all have answered, the reaction rounds follow, one unless the room says
//   otherwise: each of them reads the other answers and adds something, disagrees
//   or passes. From the second round on, an AI reacts only if another one posted
//   something new in the round before, and only as often as the room allows it.
// - Then it is quiet until you write or an AI calls another one with @Name.
//   After five such handovers without you, the app asks before it goes on.
// - A new post of yours replaces the reaction round. A turn of an earlier round,
//   before a new post of yours or a stop, hands over to no one when it ends.
// - “Continue without …” starts the reaction round without a slow answer.
// - If the room names one, a persona sums up after the reaction round.
// - With inter-room work, an AI can start a round in another of its rooms with a
//   post, as you do. When that round is over, the AI leads on: its answer starts
//   the next round there, unless it passes. The engine decides whether a round
//   may start; this course only runs it.
// - A room can run a circle instead: the AIs answer one after another, in the
//   order you set, each one reading the answers before it, and the circle goes
//   round as often as the room says. From the second time round on, an AI takes
//   its turn only if another one posted something since its last turn, so the
//   circle ends early when everyone passes. @Name of an AI starts no one in a
//   circle: the order says who speaks.

import { DEFAULT_REACTIONS } from '../../shared/defaults'
import { listNames } from '../../shared/labels'
import type { FlowPhase, RoomFlowState, TurnReason } from '../../shared/types'

/** Handovers with @Name between the AIs before the app asks you. */
export const MAX_HANDOVERS = 5

export type TurnOutcome = 'answer' | 'pass' | 'error' | 'stopped'

export interface EndedTurn {
  personaId: string
  reason: TurnReason
  /** The post of yours the turn belongs to; a turn of an earlier one does not count for the round. */
  round: number
  outcome: TurnOutcome
  /** AIs of the room its post calls with @Name. */
  mentions: string[]
}

/** How many reaction rounds the AIs of a room take: one number for all, and numbers of their own. */
export interface ReactionLimits {
  all: number
  by: Record<string, number>
}

/** A turn in a circle: how many times the circle went round so far, from 1, and who answered before it this time round. */
export interface CircleTurn {
  round: number
  before: string[]
}

export interface FlowActions {
  /**
   * Starts a turn of the persona, or queues it behind the one it is in. A reaction
   * carries the number of its reaction round, from 1, a turn in a circle its place.
   */
  request(
    topicId: string,
    roomId: string,
    personaId: string,
    reason: TurnReason,
    round: number,
    calledBy?: string,
    reactionRound?: number,
    circle?: CircleTurn
  ): void
  /** A short note of the app in the room. */
  note(topicId: string, roomId: string, text: string): void
  /** The AI that leads the round answered after it: its post may start the next round, for the AIs it names or all. */
  led(topicId: string, roomId: string, personaId: string, mentions: string[]): void
  nameOf(personaId: string): string
  changed(state: RoomFlowState): void
}

/** A circle under way: the AIs in their order, and where it stands. */
interface CircleState {
  order: string[]
  /** How many times it goes round at most. */
  times: number
  /** How many times it went round so far, from 1. */
  round: number
  /** The place in the order of the AI whose turn it is, or was last. */
  index: number
  /** The AI the circle waits for; empty when it waits for no one. */
  current: string
  /** The authors of the posts of the circle, in order. */
  posts: string[]
  /** How many of these posts each AI had at its last turn. */
  read: Map<string, number>
  /** Who posted this time round, in order. */
  postedNow: string[]
}

interface RoomState {
  topicId: string
  roomId: string
  phase: FlowPhase
  /** Counts your posts in the room; turns carry the number of the post they belong to. */
  roundNo: number
  /** The AIs your post went to. */
  round: string[]
  /** Answers the reaction round still waits for. */
  waiting: Set<string>
  /** AIs of the round whose answer is a post. */
  posted: Set<string>
  /** AIs of the round whose answer failed or was stopped; they do not react. */
  failed: Set<string>
  /** Answers you chose not to wait for. */
  skipped: Set<string>
  /** Reaction turns that have not ended. */
  reacting: Set<string>
  /** The reaction round under way, from 1; 0 before the first. */
  reactionRound: number
  /** AIs whose reaction in this round is a post, which the others can react to in the next. */
  reacted: Set<string>
  reactions: ReactionLimits
  summaryBy: string
  /** The AI whose post started the round; it leads on when the round is over. Empty for a round of yours. */
  leader: string
  /** The circle of the round, when the room runs one; it stays until the next round, also when it is over. */
  circle: CircleState | null
  handovers: number
  held: { personaId: string; calledBy: string }[]
}

function names(actions: FlowActions, ids: string[]): string {
  return listNames(ids.map((id) => actions.nameOf(id)))
}

export class RoomFlows {
  private readonly rooms = new Map<string, RoomState>()

  constructor(private readonly actions: FlowActions) {}

  state(topicId: string, roomId: string): RoomFlowState {
    return this.publicState(this.get(topicId, roomId))
  }

  states(): RoomFlowState[] {
    return [...this.rooms.values()].map((s) => this.publicState(s))
  }

  /** Whether “Continue without …” is offered for this AI: the reaction round waits only for it and others. */
  canSkip(topicId: string, roomId: string, personaId: string): boolean {
    const state = this.rooms.get(key(topicId, roomId))
    // In a circle: the AI whose turn it is, when another one can go on.
    if (state?.phase === 'circle' && state.circle) {
      return state.circle.current === personaId && !state.skipped.has(personaId) && state.circle.order.length > 1
    }
    if (!state || state.phase !== 'answers' || !state.waiting.has(personaId) || state.skipped.has(personaId)) return false
    // Someone has to be done already, or there is nothing to react to.
    return state.round.length > 1 && state.waiting.size < state.round.length
  }

  /** Whether nothing goes on in the room: no round, and no AI waits for you after the handovers. */
  isIdle(topicId: string, roomId: string): boolean {
    const state = this.rooms.get(key(topicId, roomId))
    return !state || (state.phase === 'idle' && state.held.length === 0)
  }

  /**
   * Your post: the AIs it is for answer, the earlier round ends. With a number of
   * times, they answer in a circle, in the order of the targets.
   */
  userPost(topicId: string, roomId: string, targets: string[], summaryBy: string, reactions?: ReactionLimits, circles = 0): void {
    const state = this.get(topicId, roomId)
    state.handovers = 0
    state.held = []
    this.startRound(state, targets, summaryBy, '', reactions, circles)
  }

  /**
   * The post of an AI from another room, or its answer when it leads: the AIs it
   * is for answer as they do after yours, and when the round is over the AI leads
   * on. Handovers still count, as they do without you.
   */
  aiPost(topicId: string, roomId: string, leader: string, targets: string[], summaryBy: string, reactions?: ReactionLimits, circles = 0): void {
    this.startRound(this.get(topicId, roomId), targets, summaryBy, leader, reactions, circles)
  }

  private startRound(state: RoomState, targets: string[], summaryBy: string, leader: string, reactions?: ReactionLimits, circles = 0): void {
    const { topicId, roomId } = state
    state.roundNo++
    state.round = [...targets]
    state.waiting = new Set(targets)
    state.posted = new Set()
    state.failed = new Set()
    state.skipped = new Set()
    state.reacting = new Set()
    state.reactionRound = 0
    state.reacted = new Set()
    if (reactions) state.reactions = reactions
    state.summaryBy = summaryBy
    state.leader = leader
    state.circle = null
    if (circles > 0 && targets.length) {
      state.waiting = new Set()
      state.circle = { order: [...targets], times: circles, round: 1, index: -1, current: '', posts: [], read: new Map(), postedNow: [] }
      state.phase = 'circle'
      if (targets.length > 1) {
        const times = circles > 1 ? ` It goes round ${circles} times.` : ''
        this.actions.note(topicId, roomId, `Circle: ${names(this.actions, targets)}, in this order.${times}`)
      }
      this.nextInCircle(state)
    } else {
      state.phase = targets.length ? 'answers' : 'idle'
      for (const id of targets) this.actions.request(topicId, roomId, id, 'post', state.roundNo)
    }
    this.actions.changed(this.publicState(state))
  }

  /** A turn has ended: the round may go on, and its @Name calls are handed over. */
  turnEnded(topicId: string, roomId: string, turn: EndedTurn): void {
    const state = this.get(topicId, roomId)
    const { personaId, reason, outcome } = turn
    const current = turn.round === state.roundNo
    if (current && reason === 'post' && state.phase === 'answers' && state.waiting.has(personaId)) {
      state.waiting.delete(personaId)
      if (outcome === 'answer') state.posted.add(personaId)
      if (outcome === 'error' || outcome === 'stopped') state.failed.add(personaId)
    }
    if (current && reason === 'reaction' && state.reacting.has(personaId)) {
      state.reacting.delete(personaId)
      if (outcome === 'answer') state.reacted.add(personaId)
      if (outcome === 'error' || outcome === 'stopped') state.failed.add(personaId)
    }
    if (current && reason === 'circle' && state.circle) {
      const circle = state.circle
      state.waiting.delete(personaId)
      // A late answer after “Continue without …” counts too: the others read it at their next turn.
      if (outcome === 'answer') {
        state.posted.add(personaId)
        circle.posts.push(personaId)
        circle.postedNow.push(personaId)
      }
      if (outcome === 'error' || outcome === 'stopped') state.failed.add(personaId)
      if (state.phase === 'circle' && circle.current === personaId) this.nextInCircle(state)
    }
    if (current && reason === 'summary' && state.phase === 'summary') this.finishRound(state)
    if (current && reason === 'lead' && state.phase === 'lead') {
      state.phase = 'idle'
      state.leader = ''
      // Its answer is the next post of the round; @Name in it names who answers, it hands over to no one.
      if (outcome === 'answer') this.actions.led(state.topicId, state.roomId, personaId, turn.mentions)
    }
    // @Name in a post of a round that is over starts no one: the post stays, the others read it next time.
    // In a circle the order says who speaks, so @Name of an AI starts no one either.
    if (current && outcome === 'answer' && reason !== 'lead' && !state.circle) {
      for (const to of turn.mentions) if (to !== personaId) this.handover(state, personaId, to)
    }
    this.advance(state)
    this.actions.changed(this.publicState(state))
  }

  /** New numbers of reaction rounds for a room; they count from the next round on, also in one under way. */
  setReactions(topicId: string, roomId: string, reactions: ReactionLimits): void {
    this.get(topicId, roomId).reactions = reactions
  }

  /** “Continue without …”: the reaction round does not wait for this answer. */
  skip(topicId: string, roomId: string, personaId: string): void {
    if (!this.canSkip(topicId, roomId, personaId)) return
    const state = this.get(topicId, roomId)
    state.skipped.add(personaId)
    this.actions.note(topicId, roomId, `Continuing without ${this.actions.nameOf(personaId)}.`)
    if (state.phase === 'circle') this.nextInCircle(state)
    else this.advance(state)
    this.actions.changed(this.publicState(state))
  }

  /** Your answer after five handovers: go on with the AIs that were called, or not. */
  release(topicId: string, roomId: string, go: boolean): void {
    const state = this.rooms.get(key(topicId, roomId))
    if (!state || state.held.length === 0) return
    const held = state.held
    state.held = []
    if (go) {
      state.handovers = 0
      for (const { personaId, calledBy } of held) {
        state.handovers++
        this.actions.request(topicId, roomId, personaId, 'handover', state.roundNo, calledBy)
      }
    } else {
      this.actions.note(topicId, roomId, 'The handovers stop here.')
    }
    this.actions.changed(this.publicState(state))
  }

  /** Stop all: every round ends, nothing waits any more. */
  stopAll(): void {
    for (const state of this.rooms.values()) {
      const busy = state.phase !== 'idle' || state.held.length > 0
      // Turns that end after the stop belong to a round that is over.
      state.roundNo++
      state.phase = 'idle'
      state.leader = ''
      state.circle = null
      state.waiting.clear()
      state.reacting.clear()
      state.held = []
      if (busy) this.actions.changed(this.publicState(state))
    }
  }

  /** A topic is gone: its rooms forget their course. */
  forget(topicId: string): void {
    for (const [k, state] of this.rooms) {
      if (state.topicId !== topicId) continue
      this.rooms.delete(k)
      state.phase = 'idle'
      state.leader = ''
      state.circle = null
      state.waiting.clear()
      state.reacting.clear()
      state.held = []
      this.actions.changed(this.publicState(state))
    }
  }

  private handover(state: RoomState, from: string, to: string): void {
    // While the answers come in, an AI of the round reads the call in the reaction round anyway.
    // Without a reaction round for it, as in a room with 0 reaction rounds, the call starts it as at any other time.
    if (
      state.phase === 'answers' &&
      state.round.includes(to) &&
      reactionLimit(state, to) > 0 &&
      !state.skipped.has(to) &&
      !state.failed.has(to)
    ) {
      return
    }
    if (state.held.some((h) => h.personaId === to)) return
    if (state.handovers >= MAX_HANDOVERS) {
      if (state.held.length === 0) {
        this.actions.note(
          state.topicId,
          state.roomId,
          `The AIs handed over ${MAX_HANDOVERS} times without you. ${this.actions.nameOf(to)} waits until you continue.`
        )
      }
      state.held.push({ personaId: to, calledBy: from })
      return
    }
    state.handovers++
    this.actions.request(state.topicId, state.roomId, to, 'handover', state.roundNo, from)
  }

  private advance(state: RoomState): void {
    if (state.phase === 'answers' && [...state.waiting].every((id) => state.skipped.has(id))) {
      this.nextReactionRound(state, state.posted)
      return
    }
    if (state.phase === 'reactions' && state.reacting.size === 0) this.nextReactionRound(state, state.reacted)
  }

  /**
   * The next turn of the circle: the next AI in the order that has not failed and
   * is not still busy with an answer you went on without. From the second time
   * round on, only an AI that has something new to read: a post of another AI
   * since its last turn. When no one is left, the circle is over.
   */
  private nextInCircle(state: RoomState): void {
    const circle = state.circle
    if (!circle) return
    circle.current = ''
    const may = (id: string) => {
      if (state.failed.has(id) || state.waiting.has(id)) return false
      return circle.round === 1 || circle.posts.slice(circle.read.get(id) ?? 0).some((by) => by !== id)
    }
    for (;;) {
      circle.index++
      if (circle.index >= circle.order.length) {
        if (circle.round >= circle.times) break
        circle.round++
        circle.index = 0
        circle.postedNow = []
        // No one has anything new to read: the circle ends early.
        if (!circle.order.some(may)) break
        this.actions.note(state.topicId, state.roomId, `Circle, round ${circle.round} of ${circle.times}.`)
      }
      const id = circle.order[circle.index]
      if (!may(id)) continue
      circle.current = id
      circle.read.set(id, circle.posts.length)
      state.waiting.add(id)
      const before = circle.postedNow.filter((by) => by !== id)
      this.actions.request(state.topicId, state.roomId, id, 'circle', state.roundNo, undefined, undefined, { round: circle.round, before })
      return
    }
    // The circle is over: the summary, if the room names someone and two or more posted, then the AI that leads.
    if (state.summaryBy && state.summaryBy !== state.leader && state.posted.size > 1) {
      state.phase = 'summary'
      this.actions.request(state.topicId, state.roomId, state.summaryBy, 'summary', state.roundNo)
    } else {
      this.finishRound(state)
    }
  }

  /**
   * The next reaction round: each AI of your post that may react that often, if
   * another AI posted something it can react to. Without one the round is over,
   * and the summary follows if the room names an AI for it and two or more answered.
   * The AI that leads the round sums up itself when it leads on.
   */
  private nextReactionRound(state: RoomState, posted: Set<string>): void {
    const number = state.reactionRound + 1
    const reactors = state.round.filter(
      (id) =>
        !state.waiting.has(id) && !state.failed.has(id) && reactionLimit(state, id) >= number && [...posted].some((other) => other !== id)
    )
    if (reactors.length > 0) {
      state.phase = 'reactions'
      state.reactionRound = number
      state.reacting = new Set(reactors)
      state.reacted = new Set()
      const label = number === 1 ? 'Reaction round' : `Reaction round ${number}`
      this.actions.note(state.topicId, state.roomId, `${label}: ${names(this.actions, reactors)}.`)
      for (const id of reactors) this.actions.request(state.topicId, state.roomId, id, 'reaction', state.roundNo, undefined, number)
      return
    }
    if (state.summaryBy && state.summaryBy !== state.leader && state.posted.size > 1) {
      state.phase = 'summary'
      this.actions.request(state.topicId, state.roomId, state.summaryBy, 'summary', state.roundNo)
    } else {
      this.finishRound(state)
    }
  }

  /** The round is over: the AI that started it leads on, a round of yours ends here. */
  private finishRound(state: RoomState): void {
    if (state.leader) {
      state.phase = 'lead'
      this.actions.request(state.topicId, state.roomId, state.leader, 'lead', state.roundNo)
    } else {
      state.phase = 'idle'
    }
  }

  private get(topicId: string, roomId: string): RoomState {
    const k = key(topicId, roomId)
    let state = this.rooms.get(k)
    if (!state) {
      state = {
        topicId,
        roomId,
        phase: 'idle',
        roundNo: 0,
        round: [],
        waiting: new Set(),
        posted: new Set(),
        failed: new Set(),
        skipped: new Set(),
        reacting: new Set(),
        reactionRound: 0,
        reacted: new Set(),
        reactions: { all: DEFAULT_REACTIONS, by: {} },
        summaryBy: '',
        leader: '',
        circle: null,
        handovers: 0,
        held: []
      }
      this.rooms.set(k, state)
    }
    return state
  }

  private publicState(state: RoomState): RoomFlowState {
    return {
      topicId: state.topicId,
      roomId: state.roomId,
      phase: state.phase,
      handovers: state.handovers,
      held: state.held.map((h) => h.personaId)
    }
  }
}

function key(topicId: string, roomId: string): string {
  return `${topicId}/${roomId}`
}

/** How many reaction rounds an AI of the room takes: its own number, or the one for all. */
function reactionLimit(state: RoomState, personaId: string): number {
  return state.reactions.by[personaId] ?? state.reactions.all
}
