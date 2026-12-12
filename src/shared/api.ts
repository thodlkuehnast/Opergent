// The API the preload script exposes to the renderer as window.opergent.

import type {
  AgentEvent,
  AgentStatus,
  ApiKeyCheck,
  ApiKeyStatus,
  AppInfo,
  ApprovalChoice,
  ArchivistChatLive,
  ArchivistChatState,
  ArchivistSettings,
  ArchivistStatus,
  ClaudeSandboxStatus,
  ClaudeStatus,
  CodexStatus,
  FileEntry,
  FolderTarget,
  IconSubject,
  IconSuggestion,
  LogCopy,
  LogCopyRemoval,
  LogEntry,
  LiveTurn,
  LogEvent,
  LogTail,
  RoomFlowState,
  MemoryChange,
  MemoryFolder,
  MemoryFile,
  NavigateEvent,
  OpenTopicResult,
  Overview,
  ParticipantData,
  Persona,
  PersonaInput,
  Provider,
  ProviderLimits,
  Room,
  RoomInput,
  SandboxSetupMode,
  Settings,
  SupervisorSettings,
  TextFile,
  Topic,
  TopicFolder,
  TopicInput,
  TurnContextView,
  VoiceModel,
  VoiceStatus,
  VoiceText
} from './types'
import type { ModelCheck, ModelInfo } from './models'
import type { SavedTexts, TextKey, TextPreview, TextPreviewRequest } from './texts'

export type Unsubscribe = () => void

export interface ClearMemoryOptions {
  /** Only the memory for this topic; every topic when left out. */
  topicId?: string
  /** Also its own memory and its memory core. */
  own: boolean
}

export interface OpergentApi {
  app: {
    info(): Promise<AppInfo>
    openFolder(target: FolderTarget): Promise<void>
    chooseFolder(title: string, defaultPath?: string): Promise<string | null>
    setBaseFolder(path: string): Promise<AppInfo>
    backupNow(): Promise<AppInfo>
    /** The size of the backup in bytes; null while there is none. */
    backupSize(): Promise<number | null>
    /** A click on a Windows notification: open this room. */
    onNavigate(callback: (event: NavigateEvent) => void): Unsubscribe
  }
  settings: {
    get(): Promise<Settings>
    /** Saves the settings that are given; the others stay. */
    save(settings: Partial<Settings>): Promise<Settings>
  }
  rules: {
    get(): Promise<string>
    save(text: string): Promise<void>
  }
  /** The texts of the app that go to the AIs, with your changes. */
  texts: {
    saved(): Promise<SavedTexts>
    /** Saves your text; null takes it back to the app's. */
    save(key: TextKey, text: string | null): Promise<SavedTexts>
    savePassWord(word: string): Promise<SavedTexts>
    preview(request: TextPreviewRequest): Promise<TextPreview>
  }
  personas: {
    list(): Promise<Persona[]>
    create(input: PersonaInput): Promise<Persona>
    update(id: string, input: PersonaInput): Promise<Persona>
    archive(id: string): Promise<void>
    /** Deletes a persona for good, with its memory; its posts stay in the logs. */
    delete(id: string): Promise<void>
    /** The folders in which the persona keeps memories. */
    memoryFolders(id: string): Promise<MemoryFolder[]>
    /** Opens one of them in Explorer, by its key. */
    openMemoryFolder(id: string, key: string): Promise<void>
  }
  topics: {
    list(): Promise<Topic[]>
    create(input: TopicInput): Promise<Topic>
    update(id: string, input: TopicInput): Promise<Topic>
    open(id: string): Promise<OpenTopicResult>
    archive(id: string): Promise<void>
    /** Deletes a topic for good, with the memories of the AIs for it. The work folder stays. */
    delete(id: string): Promise<void>
    /** What participants and former participants left behind in the topic. */
    participantData(id: string): Promise<ParticipantData[]>
    /** The folders of the topic: work folder, its folder in data, the memory of each AI for it and its copy in the backup. */
    folders(id: string): Promise<TopicFolder[]>
    /** Opens one of them in Explorer, by its key. */
    openFolder(id: string, key: string): Promise<void>
    /** The archivist's icon and color for a topic, with more ideas. Nothing is saved. */
    suggestIcon(subject: IconSubject): Promise<IconSuggestion>
    /** A topic changed without the window, such as when the archivist gave it an icon. */
    onChange(callback: (topic: Topic) => void): Unsubscribe
  }
  rooms: {
    list(topicId: string): Promise<Room[]>
    create(topicId: string, input: RoomInput): Promise<Room>
    update(topicId: string, roomId: string, input: RoomInput): Promise<Room>
    /** How many reaction rounds the AIs take after your post: for all, and for single AIs. */
    reactions(topicId: string, roomId: string, input: { all: number; by: Record<string, number> }): Promise<Room>
    /** All at once, or a circle: its order, the AIs that sit out and how many times it goes round; what is left out stays. */
    course(topicId: string, roomId: string, input: { circle?: boolean; order?: string[]; out?: string[]; circles?: number }): Promise<Room>
    /** Rules of the room, which its AIs read. */
    rules(topicId: string, roomId: string): Promise<string>
    saveRules(topicId: string, roomId: string, text: string): Promise<string>
  }
  memory: {
    /** The memory files of a topic. */
    list(topicId: string): Promise<MemoryFile[]>
    read(topicId: string, key: string): Promise<TextFile>
    write(topicId: string, key: string, text: string): Promise<TextFile>
    /**
     * Empties memories of a persona: for one topic, or for every topic without
     * one; with own also its own memory and memory core. Its sessions there start new.
     */
    clear(personaId: string, options: ClearMemoryOptions): Promise<void>
    /** Memories were cleared; open editors load them again. */
    onClear(callback: () => void): Unsubscribe
    /** The archivist changed a memory; an editor that shows it loads it again. */
    onChange(callback: (change: MemoryChange) => void): Unsubscribe
  }
  archivist: {
    get(): Promise<{ settings: ArchivistSettings; status: ArchivistStatus }>
    save(settings: ArchivistSettings): Promise<ArchivistSettings>
    /** “Run now”. */
    run(): Promise<void>
    /** The newest runs of its logbook, newest first, up to the given number. */
    runs(limit: number): Promise<LogEntry[]>
    onStatus(callback: (status: ArchivistStatus) => void): Unsubscribe
    /** Your chat with the archivist since the last “New chat”, and its answer while it comes. */
    chat(): Promise<ArchivistChatState>
    /** Your message; the answer comes through onChatLive and then onChat. */
    chatSend(text: string): Promise<void>
    /** Stops the answer that comes. */
    chatStop(): Promise<void>
    /** Starts over: the archivist forgets the chat so far. */
    chatNew(): Promise<void>
    /** Applies or discards a proposal of the chat, by its number. */
    chatDecide(proposal: number, apply: boolean): Promise<void>
    onChat(callback: (state: ArchivistChatState) => void): Unsubscribe
    onChatLive(callback: (live: ArchivistChatLive | null) => void): Unsubscribe
  }
  supervisor: {
    /** Its settings with your rules, and its newest decisions, newest first. */
    get(): Promise<{ settings: SupervisorSettings; decisions: LogEntry[] }>
    save(settings: SupervisorSettings): Promise<SupervisorSettings>
    /** The newest decisions of its log, newest first, up to the given number. */
    decisions(limit: number): Promise<LogEntry[]>
    /** A new decision is in its log. */
    onDecision(callback: (entry: LogEntry) => void): Unsubscribe
  }
  overview: {
    get(): Promise<Overview>
  }
  log: {
    read(topicId: string, roomId: string, limit?: number): Promise<LogEntry[]>
    /** The end of the newest month of the room's log as Markdown; null before its first entry. */
    tail(topicId: string, roomId: string): Promise<LogTail | null>
    post(topicId: string, roomId: string, text: string): Promise<LogEntry>
    onEntry(callback: (event: LogEvent) => void): Unsubscribe
    /** Old copies of the chat in the work folders, which the app no longer writes. */
    copies(): Promise<LogCopy[]>
    /** Deletes the files the app wrote into an old copy; yours stay. */
    removeCopy(key: string): Promise<LogCopyRemoval>
  }
  decisions: {
    /** The ids of the posts pinned as decisions in a topic. */
    pinned(topicId: string): Promise<string[]>
    /** Pins a post as a decision of its topic; returns the pinned ids. */
    pin(topicId: string, roomId: string, entryId: string): Promise<string[]>
    unpin(topicId: string, entryId: string): Promise<string[]>
    /** The decisions of a topic changed: pinned, unpinned or edited. */
    onChange(callback: (topicId: string) => void): Unsubscribe
  }
  agents: {
    /** Turns that are running right now, in all topics. */
    state(): Promise<LiveTurn[]>
    status(): Promise<AgentStatus>
    decide(turnId: string, approvalId: string, choice: ApprovalChoice): Promise<void>
    /** Stops every AI. Returns how many turns were stopped. */
    stopAll(): Promise<number>
    /** The course of the rooms where something happened since the app started. */
    flows(): Promise<RoomFlowState[]>
    /** What is left of the usage limits of each subscription; changes come as an event. */
    limits(): Promise<ProviderLimits>
    /** “Continue without …”: the reaction round does not wait for this AI. */
    continueWithout(topicId: string, roomId: string, personaId: string): Promise<void>
    /** Your answer after five handovers between the AIs: go on or stop there. */
    continueHandovers(topicId: string, roomId: string, go: boolean): Promise<void>
    /** What an AI saw for a turn: instructions, message, tools, tokens and the earlier turns of its session. */
    context(topicId: string, roomId: string, turnId: string): Promise<TurnContextView>
    onEvent(callback: (event: AgentEvent) => void): Unsubscribe
    onStatus(callback: (status: AgentStatus) => void): Unsubscribe
  }
  claude: {
    /** Whether Claude Code is signed in, and how. */
    status(): Promise<ClaudeStatus>
    /** Starts the Claude sign-in of Claude Code in the browser; the result comes as a change. */
    signIn(): Promise<ClaudeStatus>
    /** Opens the sign-in page again, for when the browser did not open. */
    openSignInPage(): Promise<void>
    cancelSignIn(): Promise<ClaudeStatus>
    signOut(): Promise<ClaudeStatus>
    onChange(callback: (status: ClaudeStatus) => void): Unsubscribe
  }
  claudeSandbox: {
    /** The Claude sandbox on this computer: what is there, what is missing, and its sign-in. */
    status(): Promise<ClaudeSandboxStatus>
    /** The status as the app last saw it, for hints; asks WSL only when that is old. */
    known(): Promise<ClaudeSandboxStatus>
    /** “Set up” or “Update”: installs what the sandbox needs in the Linux “Opergent”; the steps come as changes. */
    setUp(): Promise<ClaudeSandboxStatus>
    /** Starts the sign-in of Claude Code in the sandbox; the browser opens the page of Claude. */
    signIn(): Promise<ClaudeSandboxStatus>
    openSignInPage(): Promise<void>
    /** The code the sign-in page shows, for Claude Code in the sandbox. */
    sendCode(code: string): Promise<ClaudeSandboxStatus>
    cancelSignIn(): Promise<ClaudeSandboxStatus>
    signOut(): Promise<ClaudeSandboxStatus>
    onChange(callback: (status: ClaudeSandboxStatus) => void): Unsubscribe
  }
  keys: {
    /** Whether an Anthropic and an OpenAI API key are saved, never the keys themselves. */
    status(): Promise<ApiKeyStatus[]>
    /** Checks the key with the provider and saves it in the Windows Credential Manager if the provider takes it. */
    save(provider: Provider, key: string): Promise<ApiKeyCheck>
    /** Checks the saved key with the provider again. */
    check(provider: Provider): Promise<ApiKeyCheck>
    remove(provider: Provider): Promise<void>
  }
  models: {
    /** The Anthropic models the saved API key reaches, from the Models API; null without a key or when Anthropic did not answer. */
    anthropic(): Promise<ModelInfo[] | null>
    /** Asks Codex, the Models API of Anthropic (with a key) and npm anew, keeps the result and returns it; the lists of the model fields follow. */
    check(): Promise<ModelCheck>
    /** The last check; null before the first one. */
    lastCheck(): Promise<ModelCheck | null>
  }
  codex: {
    /** Whether Codex is signed in with ChatGPT and its sandbox is ready. */
    status(): Promise<CodexStatus>
    /** Opens the ChatGPT sign-in in the browser; the result comes as a change. */
    signIn(): Promise<CodexStatus>
    cancelSignIn(): Promise<void>
    signOut(): Promise<CodexStatus>
    /** Sets up Codex's sandbox on Windows. */
    setUpSandbox(mode: SandboxSetupMode): Promise<CodexStatus>
    /** The models Codex offers; null when Codex is missing or did not answer. */
    models(): Promise<ModelInfo[] | null>
    onChange(callback: (status: CodexStatus) => void): Unsubscribe
  }
  voice: {
    /** The chosen speech model, which models are on this computer, and a download going on. */
    status(): Promise<VoiceStatus>
    /** Downloads a speech model; the progress comes as changes. */
    download(model: VoiceModel): Promise<VoiceStatus>
    cancelDownload(): Promise<VoiceStatus>
    /** Deletes a downloaded speech model. */
    remove(model: VoiceModel): Promise<VoiceStatus>
    /** Turns a recording into text, here on this computer: mono, 16 kHz. */
    transcribe(samples: Float32Array): Promise<VoiceText>
    onChange(callback: (status: VoiceStatus) => void): Unsubscribe
  }
  explorer: {
    list(topicId: string, relPath: string): Promise<FileEntry[]>
    /** Opens a file with its program; a program or script is only shown in the file manager. */
    open(topicId: string, relPath: string): Promise<'opened' | 'shown'>
    reveal(topicId: string, relPath: string): Promise<void>
    /** A Markdown file for the editor. */
    readText(topicId: string, relPath: string): Promise<TextFile>
    writeText(topicId: string, relPath: string, text: string): Promise<TextFile>
    watch(topicId: string | null): Promise<void>
    onChange(callback: (topicId: string) => void): Unsubscribe
  }
}

/** IPC channel names, shared by main and preload. */
export const CHANNELS = {
  appInfo: 'app:info',
  appOpenFolder: 'app:open-folder',
  appChooseFolder: 'app:choose-folder',
  appSetBaseFolder: 'app:set-base-folder',
  appBackupNow: 'app:backup-now',
  appBackupSize: 'app:backup-size',
  appNavigate: 'app:navigate',
  settingsGet: 'settings:get',
  settingsSave: 'settings:save',
  rulesGet: 'rules:get',
  rulesSave: 'rules:save',
  textsSaved: 'texts:saved',
  textsSave: 'texts:save',
  textsSavePassWord: 'texts:save-pass-word',
  textsPreview: 'texts:preview',
  personasList: 'personas:list',
  personasCreate: 'personas:create',
  personasUpdate: 'personas:update',
  personasArchive: 'personas:archive',
  personasDelete: 'personas:delete',
  personasMemoryFolders: 'personas:memory-folders',
  personasOpenMemoryFolder: 'personas:open-memory-folder',
  topicsList: 'topics:list',
  topicsCreate: 'topics:create',
  topicsUpdate: 'topics:update',
  topicsOpen: 'topics:open',
  topicsArchive: 'topics:archive',
  topicsDelete: 'topics:delete',
  topicsParticipantData: 'topics:participant-data',
  topicsFolders: 'topics:folders',
  topicsOpenFolder: 'topics:open-folder',
  topicsSuggestIcon: 'topics:suggest-icon',
  topicsChanged: 'topics:changed',
  roomsList: 'rooms:list',
  roomsCreate: 'rooms:create',
  roomsUpdate: 'rooms:update',
  roomsReactions: 'rooms:reactions',
  roomsCourse: 'rooms:course',
  roomsRules: 'rooms:rules',
  roomsSaveRules: 'rooms:save-rules',
  memoryList: 'memory:list',
  memoryRead: 'memory:read',
  memoryWrite: 'memory:write',
  memoryClear: 'memory:clear',
  memoryCleared: 'memory:cleared',
  memoryChanged: 'memory:changed',
  archivistGet: 'archivist:get',
  archivistSave: 'archivist:save',
  archivistRun: 'archivist:run',
  archivistRuns: 'archivist:runs',
  archivistStatus: 'archivist:status',
  archivistChat: 'archivist:chat',
  archivistChatSend: 'archivist:chat-send',
  archivistChatStop: 'archivist:chat-stop',
  archivistChatNew: 'archivist:chat-new',
  archivistChatDecide: 'archivist:chat-decide',
  archivistChatChanged: 'archivist:chat-changed',
  archivistChatLive: 'archivist:chat-live',
  supervisorGet: 'supervisor:get',
  supervisorSave: 'supervisor:save',
  supervisorDecisions: 'supervisor:decisions',
  supervisorDecision: 'supervisor:decision',
  overviewGet: 'overview:get',
  logRead: 'log:read',
  logTail: 'log:tail',
  logPost: 'log:post',
  logCopies: 'log:copies',
  logRemoveCopy: 'log:remove-copy',
  logEntry: 'log:entry',
  agentsState: 'agents:state',
  agentsStatus: 'agents:status',
  agentsDecide: 'agents:decide',
  agentsStopAll: 'agents:stop-all',
  decisionsPinned: 'decisions:pinned',
  decisionsPin: 'decisions:pin',
  decisionsUnpin: 'decisions:unpin',
  decisionsChanged: 'decisions:changed',
  agentsFlows: 'agents:flows',
  agentsLimits: 'agents:limits',
  agentsContinueWithout: 'agents:continue-without',
  agentsContinueHandovers: 'agents:continue-handovers',
  agentsContext: 'agents:context',
  agentsEvent: 'agents:event',
  claudeStatus: 'claude:status',
  claudeSignIn: 'claude:sign-in',
  claudeOpenSignInPage: 'claude:open-sign-in-page',
  claudeCancelSignIn: 'claude:cancel-sign-in',
  claudeSignOut: 'claude:sign-out',
  claudeChanged: 'claude:changed',
  claudeSandboxStatus: 'claude-sandbox:status',
  claudeSandboxKnown: 'claude-sandbox:known',
  claudeSandboxSetUp: 'claude-sandbox:set-up',
  claudeSandboxSignIn: 'claude-sandbox:sign-in',
  claudeSandboxOpenSignInPage: 'claude-sandbox:open-sign-in-page',
  claudeSandboxSendCode: 'claude-sandbox:send-code',
  claudeSandboxCancelSignIn: 'claude-sandbox:cancel-sign-in',
  claudeSandboxSignOut: 'claude-sandbox:sign-out',
  claudeSandboxChanged: 'claude-sandbox:changed',
  keysStatus: 'keys:status',
  keysSave: 'keys:save',
  keysCheck: 'keys:check',
  keysRemove: 'keys:remove',
  modelsAnthropic: 'models:anthropic',
  modelsCheck: 'models:check',
  modelsLastCheck: 'models:last-check',
  codexStatus: 'codex:status',
  codexSignIn: 'codex:sign-in',
  codexCancelSignIn: 'codex:cancel-sign-in',
  codexSignOut: 'codex:sign-out',
  codexSetUpSandbox: 'codex:set-up-sandbox',
  codexChanged: 'codex:changed',
  codexModels: 'codex:models',
  voiceStatus: 'voice:status',
  voiceDownload: 'voice:download',
  voiceCancelDownload: 'voice:cancel-download',
  voiceRemove: 'voice:remove',
  voiceTranscribe: 'voice:transcribe',
  voiceChanged: 'voice:changed',
  agentsStatusChanged: 'agents:status-changed',
  explorerList: 'explorer:list',
  explorerOpen: 'explorer:open',
  explorerReveal: 'explorer:reveal',
  explorerReadText: 'explorer:read-text',
  explorerWriteText: 'explorer:write-text',
  explorerWatch: 'explorer:watch',
  explorerChanged: 'explorer:changed'
} as const
