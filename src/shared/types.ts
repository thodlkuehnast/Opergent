// Domain types shared by the main process and the renderer.

export type Provider = 'anthropic' | 'openai'
export type WorkMode = 'agent' | 'api-chat'
export type AuthMethod = 'subscription' | 'api-key'
export type FallbackKind = 'none' | 'api-key' | 'other-provider'
export type Rights = 'talk' | 'read' | 'write' | 'commands'
/** The ways the app reaches an AI: a subscription through its agent program, or an API key. */
export type AccessId = 'claude-subscription' | 'anthropic-api' | 'chatgpt-subscription' | 'openai-api'

export interface PersonaInput {
  name: string
  /** Title or task in a few words (40 characters at most). The app shows it after the name: “Mira, Admin”. */
  title: string
  /**
   * Black box: the AI gets no rules, no memory, no tools and no hint where it is,
   * only the posts of the room. Set when the persona is created.
   */
  blackBox: boolean
  provider: Provider
  mode: WorkMode
  auth: AuthMethod
  fallback: FallbackKind
  fallbackModel: string
  model: string
  effort: string
  rights: Rights
  /** Sandbox switch in the persona profile. New personas start with it on. */
  sandbox: boolean
  /** "No open web without sandbox" switch: when on, personas without sandbox do not browse freely. */
  webBlockedWithoutSandbox: boolean
  /**
   * "Work freely" switch: the persona runs without the sandbox, the web is open
   * to it, and what would need a card is allowed at once, unless the
   * supervisor approves for it. What its rights forbid and the folders no AI
   * may reach stay closed.
   */
  workFreely: boolean
  /** "Supervisor approves" switch: every card goes to the supervisor first, and only what it sees a problem in comes to you. */
  supervised: boolean
  /** Whether this persona may read the private folder. */
  privateAccess: boolean
  /** Commands this persona may always run, as rules such as Bash(npm test:*). */
  allowedCommands: string[]
  color: string
  /** You picked the color yourself; otherwise it is a shade of the provider and follows it. */
  colorChosen: boolean
  task: string
  expertise: string
  rules: string
}

export interface Persona extends PersonaInput {
  id: string
  /** Memory folder, relative to the data folder (e.g. personas/mira/memory). */
  memoryPath: string
  /** Sections of persona.md the app does not know; kept as they are. */
  extra: string
}

/**
 * A folder in which a persona keeps memories, for the page Personas: its own
 * memory, its memory core, its memory for a topic, or the memory of a room it
 * kept notes in.
 */
export interface MemoryFolder {
  /** What opens it: own, core, topic:<topic> or room:<topic>:<room>. */
  key: string
  kind: 'own' | 'core' | 'topic' | 'room'
  /** E.g. “Topic “Team”” or “Room “Research” in “Team””. */
  label: string
  /** A topic that is archived. */
  archived: boolean
  /** The folder, relative to the data folder, with forward slashes. */
  path: string
}

/**
 * A folder of a topic, for the overview Topics: its work folder, its folder in
 * data with the rooms, logs and decisions, the memory of an AI for it, or its
 * copy in the backup.
 */
export interface TopicFolder {
  /** What opens it: work, data, memory:<persona> or backup. */
  key: string
  kind: 'work' | 'data' | 'memory' | 'backup'
  /** The persona of a memory; empty for the others. */
  personaId: string
  /** The full path, as Explorer shows it. */
  path: string
  /** Whether the folder is there now. */
  exists: boolean
}

export interface TopicInput {
  title: string
  description: string
  participants: string[]
  /** Personas that left the topic but whose memory and sessions in it are kept. */
  formerParticipants: string[]
  /** Former participants whose memory and sessions in this topic are deleted for good on save. */
  deleteData: string[]
  /** Black box topic: its AIs get no rules, memory, topic text or tools, only the posts. Set when the topic is created. */
  blackBox: boolean
  /** Absolute path of the work folder. Empty means the default work\<id>. */
  workFolder: string
  /** Actions every persona in this topic may always take, as rules such as WebFetch(domain:example.com). */
  alwaysAllowed: string[]
  /** Inter-room work: an AI may write to its other rooms of the topic, and its post starts a round there. */
  interRoom: boolean
  /** How many rounds the AIs may start in the topic before you write again; null for no limit. */
  interRoomRounds: InterRoomRounds
  /** The icon, when you chose one in the window or the archivist suggested one there; without it the topic keeps its icon. */
  iconChoice?: TopicIconChoice
}

/** The choices for the rounds the AIs of a topic may start without you: a number, or null for no limit. */
export type InterRoomRounds = 1 | 2 | 5 | 10 | null

/** Who chose the icon of a topic. */
export type IconSource = 'archivist' | 'you'

/** An icon for a topic: one of the icons of Lucide by name, in one of the colors of the app. */
export interface TopicIconChoice {
  name: string
  /** #RRGGBB */
  color: string
  by: IconSource
  /** More icons the archivist thought of, for you to choose from. */
  ideas: string[]
}

/** What the archivist chooses an icon from: the title, and the description unless it is a black box topic. */
export interface IconSubject {
  title: string
  description: string
  blackBox: boolean
}

/** The icon the archivist suggests, its color and more icons that would fit. */
export interface IconSuggestion {
  name: string
  color: string
  ideas: string[]
}

export interface Topic {
  id: string
  title: string
  description: string
  participants: string[]
  formerParticipants: string[]
  blackBox: boolean
  workFolder: string
  alwaysAllowed: string[]
  /** Inter-room work: an AI may write to its other rooms of the topic, and its post starts a round there. */
  interRoom: boolean
  /** How many rounds the AIs may start in the topic before you write again; null for no limit. */
  interRoomRounds: InterRoomRounds
  /** The name of its icon; empty until it has one, then the tile shows the first letter of the title. */
  icon: string
  /** The color of the icon, #RRGGBB; empty without an icon. */
  iconColor: string
  /** Who chose the icon; empty without one. */
  iconBy: IconSource | ''
  /** More icons the archivist thought of, for the choice in the window. */
  iconIdeas: string[]
  created: string
}

export interface RoomInput {
  name: string
  participants: string[]
  /** Create a room memory (Memory.md in the room folder). */
  memory: boolean
  /** The persona that sums up after the reaction round; empty for nobody. */
  summary: string
}

export interface Room {
  id: string
  name: string
  isMain: boolean
  /** For the main room this is always the list of topic participants. */
  participants: string[]
  hasMemory: boolean
  /** The persona that sums up after the reaction round; empty for nobody. */
  summary: string
  /** How many reaction rounds follow your post, for every AI of the room. */
  reactions: number
  /** AIs of the room with a number of their own. */
  reactionsBy: Record<string, number>
  /** The course after a post: false, the AIs answer at the same time and react in rounds; true, they answer one after another in a circle. */
  circle: boolean
  /** Every AI of the room in the order of the circle; the first one starts. */
  circleOrder: string[]
  /** AIs of the room that sit out the circle. */
  circleOut: string[]
  /** How many times the circle goes round before it is your turn again. */
  circles: number
  created: string
}

export interface OpenTopicResult {
  topic: Topic
  rooms: Room[]
}

export type LogEntryKind = 'message' | 'room' | 'tool' | 'approval' | 'usage' | 'memory' | 'system'

/** Where an AI keeps a note: its own memory, its memory for the topic, or the memory of the room. */
export type MemoryTarget = 'personal' | 'topic' | 'room'

/** What a memory entry of the log records. */
export interface MemoryAction {
  /**
   * A note an AI kept in a memory, a decision it recorded for the topic, a
   * memory the archivist condensed, or a change the archivist made on your
   * request in its chat.
   */
  action: 'note' | 'decision' | 'condense' | 'change'
  /** For a note or a condensing: the memory. */
  target?: MemoryTarget | 'decisions'
  /** For a condensing of a persona's memory: the persona. */
  owner?: string
  /** For a note: the AI replaced or removed a note of its own instead of adding one. */
  change?: 'replace' | 'remove'
}

export interface LogEntry {
  id: string
  kind: LogEntryKind
  /** Local time with offset, e.g. 2026-12-01T11:26:19.123+01:00 */
  time: string
  room: string
  /** 'user' for you, 'app' for Opergent itself, otherwise a persona id. */
  author: string
  authorName: string
  /** The persona's title when it wrote the entry. */
  authorTitle?: string
  model?: string
  effort?: string
  /** Tokens of the turn, on the post of an AI or the note that ends its turn. */
  tokens?: TokenCounts
  /** What was left of the usage limits at the end of the turn. */
  limits?: PlanLimits
  /** The access the tokens of this entry went to. */
  access?: AccessId
  /** On a turn on an API key: its cost in US dollars, estimated from the tokens and the price list. */
  cost?: number
  /** The persona whose turn the tokens belong to; set on entries with tokens. */
  persona?: string
  /** Counted, not stored: all tokens of this AI in the topic up to this entry, in all its rooms. */
  topicTokens?: number
  /** On memory entries: what was kept and where. */
  memory?: MemoryAction
  /** On a post an AI wrote from another room, to the main room or with inter-room work: that room's id. */
  fromRoom?: string
  /** On the post of an AI turn, or the note with its tokens: the turn, for what the AI saw. */
  turn?: string
  /** In the chat with the archivist: a change it proposes. */
  proposal?: ArchivistProposal
  /** In the chat with the archivist: what became of a proposal. */
  outcome?: ArchivistOutcome
  keywords: string[]
  text: string
}

/** Tokens of one turn, as the column left of the posts shows them. */
export interface TokenCounts {
  /** New input tokens, including the ones written to the cache. */
  input: number
  /** Of the new input tokens, the ones written to the cache, when the model reports them. */
  cacheWrite?: number
  /** Of the cache writes, the ones kept for an hour rather than five minutes, which cost more. */
  cacheWriteHour?: number
  output: number
  /** Input tokens read from the cache. */
  cache: number
  /** Tokens in the session's context after the turn. */
  context: number
  /** Size of the model's context window, when Claude Code reports it. */
  contextWindow?: number
}

/** A usage window of a subscription. */
export interface LimitWindow {
  /** Percent of the window that is used, 0 to 100. */
  used: number
  /** When the window starts over (ISO time); empty when unknown. */
  resetsAt: string
}

/** The usage limits of a subscription; a window is missing when the plan has none or nothing is known. */
export interface PlanLimits {
  weekly?: LimitWindow
  fiveHour?: LimitWindow
}

/** The newest usage limits of the Claude and the ChatGPT subscription, as far as the app knows them. */
export type ProviderLimits = Partial<Record<Provider, PlanLimits>>

/**
 * How the instructions of the app reach the model: added to Claude Code's own
 * system prompt, in its place (black box), as developer instructions of a
 * Codex session, in place of Codex's own instructions (black box), or as the
 * whole system prompt of an API chat.
 */
export type InstructionsMode = 'append' | 'replace' | 'developer' | 'base' | 'system'

/** What an AI got for a turn, for “What did Mira see?”. */
export interface TurnContextView {
  turn: string
  personaName: string
  provider: Provider
  /** Model name as the chat shows it, and the effort. */
  model: string
  effort: string
  /** When the turn started. */
  time: string
  reason: TurnReason
  mode: InstructionsMode
  /** The instructions of the app, in their parts. */
  instructions: { title: string; text: string }[]
  /** For Codex: the changed parts of the instructions, sent with the message. */
  update: string | null
  /** The message of the turn: the new posts. */
  prompt: string
  tools: string[]
  appTools: string[]
  tokens: TokenCounts | null
  /** Whether the turn went on in an earlier session. */
  resumed: boolean
  /** The earlier turns of the same session, oldest first, with the post each led to. */
  earlier: { time: string; reason: TurnReason; prompt: string; answer: string | null }[]
  /** The session began before the app kept what the AIs see, so its first turns are missing. */
  earlierMissing: boolean
}

export interface LogEvent {
  topicId: string
  roomId: string
  entry: LogEntry
}

export interface Settings {
  /** Your name as personas and the log show it. */
  userName: string
  /** The color of your circle in the chat. */
  userColor: string
  /** Which speech model voice input uses, or off. */
  voice: VoiceChoice
  /** Allow and Deny on the Windows notification of an approval card; off by default. */
  notificationButtons: boolean
  /** Before each larger step, an AI in the work mode Agent writes one short sentence on what it does now; on by default. */
  stepSentences: boolean
  /** Light or dark colors, or those of the system; the system's by default. */
  theme: ThemeChoice
}

export type ThemeChoice = 'system' | 'light' | 'dark'

/** The speech models of voice input: Whisper large-v3-turbo and large-v3. */
export type VoiceModel = 'turbo' | 'large'
export type VoiceChoice = VoiceModel | 'off'

export interface VoiceModelState {
  id: VoiceModel
  label: string
  /** The size of the download, e.g. “1.6 GB”. */
  size: string
  downloaded: boolean
}

export interface VoiceStatus {
  choice: VoiceChoice
  models: VoiceModelState[]
  /** Where the speech models are kept. */
  folder: string
  /** The download that is going on, in bytes; total 0 while unknown. */
  download: { model: VoiceModel; received: number; total: number } | null
  /** What went wrong last, e.g. a failed download; empty when nothing did. */
  error: string
}

/** The text of a recording, and the language Whisper heard. */
export interface VoiceText {
  text: string
  language: string
}

/** What a persona left behind in a topic: its memory there, sessions and posts. */
export interface ParticipantData {
  personaId: string
  /** Its memory for the topic holds more than the heading. */
  memory: boolean
  /** Rooms in which it has a session. */
  sessions: number
  /** Its posts in the logs of the topic; they stay in the log. */
  posts: number
}

export interface AppInfo {
  version: string
  baseFolder: string
  dataFolder: string
  privateFolder: string
  backupFolder: string
  lastBackup: string | null
  platform: string
}

export type FileKind = 'dir' | 'file' | 'other'

export type MemoryKind = 'decisions' | 'room' | 'persona' | 'topic'

/** A memory file of a topic, for the editor in the rooms column. */
export interface MemoryFile {
  /** “decisions”, “room:<room id>”, “persona:<persona id>” or “topic:<persona id>” */
  key: string
  kind: MemoryKind
  /** The room or persona it belongs to; empty for the decisions. */
  owner: string
  /** Where it lies, relative to the base folder. */
  path: string
}

/** Tokens added up over many turns. */
export interface TokenTotals {
  turns: number
  input: number
  output: number
  cache: number
  /** Estimated cost in US dollars of the turns on an API key. */
  cost: number
}

export interface PersonaUsage {
  /** Empty for turns the log does not name a persona for. */
  personaId: string
  name: string
  tokens: TokenTotals
}

/** What an access has used so far, from the logs of all topics, archived ones too. */
export interface AccessUsage {
  access: AccessId
  /** Personas that are set up for this access. */
  personas: string[]
  tokens: TokenTotals
  byPersona: PersonaUsage[]
  /** The newest usage limits reported for it. */
  limits: PlanLimits | null
  lastUsed: string | null
}

/** The General page: the structure and the use of the AI accesses. */
export interface Overview {
  topics: OpenTopicResult[]
  personas: Persona[]
  usage: AccessUsage[]
  /** When it was counted (ISO). */
  counted: string
}

/** The end of the newest month of a room's log, for the live view below the files. */
export interface LogTail {
  /** e.g. "2026-12" */
  month: string
  /** Markdown as the log holds it. */
  text: string
  /** The month is longer: the text starts at a line further down. */
  cut: boolean
  /** Modification time (ISO). */
  modified: string
}

/** A copy of the chat that an earlier version of the app wrote into a work folder (Log). */
export interface LogCopy {
  /** Names the topic; Settings gives it back to remove the copy. */
  key: string
  topicTitle: string
  archived: boolean
  /** The Log folder in the work folder. */
  folder: string
  /** Files the app wrote there: the month files of the rooms and the .rgignore. */
  files: number
  /** The folder is a link: the app does not delete through it. */
  link: boolean
}

export interface LogCopyRemoval {
  removed: number
  /** Other files keep the Log folder. */
  folderLeft: boolean
}

/** A Markdown file of the work folder, opened in the editor. */
export interface TextFile {
  relPath: string
  /** The text with \n line ends; saving keeps the line ends of the file. */
  text: string
  /** Modification time (ISO), to notice changes made elsewhere. */
  modified: string
}

export interface FileEntry {
  name: string
  /** Path relative to the work folder, always with forward slashes. */
  relPath: string
  kind: FileKind
  size: number
  modified: string
}

export type FolderTarget = 'base' | 'data' | 'private' | 'backup'

// ------------------------------------------------------------ AIs at work

export type ApprovalChoice = 'allow' | 'deny' | 'always'

/** An approval card: an AI asks before it does something. */
export interface ApprovalRequest {
  id: string
  personaId: string
  tool: string
  /** What the AI wants to do, e.g. "run a command". */
  action: string
  /** The command, file, web address or search words. */
  detail: string
  /** Why the app asks. */
  reason: string
  /** The "Always allow" option; null when the card offers only Allow and Deny. */
  always: {
    /** persona: this persona everywhere; topic: every persona in this topic. */
    scope: 'persona' | 'topic'
    /** Button text, e.g. "Always allow for Mira". */
    label: string
    /** What it would allow from now on, e.g. commands that start with “npm test”. */
    covers: string
  } | null
  /** The persona's cards go to the supervisor first: what it says to you; missing when you decide alone. */
  supervisor?: SupervisorNote
}

/** Why the supervisor sent a card on to you. */
export interface SupervisorNote {
  /** Its one short sentence in plain words on what the AI wants to do; empty when it could not decide. */
  sentence: string
  /** Why it sends the card to you, e.g. the rule that asks for it; empty when it could not decide. */
  why: string
  /** Why it could not decide, e.g. no access to its model; empty when it decided. */
  problem: string
}

/** A turn that is running right now, as the chat shows it. */
export interface LiveTurn {
  id: string
  topicId: string
  roomId: string
  personaId: string
  personaName: string
  personaTitle: string
  model: string
  /** Through which provider it works in this turn, also when it falls back to the other one. */
  provider: Provider
  effort: string
  started: string
  /** The answer as far as it has arrived. */
  text: string
  /** What the AI is doing right now, e.g. "Running npm test". */
  activity: string
  approvals: ApprovalRequest[]
  /** Tokens so far; null before the model answers. */
  tokens: TokenCounts | null
  /** What is left of the usage limits; null without a subscription or before Claude Code reports them. */
  limits: PlanLimits | null
  /** Another turn follows because new posts arrived while this one ran. */
  queued: boolean
  stopping: boolean
  /** Why the AI is thinking: your post, the reaction round, a call with @Name or the summary. */
  reason: TurnReason
  /** Who called it with @Name, for a handover. */
  calledBy: string
  /** Which reaction round a reaction belongs to, from 1; 0 for other turns. */
  reactionRound: number
  /** For a turn in a circle: how many times the circle went round so far, from 1; 0 for other turns. */
  circleRound: number
  /** The reaction round waits for this answer; “Continue without …” starts it now. */
  canSkip: boolean
}

/**
 * What starts a turn: your post, the reaction round, @Name from an AI, the
 * summary after the reaction round, or, with inter-room work, the end of a
 * round an AI started: it leads on. In a room with a circle, the AIs take
 * their turns one after another, as the circle comes to them.
 */
export type TurnReason = 'post' | 'reaction' | 'handover' | 'summary' | 'lead' | 'session-end' | 'circle'

export type FlowPhase = 'idle' | 'answers' | 'reactions' | 'circle' | 'summary' | 'lead'

/** Where the conversation of a room stands. */
export interface RoomFlowState {
  topicId: string
  roomId: string
  phase: FlowPhase
  /** Handovers with @Name between the AIs since your last post. */
  handovers: number
  /** AIs called with @Name that wait for your OK, after five handovers without you. */
  held: string[]
}

export type AgentEvent =
  | { type: 'turn'; turn: LiveTurn }
  | { type: 'end'; turnId: string; topicId: string; roomId: string }
  | { type: 'flow'; flow: RoomFlowState }
  | { type: 'limits'; limits: ProviderLimits }

/** Codex on this computer, as the settings show it. The email address of the account is never passed on. */
export interface CodexStatus {
  /** The Codex program came with the app. */
  installed: boolean
  signedIn: boolean
  /** The ChatGPT plan, e.g. “plus”; empty when unknown. */
  plan: string
  /** Codex's sandbox on this computer; Windows needs a setup once, unless it has MXC. */
  sandbox: 'ready' | 'not-set-up' | 'update-required' | 'not-needed' | 'unknown'
  /**
   * How the Windows sandbox isolates the commands: with the process
   * isolation of Windows itself (“mxc”, no setup) or as set up. Only MXC and
   * the setup with administrator rights keep the commands from the folders no
   * AI may reach. Empty elsewhere and when unknown.
   */
  sandboxMode: SandboxSetupMode | 'mxc' | ''
  /** A sign-in in the browser is going on. */
  signingIn: boolean
  /** The sandbox setup is going on. */
  settingUp: boolean
  /** What went wrong last, e.g. a sign-in that failed; empty when nothing did. */
  error: string
}

export interface ClaudeStatus {
  /** The Claude Code program came with the app. */
  installed: boolean
  signedIn: boolean
  /** How Claude Code is signed in: with a Claude plan, with an API key (billed per use), or another way. */
  method: 'subscription' | 'api-key' | 'other' | ''
  /** The Claude plan, e.g. “max”; empty when unknown. */
  plan: string
  /** A sign-in in the browser is going on. */
  signingIn: boolean
  /** Claude Code gave the address of the sign-in page, so it can be opened again. */
  signInPage: boolean
  /** The code of the sign-in page went to Claude Code, which now finishes the sign-in. */
  codeSent?: boolean
  /** What went wrong last, e.g. a sign-in that failed; empty when nothing did. */
  error: string
}

export type SandboxSetupMode = 'elevated' | 'unelevated'

/** One step of “Set up” of the Claude sandbox, as Settings lists it. */
export interface SandboxSetupStep {
  label: string
  state: 'waiting' | 'running' | 'done' | 'failed'
  /** What went wrong: the last lines the step printed. */
  detail: string
}

/**
 * The Claude sandbox on this computer: Claude Code in the Linux “Opergent”
 * of WSL2, with the sandbox of Claude Code for the commands.
 */
export interface ClaudeSandboxStatus {
  /** The app offers the sandbox through WSL only on Windows. */
  supported: boolean
  /** WSL is installed. */
  wsl: boolean
  /** The Linux “Opergent”: there with a Linux user on WSL 2, missing, on WSL 1, without a user yet, or not starting. */
  distro: 'ready' | 'missing' | 'wsl1' | 'no-user' | 'error'
  /** bubblewrap and socat, which the sandbox needs. */
  tools: boolean
  /** Windows programs cannot start in “Opergent”. */
  windowsOff: boolean
  /** The version of Claude Code in “Opergent”; empty when it is missing. */
  claudeVersion: string
  /** The version of Claude Code the app comes with, which “Set up” installs. */
  wantedVersion: string
  /** “Set up” is done on this computer: from now on Claude personas with the sandbox switch run there. */
  setUp: boolean
  /** Set up and nothing is in the way. */
  ready: boolean
  /** Why the sandbox, once set up, cannot run now; empty when it can. */
  problem: string
  settingUp: boolean
  /** The steps of the running or the last “Set up”. */
  steps: SandboxSetupStep[]
  /** The sign-in of Claude Code in “Opergent”, separate from the one in Windows. */
  signedIn: boolean
  method: ClaudeStatus['method']
  plan: string
  signingIn: boolean
  signInPage: boolean
  /** The code of the sign-in page went to Claude Code, which now finishes the sign-in. */
  codeSent: boolean
  /** What went wrong last; empty when nothing did. */
  error: string
}

/** An API key you gave the app, as Settings shows it: never the key itself. */
export interface ApiKeyStatus {
  provider: Provider
  /** A key is saved in the Windows Credential Manager. */
  saved: boolean
  /** The last check with the provider; null before any. */
  check: ApiKeyCheck | null
  /** Why the app cannot use the key in the Windows Credential Manager, as a sentence; null when it can or none is there. */
  problem: string | null
}

export interface ApiKeyCheck {
  ok: boolean
  /** What the provider said, e.g. how many models the key reaches, or why it refused. */
  message: string
  time: string
}

export interface AgentStatus {
  /** Turns running in all topics. */
  running: number
  /** Approval cards waiting for you. */
  waiting: number
}

/** Sent when you click a Windows notification: the app opens this room. */
export interface NavigateEvent {
  topicId: string
  roomId: string
}

export type ArchivistUnit = 'minutes' | 'hours' | 'days'

/** The archivist: it keeps the memories at their fixed size and gives the posts keywords. */
export interface ArchivistSettings {
  provider: Provider
  /** Your subscription through Claude Code or Codex, or your API key directly with the API of the provider. */
  auth: AuthMethod
  model: string
  effort: string
  /** It runs every so many units; 0 means not by time. */
  every: number
  unit: ArchivistUnit
  /** It runs when a memory reaches its fixed size. */
  whenFull: boolean
  /** Your rules for its work. */
  rules: string
}

/**
 * The supervisor: it decides on the approval cards of the personas with
 * “Supervisor approves” in place of you, by your rules, and sends you the
 * cards it sees a problem in.
 */
export interface SupervisorSettings {
  provider: Provider
  /** Your subscription through Claude Code or Codex, or your API key directly with the API of the provider. */
  auth: AuthMethod
  model: string
  effort: string
  /** Your rules: what it allows and what it sends to you. */
  rules: string
}

/** What the archivist does and did, for its page. */
export interface ArchivistStatus {
  running: boolean
  /** What it works on while it runs. */
  activity: string
  /** When it runs next by time; null when not by time. */
  nextRun: string | null
  /** Its last runs, newest first. */
  runs: LogEntry[]
}

/**
 * A change the archivist proposes in its chat. Nothing changes before you
 * apply it, and only when the text is still the one it read.
 */
export interface ArchivistProposal {
  /** Counts up in the chat, for the cards and for you to refer to. */
  number: number
  /** The memory, by the key the archivist knows it by, e.g. topic:<topic>:<persona>. */
  key: string
  /** A file of a persona's memory core, e.g. "projects/relaunch.md"; empty for the memory itself. */
  file: string
  /** For you, e.g. “the own memory of Mira”. */
  label: string
  /** Why, in the archivist's words. */
  reason: string
  /** The whole text before and after, with plain line ends. */
  before: string
  after: string
}

/** What became of a proposal: applied, discarded, or out of date because the text changed meanwhile. */
export interface ArchivistOutcome {
  proposal: number
  result: 'applied' | 'discarded' | 'outdated'
}

/** The answer of the archivist while it comes. */
export interface ArchivistChatLive {
  started: string
  text: string
  /** What it does right now, e.g. “Reading the own memory of Mira”. */
  activity: string
  /** Tokens so far. */
  tokens: TokenCounts | null
  /** The model's name and the effort, as the chat shows them. */
  model: string
  effort: string
  stopping: boolean
}

/** The chat with the archivist: the entries since the last “New chat”, and the answer that comes. */
export interface ArchivistChatState {
  entries: LogEntry[]
  live: ArchivistChatLive | null
}

/** A memory that changed, for an editor that shows it: its key in the memory list and its topic; null for a persona's own memory. */
export interface MemoryChange {
  key: string
  topicId: string | null
}
