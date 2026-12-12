import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { CHANNELS, type OpergentApi } from '../shared/api'
import type {
  AgentEvent,
  AgentStatus,
  ArchivistChatLive,
  ArchivistChatState,
  ArchivistStatus,
  ClaudeSandboxStatus,
  ClaudeStatus,
  CodexStatus,
  LogEntry,
  LogEvent,
  MemoryChange,
  NavigateEvent,
  Topic,
  VoiceStatus
} from '../shared/types'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

const api: OpergentApi = {
  app: {
    info: () => invoke(CHANNELS.appInfo),
    openFolder: (target) => invoke(CHANNELS.appOpenFolder, target),
    chooseFolder: (title, defaultPath) => invoke(CHANNELS.appChooseFolder, title, defaultPath),
    setBaseFolder: (folder) => invoke(CHANNELS.appSetBaseFolder, folder),
    backupNow: () => invoke(CHANNELS.appBackupNow),
    backupSize: () => invoke(CHANNELS.appBackupSize),
    onNavigate: (callback) => subscribe<NavigateEvent>(CHANNELS.appNavigate, callback)
  },
  settings: {
    get: () => invoke(CHANNELS.settingsGet),
    save: (settings) => invoke(CHANNELS.settingsSave, settings)
  },
  rules: {
    get: () => invoke(CHANNELS.rulesGet),
    save: (text) => invoke(CHANNELS.rulesSave, text)
  },
  texts: {
    saved: () => invoke(CHANNELS.textsSaved),
    save: (key, text) => invoke(CHANNELS.textsSave, key, text),
    savePassWord: (word) => invoke(CHANNELS.textsSavePassWord, word),
    preview: (request) => invoke(CHANNELS.textsPreview, request)
  },
  personas: {
    list: () => invoke(CHANNELS.personasList),
    create: (input) => invoke(CHANNELS.personasCreate, input),
    update: (id, input) => invoke(CHANNELS.personasUpdate, id, input),
    archive: (id) => invoke(CHANNELS.personasArchive, id),
    delete: (id) => invoke(CHANNELS.personasDelete, id),
    memoryFolders: (id) => invoke(CHANNELS.personasMemoryFolders, id),
    openMemoryFolder: (id, key) => invoke(CHANNELS.personasOpenMemoryFolder, id, key)
  },
  topics: {
    list: () => invoke(CHANNELS.topicsList),
    create: (input) => invoke(CHANNELS.topicsCreate, input),
    update: (id, input) => invoke(CHANNELS.topicsUpdate, id, input),
    open: (id) => invoke(CHANNELS.topicsOpen, id),
    archive: (id) => invoke(CHANNELS.topicsArchive, id),
    delete: (id) => invoke(CHANNELS.topicsDelete, id),
    participantData: (id) => invoke(CHANNELS.topicsParticipantData, id),
    folders: (id) => invoke(CHANNELS.topicsFolders, id),
    openFolder: (id, key) => invoke(CHANNELS.topicsOpenFolder, id, key),
    suggestIcon: (subject) => invoke(CHANNELS.topicsSuggestIcon, subject),
    onChange: (callback) => subscribe<Topic>(CHANNELS.topicsChanged, callback)
  },
  rooms: {
    list: (topicId) => invoke(CHANNELS.roomsList, topicId),
    create: (topicId, input) => invoke(CHANNELS.roomsCreate, topicId, input),
    update: (topicId, roomId, input) => invoke(CHANNELS.roomsUpdate, topicId, roomId, input),
    reactions: (topicId, roomId, input) => invoke(CHANNELS.roomsReactions, topicId, roomId, input),
    course: (topicId, roomId, input) => invoke(CHANNELS.roomsCourse, topicId, roomId, input),
    rules: (topicId, roomId) => invoke(CHANNELS.roomsRules, topicId, roomId),
    saveRules: (topicId, roomId, text) => invoke(CHANNELS.roomsSaveRules, topicId, roomId, text)
  },
  memory: {
    list: (topicId) => invoke(CHANNELS.memoryList, topicId),
    read: (topicId, key) => invoke(CHANNELS.memoryRead, topicId, key),
    write: (topicId, key, text) => invoke(CHANNELS.memoryWrite, topicId, key, text),
    clear: (personaId, options) => invoke(CHANNELS.memoryClear, personaId, options),
    onClear: (callback) => subscribe<null>(CHANNELS.memoryCleared, () => callback()),
    onChange: (callback) => subscribe<MemoryChange>(CHANNELS.memoryChanged, callback)
  },
  archivist: {
    get: () => invoke(CHANNELS.archivistGet),
    save: (settings) => invoke(CHANNELS.archivistSave, settings),
    run: () => invoke(CHANNELS.archivistRun),
    runs: (limit) => invoke(CHANNELS.archivistRuns, limit),
    onStatus: (callback) => subscribe<ArchivistStatus>(CHANNELS.archivistStatus, callback),
    chat: () => invoke(CHANNELS.archivistChat),
    chatSend: (text) => invoke(CHANNELS.archivistChatSend, text),
    chatStop: () => invoke(CHANNELS.archivistChatStop),
    chatNew: () => invoke(CHANNELS.archivistChatNew),
    chatDecide: (proposal, apply) => invoke(CHANNELS.archivistChatDecide, proposal, apply),
    onChat: (callback) => subscribe<ArchivistChatState>(CHANNELS.archivistChatChanged, callback),
    onChatLive: (callback) => subscribe<ArchivistChatLive | null>(CHANNELS.archivistChatLive, callback)
  },
  supervisor: {
    get: () => invoke(CHANNELS.supervisorGet),
    save: (settings) => invoke(CHANNELS.supervisorSave, settings),
    decisions: (limit) => invoke(CHANNELS.supervisorDecisions, limit),
    onDecision: (callback) => subscribe<LogEntry>(CHANNELS.supervisorDecision, callback)
  },
  overview: {
    get: () => invoke(CHANNELS.overviewGet)
  },
  log: {
    read: (topicId, roomId, limit) => invoke(CHANNELS.logRead, topicId, roomId, limit),
    tail: (topicId, roomId) => invoke(CHANNELS.logTail, topicId, roomId),
    post: (topicId, roomId, text) => invoke(CHANNELS.logPost, topicId, roomId, text),
    onEntry: (callback) => subscribe<LogEvent>(CHANNELS.logEntry, callback),
    copies: () => invoke(CHANNELS.logCopies),
    removeCopy: (key) => invoke(CHANNELS.logRemoveCopy, key)
  },
  decisions: {
    pinned: (topicId) => invoke(CHANNELS.decisionsPinned, topicId),
    pin: (topicId, roomId, entryId) => invoke(CHANNELS.decisionsPin, topicId, roomId, entryId),
    unpin: (topicId, entryId) => invoke(CHANNELS.decisionsUnpin, topicId, entryId),
    onChange: (callback) => subscribe<string>(CHANNELS.decisionsChanged, callback)
  },
  agents: {
    state: () => invoke(CHANNELS.agentsState),
    status: () => invoke(CHANNELS.agentsStatus),
    decide: (turnId, approvalId, choice) => invoke(CHANNELS.agentsDecide, turnId, approvalId, choice),
    stopAll: () => invoke(CHANNELS.agentsStopAll),
    flows: () => invoke(CHANNELS.agentsFlows),
    limits: () => invoke(CHANNELS.agentsLimits),
    continueWithout: (topicId, roomId, personaId) => invoke(CHANNELS.agentsContinueWithout, topicId, roomId, personaId),
    continueHandovers: (topicId, roomId, go) => invoke(CHANNELS.agentsContinueHandovers, topicId, roomId, go),
    context: (topicId, roomId, turnId) => invoke(CHANNELS.agentsContext, topicId, roomId, turnId),
    onEvent: (callback) => subscribe<AgentEvent>(CHANNELS.agentsEvent, callback),
    onStatus: (callback) => subscribe<AgentStatus>(CHANNELS.agentsStatusChanged, callback)
  },
  claude: {
    status: () => invoke(CHANNELS.claudeStatus),
    signIn: () => invoke(CHANNELS.claudeSignIn),
    openSignInPage: () => invoke(CHANNELS.claudeOpenSignInPage),
    cancelSignIn: () => invoke(CHANNELS.claudeCancelSignIn),
    signOut: () => invoke(CHANNELS.claudeSignOut),
    onChange: (callback) => subscribe<ClaudeStatus>(CHANNELS.claudeChanged, callback)
  },
  claudeSandbox: {
    status: () => invoke(CHANNELS.claudeSandboxStatus),
    known: () => invoke(CHANNELS.claudeSandboxKnown),
    setUp: () => invoke(CHANNELS.claudeSandboxSetUp),
    signIn: () => invoke(CHANNELS.claudeSandboxSignIn),
    openSignInPage: () => invoke(CHANNELS.claudeSandboxOpenSignInPage),
    sendCode: (code) => invoke(CHANNELS.claudeSandboxSendCode, code),
    cancelSignIn: () => invoke(CHANNELS.claudeSandboxCancelSignIn),
    signOut: () => invoke(CHANNELS.claudeSandboxSignOut),
    onChange: (callback) => subscribe<ClaudeSandboxStatus>(CHANNELS.claudeSandboxChanged, callback)
  },
  keys: {
    status: () => invoke(CHANNELS.keysStatus),
    save: (provider, key) => invoke(CHANNELS.keysSave, provider, key),
    check: (provider) => invoke(CHANNELS.keysCheck, provider),
    remove: (provider) => invoke(CHANNELS.keysRemove, provider)
  },
  models: {
    anthropic: () => invoke(CHANNELS.modelsAnthropic),
    check: () => invoke(CHANNELS.modelsCheck),
    lastCheck: () => invoke(CHANNELS.modelsLastCheck)
  },
  voice: {
    status: () => invoke(CHANNELS.voiceStatus),
    download: (model) => invoke(CHANNELS.voiceDownload, model),
    cancelDownload: () => invoke(CHANNELS.voiceCancelDownload),
    remove: (model) => invoke(CHANNELS.voiceRemove, model),
    transcribe: (samples) => invoke(CHANNELS.voiceTranscribe, samples),
    onChange: (callback) => subscribe<VoiceStatus>(CHANNELS.voiceChanged, callback)
  },
  codex: {
    status: () => invoke(CHANNELS.codexStatus),
    signIn: () => invoke(CHANNELS.codexSignIn),
    cancelSignIn: () => invoke(CHANNELS.codexCancelSignIn),
    signOut: () => invoke(CHANNELS.codexSignOut),
    setUpSandbox: (mode) => invoke(CHANNELS.codexSetUpSandbox, mode),
    models: () => invoke(CHANNELS.codexModels),
    onChange: (callback) => subscribe<CodexStatus>(CHANNELS.codexChanged, callback)
  },
  explorer: {
    list: (topicId, relPath) => invoke(CHANNELS.explorerList, topicId, relPath),
    open: (topicId, relPath) => invoke(CHANNELS.explorerOpen, topicId, relPath),
    reveal: (topicId, relPath) => invoke(CHANNELS.explorerReveal, topicId, relPath),
    readText: (topicId, relPath) => invoke(CHANNELS.explorerReadText, topicId, relPath),
    writeText: (topicId, relPath, text) => invoke(CHANNELS.explorerWriteText, topicId, relPath, text),
    watch: (topicId) => invoke(CHANNELS.explorerWatch, topicId),
    onChange: (callback) => subscribe<string>(CHANNELS.explorerChanged, callback)
  }
}

contextBridge.exposeInMainWorld('opergent', api)
