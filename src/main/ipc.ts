// IPC handlers: the only way the window reaches files and the system.

import { app, dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import path from 'node:path'
import { CHANNELS, type ClearMemoryOptions } from '../shared/api'
import { isTextKey, TURN_KINDS, type TextKey, type TextPreviewRequest } from '../shared/texts'
import type { ModelCheck } from '../shared/models'
import { SUPERVISOR_DECISIONS_SHOWN } from '../shared/supervisor'
import type { AppInfo, ApprovalChoice, FolderTarget, IconSubject, Provider, Topic } from '../shared/types'
import type { LiveAnthropicModels } from './agents/apichat/models'
import type { Archivist } from './agents/archivist'
import type { ArchivistChat } from './agents/archivistChat'
import type { Supervisor } from './agents/supervisor'
import type { ClaudeAccount } from './agents/claudeAccount'
import type { ClaudeSandbox } from './agents/wsl/setup'
import type { CodexAccount } from './agents/codex/account'
import type { AgentEngine } from './agents/engine'
import { previewTexts } from './agents/preview'
import type { ApiKeys } from './keys'
import type { Voice } from './voice/service'
import { readConfig, writeConfig } from './config'
import { backupSize } from './store/backup'
import { applyTheme } from './theme'
import { startsProgram } from './store/explorer'
import { exists, realPath } from './store/fsutil'
import { Store } from './store/store'
import { FolderWatcher } from './watcher'

export interface AppContext {
  store: Store
  engine: AgentEngine
  /** Keeps the memories at their fixed size and gives the posts keywords. */
  archivist: Archivist
  /** Your chat with the archivist. */
  archivistChat: ArchivistChat
  /** Decides on the cards of the personas with “Supervisor approves” in place of you. */
  supervisor: Supervisor
  /** The Claude sign-in of Claude Code. */
  claude: ClaudeAccount
  /** The Claude sandbox on this computer, in WSL2, with its own sign-in. */
  claudeSandbox: ClaudeSandbox
  /** The ChatGPT sign-in of Codex and its Windows sandbox. */
  codex: CodexAccount
  /** Your API keys, in the Windows Credential Manager. */
  keys: ApiKeys
  /** The Anthropic models your API key reaches. */
  anthropicModels: LiveAnthropicModels
  /** The check for new models under Settings → Models, and its last result. */
  models: { check(): Promise<ModelCheck>; last(): Promise<ModelCheck | null> }
  /** Voice input: the speech models and the text of a recording. */
  voice: Voice
  window: BrowserWindow | null
  watcher: FolderWatcher
  backupNow(): Promise<void>
  replaceStore(store: Store): void
}

/** A request for a preview from the window, checked. */
function previewRequest(raw: unknown): TextPreviewRequest {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const kind = TURN_KINDS.find((k) => k.id === r.kind)?.id
  if (!kind) throw new Error('Invalid kind of turn.')
  const drafts: Partial<Record<TextKey, string>> = {}
  if (r.drafts && typeof r.drafts === 'object') {
    for (const [key, text] of Object.entries(r.drafts as Record<string, unknown>)) if (isTextKey(key) && typeof text === 'string') drafts[key] = text
  }
  return {
    personaId: str(r.personaId, 'persona'),
    topicId: str(r.topicId, 'topic'),
    roomId: str(r.roomId, 'room'),
    kind,
    drafts,
    passWord: typeof r.passWord === 'string' ? r.passWord : undefined
  }
}

/** What the archivist reads for the icon of a topic, from the window, checked. */
function iconSubject(raw: unknown): IconSubject {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const title = str(r.title, 'title').trim()
  if (!title) throw new Error('Give the topic a title first.')
  return { title, description: typeof r.description === 'string' ? r.description : '', blackBox: r.blackBox === true }
}

function str(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new Error(`Invalid value: ${what}`)
  return value
}

export async function appInfo(ctx: AppContext): Promise<AppInfo> {
  const config = await readConfig()
  const { layout } = ctx.store
  return {
    version: app.getVersion(),
    baseFolder: layout.base,
    dataFolder: layout.data,
    privateFolder: layout.privateDir,
    backupFolder: layout.backup,
    lastBackup: config.lastBackup ?? null,
    platform: process.platform
  }
}

async function openPath(target: string): Promise<void> {
  const error = await shell.openPath(target)
  if (error) throw new Error(`Could not open: ${error}`)
}

function send(ctx: AppContext, channel: string, payload: unknown): void {
  if (ctx.window && !ctx.window.isDestroyed()) ctx.window.webContents.send(channel, payload)
}

/**
 * The archivist gives a new topic an icon, in the background: unless the
 * topic has one by then, such as one you chose meanwhile.
 */
async function suggestTopicIcon(ctx: AppContext, topic: Topic): Promise<void> {
  const { store } = ctx
  try {
    const suggestion = await ctx.archivist.suggestIcon({ title: topic.title, description: topic.description, blackBox: topic.blackBox })
    if (store !== ctx.store) return
    const saved = await store.setTopicIcon(topic.id, { ...suggestion, by: 'archivist' }, true)
    if (saved) send(ctx, CHANNELS.topicsChanged, saved)
  } catch (err) {
    console.warn('The archivist gave the topic no icon:', err)
  }
}

/** A topic is archived or deleted only while no AI works in it. */
function checkQuiet(ctx: AppContext, topicId: string): void {
  if (ctx.engine.isBusy(topicId)) throw new Error('AIs are still working in this topic. Wait until they are done, or stop them first.')
}

function provider(value: unknown): Provider {
  if (value !== 'anthropic' && value !== 'openai') throw new Error('Invalid value: provider')
  return value
}

function clearOptions(raw: unknown): ClearMemoryOptions {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const options: ClearMemoryOptions = { own: r.own === true }
  if (r.topicId !== undefined) options.topicId = str(r.topicId, 'topic')
  return options
}

export function registerIpc(ctx: AppContext): void {
  const decisionsChanged = (topicId: string) => send(ctx, CHANNELS.decisionsChanged, topicId)
  const handle = (channel: string, fn: (...args: unknown[]) => unknown) => {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (!ctx.window || event.sender !== ctx.window.webContents) throw new Error('Unknown sender.')
      return fn(...args)
    })
  }

  handle(CHANNELS.appInfo, () => appInfo(ctx))
  handle(CHANNELS.appOpenFolder, async (target) => {
    const { layout } = ctx.store
    const folders: Record<FolderTarget, string> = {
      base: layout.base,
      data: layout.data,
      private: layout.privateDir,
      backup: layout.backup
    }
    const name = str(target, 'folder')
    const folder = Object.hasOwn(folders, name) ? folders[name as FolderTarget] : undefined
    if (!folder) throw new Error('Unknown folder.')
    if (!(await exists(folder))) throw new Error('This folder does not exist yet.')
    await openPath(folder)
  })
  handle(CHANNELS.appChooseFolder, async (title, defaultPath) => {
    const options = {
      title: typeof title === 'string' ? title : 'Choose folder',
      defaultPath: typeof defaultPath === 'string' && defaultPath ? defaultPath : undefined,
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>
    }
    const result = ctx.window ? await dialog.showOpenDialog(ctx.window, options) : await dialog.showOpenDialog(options)
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
  })
  handle(CHANNELS.appSetBaseFolder, async (folder) => {
    const target = str(folder, 'folder')
    if (!path.isAbsolute(target)) throw new Error('Please choose a full path.')
    const store = ctx.store.withBase(target)
    await store.init()
    const config = await readConfig()
    await writeConfig({ ...config, baseFolder: store.layout.base })
    ctx.replaceStore(store)
    return appInfo(ctx)
  })
  handle(CHANNELS.appBackupNow, async () => {
    await ctx.backupNow()
    return appInfo(ctx)
  })
  handle(CHANNELS.appBackupSize, () => backupSize(ctx.store.layout))

  handle(CHANNELS.settingsGet, () => ctx.store.getSettings())
  handle(CHANNELS.settingsSave, async (settings) => {
    const saved = await ctx.store.saveSettings(settings)
    ctx.voice.setChoice(saved.voice)
    applyTheme(saved.theme, ctx.window)
    return saved
  })
  handle(CHANNELS.rulesGet, () => ctx.store.getRules())
  handle(CHANNELS.rulesSave, (text) => ctx.store.saveRules(text))
  handle(CHANNELS.textsSaved, () => ctx.store.getSavedTexts())
  handle(CHANNELS.textsSave, (key, text) => ctx.store.saveAppText(key, text))
  handle(CHANNELS.textsSavePassWord, (word) => ctx.store.savePassWord(word))
  handle(CHANNELS.textsPreview, (request) => previewTexts(ctx.store, previewRequest(request)))

  handle(CHANNELS.personasList, () => ctx.store.listPersonas())
  handle(CHANNELS.personasCreate, (input) => ctx.store.createPersona(input))
  handle(CHANNELS.personasUpdate, (id, input) => ctx.store.updatePersona(str(id, 'ID'), input))
  handle(CHANNELS.personasArchive, (id) => ctx.store.archivePersona(str(id, 'ID')))
  handle(CHANNELS.personasDelete, (id) => ctx.store.deletePersona(str(id, 'ID')))
  handle(CHANNELS.personasMemoryFolders, (id) => ctx.store.memoryFolders(str(id, 'ID')))
  handle(CHANNELS.personasOpenMemoryFolder, async (id, key) => {
    await openPath(await ctx.store.memoryFolderPath(str(id, 'ID'), str(key, 'folder')))
  })

  handle(CHANNELS.topicsList, () => ctx.store.listTopics())
  handle(CHANNELS.topicsCreate, async (input) => {
    const topic = await ctx.store.createTopic(input)
    if (!topic.icon) void suggestTopicIcon(ctx, topic)
    return topic
  })
  handle(CHANNELS.topicsUpdate, async (id, input) => {
    const topicId = str(id, 'ID')
    const rooms = await ctx.store.listRooms(topicId)
    const topic = await ctx.store.updateTopic(topicId, input)
    // Personas that left the topic stop at once, then keep notes in each room they were in.
    ctx.engine.stopOutside(topic.id, topic.participants)
    const left = rooms.flatMap((room) =>
      room.participants.filter((p) => !topic.participants.includes(p)).map((personaId) => ({ roomId: room.id, personaId, what: 'topic' as const }))
    )
    void ctx.engine.leave(topic.id, left)
    return topic
  })
  handle(CHANNELS.topicsOpen, (id) => ctx.store.openTopic(str(id, 'ID')))
  handle(CHANNELS.topicsArchive, async (id) => {
    const topicId = str(id, 'ID')
    checkQuiet(ctx, topicId)
    await ctx.store.archiveTopic(topicId)
    ctx.engine.forgetTopic(topicId)
  })
  handle(CHANNELS.topicsDelete, async (id) => {
    const topicId = str(id, 'ID')
    checkQuiet(ctx, topicId)
    await ctx.store.deleteTopic(topicId)
    ctx.engine.forgetTopic(topicId)
  })
  handle(CHANNELS.topicsParticipantData, (id) => ctx.store.participantData(str(id, 'ID')))
  handle(CHANNELS.topicsFolders, (id) => ctx.store.topicFolders(str(id, 'ID')))
  handle(CHANNELS.topicsOpenFolder, async (id, key) => {
    await openPath(await ctx.store.topicFolderPath(str(id, 'ID'), str(key, 'folder')))
  })
  handle(CHANNELS.topicsSuggestIcon, (subject) => ctx.archivist.suggestIcon(iconSubject(subject)))

  handle(CHANNELS.roomsList, (topicId) => ctx.store.listRooms(str(topicId, 'topic')))
  handle(CHANNELS.roomsCreate, (topicId, input) => ctx.store.createRoom(str(topicId, 'topic'), input))
  handle(CHANNELS.roomsUpdate, async (topicId, roomId, input) => {
    const topic = str(topicId, 'topic')
    const before = (await ctx.store.listRooms(topic)).find((r) => r.id === roomId)
    const room = await ctx.store.updateRoom(topic, str(roomId, 'room'), input)
    // Personas that left the room stop at once, then keep notes.
    ctx.engine.stopOutside(topic, room.participants, room.id)
    const left = (before?.participants ?? []).filter((p) => !room.participants.includes(p)).map((personaId) => ({ roomId: room.id, personaId, what: 'room' as const }))
    void ctx.engine.leave(topic, left)
    return room
  })
  handle(CHANNELS.roomsReactions, async (topicId, roomId, input) => {
    const topic = str(topicId, 'topic')
    const room = await ctx.store.setRoomReactions(topic, str(roomId, 'room'), input)
    // Counts from the next reaction round on, also in a round under way.
    ctx.engine.setReactions(topic, room)
    return room
  })
  // The circle counts from your next post on.
  handle(CHANNELS.roomsCourse, (topicId, roomId, input) => ctx.store.setRoomCourse(str(topicId, 'topic'), str(roomId, 'room'), input))
  handle(CHANNELS.roomsRules, (topicId, roomId) => ctx.store.getRoomRules(str(topicId, 'topic'), str(roomId, 'room')))
  handle(CHANNELS.roomsSaveRules, (topicId, roomId, text) =>
    ctx.store.saveRoomRules(str(topicId, 'topic'), str(roomId, 'room'), text)
  )

  handle(CHANNELS.memoryList, (topicId) => ctx.store.listMemory(str(topicId, 'topic')))
  handle(CHANNELS.memoryRead, (topicId, key) => ctx.store.readMemory(str(topicId, 'topic'), str(key, 'memory')))
  handle(CHANNELS.memoryWrite, async (topicId, key, text) => {
    const saved = await ctx.store.writeMemory(str(topicId, 'topic'), str(key, 'memory'), text)
    if (key === 'decisions') decisionsChanged(str(topicId, 'topic'))
    return saved
  })
  handle(CHANNELS.memoryClear, async (personaId, raw) => {
    const id = str(personaId, 'persona')
    const options = clearOptions(raw)
    if (ctx.engine.isWorking(id, options.topicId)) {
      const persona = (await ctx.store.listPersonas()).find((p) => p.id === id)
      throw new Error(`${persona?.name ?? 'The persona'} is working right now. Wait until it is done, or stop it first.`)
    }
    await ctx.store.clearMemory(id, options)
    send(ctx, CHANNELS.memoryCleared, null)
  })
  handle(CHANNELS.archivistGet, async () => ({ settings: await ctx.store.archivistSettings(), status: await ctx.archivist.status() }))
  handle(CHANNELS.archivistSave, async (settings) => {
    const saved = await ctx.store.saveArchivistSettings(settings)
    ctx.archivist.settingsChanged()
    return saved
  })
  handle(CHANNELS.archivistRun, () => ctx.archivist.runNow())
  handle(CHANNELS.archivistRuns, (limit) => {
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 5000) throw new Error('Invalid value: limit')
    return ctx.store.archivistRuns(limit)
  })
  handle(CHANNELS.supervisorGet, async () => ({
    settings: await ctx.store.supervisorSettings(),
    decisions: await ctx.store.supervisorDecisions(SUPERVISOR_DECISIONS_SHOWN)
  }))
  handle(CHANNELS.supervisorSave, (settings) => ctx.store.saveSupervisorSettings(settings))
  handle(CHANNELS.supervisorDecisions, (limit) => {
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 5000) throw new Error('Invalid value: limit')
    return ctx.store.supervisorDecisions(limit)
  })
  handle(CHANNELS.archivistChat, () => ctx.archivistChat.state())
  handle(CHANNELS.archivistChatSend, (text) => ctx.archivistChat.send(str(text, 'message')))
  handle(CHANNELS.archivistChatStop, () => ctx.archivistChat.stop())
  handle(CHANNELS.archivistChatNew, () => ctx.archivistChat.newChat())
  handle(CHANNELS.archivistChatDecide, (proposal, apply) => {
    if (typeof proposal !== 'number' || !Number.isInteger(proposal) || proposal < 1) throw new Error('Invalid value: proposal')
    if (typeof apply !== 'boolean') throw new Error('Invalid value: apply')
    return ctx.archivistChat.decide(proposal, apply)
  })
  handle(CHANNELS.decisionsPinned, (topicId) => ctx.store.pinnedDecisions(str(topicId, 'topic')))
  handle(CHANNELS.decisionsPin, async (topicId, roomId, entryId) => {
    const pinned = await ctx.store.pinDecision(str(topicId, 'topic'), str(roomId, 'room'), entryId)
    decisionsChanged(str(topicId, 'topic'))
    return pinned
  })
  handle(CHANNELS.decisionsUnpin, async (topicId, entryId) => {
    const pinned = await ctx.store.unpinDecision(str(topicId, 'topic'), entryId)
    decisionsChanged(str(topicId, 'topic'))
    return pinned
  })
  handle(CHANNELS.overviewGet, () => ctx.store.overview())

  handle(CHANNELS.logRead, (topicId, roomId, limit) =>
    ctx.store.readLog(str(topicId, 'topic'), str(roomId, 'room'), typeof limit === 'number' ? limit : undefined)
  )
  handle(CHANNELS.logTail, (topicId, roomId) => ctx.store.logTail(str(topicId, 'topic'), str(roomId, 'room')))
  handle(CHANNELS.logCopies, () => ctx.store.logCopies())
  handle(CHANNELS.logRemoveCopy, (key) => ctx.store.removeLogCopy(str(key, 'copy')))
  handle(CHANNELS.logPost, async (topicId, roomId, text) => {
    const topic = str(topicId, 'topic')
    const room = str(roomId, 'room')
    const entry = await ctx.store.postUserMessage(topic, room, text)
    // The AIs of the room answer in the background; the post is saved already.
    ctx.engine.onUserPost(topic, room, entry.text).catch((err) => console.warn('The AIs could not start:', err))
    return entry
  })

  handle(CHANNELS.agentsState, () => ctx.engine.liveTurns())
  handle(CHANNELS.agentsStatus, () => ctx.engine.status())
  handle(CHANNELS.agentsDecide, (turnId, approvalId, choice) => {
    const value = str(choice, 'choice')
    if (value !== 'allow' && value !== 'deny' && value !== 'always') throw new Error('Invalid choice.')
    return ctx.engine.decide(str(turnId, 'turn'), str(approvalId, 'approval'), value as ApprovalChoice)
  })
  handle(CHANNELS.agentsStopAll, () => ctx.engine.stopAll())
  handle(CHANNELS.voiceStatus, () => ctx.voice.status())
  handle(CHANNELS.voiceDownload, (model) => ctx.voice.startDownload(model))
  handle(CHANNELS.voiceCancelDownload, () => ctx.voice.cancelDownload())
  handle(CHANNELS.voiceRemove, (model) => ctx.voice.remove(model))
  handle(CHANNELS.voiceTranscribe, (samples) => ctx.voice.transcribe(samples))
  handle(CHANNELS.claudeStatus, () => ctx.claude.status())
  handle(CHANNELS.claudeSignIn, () => ctx.claude.startSignIn())
  handle(CHANNELS.claudeOpenSignInPage, () => ctx.claude.openSignInPage())
  handle(CHANNELS.claudeCancelSignIn, () => ctx.claude.cancelSignIn())
  handle(CHANNELS.claudeSignOut, () => ctx.claude.signOut())
  handle(CHANNELS.claudeSandboxStatus, () => ctx.claudeSandbox.status())
  handle(CHANNELS.claudeSandboxKnown, () => ctx.claudeSandbox.known())
  handle(CHANNELS.claudeSandboxSetUp, () => ctx.claudeSandbox.setUp())
  handle(CHANNELS.claudeSandboxSignIn, () => ctx.claudeSandbox.signIn())
  handle(CHANNELS.claudeSandboxOpenSignInPage, () => ctx.claudeSandbox.openSignInPage())
  handle(CHANNELS.claudeSandboxSendCode, (code) => ctx.claudeSandbox.sendCode(typeof code === 'string' ? code : ''))
  handle(CHANNELS.claudeSandboxCancelSignIn, () => ctx.claudeSandbox.cancelSignIn())
  handle(CHANNELS.claudeSandboxSignOut, () => ctx.claudeSandbox.signOut())
  handle(CHANNELS.keysStatus, () => ctx.keys.status())
  handle(CHANNELS.keysSave, async (p, key) => {
    const which = provider(p)
    const check = await ctx.keys.save(which, str(key, 'key'))
    // Another key may reach other models.
    if (check.ok && which === 'anthropic') {
      ctx.anthropicModels.reset()
      void ctx.anthropicModels.models()
    }
    return check
  })
  handle(CHANNELS.keysCheck, (p) => ctx.keys.check(provider(p)))
  handle(CHANNELS.keysRemove, async (p) => {
    const which = provider(p)
    await ctx.keys.remove(which)
    if (which === 'anthropic') ctx.anthropicModels.reset()
  })
  handle(CHANNELS.modelsAnthropic, () => ctx.anthropicModels.models())
  handle(CHANNELS.modelsCheck, () => ctx.models.check())
  handle(CHANNELS.modelsLastCheck, () => ctx.models.last())
  handle(CHANNELS.codexStatus, () => ctx.codex.status())
  handle(CHANNELS.codexSignIn, () => ctx.codex.startSignIn())
  handle(CHANNELS.codexCancelSignIn, () => ctx.codex.cancelSignIn())
  handle(CHANNELS.codexSignOut, () => ctx.codex.signOut())
  handle(CHANNELS.codexModels, () => ctx.codex.models())
  handle(CHANNELS.codexSetUpSandbox, (mode) => {
    if (mode !== 'elevated' && mode !== 'unelevated') throw new Error('Invalid value: mode')
    return ctx.codex.setUpSandbox(mode)
  })
  handle(CHANNELS.agentsFlows, () => ctx.engine.flowStates())
  handle(CHANNELS.agentsLimits, () => ctx.engine.limits())
  handle(CHANNELS.agentsContext, (topicId, roomId, turnId) => ctx.store.turnContext(str(topicId, 'topic'), str(roomId, 'room'), turnId))
  handle(CHANNELS.agentsContinueWithout, (topicId, roomId, personaId) =>
    ctx.engine.continueWithout(str(topicId, 'topic'), str(roomId, 'room'), str(personaId, 'persona'))
  )
  handle(CHANNELS.agentsContinueHandovers, (topicId, roomId, go) =>
    ctx.engine.continueHandovers(str(topicId, 'topic'), str(roomId, 'room'), go === true)
  )

  handle(CHANNELS.explorerList, (topicId, relPath) =>
    ctx.store.listWorkFolder(str(topicId, 'topic'), typeof relPath === 'string' ? relPath : '')
  )
  handle(CHANNELS.explorerOpen, async (topicId, relPath) => {
    const target = await ctx.store.resolveWorkPath(str(topicId, 'topic'), str(relPath, 'path'))
    // Programs and scripts do not start from the app: the file manager shows them instead.
    // A link counts by where it leads.
    if (startsProgram(target) || startsProgram(await realPath(target))) {
      shell.showItemInFolder(target)
      return 'shown'
    }
    await openPath(target)
    return 'opened'
  })
  handle(CHANNELS.explorerReveal, async (topicId, relPath) => {
    shell.showItemInFolder(await ctx.store.resolveWorkPath(str(topicId, 'topic'), str(relPath, 'path')))
  })
  handle(CHANNELS.explorerReadText, (topicId, relPath) => ctx.store.readWorkText(str(topicId, 'topic'), str(relPath, 'path')))
  handle(CHANNELS.explorerWriteText, (topicId, relPath, text) =>
    ctx.store.writeWorkText(str(topicId, 'topic'), str(relPath, 'path'), text)
  )
  let watchRequest = 0
  handle(CHANNELS.explorerWatch, async (topicId) => {
    const request = ++watchRequest
    if (topicId === null) {
      ctx.watcher.stop()
      return
    }
    const id = str(topicId, 'topic')
    const folder = await ctx.store.workFolder(id)
    // A newer request (another topic, or closing this one) wins.
    if (request === watchRequest) ctx.watcher.start(id, folder)
  })
}
