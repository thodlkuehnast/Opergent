import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type {
  ApiKeyCheck,
  ApiKeyStatus,
  AppInfo,
  ClaudeSandboxStatus,
  ClaudeStatus,
  CodexStatus,
  FolderTarget,
  LogCopy,
  Provider,
  SandboxSetupMode,
  SandboxSetupStep,
  ThemeChoice,
  VoiceChoice
} from '../../../shared/types'
import { fileSize } from '../../../shared/labels'
import { isNewerVersion, setLiveModels, type ModelCheck, type ModelInfo, type ModelSource, type ProgramCheck } from '../../../shared/models'
import { api } from '../api'
import { Confirm } from '../components/Confirm'
import { useNotice } from '../components/Notices'
import { useSettings } from '../settings'
import { ModelDownload } from '../voice/ModelDownload'
import { useVoiceStatus } from '../voice/useVoice'

interface Props {
  info: AppInfo
  onInfo(info: AppInfo): void
}

const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

export function SettingsView({ info, onInfo }: Props) {
  const notice = useNotice()
  const { settings, update } = useSettings()
  const [userName, setUserName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [backupBytes, setBackupBytes] = useState<number | null>(null)

  // The size of the backup, measured again after each backup; none when it cannot be measured.
  useEffect(() => {
    let current = true
    api.app
      .backupSize()
      .then((bytes) => current && setBackupBytes(bytes))
      .catch(() => current && setBackupBytes(null))
    return () => {
      current = false
    }
  }, [info.lastBackup])

  useEffect(() => {
    api.settings
      .get()
      .then((s) => setUserName(s.userName))
      .catch(notice.error)
  }, [notice])

  const saveName = async () => {
    try {
      const s = await update({ userName: userName ?? '' })
      setUserName(s.userName)
      notice.info('Saved.')
    } catch (err) {
      notice.error(err)
    }
  }

  const changeBase = async () => {
    try {
      const folder = await api.app.chooseFolder('Choose base folder', info.baseFolder)
      if (!folder) return
      onInfo(await api.app.setBaseFolder(folder))
      notice.info('Base folder changed. Existing data was not moved.')
    } catch (err) {
      notice.error(err)
    }
  }

  const backupNow = async () => {
    setBusy(true)
    try {
      onInfo(await api.app.backupNow())
      notice.info('Backup done.')
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
    }
  }

  const open = (target: FolderTarget) => api.app.openFolder(target).catch(notice.error)

  return (
    <div className="page">
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <div className="form-card">
        <div className="field">
          <label htmlFor="s-name">Your name</label>
          <div className="settings-row">
            <input
              id="s-name"
              style={{ maxWidth: 320 }}
              value={userName ?? ''}
              onChange={(e) => setUserName(e.target.value)}
            />
            <button className="btn" onClick={saveName} disabled={userName === null || userName.trim() === settings.userName}>
              Save
            </button>
          </div>
          <span className="hint">The AIs call you by this name, and it appears in the log. Without a name, the log says “You”.</span>
        </div>

        <div className="form-section">Appearance</div>
        <ThemeSection />

        <div className="form-section">Progress</div>
        <StepsSection />

        <div className="form-section">Claude</div>
        <ClaudeSection />
        <ClaudeSandboxSection />

        <div className="form-section">ChatGPT</div>
        <CodexSection />

        <div className="form-section">API keys</div>
        <ApiKeysSection />

        <div className="form-section">Models</div>
        <ModelsSection />

        <div className="form-section">Voice input</div>
        <VoiceSection />

        <div className="form-section">Notifications</div>
        <NotificationSection />

        <div className="form-section">Folders</div>
        <div className="field">
          <span className="field-label">Base folder</span>
          <span className="path">{info.baseFolder}</span>
          <div className="settings-row" style={{ marginTop: 6 }}>
            <button className="btn small" onClick={() => open('base')}>
              Open
            </button>
            <button className="btn small" onClick={changeBase}>
              Change …
            </button>
          </div>
          <span className="hint">
            It holds data, with your private folder and the backup in it, and work, with the work folders. No AI reaches data.
          </span>
        </div>
        <div className="settings-row">
          <button className="btn small" onClick={() => open('data')}>
            Open data folder
          </button>
          <button className="btn small" onClick={() => open('private')}>
            Open private folder
          </button>
        </div>

        <OldCopiesSection />

        <div className="form-section">Backup</div>
        <p className="hint" style={{ marginTop: 0 }}>
          The app backs up the data folder once a day to <span className="path">{info.backupFolder}</span>.
        </p>
        <div className="settings-row">
          <span data-testid="last-backup">
            Last backup: {info.lastBackup ? dateTime.format(new Date(info.lastBackup)) : 'none yet'}
            {info.lastBackup && backupBytes !== null && ` · ${fileSize(backupBytes)}`}
          </span>
          <button className="btn small" onClick={backupNow} disabled={busy}>
            Back up now
          </button>
          <button className="btn small" onClick={() => open('backup')} disabled={!info.lastBackup}>
            Open backup
          </button>
        </div>

        <div className="form-section">About</div>
        <p className="hint" style={{ margin: 0 }}>
          Opergent {info.version} · Operating Agents
        </p>
      </div>
    </div>
  )
}

const files = (n: number) => (n === 1 ? '1 file' : `${n} files`)

const PROVIDER_NAMES: Record<Provider, string> = { openai: 'OpenAI', anthropic: 'Claude' }

const SOURCE_LABELS: Record<ModelSource, string> = {
  codex: 'as Codex lists them',
  'anthropic-api': 'as the Models API of Anthropic lists them for your key',
  app: 'from the app’s own list'
}

const names = (models: ModelInfo[]) => models.map((m) => m.name).join(', ')

/**
 * The check for new models: it asks Codex, the Models API of Anthropic (with
 * a key) and npm anew, and says what is new since the last check and whether a
 * newer Codex or Claude Code is out. The model fields follow the new lists.
 */
function ModelsSection() {
  const notice = useNotice()
  const [check, setCheck] = useState<ModelCheck | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let current = true
    api.models
      .lastCheck()
      .then((last) => current && setCheck((shown) => shown ?? last))
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [])

  const run = async () => {
    setBusy(true)
    try {
      const result = await api.models.check()
      // From now on every model field offers the new lists, or the app's own list where there is none.
      for (const list of result.lists) setLiveModels(list.provider, list.source === 'app' ? null : list.models)
      setCheck(result)
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-testid="model-check">
      <p className="hint" style={{ marginTop: 0 }}>
        The model fields of the personas, the archivist and the supervisor offer the OpenAI models that Codex lists, and the Claude models
        that the Models API of Anthropic lists for your API key; without a key, the app’s own list of Claude models. The app asks anew when
        a form opens and its list is older than half an hour. The check asks at once, says what is new or gone since the last check, and
        asks npm whether a newer Codex or Claude Code is out, since a new OpenAI model may need a newer Codex.
      </p>
      <div className="settings-row">
        <button className="btn small" onClick={() => void run()} disabled={busy}>
          {busy ? 'Checking …' : 'Check for new models'}
        </button>
        {check && <span className="hint">Last check: {dateTime.format(new Date(check.at))}</span>}
      </div>
      {check && (
        <ul className="model-check-result">
          {check.lists.map((list) => {
            const shown = list.models.filter((m) => !m.more)
            const more = list.models.filter((m) => m.more)
            return (
              <li key={list.provider} data-testid={`model-list-${list.provider}`}>
                <div>
                  <strong>{PROVIDER_NAMES[list.provider]}</strong>, {SOURCE_LABELS[list.source]}: {names(shown)}
                  {more.length > 0 && `; under More models: ${names(more)}`}
                </div>
                {list.problem ? (
                  <div className="hint">Not read anew: {list.problem}</div>
                ) : !list.compared ? (
                  <div className="hint">First check of this list: the next one says what is new.</div>
                ) : list.added.length || list.removed.length ? (
                  <>
                    {list.added.length > 0 && <div className="model-new">New: {names(list.added)}</div>}
                    {list.removed.length > 0 && <div>Gone: {names(list.removed)}</div>}
                  </>
                ) : (
                  <div className="hint">Nothing new since the last check.</div>
                )}
              </li>
            )
          })}
          {check.programs.map((program) => (
            <ProgramLine key={program.name} program={program} />
          ))}
        </ul>
      )}
    </div>
  )
}

/** The version of Codex or Claude Code that comes with the app, and whether a newer one is out. */
function ProgramLine({ program }: { program: ProgramCheck }) {
  const newer = isNewerVersion(program.latest, program.installed)
  const id = program.name === 'Codex' ? 'codex' : 'claude-code'
  return (
    <li data-testid={`program-${id}`}>
      <div>
        <strong>{program.name}</strong> {program.installed || '(version unknown)'} comes with the app
        {!program.latest ? '; npm did not answer.' : newer ? `; ${program.latest} is out.` : ', the newest version.'}
      </div>
      {newer && (
        <div className="hint">
          {program.name === 'Codex' && 'A new OpenAI model may need a newer Codex. '}
          The app works with the {program.name} it comes with; a newer one needs an update of Opergent.
        </div>
      )}
    </li>
  )
}

/**
 * The copies of the chat that earlier versions of the app wrote into the work
 * folders, until you remove them. Shown only while there are some.
 */
function OldCopiesSection() {
  const notice = useNotice()
  const [copies, setCopies] = useState<LogCopy[]>([])
  const [asking, setAsking] = useState<LogCopy | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(
    () =>
      api.log
        .copies()
        .then(setCopies)
        .catch(notice.error),
    [notice]
  )
  useEffect(() => {
    void load()
  }, [load])

  const remove = async (copy: LogCopy) => {
    setAsking(null)
    setBusy(true)
    try {
      const result = await api.log.removeCopy(copy.key)
      notice.info(
        result.folderLeft
          ? `Removed ${files(result.removed)}. The folder stays, since files of yours are in it.`
          : `Removed ${files(result.removed)} and the folder.`
      )
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
      void load()
    }
  }

  if (!copies.length) return null
  return (
    <>
      <div className="form-section">Old copies of the chat</div>
      <p className="hint" style={{ marginTop: 0 }}>
        Earlier versions also wrote the log of every room into the work folder, in <span className="path">Log</span>, with every post,
        command output and note. The app no longer does: the log stays in the data folder, and the live log below the files shows it. No AI reads these copies. Remove deletes only
        the month files the app wrote there; your own files stay.
      </p>
      <ul className="old-copies" data-testid="old-copies">
        {copies.map((copy) => (
          <li key={copy.key} className="settings-row">
            <strong>
              {copy.topicTitle}
              {copy.archived ? ' (archived)' : ''}
            </strong>
            <span className="path" title={copy.folder}>
              {copy.folder}
            </span>
            {copy.link ? (
              <span className="hint">The folder is a link. Remove it in Windows yourself.</span>
            ) : (
              <>
                <span className="hint">{files(copy.files)}</span>
                <button className="btn small" disabled={busy} onClick={() => setAsking(copy)}>
                  Remove
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {asking && (
        <Confirm
          title="Remove the old copy of the chat?"
          text={`The app deletes the ${files(asking.files)} it wrote to ${asking.folder}, and the folder if nothing else is in it. Your own files stay. The log itself stays in the data folder.`}
          confirmLabel="Remove"
          onConfirm={() => void remove(asking)}
          onCancel={() => setAsking(null)}
        />
      )}
    </>
  )
}

const THEME_CHOICES: { id: ThemeChoice; title: string; text: string }[] = [
  { id: 'system', title: 'System', text: 'Light or dark as set in Windows, and it changes along with Windows.' },
  { id: 'light', title: 'Light', text: 'Dark text on light backgrounds.' },
  { id: 'dark', title: 'Dark', text: 'Light text on dark backgrounds, easier on the eyes in a dark room.' }
]

/** The colors of the app: those of Windows, light or dark. */
function ThemeSection() {
  const notice = useNotice()
  const { settings, update } = useSettings()
  return (
    <div role="radiogroup" aria-label="Theme" data-testid="theme-settings">
      {THEME_CHOICES.map((choice) => (
        <label key={choice.id} className="switch-row">
          <input
            type="radio"
            name="theme"
            checked={settings.theme === choice.id}
            onChange={() => void update({ theme: choice.id }).catch(notice.error)}
          />
          <span>
            <span className="title">{choice.title}</span>
            <br />
            <span className="hint">{choice.text}</span>
          </span>
        </label>
      ))}
    </div>
  )
}

/** A short sentence of an AI before each larger step, which stays in its post. */
function StepsSection() {
  const notice = useNotice()
  const { settings, update } = useSettings()
  return (
    <label className="switch-row" data-testid="step-settings">
      <input
        type="checkbox"
        checked={settings.stepSentences}
        onChange={(e) => void update({ stepSentences: e.target.checked }).catch(notice.error)}
      />
      <span>
        <span className="title">A sentence before each step</span>
        <br />
        <span className="hint">
          Before each larger step, such as a search, reading files or running a command, an AI in the work mode Agent writes one short
          sentence on what it does now. You read it while the AI works, and it stays in its post. The wording is a line of How this room
          works on the page Rules.
        </span>
      </span>
    </label>
  )
}

/** Allow and Deny right in the Windows notification of an approval card. */
function NotificationSection() {
  const notice = useNotice()
  const { settings, update } = useSettings()
  return (
    <div data-testid="notification-settings">
      <p className="hint" style={{ marginTop: 0 }}>
        When an AI waits for your approval and the app is not in front, Windows shows a notification. A click on it opens the room.
      </p>
      <label className="switch-row">
        <input
          type="checkbox"
          checked={settings.notificationButtons}
          onChange={(e) => void update({ notificationButtons: e.target.checked }).catch(notice.error)}
        />
        <span>
          <span className="title">Answer approvals from the notification</span>
          <br />
          <span className="hint">
            The notification gets the buttons Allow, Deny and Open. Deleting, a place outside the work folder and the network of the
            sandbox can only be denied there; you allow them on the card. “Always allow” stays on the card. While Windows is locked,
            a button only opens the room. The log notes an answer from the notification.
          </span>
        </span>
      </label>
    </div>
  )
}

const VOICE_CHOICES: { id: VoiceChoice; title: string; text: string }[] = [
  { id: 'turbo', title: 'Turbo', text: '1.6 GB. Fast, and very good in German and English.' },
  { id: 'large', title: 'Large', text: '3.1 GB. Slower, a little better with difficult sound, accents and rare languages.' },
  { id: 'off', title: 'Off', text: 'No microphone button, and nothing is downloaded.' }
]

/** The microphone next to Send: which speech model it uses, or none. */
function VoiceSection() {
  const notice = useNotice()
  const { settings, update } = useSettings()
  const status = useVoiceStatus()
  const choose = (voice: VoiceChoice) => update({ voice }).catch(notice.error)
  return (
    <div data-testid="voice-settings">
      <p className="hint" style={{ marginTop: 0 }}>
        The microphone next to Send turns what you say into text, here on this computer with Whisper. Your recordings never leave it and are
        not saved. The speech model downloads once, at the first use of the microphone.
      </p>
      <div role="radiogroup" aria-label="Voice input">
        {VOICE_CHOICES.map((choice) => (
          <label key={choice.id} className="switch-row">
            <input type="radio" name="voice" checked={settings.voice === choice.id} onChange={() => void choose(choice.id)} />
            <span>
              <span className="title">{choice.title}</span>
              <br />
              <span className="hint">{choice.text}</span>
            </span>
          </label>
        ))}
      </div>
      {status && (
        <div className="voice-models">
          {status.models
            .filter((model) => model.downloaded || status.download?.model === model.id || model.id === settings.voice)
            .map((model) => (
              <div key={model.id} className="settings-row">
                <span className="voice-model-name">
                  {model.label} ({model.size})
                </span>
                <ModelDownload model={model} status={status} removable />
              </div>
            ))}
          <span className="hint">
            Kept in <span className="path">{status.folder}</span>.
          </span>
          {status.error && (
            <p className="hint" role="alert" style={{ color: 'var(--danger)' }}>
              {status.error}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

const CLAUDE_PLANS: Record<string, string> = { pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise', free: 'Free' }

/** The Claude sign-in of Claude Code. */
function ClaudeSection() {
  const notice = useNotice()
  const [status, setStatus] = useState<ClaudeStatus | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    api.claude
      .status()
      .then((s) => live && setStatus(s))
      .catch(notice.error)
    const off = api.claude.onChange((s) => setStatus(s))
    return () => {
      live = false
      off()
    }
  }, [notice])

  const act = async (work: () => Promise<ClaudeStatus | void>) => {
    setBusy(true)
    try {
      const next = await work()
      if (next) setStatus(next)
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
    }
  }

  if (!status) return <p className="hint">Asking Claude Code …</p>
  if (!status.installed) {
    return <p className="hint">Claude Code is missing. Run the installer again (from source: “npm install” in the app folder) and start the app again.</p>
  }
  const plan = status.plan ? (CLAUDE_PLANS[status.plan] ?? status.plan) : ''
  const how = status.method === 'subscription' ? (plan ? `Claude ${plan}` : 'Claude plan') : status.method === 'api-key' ? 'Anthropic API key' : 'Other sign-in'
  return (
    <div data-testid="claude-settings">
      <p className="hint" style={{ marginTop: 0 }}>
        Claude personas work through Claude Code, which comes with the app, with your Claude plan. Claude Code keeps the sign-in itself, in
        your user folder, and shares it with a Claude Code you use yourself on this computer; the app never sees it.
      </p>
      <div className="settings-row">
        {status.signingIn ? (
          <>
            <span>Waiting for the sign-in in your browser …</span>
            {status.signInPage && (
              <button className="btn small" onClick={() => act(() => api.claude.openSignInPage())}>
                Open the sign-in page
              </button>
            )}
            <button className="btn small" onClick={() => act(() => api.claude.cancelSignIn())}>
              Cancel
            </button>
          </>
        ) : status.signedIn ? (
          <>
            <span className="status on">Signed in</span>
            <span>{how}</span>
            <button className="btn small" onClick={() => act(() => api.claude.signOut())} disabled={busy}>
              Sign out
            </button>
          </>
        ) : (
          <>
            <span className="status off">Not signed in</span>
            <button className="btn small primary" onClick={() => act(() => api.claude.signIn())} disabled={busy}>
              Sign in to Claude Code
            </button>
          </>
        )}
      </div>
      {status.signingIn && (
        <p className="hint">If the page shows a code to paste instead, cancel here and sign in from a terminal, as the README describes under “Sign in to Claude Code”.</p>
      )}
      {status.signedIn && status.method === 'api-key' && (
        <p className="hint">
          Claude Code uses an API key from its own settings, so turns are billed per use and not through a Claude plan. Sign out and sign in
          with Claude to use your plan.
        </p>
      )}
      {status.error && (
        <p className="hint" role="alert" style={{ color: 'var(--danger)' }}>
          {status.error}
        </p>
      )}
    </div>
  )
}

/** A command for PowerShell, to copy. */
function CopyCommand({ command }: { command: string }) {
  const notice = useNotice()
  return (
    <span className="copy-command">
      <code>{command}</code>
      <button
        className="btn small"
        aria-label={`Copy ${command}`}
        onClick={() => void navigator.clipboard.writeText(command).then(() => notice.info('Copied.'), notice.error)}
      >
        Copy
      </button>
    </span>
  )
}

/** One thing the Claude sandbox needs, with what to do while it is missing. */
function SandboxNeed({ ok, label, children }: { ok: boolean; label: string; children?: ReactNode }) {
  return (
    <li className={`sandbox-need ${ok ? 'on' : 'off'}`}>
      <span className="mark" aria-label={ok ? 'There' : 'Missing'}>
        {ok ? '✓' : '✗'}
      </span>
      <span className="sandbox-need-body">
        <span>{label}</span>
        {!ok && children}
      </span>
    </li>
  )
}

const STEP_MARKS: Record<SandboxSetupStep['state'], string> = { waiting: '○', running: '…', done: '✓', failed: '✗' }

/** The code the sign-in page shows: the page cannot return to Claude Code in Linux by itself, so it goes there from here. */
function SignInCode({ busy, onSend }: { busy: boolean; onSend(code: string): void }) {
  const [code, setCode] = useState('')
  return (
    <>
      <span className="hint">
        After you sign in, the page shows a code. Copy all of it and paste it here; it goes only to Claude Code in “{SANDBOX_DISTRO}”.
      </span>
      <form
        className="settings-row"
        onSubmit={(e) => {
          e.preventDefault()
          if (code.trim()) onSend(code)
        }}
      >
        <input
          type="password"
          aria-label="Code of the sign-in page"
          placeholder="Code of the sign-in page"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          style={{ flex: 1, minWidth: 220 }}
        />
        <button type="submit" className="btn small primary" disabled={busy || !code.trim()}>
          Send code
        </button>
      </form>
    </>
  )
}

const SANDBOX_DISTRO = 'Opergent'

/** The Claude sandbox on this computer: Claude Code in the Linux “Opergent” of WSL 2, with a sign-in of its own. Only on Windows. */
function ClaudeSandboxSection() {
  const notice = useNotice()
  const [status, setStatus] = useState<ClaudeSandboxStatus | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    api.claudeSandbox
      .status()
      .then((s) => live && setStatus(s))
      .catch(notice.error)
    const off = api.claudeSandbox.onChange((s) => setStatus(s))
    return () => {
      live = false
      off()
    }
  }, [notice])

  const act = async (work: () => Promise<ClaudeSandboxStatus | void>) => {
    setBusy(true)
    try {
      const next = await work()
      if (next) setStatus(next)
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
    }
  }

  if (status && !status.supported) return null
  if (!status) {
    return (
      <div className="field" style={{ marginTop: 12 }}>
        <span className="field-label">Claude sandbox on this computer</span>
        <span className="hint">Looking into WSL …</span>
      </div>
    )
  }
  const distroReady = status.distro === 'ready'
  const claudeOk = status.claudeVersion !== '' && status.claudeVersion === status.wantedVersion
  const plan = status.plan ? (CLAUDE_PLANS[status.plan] ?? status.plan) : ''
  const how = status.method === 'subscription' ? (plan ? `Claude ${plan}` : 'Claude plan') : status.method === 'api-key' ? 'Anthropic API key' : 'Other sign-in'
  return (
    <div className="field" style={{ marginTop: 12 }} data-testid="claude-sandbox-settings">
      <span className="field-label">Claude sandbox on this computer</span>
      <span className="hint">
        Claude personas with the right “commands” and the sandbox switch on run here: Claude Code in a Linux of its own, “{SANDBOX_DISTRO}”, in
        WSL 2. Commands run there without a card, change only the work folder, read only it (and your private folder, if the persona may)
        and reach only the sites you allowed for the topic; before deleting files and for other sites you get a card. Until the sandbox is set
        up, these personas run in Windows, where every command needs your approval.
      </span>
      <ul className="sandbox-needs">
        <SandboxNeed ok={status.wsl} label="WSL 2">
          <span className="hint">In PowerShell as administrator, then restart the computer:</span>
          <CopyCommand command="wsl --install --no-distribution" />
        </SandboxNeed>
        <SandboxNeed ok={distroReady} label={`The Linux “${SANDBOX_DISTRO}”`}>
          {status.distro === 'missing' && status.wsl && (
            <>
              <span className="hint">
                In PowerShell, without administrator rights. At its first start it asks for a Linux user name and a password; then type
                “exit”.
              </span>
              <CopyCommand command={`wsl --install Ubuntu-26.04 --name ${SANDBOX_DISTRO}`} />
              <span className="hint">
                If WSL does not know “--name”, run “wsl --update” first. If it does not know Ubuntu-26.04, “wsl --list --online” lists the
                versions; take the newest Ubuntu.
              </span>
            </>
          )}
          {status.distro === 'no-user' && (
            <>
              <span className="hint">
                It has no Linux user yet. Remove it and install it again; at its first start it asks for a user name and a password.
              </span>
              <CopyCommand command={`wsl --unregister ${SANDBOX_DISTRO}`} />
            </>
          )}
          {status.distro === 'wsl1' && (
            <>
              <span className="hint">It runs on WSL 1, and the sandbox needs WSL 2. In PowerShell:</span>
              <CopyCommand command={`wsl --set-version ${SANDBOX_DISTRO} 2`} />
            </>
          )}
        </SandboxNeed>
        {distroReady && (
          <>
            <SandboxNeed ok={status.tools} label="bubblewrap and socat, for the sandbox of Claude Code" />
            <SandboxNeed ok={status.windowsOff} label={`Windows programs switched off in “${SANDBOX_DISTRO}”`} />
            <SandboxNeed ok={claudeOk} label={`Claude Code ${status.wantedVersion}`}>
              {status.claudeVersion && <span className="hint">There is {status.claudeVersion}.</span>}
            </SandboxNeed>
          </>
        )}
      </ul>
      <div className="settings-row">
        {status.settingUp ? (
          <span>Setting up … this can take a few minutes.</span>
        ) : status.ready ? (
          <span className="status on">Ready</span>
        ) : distroReady ? (
          <>
            <span className="status off">{!status.setUp ? 'Not set up' : claudeOk ? 'Not ready' : 'Needs an update'}</span>
            <button className="btn small primary" onClick={() => act(() => api.claudeSandbox.setUp())} disabled={busy}>
              {status.setUp && !claudeOk ? 'Update' : 'Set up'}
            </button>
          </>
        ) : (
          <span className="status off">Not set up</span>
        )}
        {!status.settingUp && !status.ready && (
          <button className="btn small" onClick={() => act(() => api.claudeSandbox.status())} disabled={busy}>
            Check again
          </button>
        )}
      </div>
      {distroReady && !status.ready && !status.settingUp && (
        <span className="hint">
          “Set up” installs bubblewrap and socat as root inside “{SANDBOX_DISTRO}”, switches off Windows programs there and installs Claude
          Code {status.wantedVersion} for your Linux user. It changes nothing in Windows or in any other Linux and needs no administrator
          rights.
        </span>
      )}
      {status.steps.length > 0 && <span className="hint">{status.settingUp ? 'The steps of “Set up”:' : 'The last “Set up”:'}</span>}
      {status.steps.length > 0 && (
        <ol className="setup-steps" data-testid="claude-sandbox-steps">
          {status.steps.map((step) => (
            <li key={step.label} className={`setup-step ${step.state}`}>
              <span className="mark">{STEP_MARKS[step.state]}</span>
              <span>{step.label}</span>
              {step.detail && <pre className="setup-detail">{step.detail}</pre>}
            </li>
          ))}
        </ol>
      )}
      {status.claudeVersion && (
        <>
          <div className="settings-row" style={{ marginTop: 6 }}>
            {status.signingIn ? (
              <>
                <span>{status.codeSent ? 'Signing in …' : 'Sign in on the page in your browser …'}</span>
                {status.signInPage && !status.codeSent && (
                  <button className="btn small" onClick={() => act(() => api.claudeSandbox.openSignInPage())}>
                    Open the sign-in page
                  </button>
                )}
                <button className="btn small" onClick={() => act(() => api.claudeSandbox.cancelSignIn())}>
                  Cancel
                </button>
              </>
            ) : status.signedIn ? (
              <>
                <span className="status on">Signed in</span>
                <span>{how}</span>
                <button className="btn small" onClick={() => act(() => api.claudeSandbox.signOut())} disabled={busy || status.settingUp}>
                  Sign out
                </button>
              </>
            ) : (
              <>
                <span className="status off">Not signed in</span>
                <button
                  className="btn small primary"
                  onClick={() => act(() => api.claudeSandbox.signIn())}
                  disabled={busy || status.settingUp}
                >
                  Sign in to Claude Code
                </button>
              </>
            )}
          </div>
          <span className="hint">
            Claude Code in “{SANDBOX_DISTRO}” has a sign-in of its own, separate from the one above. It stays in Linux, and the app never sees
            it.
          </span>
          {status.signingIn && !status.codeSent && (
            <SignInCode busy={busy} onSend={(code) => act(() => api.claudeSandbox.sendCode(code))} />
          )}
        </>
      )}
      {status.problem && (
        <p className="hint" role="alert" style={{ color: 'var(--danger)', margin: 0 }}>
          {status.problem}
        </p>
      )}
      {status.error && (
        <p className="hint" role="alert" style={{ color: 'var(--danger)', margin: 0 }}>
          {status.error}
        </p>
      )}
      {status.distro !== 'missing' && (
        <span className="hint">
          To remove the sandbox with everything in it, in PowerShell: <CopyCommand command={`wsl --unregister ${SANDBOX_DISTRO}`} /> Windows
          and any other Linux stay as they are.
        </span>
      )}
    </div>
  )
}

const KEY_PROVIDERS: { provider: Provider; label: string; start: string; console: string }[] = [
  { provider: 'anthropic', label: 'Anthropic API key', start: 'sk-ant-', console: 'Anthropic Console' },
  { provider: 'openai', label: 'OpenAI API key', start: 'sk-', console: 'OpenAI Platform' }
]

/** Your API keys: saved in the Windows Credential Manager after the provider took them, and never shown again. */
function ApiKeysSection() {
  const notice = useNotice()
  const [keys, setKeys] = useState<ApiKeyStatus[] | null>(null)
  const [drafts, setDrafts] = useState<Record<Provider, string>>({ anthropic: '', openai: '' })
  const [checks, setChecks] = useState<Partial<Record<Provider, ApiKeyCheck>>>({})
  const [busy, setBusy] = useState<Provider | null>(null)
  const [removing, setRemoving] = useState<(typeof KEY_PROVIDERS)[number] | null>(null)

  const load = useCallback(
    () =>
      api.keys
        .status()
        .then((list) => {
          setKeys(list)
          setChecks(Object.fromEntries(list.filter((k) => k.check).map((k) => [k.provider, k.check])))
        })
        .catch(notice.error),
    [notice]
  )
  useEffect(() => {
    void load()
  }, [load])

  const act = async (provider: Provider, work: () => Promise<ApiKeyCheck | void>) => {
    setBusy(provider)
    try {
      const check = await work()
      if (check) setChecks((all) => ({ ...all, [provider]: check }))
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(null)
      void load()
    }
  }

  const save = (provider: Provider) =>
    act(provider, async () => {
      const check = await api.keys.save(provider, drafts[provider])
      // The key leaves the field once the provider took it.
      if (check.ok) setDrafts((all) => ({ ...all, [provider]: '' }))
      return check
    })

  const remove = (provider: Provider) => {
    setRemoving(null)
    void act(provider, async () => {
      await api.keys.remove(provider)
      setChecks((all) => ({ ...all, [provider]: undefined }))
    })
  }

  if (!keys) return <p className="hint">Reading the saved keys …</p>
  return (
    <div data-testid="api-keys">
      <p className="hint" style={{ marginTop: 0 }}>
        A persona that signs in with an API key uses it for every turn, and one whose fallback is the API key uses it while the limit of your
        plan is reached. A persona in the work mode API chat always talks with the model on the key, directly through the API of its
        provider. Anthropic and OpenAI bill every turn on a key per use; the log and General show what it cost, estimated from the tokens.
        With an Anthropic key, the lists of models show the models it reaches. The app checks a key with the provider before it saves it,
        keeps it in the Windows Credential Manager under “Opergent” and never in a file, and shows it nowhere. Commands of the AIs do not get
        it.
      </p>
      {KEY_PROVIDERS.map(({ provider, label, start, console: where }) => {
        const status = keys.find((k) => k.provider === provider)
        const saved = status?.saved ?? false
        // The Credential Manager does not give the key back: it may hold one the app cannot use.
        const problem = saved ? null : (status?.problem ?? null)
        const check = checks[provider]
        const draft = drafts[provider]
        return (
          <div key={provider} className="field" data-testid={`api-key-${provider}`}>
            <span className="field-label">{label}</span>
            <div className="settings-row">
              <span className={`status ${saved ? 'on' : 'off'}`}>{saved ? 'Saved' : problem ? 'Unreadable' : 'Not saved'}</span>
              <input
                type="password"
                aria-label={label}
                style={{ maxWidth: 320 }}
                placeholder={saved ? 'Paste a new key to replace it' : `Paste the key, it starts with ${start}`}
                autoComplete="off"
                spellCheck={false}
                value={draft}
                onChange={(e) => setDrafts((all) => ({ ...all, [provider]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && draft.trim() && busy === null) void save(provider)
                }}
              />
              <button
                className={`btn small${saved ? '' : ' primary'}`}
                aria-label={`${saved ? 'Replace' : 'Save'} the ${label}`}
                onClick={() => save(provider)}
                disabled={busy !== null || !draft.trim()}
              >
                {saved ? 'Replace' : 'Save'}
              </button>
              {saved && (
                <button
                  className="btn small"
                  aria-label={`Check the ${label}`}
                  onClick={() => act(provider, () => api.keys.check(provider))}
                  disabled={busy !== null}
                >
                  Check
                </button>
              )}
              {(saved || problem) && (
                <button
                  className="btn small"
                  aria-label={`Remove the ${label}`}
                  onClick={() => setRemoving(KEY_PROVIDERS.find((k) => k.provider === provider) ?? null)}
                  disabled={busy !== null}
                >
                  Remove
                </button>
              )}
            </div>
            {busy === provider && <span className="hint">Asking {provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} …</span>}
            {busy !== provider && check && (
              <span className="hint" role={check.ok ? undefined : 'alert'} style={check.ok ? undefined : { color: 'var(--danger)' }}>
                {check.message}
                {!check.ok && !saved ? ' The key was not saved.' : ''}
              </span>
            )}
            {problem && busy !== provider && check?.message !== problem && (
              <span className="hint" role="alert" style={{ color: 'var(--danger)' }}>
                {problem}
              </span>
            )}
            {!saved && !check && !problem && <span className="hint">You create a key in the {where}.</span>}
          </div>
        )
      })}
      {removing && (
        <Confirm
          title={`Remove the ${removing.label}?`}
          text={`The app deletes it from the Windows Credential Manager. Personas that sign in with it stop answering until you save a key again. The key stays valid at the provider: revoke it in the ${removing.console} if you no longer need it.`}
          confirmLabel="Remove"
          onConfirm={() => remove(removing.provider)}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  )
}

/** The plans of ChatGPT as Codex names them; “prolite” is the Pro plan of $100 a month. */
const PLAN_NAMES: Record<string, string> = {
  plus: 'Plus',
  pro: 'Pro',
  prolite: 'Pro',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
  free: 'Free',
  go: 'Go'
}

/** The ChatGPT sign-in of Codex and, on Windows, its sandbox. */
function CodexSection() {
  const notice = useNotice()
  const [status, setStatus] = useState<CodexStatus | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    api.codex
      .status()
      .then((s) => live && setStatus(s))
      .catch(notice.error)
    const off = api.codex.onChange((s) => setStatus(s))
    return () => {
      live = false
      off()
    }
  }, [notice])

  const act = async (work: () => Promise<CodexStatus | void>) => {
    setBusy(true)
    try {
      const next = await work()
      if (next) setStatus(next)
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
    }
  }

  if (!status) return <p className="hint">Asking Codex …</p>
  if (!status.installed) {
    return <p className="hint">Codex is missing. Run the installer again (from source: “npm install” in the app folder) and start the app again.</p>
  }
  const plan = status.plan ? PLAN_NAMES[status.plan] ?? status.plan : ''
  const setUp = (mode: SandboxSetupMode) => act(() => api.codex.setUpSandbox(mode))
  return (
    <div data-testid="codex-settings">
      <p className="hint" style={{ marginTop: 0 }}>
        OpenAI personas work through Codex, which comes with the app, with your ChatGPT plan. Codex keeps the sign-in itself; the app never
        sees it.
      </p>
      <div className="settings-row">
        {status.signingIn ? (
          <>
            <span>Waiting for the sign-in in your browser …</span>
            <button className="btn small" onClick={() => act(() => api.codex.cancelSignIn())}>
              Cancel
            </button>
          </>
        ) : status.signedIn ? (
          <>
            <span className="status on">Signed in</span>
            <span>{plan ? `ChatGPT ${plan}` : 'ChatGPT'}</span>
            <button className="btn small" onClick={() => act(() => api.codex.signOut())} disabled={busy}>
              Sign out
            </button>
          </>
        ) : (
          <>
            <span className="status off">Not signed in</span>
            <button className="btn small primary" onClick={() => act(() => api.codex.signIn())} disabled={busy}>
              Sign in with ChatGPT
            </button>
          </>
        )}
      </div>
      {status.sandbox !== 'not-needed' && (
        <div className="field" style={{ marginTop: 12 }}>
          <span className="field-label">Codex sandbox on this computer</span>
          <div className="settings-row">
            {status.settingUp ? (
              <span>Setting up … Windows may ask for administrator rights.</span>
            ) : status.sandbox === 'ready' && status.sandboxMode === 'mxc' ? (
              <span className="status on">Ready, with the isolation of Windows (MXC)</span>
            ) : status.sandbox === 'ready' && status.sandboxMode === 'unelevated' ? (
              <>
                <span className="status on">Ready, without administrator rights</span>
                <button className="btn small" onClick={() => setUp('elevated')} disabled={busy}>
                  Set up with administrator rights
                </button>
              </>
            ) : status.sandbox === 'ready' ? (
              <span className="status on">Ready</span>
            ) : (
              <>
                <span className="status off">{status.sandbox === 'update-required' ? 'Needs a new setup' : status.sandbox === 'unknown' ? 'Unknown' : 'Not set up'}</span>
                <button className="btn small primary" onClick={() => setUp('elevated')} disabled={busy}>
                  Set up
                </button>
                <button className="btn small" onClick={() => setUp('unelevated')} disabled={busy}>
                  Set up without administrator rights
                </button>
              </>
            )}
          </div>
          <span className="hint">
            {status.sandboxMode === 'mxc'
              ? 'OpenAI personas with the sandbox switch on need it. Windows on this computer isolates the commands itself (MXC): no setup and no administrator rights are needed, and the commands cannot read the folders no AI may reach.'
              : 'OpenAI personas with the sandbox switch on need it. Windows 11 with its own process isolation (MXC) needs no setup; Codex then uses it. Otherwise “Set up” asks Windows once for administrator rights and isolates the commands best. Only then does it keep the commands from the folders no AI may reach; without administrator rights the isolation is weaker and commands can read these folders.'}
          </span>
        </div>
      )}
      {status.error && (
        <p className="hint" role="alert" style={{ color: 'var(--danger)' }}>
          {status.error}
        </p>
      )}
    </div>
  )
}
