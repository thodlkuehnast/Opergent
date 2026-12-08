import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appToolSchema, appToolsFingerprint, appToolsFor, roomNamed, type AppTool, type InterRoomTarget } from '../../src/main/agents/apptools'
import { appToolServer } from '../../src/main/agents/claude'
import { defaultPersonaInput } from '../../src/main/store/personas'
import { Store } from '../../src/main/store/store'
import type { Persona } from '../../src/shared/types'

let base: string
let store: Store
let topicId: string
let mira: Persona

function toolsIn(roomId: string, interRoom?: InterRoomTarget): AppTool[] {
  return appToolsFor({ store, topicId, roomId, isMainRoom: roomId === 'main', persona: mira, label: { model: 'Claude Opus 5.5', effort: 'medium' }, interRoom })
}

function find(tools: AppTool[], name: string): AppTool {
  const tool = tools.find((t) => t.name === name)
  if (!tool) throw new Error(`no tool ${name}`)
  return tool
}

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'opergent-apptools-'))
  store = new Store(base)
  await store.init()
  mira = await store.createPersona(defaultPersonaInput('Mira'))
  const topic = await store.createTopic({ title: 'Relaunch', description: '', participants: ['mira'] })
  topicId = topic.id
  await store.openTopic(topicId)
  await store.createRoom(topicId, { name: 'Research', participants: ['mira'], memory: false })
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

describe('the tools of the app', () => {
  it('offers writing to the main room only outside of it', () => {
    expect(toolsIn('main').map((t) => t.name)).toEqual(['remember', 'change_note', 'read_memory', 'look_up', 'record_decision'])
    expect(toolsIn('research').map((t) => t.name)).toContain('post_to_main_room')
    expect(appToolsFingerprint(toolsIn('main'))).toBe('3:change_note,look_up,read_memory,record_decision,remember')
    // Without tools nothing changes between versions: the session of a black box goes on.
    expect(appToolsFingerprint([])).toBe('1:')
  })

  it('describes the input as JSON Schema for Codex', () => {
    const schema = appToolSchema(find(toolsIn('main'), 'remember'))
    expect(schema.$schema).toBeUndefined()
    expect(schema).toMatchObject({
      type: 'object',
      properties: { memory: { type: 'string', enum: ['personal', 'topic', 'room'] }, note: { type: 'string' }, reason: { type: 'string' } },
      required: ['memory', 'note', 'reason']
    })
    expect(appToolSchema(find(toolsIn('main'), 'look_up'))).toMatchObject({ properties: { limit: { type: 'integer', maximum: 50 } } })
  })

  it('checks the input and turns refusals into text for the AI', async () => {
    const remember = find(toolsIn('main'), 'remember')
    expect(await remember.run({ memory: 'everywhere', note: 'x', reason: 'y' })).toMatchObject({ isError: true, text: expect.stringMatching(/^Invalid input: memory/) })
    expect(await remember.run({ memory: 'room', note: 'x', reason: 'y' })).toEqual({ isError: true, text: 'This room has no memory of its own. Use topic or personal instead.' })
    expect(await remember.run({ memory: 'topic', note: 'Use English.', reason: 'asked' })).toEqual({ isError: false, text: 'Noted in your memory for this topic.' })
  })

  it('changes and removes a note of its own with change_note', async () => {
    const tools = toolsIn('main')
    const change = find(tools, 'change_note')
    expect(appToolSchema(change)).toMatchObject({
      properties: { memory: { type: 'string', enum: ['personal', 'topic'] }, note: { type: 'string' }, text: { type: 'string' }, reason: { type: 'string' } },
      required: ['memory', 'note', 'reason']
    })
    await find(tools, 'remember').run({ memory: 'topic', note: 'Use British English.', reason: 'asked' })
    expect(await change.run({ memory: 'topic', note: 'British', text: 'Use American English.', reason: 'corrected' })).toEqual({
      isError: false,
      text: 'Changed the note in your memory for this topic.'
    })
    expect(await change.run({ memory: 'topic', note: 'British', reason: 'gone' })).toEqual({
      isError: true,
      text: 'No note in your memory for this topic contains “British”. Give a piece of it as it is written there; read_memory shows the memory in full.'
    })
    expect(await change.run({ memory: 'room', note: 'American', reason: 'y' })).toMatchObject({ isError: true, text: expect.stringMatching(/^Invalid input: memory/) })
    expect(await change.run({ memory: 'topic', note: 'American', reason: 'not needed' })).toEqual({
      isError: false,
      text: 'Removed the note from your memory for this topic.'
    })
  })

  it('writes notes, decisions and posts to the main room into the log with title, model and effort', async () => {
    mira = await store.updatePersona('mira', { ...defaultPersonaInput('Mira'), title: 'Lead' })
    await find(toolsIn('research'), 'remember').run({ memory: 'topic', note: 'Use English.', reason: 'asked' })
    await find(toolsIn('research'), 'record_decision').run({ text: 'We use React.' })
    await find(toolsIn('research'), 'post_to_main_room').run({ text: 'Research is done.' })
    const label = { author: 'mira', authorTitle: 'Lead', model: 'Claude Opus 5.5', effort: 'medium' }
    const research = (await store.readLog(topicId, 'research')).filter((e) => e.author === 'mira')
    expect(research.map((e) => e.kind)).toEqual(['memory', 'memory', 'tool'])
    for (const e of research) expect(e).toMatchObject(label)
    expect((await store.readLog(topicId, 'main')).at(-1)).toMatchObject({ ...label, kind: 'message', text: 'Research is done.' })
  })

  it('looks up posts with their headers and lists the memories', async () => {
    await store.postToMainRoom(topicId, 'research', 'mira', 'The sources are in /sources.', { model: 'Claude Opus 5.5' })
    await store.postUserMessage(topicId, 'main', 'Where are the sources?')
    const found = await find(toolsIn('main'), 'look_up').run({ query: 'sources' })
    expect(found.isError).toBe(false)
    expect(found.text).toMatch(/^2 posts match, oldest first:\n\n\[Mira · Claude Opus 5\.5 · \d{4}-\d{2}-\d{2} \d{2}:\d{2} · from # Research\]\nThe sources are in \/sources\.\n\n\[You · /)
    expect((await find(toolsIn('main'), 'look_up').run({ query: 'nothing like this' })).text).toBe('No posts in this room match.')
    const list = await find(toolsIn('main'), 'read_memory').run({})
    expect(list.text).toBe(
      'What you can read:\n- personal: 18 characters\n- topic: 30 characters\n- decisions: 13 characters\nGive one of these names as file to read it.'
    )
  })

  it('looks up posts in another room of the topic, or in all of them, and names the room of each post', async () => {
    await store.postUserMessage(topicId, 'research', 'The logo goes blue.')
    await store.postUserMessage(topicId, 'main', 'Is the logo done?')
    const look = find(toolsIn('main'), 'look_up')
    const there = await look.run({ query: 'logo', room: '# research' })
    expect(there.text).toMatch(/^1 post matches, oldest first:\n\n\[You · \d{4}-\d{2}-\d{2} \d{2}:\d{2} · in # Research\]\nThe logo goes blue\.$/)
    const all = await look.run({ query: 'logo', room: 'ALL' })
    expect(all.text).toMatch(/^2 posts match, oldest first:\n\n\[You · [^\]]+ · in # Research\]\nThe logo goes blue\.\n\n\[You · [^\]·]+\]\nIs the logo done\?$/)
    // Without a room, and with the name of its own, it looks only here.
    expect((await look.run({ query: 'blue' })).text).toBe('No posts in this room match.')
    expect((await look.run({ query: 'blue', room: 'Main room' })).text).toBe('No posts in this room match.')
    expect((await look.run({ query: 'nothing', room: 'Research' })).text).toBe('No posts in # Research match.')
    expect((await look.run({ query: 'nothing', room: 'all' })).text).toBe('No posts in the rooms of this topic match.')
    expect(await look.run({ query: 'logo', room: 'Kitchen' })).toEqual({
      text: 'This topic has no room named “Kitchen”. Its rooms: Main room, Research. Or give all for every room.',
      isError: true
    })
  })

  it('finds nothing in its own room after the start of the round, but everything in the other rooms', async () => {
    const start = await store.postUserMessage(topicId, 'main', 'Where is the logo?')
    await store.postUserMessage(topicId, 'main', 'The logo is in /brand.')
    await store.postUserMessage(topicId, 'research', 'The logo is final.')
    const look = find(appToolsFor({ store, topicId, roomId: 'main', isMainRoom: true, persona: mira, label: {}, until: start.id }), 'look_up')
    const found = await look.run({ query: 'logo', room: 'all' })
    expect(found.text).toContain('Where is the logo?')
    expect(found.text).toContain('The logo is final.')
    expect(found.text).not.toContain('/brand')
  })

  it('reaches Claude Code as an MCP server with the same tools', async () => {
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
    const server = appToolServer(sdk, toolsIn('research'))
    expect(server).toMatchObject({ type: 'sdk', name: 'opergent' })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await server.instance.connect(serverSide)
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(clientSide)
    const listed = await client.listTools()
    expect(listed.tools.map((t) => t.name)).toEqual(['remember', 'change_note', 'read_memory', 'look_up', 'record_decision', 'post_to_main_room'])
    const answer = await client.callTool({ name: 'record_decision', arguments: { text: 'Ship on Friday.' } })
    expect(answer).toMatchObject({ content: [{ type: 'text', text: 'Recorded as a decision of the topic. Every AI in the topic reads it from now on.' }], isError: false })
    expect((await store.readLog(topicId, 'research')).at(-1)).toMatchObject({ kind: 'memory', memory: { action: 'decision' }, text: 'Ship on Friday.' })
    await client.close()
  })
})

describe('inter-room work', () => {
  const posts: string[] = []
  const target: InterRoomTarget = {
    rooms: [
      { id: 'main', name: 'Main room' },
      { id: 'office', name: 'Office' }
    ],
    post: async (roomId, text) => {
      posts.push(`${roomId}: ${text}`)
      return `Posted to ${roomId}.`
    }
  }

  it('offers post_to_room only with other rooms to write to', () => {
    expect(toolsIn('research').map((t) => t.name)).not.toContain('post_to_room')
    expect(toolsIn('research', { ...target, rooms: [] }).map((t) => t.name)).not.toContain('post_to_room')
    expect(toolsIn('research', target).map((t) => t.name).at(-1)).toBe('post_to_room')
    expect(appToolsFingerprint(toolsIn('research', target))).toBe('3:change_note,look_up,post_to_main_room,post_to_room,read_memory,record_decision,remember')
  })

  it('finds the room by its name as an AI writes it, and names the rooms when it does not', async () => {
    const tool = find(toolsIn('research', target), 'post_to_room')
    posts.length = 0
    expect(await tool.run({ room: '# office', text: 'Please plan the launch.' })).toEqual({ text: 'Posted to office.', isError: false })
    expect(await tool.run({ room: '“Main Room”', text: 'Done.' })).toEqual({ text: 'Posted to main.', isError: false })
    expect(posts).toEqual(['office: Please plan the launch.', 'main: Done.'])
    expect(await tool.run({ room: 'Kitchen', text: 'Hello' })).toEqual({
      text: 'You take part in no other room named “Kitchen”. Your other rooms: Main room, Office.',
      isError: true
    })
    expect(roomNamed(target.rooms, 'OFFICE')?.id).toBe('office')
  })
})
