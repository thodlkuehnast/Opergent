import { app, BrowserWindow, dialog, Menu, net, Notification, powerMonitor, session, shell, type NotificationAction, type WebContents } from 'electron'
import { mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import iconIco from '../../resources/icon.ico?asset'
import iconPng from '../../resources/icon.png?asset'
import { CHANNELS } from '../shared/api'
import { setLiveModels } from '../shared/models'
import type { NavigateEvent } from '../shared/types'
import { claudeEnv, loadSdkQuery } from './agents/claude'
import { bundledClaudeVersion, ClaudeAccount, claudeRunner, findClaude, type RunClaude } from './agents/claudeAccount'
import { CodexAccount } from './agents/codex/account'
import { codexFolder, findCodex } from './agents/codex/binary'
import { codexEnv } from './agents/codex/config'
import { contextMenuItems } from './contextMenu'
import { withoutSecrets } from './agents/env'
import { createFakeCodex, fakeCodexState } from './agents/codex/fake'
import { spawnCodexProcess, type SpawnCodex } from './agents/codex/rpc'
import { anthropicChat, listAnthropicModels } from './agents/apichat/anthropic'
import { createFakeChat, fakeAnthropicModelList } from './agents/apichat/fake'
import { LiveAnthropicModels } from './agents/apichat/models'
import { bundledCodexVersion, checkModels, CODEX_PACKAGE, lastModelCheck, npmLatest } from './agents/modelCheck'
import { openaiChat } from './agents/apichat/openai'
import type { ChatProviderFactory } from './agents/apichat/turn'
import { Archivist, editorChange } from './agents/archivist'
import { ArchivistChat } from './agents/archivistChat'
import { AgentEngine, clip, type ApprovalWaiting, type TurnFinished } from './agents/engine'
import { Supervisor } from './agents/supervisor'
import { createFakeClaudeRunner, createFakeQuery } from './agents/fake'
import { createFakeWsl, fakeWslState } from './agents/wsl/fake'
import { SANDBOX_DISTRO, wslExe, wslSpawner } from './agents/wsl/launch'
import { mountedPathMap, windowsPathMap } from './agents/wsl/paths'
import { ClaudeSandbox, wslRunner } from './agents/wsl/setup'
import { readConfig, resolveBaseFolder, writeConfig } from './config'
import { approvalButtons, noticeAction } from './approvalNotice'
import { registerIpc, type AppContext } from './ipc'
import { ApiKeys, fakeKeyChecker, httpKeyChecker, memoryVault, systemVault } from './keys'
import { isBackupDue, runBackup } from './store/backup'
import type { ProtectedFolder } from './store/protect'
import { Store } from './store/store'
import { applyTheme, windowBackground } from './theme'
import { FolderWatcher } from './watcher'
import { FAKE_VOICE_MODELS, FakeTranscriber, fakeVoiceFetch } from './voice/fake'
import { VOICE_MODELS } from './voice/models'
import { Voice } from './voice/service'
import { WorkerTranscriber } from './voice/transcriber'

if (process.env.OPERGENT_USER_DATA) app.setPath('userData', path.resolve(process.env.OPERGENT_USER_DATA))

const BACKUP_CHECK_MS = 60 * 60 * 1000
const WINDOW_ICON = process.platform === 'win32' ? iconIco : iconPng

let ctx: AppContext | null = null
let unsubscribeLog: (() => void) | null = null
let unsubscribeMemory: (() => void) | null = null
let backupRunning = false
/** Shown notifications; kept so that a click still reaches them. */
const notifications = new Set<Notification>()
/** The notifications of approval cards that wait, by card; they go when the card is answered or withdrawn. */
const approvalNotices = new Map<string, Notification>()
/** Windows is locked; kept from the events of powerMonitor. */
let screenLocked = false

function send(channel: string, payload: unknown): void {
  const win = ctx?.window
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

function windowInFront(): boolean {
  const win = ctx?.window
  return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()
}

/** Brings the window to the front and opens the room. */
function openRoom(target: NavigateEvent): void {
  const win = ctx?.window
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  send(CHANNELS.appNavigate, target)
}

/** A Windows notification, only while you are not looking at the app. A click opens the room. */
function notify(title: string, body: string, target: NavigateEvent, actions: NotificationAction[] = []): Notification | null {
  if (windowInFront() || !Notification.isSupported()) return null
  const notification = new Notification({ title, body: clip(body.replace(/\s+/g, ' ').trim(), 180), icon: iconPng, actions })
  notification.on('click', () => openRoom(target))
  notification.on('close', () => notifications.delete(notification))
  notifications.add(notification)
  notification.show()
  return notification
}

function isLocked(): boolean {
  if (screenLocked) return true
  try {
    return powerMonitor.getSystemIdleState(0) === 'locked'
  } catch {
    return false
  }
}

function onTurnFinished(info: TurnFinished): void {
  if (info.outcome === 'stopped') return
  notify(`${info.personaName} · ${info.roomName}`, info.text, { topicId: info.topicId, roomId: info.roomId })
}

async function onApprovalWaiting(info: ApprovalWaiting): Promise<void> {
  const what = info.detail ? `${info.action}: ${info.detail}` : info.action
  const target = { topicId: info.topicId, roomId: info.roomId }
  // Buttons only on Windows and only with the setting on; otherwise a click opens the room, as before.
  const settings = process.platform === 'win32' ? await ctx?.store.getSettings().catch(() => null) : null
  const buttons = settings?.notificationButtons ? approvalButtons(info.allowFromNotification) : []
  // Answered in the app while the settings were read: no notification any more.
  const open = ctx?.engine.liveTurns().some((turn) => turn.approvals.some((request) => request.id === info.approvalId))
  if (!open) return
  const notification = notify(
    `${info.personaName} is waiting for your approval · ${info.roomName}`,
    // The supervisor's sentence says it in plain words.
    info.supervisor?.sentence || `Wants to ${what}`,
    target,
    buttons.map((button) => ({ type: 'button', text: button.text }))
  )
  if (!notification) return
  approvalNotices.set(info.approvalId, notification)
  // Kept until the card is answered, so that a press in the notification center still reaches it.
  notification.removeAllListeners('close')
  if (!buttons.length) return
  notification.on('action', (event) => {
    const choice = noticeAction(buttons, event.actionIndex, isLocked())
    if (choice === 'open') return openRoom(target)
    const engine = ctx?.engine
    if (!engine) return
    engine.decide(info.turnId, info.approvalId, choice, 'notification').catch((err: unknown) => {
      // Answered in the app in the meantime, or the turn ended.
      const message = err instanceof Error ? err.message : String(err)
      notify(`${info.personaName} · ${info.roomName}`, message, target)
    })
  })
}

/** The card was answered or withdrawn: its notification goes, also from the notification center. */
function onApprovalClosed(approvalId: string): void {
  const notification = approvalNotices.get(approvalId)
  if (!notification) return
  approvalNotices.delete(approvalId)
  notifications.delete(notification)
  notification.close()
}

// The tests use stand-ins for Claude Code and Codex; OPERGENT_FAKE_WINDOWS lets them pretend to run on Windows.
const fake = process.env.OPERGENT_FAKE_CLAUDE === '1'
const fakeQuery = fake ? createFakeQuery() : null
const fakeCodex = fake
  ? createFakeCodex(
      fakeCodexState({
        signedIn: process.env.OPERGENT_FAKE_CODEX_SIGNED_IN !== '0',
        sandboxReady: process.env.OPERGENT_FAKE_CODEX_SANDBOX !== '0',
        mxc: process.env.OPERGENT_FAKE_CODEX_MXC === '1'
      })
    )
  : null
const codexPlatform: NodeJS.Platform = fake && process.env.OPERGENT_FAKE_WINDOWS === '1' ? 'win32' : process.platform

// Your API keys: in the Windows Credential Manager, checked with the provider. The tests keep them in memory.
const apiKeys = fake ? new ApiKeys(memoryVault(), fakeKeyChecker) : new ApiKeys(systemVault(), httpKeyChecker((url, init) => net.fetch(String(url), init)))

/** The stand-in of npm in the tests: a newer Codex than the one of the app, and the same Claude Code. */
async function fakeNpmLatest(name: string): Promise<Record<string, unknown>> {
  return name === CODEX_PACKAGE ? { version: '0.999.0' } : { claudeCodeVersion: bundledClaudeVersion() }
}

// The Anthropic models your key reaches; names in the chat and the log follow this list too.
const anthropicModels = new LiveAnthropicModels({
  key: () => apiKeys.get('anthropic'),
  load: (key) => (fake ? fakeAnthropicModelList() : listAnthropicModels(key)),
  onModels: (models) => setLiveModels('anthropic', models)
})

/** Claude Code's commands for the sign-in; null when the program is missing. */
function claudeCommands(): RunClaude | null {
  if (fake) return createFakeClaudeRunner({ signedIn: process.env.OPERGENT_FAKE_CLAUDE_SIGNED_IN !== '0' })
  const binary = findClaude()
  if (!binary) {
    console.warn('Claude Code is missing; Claude personas cannot answer. Run the installer again (from source: “npm install”).')
    return null
  }
  return claudeRunner(binary, () => claudeEnv(process.env), app.getPath('userData'))
}

/**
 * The Claude sandbox on this computer: Claude Code in the Linux “Opergent” of
 * WSL2, only on Windows. The tests use a stand-in for WSL with
 * OPERGENT_FAKE_CLAUDE_SANDBOX (missing-wsl, missing, not-set-up, outdated or
 * ready), where the files of the app appear in “Linux” under /mnt/host.
 */
function createClaudeSandbox(): ClaudeSandbox {
  const version = bundledClaudeVersion()
  const fakeStart = fake ? process.env.OPERGENT_FAKE_CLAUDE_SANDBOX : undefined
  const wsl = fakeStart !== undefined ? createFakeWsl(fakeWslState(fakeStart, version)) : wslRunner(wslExe(), () => claudeEnv(process.env))
  const map = fake ? mountedPathMap('/mnt/host') : windowsPathMap(SANDBOX_DISTRO)
  return new ClaudeSandbox({
    supported: fake ? fakeStart !== undefined : process.platform === 'win32',
    distro: SANDBOX_DISTRO,
    run: wsl.run,
    start: wsl.start,
    spawnTurn: wslSpawner({ exe: wslExe(), distro: SANDBOX_DISTRO, map }),
    map,
    version,
    // Only the address Claude Code gave; the stand-in has no real sign-in page.
    openUrl: (url) => (fake ? Promise.resolve() : shell.openExternal(url)),
    onChange: (status) => send(CHANNELS.claudeSandboxChanged, status)
  })
}

const claudeSandbox = createClaudeSandbox()

/** Codex's own folder: the sign-in, its sessions and the Windows sandbox, in the app's data. */
function codexHome(): string {
  return path.join(app.getPath('userData'), 'codex')
}

let codexProgram: SpawnCodex | null | undefined

/** Starts Codex as it came with the app; null when it is missing. */
function codexSpawn(): SpawnCodex | null {
  if (fakeCodex) return fakeCodex
  if (codexProgram === undefined) {
    const binary = findCodex()
    codexProgram = binary ? spawnCodexProcess(binary) : null
    if (!binary) console.warn('Codex is missing; OpenAI personas cannot answer. Run the installer again (from source: “npm install”).')
  }
  return codexProgram
}

function codexDeps() {
  return {
    spawn: codexSpawn(),
    env: () => codexEnv(process.env, codexHome()),
    version: app.getVersion(),
    platform: codexPlatform,
    home: codexHome(),
    program: codexFolders(),
    inUse: appLocks(),
    mxc: () => ctx?.codex.mxc() ?? Promise.resolve(false)
  }
}

/** The way to the APIs of Anthropic and OpenAI for the work mode API chat; a stand-in in the tests. */
const chat: ChatProviderFactory = fake ? createFakeChat() : (provider, key) => (provider === 'anthropic' ? anthropicChat(key) : openaiChat(key))

function createEngine(store: Store): AgentEngine {
  return new AgentEngine({
    store,
    loadQuery: fakeQuery ? async () => fakeQuery : loadSdkQuery,
    env: () => claudeEnv(process.env),
    codex: codexDeps(),
    apiKey: (provider) => apiKeys.get(provider),
    chat,
    // Where the app offers no Claude sandbox, Claude personas run in Windows without a note.
    claudeSandbox: claudeSandbox.supported ? claudeSandbox : undefined,
    onEvent: (event) => send(CHANNELS.agentsEvent, event),
    onStatus: (status) => send(CHANNELS.agentsStatusChanged, status),
    onFinished: onTurnFinished,
    onApproval: (info) => void onApprovalWaiting(info),
    onApprovalClosed,
    // The archivist and the supervisor that belong to the same data folder.
    recap: (topicId, roomId, before) => (ctx ? ctx.archivist.recap(topicId, roomId, before) : Promise.resolve(null)),
    supervise: (check, signal) =>
      ctx ? ctx.supervisor.check(check, signal) : Promise.resolve({ allow: false, sentence: '', why: '', problem: 'The app is starting.' })
  })
}

/** The supervisor of the same data folder; it runs its decisions the way the archivist runs its tasks. */
function createSupervisor(store: Store, archivist: Archivist): Supervisor {
  return new Supervisor({
    store,
    ask: (settings, system, prompt, tools, live, who) => archivist.ask(settings, system, prompt, tools, live, who),
    onDecision: (entry) => send(CHANNELS.supervisorDecision, entry)
  })
}

function createArchivist(store: Store): Archivist {
  const archivist = new Archivist({
    store,
    loadQuery: fakeQuery ? async () => fakeQuery : loadSdkQuery,
    env: () => claudeEnv(process.env),
    codex: codexDeps(),
    apiKey: (provider) => apiKeys.get(provider),
    chat,
    onStatus: (status) => send(CHANNELS.archivistStatus, status),
    // The tests do not wait half a minute for a memory that is full.
    fullDelayMs: fake ? 500 : undefined
  })
  archivist.start()
  return archivist
}

/** Your chat with the archivist of the same data folder. */
function createArchivistChat(store: Store, archivist: Archivist): ArchivistChat {
  return new ArchivistChat({
    store,
    ask: (settings, system, prompt, tools, live) => archivist.ask(settings, system, prompt, tools, live),
    onChange: (state) => send(CHANNELS.archivistChatChanged, state),
    onLive: (live) => send(CHANNELS.archivistChatLive, live),
    // A change on your request is in the logbook now.
    onLogbook: () => archivist.settingsChanged()
  })
}

function attachStore(store: Store): void {
  unsubscribeLog?.()
  unsubscribeMemory?.()
  unsubscribeLog = store.onLogEntry((event) => {
    send(CHANNELS.logEntry, event)
    // A decision an AI records changes DECISIONS.md, like a pin.
    if (event.entry.kind === 'memory' && event.entry.memory?.action === 'decision') send(CHANNELS.decisionsChanged, event.topicId)
  })
  unsubscribeMemory = store.onMemoryChange((key, by) => {
    void ctx?.archivist.memoryChanged(key, by)
    if (by !== 'archivist') return
    // What the archivist changed, an open editor loads again.
    const change = editorChange(key)
    if (change) send(CHANNELS.memoryChanged, change)
    if (change?.key === 'decisions' && change.topicId) send(CHANNELS.decisionsChanged, change.topicId)
  })
}

async function backup(force: boolean): Promise<void> {
  if (!ctx || backupRunning) return
  const config = await readConfig()
  if (!force && !isBackupDue(config.lastBackup ?? null)) return
  backupRunning = true
  try {
    await runBackup(ctx.store.layout)
    await writeConfig({ ...(await readConfig()), lastBackup: new Date().toISOString() })
  } finally {
    backupRunning = false
  }
}

/**
 * The page of the app gets no rights of a browser: no camera, location,
 * notifications or devices. Text an AI wrote could otherwise ask for them. The
 * microphone only for voice input while it is on, and only for the window of the app.
 */
function guardPermissions(): void {
  const microphone = (contents: WebContents | null, permission: string, audioOnly: boolean) =>
    permission === 'media' && audioOnly && contents !== null && contents === ctx?.window?.webContents && ctx.voice.microphone
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const types = 'mediaTypes' in details ? (details.mediaTypes ?? []) : []
    callback(microphone(contents, permission, types.length > 0 && types.every((type) => type === 'audio')))
  })
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    microphone(contents, permission, details.mediaType === 'audio')
  )
}

/**
 * Folders outside the base folder that no AI may reach: the program of the
 * app, its folder in AppData (with Codex's sign-in and sessions and the speech
 * models) and Claude Code's folder and settings in your user profile.
 */
function appProtected(): ProtectedFolder[] {
  const home = os.homedir()
  const claudeFolder = process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : path.join(home, '.claude')
  return [
    ...programFolders().map((folder) => ({ folder, name: 'the program folder of the app' })),
    { folder: app.getPath('userData'), name: 'the folder of the app in your user profile' },
    { folder: claudeFolder, name: 'the folder of Claude Code with its sign-in and sessions' },
    { folder: path.join(home, '.claude.json'), name: 'the settings of Claude Code' }
  ]
}

/**
 * The folder of Codex's own program, in the program folder of the app: Codex's
 * sandbox runs Codex from there, so it stays readable. The rest of the program
 * folder is locked for the commands like the other folders no AI may reach.
 */
function codexFolders(): string[] {
  const binary = findCodex()
  return binary ? [codexFolder(binary)] : []
}

/**
 * The file Electron keeps open while the app runs, with the right to delete
 * it, so that the app starts only once: lockfile in the folder of the app in
 * your user profile. It is empty.
 */
function appLocks(): string[] {
  return [path.join(app.getPath('userData'), 'lockfile')]
}

/** Where the program of the app lies: its code, and the folder of the program file once it is installed. */
function programFolders(): string[] {
  return app.isPackaged ? [app.getAppPath(), path.dirname(process.execPath)] : [app.getAppPath()]
}

/** Voice input: the speech models in the app's folder in AppData, and Whisper in a process of its own. */
function createVoice(): Voice {
  return new Voice({
    folder: path.join(app.getPath('userData'), 'voice'),
    sources: fake ? FAKE_VOICE_MODELS : VOICE_MODELS,
    fetch: fake ? fakeVoiceFetch : (url, init) => net.fetch(url, init),
    transcriber: fake
      ? new FakeTranscriber()
      : new WorkerTranscriber(path.join(__dirname, 'voice-worker.js'), () => withoutSecrets(process.env)),
    onChange: (status) => send(CHANNELS.voiceChanged, status)
  })
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    title: 'Opergent',
    icon: WINDOW_ICON,
    show: false,
    backgroundColor: windowBackground(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault()
  })
  // The page holds back closing while an editor has unsaved changes; ask what to do.
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      title: 'Unsaved changes',
      message: 'You have unsaved changes.',
      detail: 'If you close now, they are lost.',
      buttons: ['Discard changes and close', 'Keep editing'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    })
    if (choice === 0) event.preventDefault()
  })
  win.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools()
  })
  // The right mouse button: Cut, Copy, Paste and Select all.
  win.webContents.on('context-menu', (_event, params) => {
    Menu.buildFromTemplate(contextMenuItems(params)).popup({ window: win })
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  return win
}

async function start(): Promise<void> {
  Menu.setApplicationMenu(null)
  guardPermissions()
  const store = new Store(await resolveBaseFolder(), appProtected())
  await store.init()
  const settings = await store.getSettings()
  const voice = createVoice()
  voice.setChoice(settings.voice)
  // The colors before the window opens, so it does not start light and turn dark.
  applyTheme(settings.theme)
  const watcher = new FolderWatcher((topicId) => send(CHANNELS.explorerChanged, topicId))
  // Codex wants its folder to exist.
  mkdirSync(codexHome(), { recursive: true })
  const codex = new CodexAccount({
    spawn: codexSpawn(),
    env: () => codexEnv(process.env, codexHome()),
    cwd: codexHome(),
    version: app.getVersion(),
    platform: codexPlatform,
    // The stand-in has no real sign-in page.
    openUrl: (url) => (fake ? Promise.resolve() : shell.openExternal(url)),
    onChange: (status) => send(CHANNELS.codexChanged, status),
    // Names in the chat and the log follow Codex's list.
    onModels: (models) => setLiveModels('openai', models)
  })
  void codex.models()
  void anthropicModels.models()
  const claude = new ClaudeAccount({
    run: claudeCommands(),
    // Only the address Claude Code gave; the stand-in has no real sign-in page.
    openUrl: (url) => (fake ? Promise.resolve() : shell.openExternal(url)),
    onChange: (status) => send(CHANNELS.claudeChanged, status)
  })
  const archivist = createArchivist(store)
  ctx = {
    store,
    engine: createEngine(store),
    archivist,
    archivistChat: createArchivistChat(store, archivist),
    supervisor: createSupervisor(store, archivist),
    claude,
    claudeSandbox,
    codex,
    keys: apiKeys,
    anthropicModels,
    models: {
      check: () =>
        checkModels({
          codexModels: () => codex.freshModels(),
          anthropicModels: () => anthropicModels.fresh(),
          installed: () => ({ codex: bundledCodexVersion(), claudeCode: bundledClaudeVersion() }),
          npmLatest: (name) => (fake ? fakeNpmLatest(name) : npmLatest((url, init) => net.fetch(url, init), name)),
          file: ctx!.store.layout.modelsFile
        }),
      last: () => lastModelCheck(ctx!.store.layout.modelsFile)
    },
    voice,
    window: null,
    watcher,
    backupNow: () => backup(true),
    replaceStore(next) {
      watcher.stop()
      this.engine.shutdown()
      this.archivistChat.shutdown()
      this.archivist.shutdown()
      this.store = next
      this.engine = createEngine(next)
      this.archivist = createArchivist(next)
      this.archivistChat = createArchivistChat(next, this.archivist)
      this.supervisor = createSupervisor(next, this.archivist)
      attachStore(next)
      void next.getSettings().then((settings) => {
        this.voice.setChoice(settings.voice)
        applyTheme(settings.theme, this.window)
      })
    }
  }
  attachStore(store)
  registerIpc(ctx)
  ctx.window = createWindow()
  ctx.window.on('closed', () => {
    if (ctx) ctx.window = null
    watcher.stop()
  })
  const check = () => backup(false).catch((err) => console.warn('Backup failed:', err))
  setTimeout(check, 15_000)
  setInterval(check, BACKUP_CHECK_MS)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // Windows shows notifications and the taskbar icon under this id.
  if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'Opergent' : process.execPath)
  app.on('second-instance', () => {
    const win = ctx?.window
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  app.whenReady().then(() => {
    // No answer from a notification while Windows is locked.
    powerMonitor.on('lock-screen', () => (screenLocked = true))
    powerMonitor.on('unlock-screen', () => (screenLocked = false))
    return start()
  }).catch((err) => {
    console.error('Opergent could not start:', err)
    app.quit()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', () => {
    ctx?.engine.shutdown()
    ctx?.archivistChat.shutdown()
    ctx?.archivist.shutdown()
    ctx?.codex.close()
    ctx?.claude.close()
    ctx?.claudeSandbox.close()
    ctx?.voice.close()
  })
}
