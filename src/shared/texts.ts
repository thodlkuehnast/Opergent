// Every text the app writes to the AIs, in one catalog: the parts of the
// system prompt, the message of each turn, the tools of the app and the
// special turns. The page Rules shows each text and lets you change it; the
// app keeps only the texts you changed, in data/APP_TEXTS.json. A text holds
// placeholders such as {persona}, which get the values of the turn. A text you
// leave empty drops its line.

/** The values a text can hold, and what each one stands for. */
export const PLACEHOLDERS = {
  persona: 'the name of the persona',
  title: 'the title of the persona',
  name: 'the name of a persona with its title, such as “Kim, Reviewer”',
  task: 'the first line of the task of another AI',
  room: 'the name of the room',
  topic: 'the title of the topic',
  user: 'your name from the Settings, or “The user”',
  pass: 'the pass word',
  rounds: 'how many reaction rounds the room has for the persona',
  round: 'the number of the reaction round',
  caller: 'who handed over with @Name, or “another AI”',
  rooms: 'the other rooms of the topic the persona takes part in, such as “# Office and # Main room”',
  count: 'how many earlier posts are not shown',
  tools: 'what the tools of the app are for, from their lines “In How this room works”',
  percent: 'how full the context of the session is',
  parts: 'the headings of the parts that no longer apply',
  default: 'how many posts look_up gives when the AI does not say',
  order: 'the AIs of the circle of the room in their order, such as “Mira, Kim and Lena”',
  circles: 'how many times the circle of the room goes round at most',
  before: 'the AIs that answered before the persona this time round the circle, such as “Mira and Kim”'
} as const

export type Placeholder = keyof typeof PLACEHOLDERS

/** Values for the placeholders of a text. */
export type TextValues = Partial<Record<Placeholder, string | number>>

/** The answer that posts nothing, unless you choose another word. */
export const DEFAULT_PASS = '[PASS]'
const PASS_MAX = 40

/** What every turn knows: the persona, its room and topic, and you. */
const SCENE = ['persona', 'title', 'room', 'topic', 'user', 'pass'] as const satisfies readonly Placeholder[]

export interface TextDef {
  /** The name of the text in its window. */
  label: string
  /** The text of the app. */
  text: string
  /** When the AI gets it, when not at every turn. */
  when?: string
  /** The placeholders it may hold. */
  placeholders: readonly Placeholder[]
  /** It may not be empty: the AI would get nothing at all, or Claude Code its own instructions instead. */
  required?: boolean
}

function def(label: string, text: string, more: Partial<Omit<TextDef, 'label' | 'text'>> = {}): TextDef {
  return { label, text, placeholders: SCENE, ...more }
}

function tool(label: string, text: string, placeholders: readonly Placeholder[] = []): TextDef {
  return { label, text, placeholders }
}

const OTHERS = 'when other AIs are in the room'
const ALL_AT_ONCE = `${OTHERS} and answer all at once`
const CIRCLE = `${OTHERS} and answer in a circle`

export const TEXTS = {
  // ------------------------------------------------------------ system prompt
  'heading.intro': def('Heading', '# Opergent chatroom'),
  intro: def('Text', 'You are {persona}, a participant in the chatroom app Opergent. You are in the room “{room}” of the topic “{topic}”.'),

  'heading.rules': def('General Rules', '## General Rules', { when: 'when the General Rules have text' }),
  'heading.roomRules': def('Rules of this room', '## Rules of this room', { when: 'when the room has rules' }),
  'heading.persona': def('Your persona', '## Your persona'),
  'heading.memory': def('Your memory', '## Your memory', { when: 'when the memory of the persona has text' }),
  'heading.topic': def('Topic', '## Topic'),
  'heading.decisions': def('Decisions in this topic', '## Decisions in this topic', { when: 'when the topic has decisions' }),
  'heading.topicMemory': def('Your memory for this topic', '## Your memory for this topic', { when: 'when it has text' }),
  'heading.roomMemory': def('Memory of this room', '## Memory of this room', { when: 'when the room has a memory with text' }),
  'heading.participants': def('Participants of this room', '## Participants of this room'),

  'persona.name': def('Name', 'Name: {persona}'),
  'persona.title': def('Title', 'Title: {title}', { when: 'when the persona has a title' }),
  'persona.task': def('Before the task', '### Task', { when: 'when the persona has a task' }),
  'persona.expertise': def('Before the expertise', '### Expertise', { when: 'when the persona has an expertise' }),
  'persona.rules': def('Before its rules', '### Rules', { when: 'when the persona has rules' }),

  'topic.title': def('Title', 'Title: {topic}'),

  'participants.user': def('You, the human', '- {user} (human, leads the conversation)'),
  'participants.you': def('The persona itself', '- {name} (you)', { placeholders: [...SCENE, 'name'] }),
  'participants.other': def('Another AI', '- {name}: {task}', { when: 'for each other AI with a task', placeholders: [...SCENE, 'name', 'task'] }),
  'participants.otherWithoutTask': def('Another AI without a task', '- {name}', { when: 'for each other AI without a task', placeholders: [...SCENE, 'name'] }),

  'heading.howTo': def('Heading', '### How this room works'),
  'howTo.speak': def('Speak for yourself', '- You are {persona}. Speak only for yourself and never write posts for anyone else.'),
  'howTo.headers': def('Post headers', '- New posts reach you as blocks that start with a header such as [Name · time] or [Name, Title · Model · time].'),
  'howTo.reply': def('Your reply', '- Your reply is posted to the room as your post. Write it for the people in the room.'),
  'howTo.pass': def('Nothing to add', '- If you have nothing to add, reply with exactly {pass}.'),
  'howTo.whoAnswers': def(
    'Who answers',
    '- When {user} writes, the AIs named with @Name answer, or all AIs when nobody is named. You answer at the same time and do not see the other answers yet.',
    { when: ALL_AT_ONCE }
  ),
  'howTo.reactionsNone': def(
    'No reaction round',
    '- In this room you take no reaction round: after your answer you speak again when someone writes to you with @Name or a new post comes.',
    { when: `${ALL_AT_ONCE}, and the room gives the persona no reaction round` }
  ),
  'howTo.reactionsOne': def(
    'One reaction round',
    '- When everyone has answered, a reaction round follows: you read the other answers and react once: add something, disagree or reply with {pass}.',
    { when: `${ALL_AT_ONCE}, and the room gives the persona one reaction round` }
  ),
  'howTo.reactionsMany': def(
    'Several reaction rounds',
    '- When everyone has answered, up to {rounds} reaction rounds follow. In each you read what the others wrote since your last post and react: add something, disagree or reply with {pass}. A further round comes only when someone posted something new in the one before.',
    { when: `${ALL_AT_ONCE}, and the room gives the persona two or more reaction rounds`, placeholders: [...SCENE, 'rounds'] }
  ),
  'howTo.handover': def(
    'Handover',
    '- Write @Name to hand over to another AI of the room: only that AI takes the next turn. Do it only when you need that AI now. A post without @Name starts no one.',
    { when: ALL_AT_ONCE }
  ),
  'howTo.circle': def(
    'Circle',
    '- In this room the AIs answer one after another, in this order: {order}. Each one reads the answers before it. @Name starts no one here: the order says who speaks.',
    { when: CIRCLE, placeholders: [...SCENE, 'order'] }
  ),
  'howTo.circleRounds': def('Circle, several times round', '- The circle goes round up to {circles} times before {user} writes again.', {
    when: `${CIRCLE}, and the circle goes round two or more times`,
    placeholders: [...SCENE, 'circles']
  }),
  'howTo.otherRooms': def(
    'Your other rooms',
    '- You also take part in {rooms} of this topic. When you see fit, write there with post_to_room: your post starts a round there, like a post of {user}, and when it is over you take the next turn there, to go on or to finish.',
    { when: 'when inter-room work is on in the topic and the persona takes part in other rooms', placeholders: [...SCENE, 'rooms'] }
  ),
  'howTo.workFolder': def(
    'Work folder',
    '- The work folder of this topic is your working directory. Some actions need the approval of {user}; the app asks for it. If an action is denied, accept that and carry on without it.',
    { when: 'in the work mode Agent, with Claude Code or Codex' }
  ),
  'howTo.steps': def(
    'A sentence before each step',
    '- Before each larger step, such as a search, reading files or running a command, write one short sentence on what you do now.',
    { when: 'in the work mode Agent, when “A sentence before each step” is on in the Settings' }
  ),
  'howTo.apiChat': def(
    'API chat',
    '- You work without files, commands or web access: you talk with the people in the room, and the tools of the app are your only tools.',
    { when: 'in the work mode API chat' }
  ),
  'howTo.tools': def(
    'Tools',
    '- The app gives you tools: {tools}. Your memories change only through these tools; use them when something is worth keeping.',
    { when: 'when the persona has tools of the app', placeholders: [...SCENE, 'tools'] }
  ),

  // ------------------------------------------------------------ message of the turn
  'opening.running': def('Running session', 'New posts in the room since your last turn, oldest first:', { when: 'in a session that goes on' }),
  'opening.newSession': def('New session', 'This is the start of your session in this room. The latest posts of the room, oldest first:', {
    when: 'at the start of a session without a recap'
  }),
  'opening.recap': def(
    'Before the recap',
    'This is the start of your session in this room. First a recap of the earlier posts of the room by the archivist of the app, the older the shorter; look_up finds the posts themselves.',
    { when: 'at the start of a session with a recap of the archivist, which follows between <recap> and </recap>' }
  ),
  'opening.afterRecap': def('After the recap', 'The latest posts of the room, oldest first:', { when: 'after the recap' }),
  'omitted.one': def('One post not shown', '({count} earlier post is not shown.)', {
    when: 'at the start of a session without a recap, when one older post does not fit',
    placeholders: [...SCENE, 'count']
  }),
  'omitted.many': def('Posts not shown', '({count} earlier posts are not shown.)', {
    when: 'at the start of a session without a recap, when older posts do not fit',
    placeholders: [...SCENE, 'count']
  }),
  none: def('No posts', '(none)', { when: 'when there are no posts to read' }),

  'hint.reaction': def(
    'Reaction round',
    'Your turn: reaction round. Everyone has answered. Read the other answers, then add something, disagree, or reply with exactly {pass}.',
    { when: 'in the first reaction round' }
  ),
  'hint.reactionN': def(
    'Reaction round 2 and later',
    'Your turn: reaction round {round}. Read what the others wrote since your last post, then add something, disagree, or reply with exactly {pass}.',
    { when: 'from the second reaction round on', placeholders: [...SCENE, 'round'] }
  ),
  'hint.circle': def(
    'Circle',
    'Your turn: the circle comes to you, after {before}. Read their answers, then give your own: build on them, disagree, or reply with exactly {pass}.',
    { when: 'in a circle, the first time round, when AIs before the persona answered', placeholders: [...SCENE, 'before'] }
  ),
  'hint.circleN': def(
    'Circle, round 2 and later',
    'Your turn: circle, round {round}. Read what the others wrote since your last post, then add something, disagree, or reply with exactly {pass}.',
    { when: 'in a circle, from its second time round on', placeholders: [...SCENE, 'round'] }
  ),
  'hint.handover': def('Handover', 'Your turn: {caller} handed over to you with @Name.', {
    when: 'when another AI handed over with @Name',
    placeholders: [...SCENE, 'caller']
  }),
  'hint.summary': def('Summary', 'Your turn: the summary. Sum up briefly where the answers agree and where they differ. Add no new arguments.', {
    when: 'when the room names the persona for its summary'
  }),
  'hint.lead': def(
    'Leading a round',
    'Your turn: the round you started here is over. To go on, write your next post: it starts another round here. When you are done, reply with exactly {pass}; with post_to_room you take results to your other rooms.',
    { when: 'when the round the persona started in this room is over' }
  ),
  'hint.leadLast': def(
    'Leading a round, no further round',
    'Your turn: the round you started here is over, and no further round may start without {user}. Sum up what came out of it, or reply with exactly {pass}. With post_to_room you can still take results to your other rooms; they start no round there.',
    { when: 'when the round the persona started is over and the AIs may start no further round: the limit of the topic is reached, or inter-room work is off' }
  ),

  // ------------------------------------------------------------ tools of the app
  'tool.remember': tool(
    'Description',
    'Keep a note in a memory, so that you still know it in later sessions. The note is added with the date at the end of the memory, and your memories are part of your instructions at every turn. Note what is worth knowing later, such as what the user decided or prefers, facts and open points: one thing per note, in a sentence or a few lines. When a note of yours is outdated or wrong, change it with change_note instead of adding a correction.'
  ),
  'tool.remember.memory': tool(
    'Field memory',
    'Where the note goes: personal is your own memory, which you read in every topic; topic is your memory for this topic; room is the memory of this room, which everyone in the room reads (only if the room has one).'
  ),
  'tool.remember.note': tool('Field note', 'The note.'),
  'tool.remember.reason': tool('Field reason', 'Why you keep it, in a few words. It goes into the history of the memory.'),
  'use.remember': tool('In How this room works', 'remember keeps a note in your memories'),

  'tool.change_note': tool(
    'Description',
    'Change a note of yours that is outdated or wrong: replace it with a new text, or remove it when it no longer matters. Do this instead of adding a correction, so that your memory stays short and says nothing twice or against itself. The new text gets the date of today and takes the place of the old note; the old one stays in the history of the memory.'
  ),
  'tool.change_note.memory': tool(
    'Field memory',
    'Where the note is: personal is your own memory; topic is your memory for this topic. The memory of a room belongs to everyone in it; its notes stay.'
  ),
  'tool.change_note.note': tool(
    'Field note',
    'The note to change: a piece of it as it is written in the memory, such as its first words, that no other note contains.'
  ),
  'tool.change_note.text': tool('Field text', 'The new text of the note. Leave it out to remove the note.'),
  'tool.change_note.reason': tool('Field reason', 'Why, in a few words. It goes into the history of the memory.'),
  'use.change_note': tool('In How this room works', 'change_note replaces or removes a note of yours that is outdated'),

  'tool.read_memory': tool(
    'Description',
    'Read one of your memories in full, or a file of your memory core. Your instructions may show a memory shortened. Without a file, it lists what you can read.'
  ),
  'tool.read_memory.file': tool('Field file', 'personal, topic, room, decisions, or a file of your memory core such as core/projects.md. Leave out to get the list.'),
  'use.read_memory': tool('In How this room works', 'read_memory reads a memory in full or your memory core'),

  'tool.look_up': tool(
    'Description',
    'Look up earlier posts in the log of this room, also ones that are no longer in your session, or in other rooms of the topic. Finds the posts that contain all the given words, in the text, the author or the keywords, within the given time, and gives the newest of them, oldest first.'
  ),
  'tool.look_up.query': tool('Field query', 'Words to look for; a post must contain all of them. Leave out to get the posts of a time.'),
  'tool.look_up.room': tool(
    'Field room',
    'Another room of the topic to look in, by its name, or all for every room of the topic. Leave out for this room.'
  ),
  'tool.look_up.from': tool('Field from', 'Earliest day or time in local time, such as 2026-11-30 or 2026-11-30 14:00.'),
  'tool.look_up.to': tool('Field to', 'Latest day or time, included.'),
  'tool.look_up.limit': tool('Field limit', 'How many posts at most; {default} when left out.', ['default']),
  'use.look_up': tool('In How this room works', 'look_up finds earlier posts of this room and of the other rooms of the topic'),

  'tool.record_decision': tool(
    'Description',
    'Record a decision of this topic. It goes to the decisions of the topic, which every AI in the topic reads at every turn; the user sees it in the chat and can take it out again. Record only what was decided, by the user or by everyone together, not proposals.'
  ),
  'tool.record_decision.text': tool('Field text', 'The decision, complete and clear on its own.'),
  'use.record_decision': tool('In How this room works', 'record_decision records a decision of the topic'),

  'tool.post_to_main_room': tool(
    'Description',
    'Write a post to the main room of this topic, where the user and all participants of the topic are. Use it to share a result or a question with everyone. The post starts no turns there; the others read it at their next turn in the main room.'
  ),
  'tool.post_to_main_room.text': tool('Field text', 'The post.'),
  'use.post_to_main_room': tool('In How this room works', 'post_to_main_room writes to the main room'),

  'tool.post_to_room': tool(
    'Description',
    'Write a post to another room of this topic that you take part in, when you see fit. It starts a round there, like a post of the user: the AIs you name with @Name answer, or all AIs of that room, then the reaction rounds of that room follow. When the round is over, you take the next turn there, to go on or to finish. If a round is under way there, your post goes in once it is over. When the AIs have started as many rounds without the user as the topic allows, your post starts no round.'
  ),
  'tool.post_to_room.room': tool('Field room', 'The name of the room, as your instructions list it.'),
  'tool.post_to_room.text': tool('Field text', 'The post.'),
  'use.post_to_room': tool('In How this room works', 'post_to_room writes to your other rooms and starts a round there'),

  // ------------------------------------------------------------ special turns
  'sessionEnd.now': def(
    'The session ends',
    'Your session in this room ends now: its context is {percent} % full. Your next turn here starts a new session, with your instructions and memories as always, a recap of the earlier posts of the room and the latest posts in full.',
    { when: 'when the context of the session is nearly full', placeholders: [...SCENE, 'percent'] }
  ),
  'sessionEnd.search': def(
    'After the web',
    'Your session in this room ends now: you searched the web or opened a web page, and what you found would otherwise be sent again with every request. Your next turn here starts a new session, with your instructions and memories as always, a recap of the earlier posts of the room and the latest posts in full.',
    { when: 'with Claude Code, after a turn in which the persona searched the web or opened a web page' }
  ),
  'sessionEnd.tools': def(
    'New tools',
    'Your session in this room ends now: the tools of the app changed, and your session keeps the tools it started with. A new session takes over right after this, with your instructions and memories as always, a recap of the earlier posts of the room and the latest posts in full.',
    { when: 'with Codex, before a turn whose tools of the app changed since the session started' }
  ),
  'sessionEnd.notes': def(
    'Notes',
    'Before that, keep what you will still need in this topic and have not noted yet: call remember once, with memory topic and 2 to 5 short lines. Do nothing else. Your answer after it is not posted; one word is enough.',
    { required: true }
  ),
  'leave.room': def('Leaving a room', 'You have left this room; your session here ends now.', { when: 'when the persona leaves a room' }),
  'leave.topic': def('Leaving the topic', 'You have left this topic, and with it this room; your session here ends now.', {
    when: 'when the persona leaves the topic'
  }),
  'leave.notes': def(
    'Notes',
    'Keep what you will still need in this topic and have not noted yet: call remember once, with memory topic and 2 to 5 short lines. Do nothing else. Your answer after it is not posted; one word is enough.',
    { required: true }
  ),
  'changed.intro': def('First line', 'Your instructions changed since your last turn.', { placeholders: [] }),
  'changed.replace': def('Before the changed parts', 'These parts replace their earlier versions:', {
    when: 'when parts changed; they follow in full',
    placeholders: []
  }),
  'changed.removed': def('Parts that no longer apply', 'These parts no longer apply: {parts}.', {
    when: 'when parts are gone, such as an emptied memory',
    placeholders: ['parts']
  }),
  denied: def('Denied', '{user} denied this. Accept that and carry on without it.', { required: true }),

  // ------------------------------------------------------------ black box
  blackBox: def('System prompt', 'You are {persona}.', { placeholders: ['persona'], required: true })
} satisfies Record<string, TextDef>

export type TextKey = keyof typeof TEXTS

export const TEXT_KEYS = Object.keys(TEXTS) as TextKey[]

export function isTextKey(key: string): key is TextKey {
  return Object.hasOwn(TEXTS, key)
}

export type TextGroup = 'system' | 'message' | 'tools' | 'special' | 'blackBox'

export const TEXT_GROUPS: { id: TextGroup; title: string }[] = [
  { id: 'system', title: 'System prompt' },
  { id: 'message', title: 'Message of the turn' },
  { id: 'tools', title: 'Tools of the app' },
  { id: 'special', title: 'Special turns' },
  { id: 'blackBox', title: 'Black box' }
]

/** A window of the page Rules: texts that belong together. */
export interface TextWindow {
  id: string
  group: TextGroup
  title: string
  /** Where the texts end up. */
  where: string
  /** Who gets them, when not every persona. */
  for?: string
  note?: string
  keys: TextKey[]
}

const toolWindow = (name: string, keys: TextKey[], more: Partial<TextWindow> = {}): TextWindow => ({
  id: `tool.${name}`,
  group: 'tools',
  title: name,
  where: 'Tool of the app · every turn',
  note: 'The name of the tool and of its fields stay as they are: the app calls the tool by them.',
  keys,
  ...more
})

export const TEXT_WINDOWS: TextWindow[] = [
  {
    id: 'intro',
    group: 'system',
    title: 'Introduction',
    where: 'System prompt · first part · every turn',
    keys: ['heading.intro', 'intro']
  },
  {
    id: 'headings',
    group: 'system',
    title: 'Headings',
    where: 'System prompt · every turn',
    note: 'The parts follow in this order. A part without text is left out; Codex is told which parts changed by these names.',
    keys: [
      'heading.rules',
      'heading.roomRules',
      'heading.persona',
      'heading.memory',
      'heading.topic',
      'heading.decisions',
      'heading.topicMemory',
      'heading.roomMemory',
      'heading.participants'
    ]
  },
  {
    id: 'persona',
    group: 'system',
    title: 'Your persona',
    where: 'System prompt · part Your persona · every turn',
    note: 'The fields themselves are on the page Personas.',
    keys: ['persona.name', 'persona.title', 'persona.task', 'persona.expertise', 'persona.rules']
  },
  {
    id: 'topic',
    group: 'system',
    title: 'Topic',
    where: 'System prompt · part Topic · every turn',
    note: 'The description of the topic follows.',
    keys: ['topic.title']
  },
  {
    id: 'participants',
    group: 'system',
    title: 'Participants of this room',
    where: 'System prompt · part Participants of this room · every turn',
    keys: ['participants.user', 'participants.you', 'participants.other', 'participants.otherWithoutTask']
  },
  {
    id: 'howTo',
    group: 'system',
    title: 'How this room works',
    where: 'System prompt · part Participants of this room · every turn',
    note: 'These lines describe how the room works; they do not change it. That stays with Reactions or Circle next to Send, @Name and the Settings.',
    keys: [
      'heading.howTo',
      'howTo.speak',
      'howTo.headers',
      'howTo.reply',
      'howTo.pass',
      'howTo.whoAnswers',
      'howTo.reactionsNone',
      'howTo.reactionsOne',
      'howTo.reactionsMany',
      'howTo.handover',
      'howTo.circle',
      'howTo.circleRounds',
      'howTo.otherRooms',
      'howTo.workFolder',
      'howTo.steps',
      'howTo.apiChat',
      'howTo.tools'
    ]
  },
  {
    id: 'openings',
    group: 'message',
    title: 'Openings',
    where: 'Message of the turn · before the posts',
    keys: ['opening.running', 'opening.newSession', 'opening.recap', 'opening.afterRecap', 'omitted.one', 'omitted.many', 'none']
  },
  {
    id: 'turn',
    group: 'message',
    title: 'Your turn',
    where: 'Message of the turn · after the posts',
    note: 'An ordinary turn after a post ends with the posts.',
    keys: ['hint.reaction', 'hint.reactionN', 'hint.circle', 'hint.circleN', 'hint.handover', 'hint.summary', 'hint.lead', 'hint.leadLast']
  },
  toolWindow('remember', ['tool.remember', 'tool.remember.memory', 'tool.remember.note', 'tool.remember.reason', 'use.remember']),
  toolWindow('change_note', [
    'tool.change_note',
    'tool.change_note.memory',
    'tool.change_note.note',
    'tool.change_note.text',
    'tool.change_note.reason',
    'use.change_note'
  ]),
  toolWindow('read_memory', ['tool.read_memory', 'tool.read_memory.file', 'use.read_memory']),
  toolWindow('look_up', [
    'tool.look_up',
    'tool.look_up.query',
    'tool.look_up.room',
    'tool.look_up.from',
    'tool.look_up.to',
    'tool.look_up.limit',
    'use.look_up'
  ]),
  toolWindow('record_decision', ['tool.record_decision', 'tool.record_decision.text', 'use.record_decision']),
  toolWindow('post_to_main_room', ['tool.post_to_main_room', 'tool.post_to_main_room.text', 'use.post_to_main_room'], {
    where: 'Tool of the app · every turn in rooms other than the main room'
  }),
  toolWindow('post_to_room', ['tool.post_to_room', 'tool.post_to_room.room', 'tool.post_to_room.text', 'use.post_to_room'], {
    where: 'Tool of the app · every turn, when inter-room work is on in the topic and the persona takes part in other rooms'
  }),
  {
    id: 'sessionEnd',
    group: 'special',
    title: 'Session end',
    where: 'Message of a turn of its own, when the context of a session is nearly full, with Claude Code after a turn on the web, or with Codex when the tools of the app changed',
    keys: ['sessionEnd.now', 'sessionEnd.search', 'sessionEnd.tools', 'sessionEnd.notes']
  },
  {
    id: 'leave',
    group: 'special',
    title: 'Leaving',
    where: 'Message of a turn of its own, when a persona leaves a room or the topic',
    keys: ['leave.room', 'leave.topic', 'leave.notes']
  },
  {
    id: 'changed',
    group: 'special',
    title: 'Instructions changed',
    where: 'Before the message of a turn, when the system prompt changed',
    for: 'OpenAI personas and API chat: they keep the instructions a session started with',
    keys: ['changed.intro', 'changed.replace', 'changed.removed']
  },
  {
    id: 'denied',
    group: 'special',
    title: 'Denied',
    where: 'Answer to the AI when you deny an action',
    for: 'The work mode Agent',
    keys: ['denied']
  },
  {
    id: 'blackBox',
    group: 'blackBox',
    title: 'Black box',
    where: 'System prompt of a black box · every turn',
    note: 'A black box gets nothing else from the app: no rules, memories or tools, and as the message of its turn only the posts.',
    keys: ['blackBox']
  }
]

/** The texts of the app, with your changes. */
export interface AppTexts {
  /** Every text: yours where you changed it, otherwise the app's. */
  readonly texts: Readonly<Record<TextKey, string>>
  /** An answer that is exactly this word posts nothing. */
  readonly pass: string
}

/** A text you changed, with the text of the app it replaced, to see when an update of the app changes that one. */
export interface SavedText {
  text: string
  base: string
}

/** What data/APP_TEXTS.json holds: only what you changed. */
export interface SavedTexts {
  version: 1
  passWord?: string
  texts: Partial<Record<TextKey, SavedText>>
}

const defaults = Object.fromEntries(TEXT_KEYS.map((key) => [key, TEXTS[key].text])) as Record<TextKey, string>

export const DEFAULT_TEXTS: AppTexts = { texts: defaults, pass: DEFAULT_PASS }

/** The texts that apply: yours where you changed them, else the app's. */
export function appTexts(saved: SavedTexts | null | undefined): AppTexts {
  if (!saved) return DEFAULT_TEXTS
  const texts = { ...defaults }
  for (const key of TEXT_KEYS) {
    const own = saved.texts[key]
    if (own) texts[key] = own.text
  }
  return { texts, pass: saved.passWord || DEFAULT_PASS }
}

/**
 * Puts the values into the placeholders of a text: {persona} becomes the
 * name. Values are not searched for placeholders again, and a placeholder
 * without a value stays as it is.
 */
export function fillText(text: string, values: TextValues): string {
  return text.replace(/\{([A-Za-z]+)\}/g, (whole, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name as Placeholder] : undefined
    return value === undefined ? whole : String(value)
  })
}

/** A text of the app with the values of a turn; {pass} is always the pass word. */
export function textOf(texts: AppTexts, key: TextKey, values: TextValues = {}): string {
  return fillText(texts.texts[key], { ...values, pass: texts.pass })
}

/** A heading with what comes under it; nothing when there is nothing under it, only what is there when the heading is empty. */
export function block(heading: string, body: string): string {
  const content = body.trim()
  if (!content) return ''
  return heading.trim() ? `${heading.trim()}\n\n${content}` : content
}

/** The placeholders a text names, in order and each once. */
export function placeholdersIn(text: string): string[] {
  const names: string[] = []
  for (const match of text.matchAll(/\{([A-Za-z]+)\}/g)) if (!names.includes(match[1])) names.push(match[1])
  return names
}

/** What to look at before a text is saved: placeholders the text may not hold, and ones of the app's text it lacks. */
export interface TextCheck {
  unknown: string[]
  missing: string[]
  /** It may not be empty. */
  empty: boolean
}

export function checkText(key: TextKey, text: string): TextCheck {
  const allowed: readonly string[] = TEXTS[key].placeholders
  const used = placeholdersIn(text)
  return {
    unknown: used.filter((name) => !allowed.includes(name)),
    missing: placeholdersIn(TEXTS[key].text).filter((name) => !used.includes(name)),
    empty: Boolean((TEXTS[key] as TextDef).required) && !text.trim()
  }
}

/** A pass word as it can be used: one line, not too long; null when it cannot. */
export function cleanPassWord(word: string): string | null {
  const clean = word.trim()
  if (!clean || clean.length > PASS_MAX || /[\r\n]/.test(clean)) return null
  return clean
}

/** Whether an answer is the pass word, in any case: then it posts nothing. */
export function isPass(answer: string, pass: string): boolean {
  return answer.trim().toLowerCase() === pass.toLowerCase()
}

/** What data/APP_TEXTS.json holds, cleaned: texts of keys the app no longer has are left out. */
export function parseSavedTexts(raw: unknown): SavedTexts {
  const saved: SavedTexts = { version: 1, texts: {} }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return saved
  const r = raw as Record<string, unknown>
  const pass = typeof r.passWord === 'string' ? cleanPassWord(r.passWord) : null
  if (pass && pass !== DEFAULT_PASS) saved.passWord = pass
  const texts = r.texts && typeof r.texts === 'object' && !Array.isArray(r.texts) ? (r.texts as Record<string, unknown>) : {}
  for (const [key, value] of Object.entries(texts)) {
    if (!isTextKey(key) || !value || typeof value !== 'object') continue
    const { text, base } = value as Record<string, unknown>
    if (typeof text === 'string' && typeof base === 'string') saved.texts[key] = { text, base }
  }
  return saved
}

/** Your texts that are not saved yet over the ones that apply, to see them before they go out. */
export function withDrafts(texts: AppTexts, drafts: Partial<Record<string, string>> = {}, passWord?: string): AppTexts {
  const merged = { ...texts.texts }
  for (const [key, text] of Object.entries(drafts)) {
    if (isTextKey(key) && typeof text === 'string') merged[key] = text.replace(/\r\n?/g, '\n').trim()
  }
  const pass = passWord === undefined ? texts.pass : passWord.trim() ? (cleanPassWord(passWord) ?? texts.pass) : DEFAULT_PASS
  return { texts: merged, pass }
}

/** The kinds of turn the page Rules shows. */
export const TURN_KINDS = [
  { id: 'post', label: 'Your post' },
  { id: 'reaction', label: 'Reaction round' },
  { id: 'reaction2', label: 'Reaction round 2+' },
  { id: 'circle', label: 'Circle' },
  { id: 'circle2', label: 'Circle round 2+' },
  { id: 'handover', label: 'Handover' },
  { id: 'summary', label: 'Summary' },
  { id: 'lead', label: 'Leading a round' },
  { id: 'newSession', label: 'Start of a session' },
  { id: 'recap', label: 'Start with recap' },
  { id: 'sessionEnd', label: 'Session end' },
  { id: 'searchEnd', label: 'Session end after the web' },
  { id: 'toolsEnd', label: 'Session end with new tools' },
  { id: 'leave', label: 'Leaving' }
] as const

export type TurnKind = (typeof TURN_KINDS)[number]['id']

export interface TextPreviewRequest {
  personaId: string
  topicId: string
  roomId: string
  kind: TurnKind
  /** Texts you have not saved yet. */
  drafts?: Partial<Record<TextKey, string>>
  /** The pass word you have not saved yet. */
  passWord?: string
}

/** What a persona gets for a turn of a kind, with the texts as you see them on the page. */
export interface TextPreview {
  /** Every text with the values of this persona, room and turn. */
  filled: Record<TextKey, string>
  /** The values of the placeholders of each text. */
  values: Record<TextKey, Record<string, string>>
  /** Who reads it: Claude Code, Codex, or the model itself in API chat. */
  agent: 'claude' | 'codex' | 'api-chat'
  blackBox: boolean
  /** The system prompt of the app, part by part; a black box has one part. */
  system: { key: string; title: string; text: string }[]
  /** About how many tokens the parts that share a budget take, of how many. */
  budgets: { parts: string[]; tokens: number; limit: number }[]
  /** The tools of the app, as the AI gets them. */
  tools: { name: string; description: string; fields: { name: string; description: string }[] }[]
  /** The message of the turn; null when this persona takes no such turn. */
  message: string | null
}
