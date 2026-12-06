import { useEffect, useState } from 'react'
import type { ClaudeSandboxStatus, MemoryFolder, Persona, PersonaInput, Provider } from '../../../shared/types'
import { MAX_TITLE_LENGTH } from '../../../shared/defaults'
import { nameWithTitle } from '../../../shared/labels'
import { DEFAULT_MODEL, defaultEffortFor, effortsFor, findModel, otherProvider, providerColor } from '../../../shared/models'
import { api } from '../api'
import { useLiveModels } from '../models'
import { ModelPicker } from './ModelPicker'
import { useNotice } from './Notices'
import { RuleList } from './RuleList'

export const EFFORT_LABELS: Record<string, string> = {
  none: 'none – no thinking',
  minimal: 'minimal – very brief',
  low: 'low – brief and fast',
  medium: 'medium – everyday work',
  high: 'high – more thorough',
  xhigh: 'xhigh – long agent work',
  max: 'max – care over time and cost'
}

/** What happens when the limit of the plan is reached, with the names of the own and the other provider. */
const FALLBACK_HINTS: Record<PersonaInput['fallback'], (own: string, other: string) => string> = {
  none: () => 'The persona waits until the limit resets.',
  'api-key': (own) => `Goes on with your ${own} API key, billed per use, until the limit resets. Save the key under Settings.`,
  'other-provider': (_own, other) => `Goes on with ${other} in a new session, with that subscription, until the limit resets.`
}

const RIGHTS_HINTS: Record<string, string> = {
  talk: 'Talks only, no files.',
  read: 'May read the work folder, e.g. as a reviewer.',
  write: 'May read and write in the work folder.',
  commands: 'May also run commands. Anything irreversible only with your approval.'
}

/** The protection of Claude personas, as far as the Claude sandbox on this computer goes; null while the app looks. */
function claudeProtection(sandbox: ClaudeSandboxStatus | null): string {
  const base =
    'Only you can change these switches, no AI. Claude personas get no file in the data of the app, its program, its folder in AppData and the folder of Claude Code, not even with your approval.'
  if (!sandbox) return `${base} Without the Claude sandbox, every command and every access outside the work folder needs your approval.`
  if (!sandbox.supported) {
    return `${base} The Claude sandbox needs Windows with WSL 2; here every command and every access outside the work folder needs your approval.`
  }
  if (!sandbox.setUp) {
    return `${base} The Claude sandbox is not set up on this computer yet (Settings, “Claude sandbox on this computer”). Until then Claude personas run in Windows, where every command and every access outside the work folder needs your approval.`
  }
  return `${base} With the right “commands” and the sandbox on, Claude Code runs in the Claude sandbox on this computer, the Linux “Opergent” in WSL 2: commands run there without a card, change only the work folder, read only it (and your private folder, if allowed) and reach only the sites you allowed for the topic. Before deleting files and for other sites you get a card. With other rights or with the sandbox off, Claude Code runs in Windows, where every command and every access outside the work folder needs your approval.`
}

interface Props {
  persona: Persona | null
  initial: PersonaInput
  /** The colors of the other personas. */
  usedColors: readonly string[]
  onSave(input: PersonaInput): Promise<void>
  /** Delete or archive the persona. */
  onDelete?(): void
  onClearMemory?(): void
}

export function PersonaForm({ persona, initial, usedColors, onSave, onDelete, onClearMemory }: Props) {
  const [form, setForm] = useState<PersonaInput>(initial)
  const [saving, setSaving] = useState(false)
  useEffect(() => setForm(initial), [initial])
  useLiveModels()

  const set = <K extends keyof PersonaInput>(key: K, value: PersonaInput[K]) => setForm((f) => ({ ...f, [key]: value }))

  // For the hint of Claude personas: whether the Claude sandbox is set up on this computer.
  const [claudeSandbox, setClaudeSandbox] = useState<ClaudeSandboxStatus | null>(null)
  const claude = form.provider === 'anthropic'
  useEffect(() => {
    if (!claude) return
    let live = true
    api.claudeSandbox
      .known()
      .then((status) => live && setClaudeSandbox(status))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [claude])

  const setProvider = (provider: Provider) => {
    const model = DEFAULT_MODEL[provider]
    setForm((f) => ({
      ...f,
      provider,
      model,
      effort: defaultEffortFor(provider, model),
      fallbackModel: '',
      // A color you did not choose follows the provider.
      color: f.colorChosen || provider === f.provider ? f.color : providerColor(provider, usedColors)
    }))
  }

  const setModel = (model: string) => {
    setForm((f) => {
      const efforts = effortsFor(f.provider, model)
      return { ...f, model, effort: efforts.includes(f.effort) ? f.effort : defaultEffortFor(f.provider, model) }
    })
  }

  const submit = async () => {
    setSaving(true)
    try {
      await onSave(form)
    } finally {
      setSaving(false)
    }
  }

  const efforts = effortsFor(form.provider, form.model)
  const other = otherProvider(form.provider)
  const own = form.provider === 'openai' ? 'OpenAI' : 'Anthropic'
  const blackBox = form.blackBox
  // API chat talks to the model directly with your API key: no sign-in, fallback, files or commands to set.
  const agent = form.mode === 'agent'
  // Working freely, the sandbox and the lock on the web do not count.
  const free = form.workFreely && form.rights !== 'talk'
  return (
    <div className="form-card">
      <h2>
        {persona ? nameWithTitle(persona.name, persona.title) : 'New persona'}
        {persona?.blackBox && <span className="badge">Black box</span>}
      </h2>
      {!persona && (
        <label className="switch-row black-box-switch">
          <input type="checkbox" checked={form.blackBox} onChange={(e) => set('blackBox', e.target.checked)} />
          <span>
            <span className="title">Black box</span>
            <br />
            <span className="hint">
              This AI starts with nothing: no General Rules, no rules or profile of its own, no memory, no tools and no access
              to any folder. It only knows its name and gets the posts of the room. You cannot change this later.
            </span>
          </span>
        </label>
      )}
      {persona?.blackBox && (
        <p className="hint black-box-note">
          Black box: this AI gets only its name and the posts of the room. No rules, no memory, no tools, no access to any folder.
        </p>
      )}
      <div className="name-row">
        <div className="field">
          <label htmlFor="p-name">Name</label>
          <input id="p-name" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Mira" autoFocus={!persona} />
          {persona && <span className="hint">ID: {persona.id} (fixed)</span>}
        </div>
        <div className="field">
          <label htmlFor="p-title">Title</label>
          <input
            id="p-title"
            value={form.title}
            maxLength={MAX_TITLE_LENGTH}
            onChange={(e) => set('title', e.target.value)}
            placeholder="e.g. Admin"
          />
          <span className="hint">
            Title or task, {MAX_TITLE_LENGTH} characters at most. Shown as “{nameWithTitle(form.name.trim() || 'Mira', form.title.trim() || 'Admin')}”.
          </span>
        </div>
        <div className="field">
          <label htmlFor="p-color">Color</label>
          <div className="color-field">
            <input
              id="p-color"
              type="color"
              value={form.color}
              onChange={(e) => {
                const color = e.target.value.toUpperCase()
                // The window of the color picker also reports when it closes without a new color.
                setForm((f) => (color === f.color.toUpperCase() ? f : { ...f, color, colorChosen: true }))
              }}
              style={{ height: 36, padding: 2 }}
            />
            {form.colorChosen ? (
              <button
                type="button"
                className="btn small"
                title="Back to a shade of the provider, which follows it when you change the provider"
                onClick={() => setForm((f) => ({ ...f, color: providerColor(f.provider, usedColors), colorChosen: false }))}
              >
                Auto
              </button>
            ) : (
              <span className="hint">Follows the provider</span>
            )}
          </div>
        </div>
      </div>
      <div className="grid-2">
        <div className="field">
          <label htmlFor="p-provider">Provider</label>
          <select id="p-provider" value={form.provider} onChange={(e) => setProvider(e.target.value as Provider)}>
            <option value="anthropic">Anthropic (Claude)</option>
            <option value="openai">OpenAI</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="p-mode">Work mode</label>
          <select id="p-mode" value={form.mode} onChange={(e) => set('mode', e.target.value as PersonaInput['mode'])}>
            <option value="agent">Agent ({form.provider === 'anthropic' ? 'Claude Code' : 'Codex'})</option>
            <option value="api-chat">API chat</option>
          </select>
          <span className="hint">
            {agent
              ? `Works through ${form.provider === 'anthropic' ? 'Claude Code' : 'Codex'} on this computer, with files and commands as its rights allow.`
              : `Talks with the model directly, with your ${own} API key, billed per use. No files, commands or web: only the tools of the app. Save the key under Settings.`}
          </span>
        </div>
        <div className="field">
          <label htmlFor="p-model">Model</label>
          <ModelPicker id="p-model" provider={form.provider} value={form.model} onChange={setModel} idLabel="Model ID" />
        </div>
        <div className="field">
          <label htmlFor="p-effort">Effort</label>
          <select id="p-effort" value={efforts.length ? form.effort : ''} disabled={!efforts.length} onChange={(e) => set('effort', e.target.value)}>
            {efforts.length ? (
              efforts.map((level) => (
                <option key={level} value={level}>
                  {EFFORT_LABELS[level] ?? level}
                </option>
              ))
            ) : (
              <option value="">None for this model</option>
            )}
          </select>
        </div>
        {agent && (
          <div className="field">
            <label htmlFor="p-auth">Sign-in</label>
            <select id="p-auth" value={form.auth} onChange={(e) => set('auth', e.target.value as PersonaInput['auth'])}>
              <option value="subscription">Subscription</option>
              <option value="api-key">API key</option>
            </select>
            <span className="hint">
              {form.auth === 'api-key'
                ? `With your ${own} API key, billed per use. Save the key under Settings.`
                : `With your ${form.provider === 'openai' ? 'ChatGPT' : 'Claude'} plan.`}
            </span>
          </div>
        )}
        {agent && form.auth === 'subscription' && (
          <div className="field">
            <label htmlFor="p-fallback">When the usage limit is reached</label>
            <select id="p-fallback" value={form.fallback} onChange={(e) => set('fallback', e.target.value as PersonaInput['fallback'])}>
              <option value="none">Pause</option>
              <option value="api-key">Continue with an API key</option>
              <option value="other-provider">Switch to {other === 'openai' ? 'OpenAI' : 'Anthropic'}</option>
            </select>
            <span className="hint">{FALLBACK_HINTS[form.fallback](own, other === 'openai' ? 'OpenAI' : 'Anthropic')}</span>
          </div>
        )}
        {agent && form.auth === 'subscription' && form.fallback === 'other-provider' && (
          <div className="field">
            <label htmlFor="p-fallback-model">Fallback model</label>
            <ModelPicker
              id="p-fallback-model"
              provider={other}
              value={form.fallbackModel}
              onChange={(model) => set('fallbackModel', model)}
              idLabel="Fallback model ID"
              empty={`Default: ${findModel(other, DEFAULT_MODEL[other])?.name ?? DEFAULT_MODEL[other]}`}
            />
          </div>
        )}
        {!blackBox && agent && (
          <div className="field">
            <label htmlFor="p-rights">Rights</label>
            <select id="p-rights" value={form.rights} onChange={(e) => set('rights', e.target.value as PersonaInput['rights'])}>
              <option value="talk">talk</option>
              <option value="read">read</option>
              <option value="write">write</option>
              <option value="commands">commands</option>
            </select>
            <span className="hint">{RIGHTS_HINTS[form.rights]}</span>
          </div>
        )}
      </div>

      {!blackBox && agent && (
        <>
          <div className="form-section">Protection</div>
          <p className="hint" style={{ marginTop: 0 }}>
            {form.provider === 'openai'
              ? 'Only you can change these switches, no AI. OpenAI personas use the sandbox of Codex: commands change only the work folder and do not reach the network; Codex asks you before anything else. They may read files outside the work folder, but not the data of the app, its folder in AppData and the folder of Claude Code; on Windows this lock needs the isolation of Windows itself (MXC) or the sandbox set up with administrator rights under Settings. Without the sandbox, Codex asks before every command except harmless read-only ones such as listing or reading files, and these can read every file you can.'
              : claudeProtection(claudeSandbox)}
          </p>
          <label className="switch-row">
            <input type="checkbox" checked={form.sandbox} disabled={free} onChange={(e) => set('sandbox', e.target.checked)} />
            <span>
              <span className="title">Sandbox</span>
              <br />
              <span className="hint">
                {form.provider === 'openai'
                  ? 'On: commands change only the work folder and do not reach the network. Off: the persona works with your rights in Windows.'
                  : 'On: with the right “commands”, Claude Code runs in the Claude sandbox once it is set up; commands change only the work folder and reach only the sites you allowed. Off: the persona works with your rights in Windows.'}
              </span>
            </span>
          </label>
          <label className="switch-row">
            <input
              type="checkbox"
              checked={form.webBlockedWithoutSandbox}
              disabled={free}
              onChange={(e) => set('webBlockedWithoutSandbox', e.target.checked)}
            />
            <span>
              <span className="title">No open web without sandbox</span>
              <br />
              <span className="hint">On: without a sandbox, Claude opens web pages only through an approval card, and Codex does not search the web.</span>
            </span>
          </label>
          {form.rights !== 'talk' && (
            <>
              <label className="switch-row">
                <input type="checkbox" checked={form.workFreely} onChange={(e) => set('workFreely', e.target.checked)} />
                <span>
                  <span className="title">Work freely</span>
                  <br />
                  <span className="hint">
                    On: the persona works without the sandbox and without approval cards, and may use the web; the two switches above
                    do not count meanwhile. Its commands run with your rights and reach every file you can. What its rights forbid
                    stays closed, and the file tools of Claude still get nothing in the data of the app. With “Supervisor approves”,
                    the supervisor decides in your place. Turning it off brings the cards back at the next step, the sandbox at the
                    next turn.
                  </span>
                </span>
              </label>
              <label className="switch-row">
                <input type="checkbox" checked={form.supervised} onChange={(e) => set('supervised', e.target.checked)} />
                <span>
                  <span className="title">Supervisor approves</span>
                  <br />
                  <span className="hint">
                    On: each approval card of the persona goes to the supervisor first. It allows what its rules allow; anything else
                    comes to you as a card, with one sentence from the supervisor on what the persona wants to do. Its model and its
                    rules are on the page Supervisor.
                  </span>
                </span>
              </label>
            </>
          )}
          <label className="switch-row">
            <input type="checkbox" checked={form.privateAccess} onChange={(e) => set('privateAccess', e.target.checked)} />
            <span>
              <span className="title">Allow the private folder</span>
              <br />
              <span className="hint">
                On: the persona may reach your private folder in the data of the app. Claude personas ask you before each access with
                their file tools, and in the Claude sandbox their commands may read it; OpenAI personas read it with commands and ask you
                before they change it. Off: it is locked like the rest of the data.
              </span>
            </span>
          </label>

          <div className="field">
            <span className="field-label">Always allowed commands</span>
            <RuleList
              rules={form.allowedCommands}
              empty={`None yet. “Always allow for ${form.name.trim() || 'this persona'}” on an approval card adds commands here.`}
              onChange={(rules) => set('allowedCommands', rules)}
            />
          </div>
        </>
      )}

      {!blackBox && (
        <>
          <div className="form-section">Profile</div>
          <div className="field">
            <label htmlFor="p-task">Task</label>
            <textarea id="p-task" rows={3} value={form.task} onChange={(e) => set('task', e.target.value)} placeholder="What does this persona do in the team?" />
          </div>
          <div className="field">
            <label htmlFor="p-expertise">Expertise</label>
            <textarea id="p-expertise" rows={3} value={form.expertise} onChange={(e) => set('expertise', e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="p-rules">Rules</label>
            <textarea
              id="p-rules"
              rows={4}
              value={form.rules}
              onChange={(e) => set('rules', e.target.value)}
              placeholder="Rules just for this persona, e.g. as a list with - at the start of each line."
            />
          </div>
        </>
      )}
      {persona && <MemoryFolders persona={persona} />}
      <div className="form-actions">
        {persona && onDelete && (
          <button className="btn danger" onClick={onDelete}>
            Delete
          </button>
        )}
        {persona && onClearMemory && (
          <button className="btn danger" onClick={onClearMemory}>
            Clear memory
          </button>
        )}
        <span className="left" />
        <button className="btn primary" onClick={submit} disabled={saving || !form.name.trim()}>
          {persona ? 'Save' : 'Create persona'}
        </button>
      </div>
    </div>
  )
}

/** The folders in which the persona keeps memories, one after the other; a click opens one in Explorer. */
function MemoryFolders({ persona }: { persona: Persona }) {
  const notice = useNotice()
  const [folders, setFolders] = useState<MemoryFolder[]>([])
  useEffect(() => {
    let live = true
    setFolders([])
    api.personas
      .memoryFolders(persona.id)
      .then((list) => live && setFolders(list))
      .catch((err) => live && notice.error(err))
    return () => {
      live = false
    }
  }, [persona.id, notice])
  const open = (folder: MemoryFolder) => {
    api.personas.openMemoryFolder(persona.id, folder.key).catch(notice.error)
  }
  return (
    <div className="field">
      <span className="field-label">Memory folders</span>
      <ul className="memory-folders" data-testid="memory-folders">
        {folders.map((folder) => {
          const label = `${folder.label}${folder.archived ? ' (archived)' : ''}`
          // Named without the path, which would hold words such as “personas”.
          return (
            <li key={folder.key}>
              <button type="button" className="memory-folder" aria-label={label} title="Open in Explorer" onClick={() => open(folder)}>
                <span className="memory-folder-label">{label}</span>
                <span className="path">data/{folder.path}</span>
              </button>
            </li>
          )
        })}
      </ul>
      <span className="hint">
        Its own memory and memory core, its memory for each topic and the memories of the rooms it kept notes in. A click opens the folder
        in Explorer.
      </span>
    </div>
  )
}
