import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CodexAccount } from '../../src/main/agents/codex/account'
import { codexFolder } from '../../src/main/agents/codex/binary'
import { codexArgs, codexEnv, codexSetup, lockedSandbox } from '../../src/main/agents/codex/config'
import { codexDenied } from '../../src/main/agents/codex/lock'
import { createFakeCodex, fakeCodexState } from '../../src/main/agents/codex/fake'
import { codexModels, modelLabel } from '../../src/main/agents/codex/models'
import { CodexClient, type CodexTransport, type SpawnCodex } from '../../src/main/agents/codex/rpc'
import { commandAllowed, commandText, commandTool, errorOf, suggestedRule } from '../../src/main/agents/codex/turn'
import { breakdown, limitLines, limitsFromSnapshot, reachedLimit, turnTokens, type CodexTokenUpdate } from '../../src/main/agents/codex/usage'
import { instructionsUpdate, sectionHashes, type PromptSection } from '../../src/main/agents/context'
import { defaultPersonaInput } from '../../src/main/store/personas'
import type { CodexStatus, Persona } from '../../src/shared/types'

function persona(changes: Partial<Persona> = {}): Persona {
  return { ...defaultPersonaInput('Nova'), provider: 'openai', id: 'nova', memoryPath: '', extra: '', ...changes }
}

describe('Codex setup', () => {
  it('maps rights and the sandbox switch to Codex', () => {
    expect(codexSetup(persona({ rights: 'talk' }), false)).toMatchObject({ sandbox: 'read-only', approvalPolicy: 'never', shell: false, web: false, sandboxed: false })
    expect(codexSetup(persona({ rights: 'read' }), false)).toMatchObject({ sandbox: 'read-only', approvalPolicy: 'never', shell: true, web: true, sandboxed: true })
    expect(codexSetup(persona({ rights: 'write' }), false)).toMatchObject({ sandbox: 'workspace-write', approvalPolicy: 'on-request', sandboxed: true })
    expect(codexSetup(persona({ rights: 'commands' }), false)).toMatchObject({ sandbox: 'workspace-write', approvalPolicy: 'on-request', web: true })
    expect(codexSetup(persona({ sandbox: false }), false)).toMatchObject({ sandbox: 'danger-full-access', approvalPolicy: 'untrusted', web: false, sandboxed: false })
    expect(codexSetup(persona({ sandbox: false, webBlockedWithoutSandbox: false }), false).web).toBe(true)
    // Working freely: no sandbox and the web search, but Codex still asks, and the app answers for you.
    expect(codexSetup(persona({ workFreely: true }), false)).toMatchObject({ sandbox: 'danger-full-access', approvalPolicy: 'untrusted', web: true, sandboxed: false })
    expect(codexSetup(persona({ workFreely: true, rights: 'talk' }), false)).toMatchObject({ shell: false, web: false })
    expect(codexSetup(persona(), true)).toMatchObject({ shell: false, web: false, blackBox: true, sandboxed: false })
  })

  it('turns off what the personas do not use, and more for a black box', () => {
    const args = codexArgs(codexSetup(persona(), false))
    expect(args[0]).toBe('app-server')
    const flags = args.filter((_, i) => args[i - 1] === '-c')
    expect(flags).toContain('forced_login_method="chatgpt"')
    expect(flags).toContain('cli_auth_credentials_store="auto"')
    expect(flags).toContain('analytics.enabled=false')
    expect(flags).toContain('features.memories=false')
    expect(flags).toContain('project_doc_max_bytes=0')
    expect(flags).toContain('web_search="live"')
    expect(flags).not.toContain('features.shell_tool=false')
    // On Windows, Codex isolates commands with MXC where Windows has it.
    expect(flags).toContain('features.prefer_mxc=true')
    // The app's tools are calls of their own, also for models that call tools only from scripts.
    expect(flags).toContain('features.code_mode.direct_only_tool_namespaces=["opergent"]')
    // Every approval comes to the app, none to the automatic review of Codex.
    expect(flags).toContain('approvals_reviewer="user"')
    expect(flags).toContain('features.guardian_approval=false')
    const box = codexArgs(codexSetup(persona(), true))
    expect(box).toContain('features.shell_tool=false')
    expect(box).toContain('features.view_image=false')
    expect(box).toContain('include_environment_context=false')
    expect(box).toContain('include_permissions_instructions=false')
    expect(box).toContain('web_search="disabled"')
  })

  it('gives Codex its own folder and no API keys', () => {
    const env = codexEnv({ PATH: '/bin', OPENAI_API_KEY: 'k', CODEX_API_KEY: 'k', OPENAI_BASE_URL: 'u', OPERGENT_X: '1', CODEX_HOME: '/elsewhere' }, '/data/codex')
    expect(env).toEqual({ PATH: '/bin', CODEX_HOME: '/data/codex' })
    // Also the secrets of other programs stay out, and a Claude sign-in token.
    const other = codexEnv({ PATH: '/bin', GITHUB_TOKEN: 'ghp', NPM_TOKEN: 'n', DB_PASSWORD: 'p', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01' }, '/data/codex')
    expect(other).toEqual({ PATH: '/bin', CODEX_HOME: '/data/codex' })
  })
})

describe('the lock in the Codex sandbox', () => {
  it('gives the paths no command may read as a permission profile with the rights of the setup', () => {
    expect(lockedSandbox(codexSetup(persona(), false), ['/base/data'])).toEqual({
      default_permissions: 'persona',
      permissions: { persona: { extends: ':workspace', filesystem: { '/base/data': 'deny' } } }
    })
    expect(lockedSandbox(codexSetup(persona({ rights: 'read' }), false), ['/x'])).toMatchObject({ permissions: { persona: { extends: ':read-only' } } })
  })

  it('locks links where they lead, skips what is missing and keeps what Codex runs from', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opergent-lock-'))
    try {
      const real = path.join(dir, 'elsewhere', 'data')
      const program = path.join(dir, 'app')
      await mkdir(real, { recursive: true })
      await mkdir(program)
      // Windows makes a junction, which needs no administrator rights.
      await symlink(real, path.join(dir, 'data'), process.platform === 'win32' ? 'junction' : 'dir')
      await mkdir(path.join(dir, 'appdata'))
      await writeFile(path.join(dir, 'appdata', 'Preferences'), '{}')
      const denied = await codexDenied({
        locked: [path.join(dir, 'data'), path.join(dir, 'missing'), path.join(dir, 'appdata'), program],
        program: [program],
        codexHome: null,
        open: null
      })
      expect(denied).toContain(path.join(dir, 'data'))
      expect(denied).toContain(real)
      expect(denied).toContain(path.join(dir, 'appdata'))
      expect(denied).not.toContain(path.join(dir, 'missing'))
      expect(denied).not.toContain(program)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('names no file the app keeps open, since MXC cannot start then', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opergent-lock-'))
    try {
      // The folder of the app in your user profile, with Electron's lock against a second start.
      const appData = path.join(dir, 'appdata')
      const home = path.join(appData, 'codex')
      await mkdir(path.join(home, 'tmp'), { recursive: true })
      await writeFile(path.join(appData, 'lockfile'), '')
      await writeFile(path.join(appData, 'Preferences'), '{}')
      await writeFile(path.join(home, 'auth.json'), '{}')
      const denied = await codexDenied({ locked: [appData], program: [], codexHome: home, open: null, inUse: [path.join(appData, 'lockfile')] })
      expect(denied).toContain(path.join(appData, 'Preferences'))
      expect(denied).toContain(path.join(home, 'auth.json'))
      expect(denied).not.toContain(path.join(appData, 'lockfile'))
      // Without it, the lock names the file like any other.
      expect(await codexDenied({ locked: [appData], program: [], codexHome: home, open: null })).toContain(path.join(appData, 'lockfile'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps only the folder of Codex readable in the program folder', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opergent-lock-'))
    try {
      const app = path.join(dir, 'app')
      const modules = path.join(app, 'node_modules')
      const codex = path.join(modules, '@openai', 'codex-win32-x64')
      const binary = path.join(codex, 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe')
      await mkdir(path.dirname(binary), { recursive: true })
      await writeFile(binary, '')
      await mkdir(path.join(modules, '@openai', 'codex'), { recursive: true })
      await mkdir(path.join(modules, 'react'))
      await mkdir(path.join(app, 'src'))
      await writeFile(path.join(app, 'package.json'), '{}')
      expect(codexFolder(binary)).toBe(codex)

      const denied = await codexDenied({ locked: [app], program: [codexFolder(binary)], codexHome: null, open: null })
      // Everything around Codex's folder is locked: the code of the app and the other packages.
      for (const locked of [path.join(app, 'src'), path.join(app, 'package.json'), path.join(modules, 'react'), path.join(modules, '@openai', 'codex')]) {
        expect(denied).toContain(locked)
      }
      // Codex's folder stays readable, and so do the folders on the way to it, of which only the names can be read.
      for (const open of [app, modules, path.join(modules, '@openai'), codex]) expect(denied).not.toContain(open)
      expect(denied.filter((p) => p.startsWith(codex))).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('Codex commands', () => {
  it('shows the command without the shell around it', () => {
    expect(commandText("/bin/bash -lc 'npm test'", [{ type: 'unknown', command: 'npm test' }])).toBe('npm test')
    expect(commandText("/bin/bash -lc 'echo '\\''hi'\\'' && ls'", [])).toBe("echo 'hi' && ls")
    expect(commandText('"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "Get-ChildItem"', [])).toBe('Get-ChildItem')
    expect(commandText('ls -la', null)).toBe('ls -la')
    expect(commandTool('"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "dir"')).toBe('PowerShell')
    expect(commandTool("/bin/bash -lc 'ls'")).toBe('Bash')
  })

  it('suggests “Always allow” for plain commands only', () => {
    expect(suggestedRule('Bash', ['npm', 'test'])).toBe('Bash(npm test:*)')
    expect(suggestedRule('Bash', ['/bin/bash', '-lc', 'echo hi && ls'])).toBeNull()
    expect(suggestedRule('PowerShell', ['powershell.exe', '-Command', 'dir'])).toBeNull()
    expect(suggestedRule('Bash', [])).toBeNull()
    expect(suggestedRule('Bash', 'npm test')).toBeNull()
  })

  it('lets rules allow plain commands, never chains', () => {
    const rules = ['Bash(npm test:*)', 'WebFetch(domain:example.com)']
    expect(commandAllowed(rules, 'Bash', 'npm test -- --watch')).toBe(true)
    expect(commandAllowed(rules, 'Bash', 'npm test && rm -rf x')).toBe(false)
    expect(commandAllowed(rules, 'Bash', 'npm test; ls')).toBe(false)
    expect(commandAllowed(rules, 'Bash', 'npm run build')).toBe(false)
    expect(commandAllowed(rules, 'PowerShell', 'npm test')).toBe(false)
  })

  it('sorts the errors Codex reports', () => {
    expect(errorOf({ message: 'expired', codexErrorInfo: 'unauthorized' }, 'x').kind).toBe('auth')
    expect(errorOf({ message: 'limit', codexErrorInfo: 'usageLimitExceeded' }, 'x').kind).toBe('rate-limit')
    expect(errorOf({ message: 'down', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 502 } } }, 'x')).toEqual({ kind: 'other', message: 'down' })
    expect(errorOf(null, 'fallback')).toEqual({ kind: 'other', message: 'fallback' })
  })
})

describe('Codex tokens and limits', () => {
  const total = (input: number, cached: number, output: number) => breakdown({ inputTokens: input, cachedInputTokens: cached, outputTokens: output, totalTokens: input + output })

  it('counts the tokens of a turn from the totals of the session', () => {
    const updates: CodexTokenUpdate[] = [
      // A resumed session first reports what it used before.
      { turnId: 'old', total: total(5000, 3000, 200), last: total(2500, 1500, 100), contextWindow: 272_000 },
      { turnId: 'new', total: total(7000, 4500, 260), last: total(2000, 1500, 60), contextWindow: 272_000 }
    ]
    expect(turnTokens(updates, 'new')).toEqual({ input: 500, output: 60, cache: 1500, context: 2060, contextWindow: 272_000 })
    expect(turnTokens(updates, null)).toBeNull()
    expect(turnTokens([updates[1]], 'new')).toMatchObject({ input: 2500, output: 260, cache: 4500 })
  })

  it('reads the windows of a rate limit snapshot by their length', () => {
    const limits = limitsFromSnapshot({
      limitId: 'codex',
      primary: { usedPercent: 21.4, windowDurationMins: 300, resetsAt: 1_800_000_000 },
      secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1_800_500_000 }
    })
    expect(limits.fiveHour).toEqual({ used: 21.4, resetsAt: new Date(1_800_000_000_000).toISOString() })
    expect(limits.weekly?.used).toBe(100)
    expect(limitsFromSnapshot({ limitId: 'other-model', primary: { usedPercent: 5, windowDurationMins: 300 } })).toEqual({})
    expect(limitsFromSnapshot({ primary: null, secondary: null })).toEqual({})
    expect(reachedLimit(limits)).toEqual({ label: 'weekly limit', resetsAt: limits.weekly?.resetsAt })
    expect(reachedLimit({ fiveHour: { used: 50, resetsAt: '' } })).toBeNull()
    expect(limitLines(limits, () => 'soon')).toEqual(['5-hour limit: 21 % used, resets soon', 'weekly limit: 100 % used, reached, resets soon'])
  })
})

describe('instructions of a Codex session', () => {
  const sections: PromptSection[] = [
    { key: 'Opergent chatroom', title: 'Opergent chatroom', text: '# Opergent chatroom\n\nYou are Nova.' },
    { key: 'Your persona', title: 'Your persona', text: '## Your persona\n\nName: Nova' },
    { key: 'Decisions in this topic', title: 'Decisions in this topic', text: '## Decisions in this topic\n\nWe use React.' }
  ]

  it('names only the parts that changed or went away', () => {
    const before = sectionHashes(sections)
    expect(instructionsUpdate(before, sections)).toBeNull()
    const changed = [sections[0], { ...sections[2], text: '## Decisions in this topic\n\nWe use Vue.' }]
    const update = instructionsUpdate(before, changed) ?? ''
    expect(update).toContain('Your instructions changed since your last turn.')
    expect(update).toContain('We use Vue.')
    expect(update).not.toContain('You are Nova.')
    expect(update).toContain('These parts no longer apply: “Your persona”.')
    expect(instructionsUpdate(null, sections)).toContain('Name: Nova')
  })
})

describe('Codex connection', () => {
  it('answers requests, notifications and questions of Codex over JSON lines', async () => {
    const sent: string[] = []
    let deliver: (line: string) => void = () => undefined
    let exit: (info: { code: number | null; stderr: string }) => void = () => undefined
    const transport: CodexTransport = {
      send: (line) => sent.push(line),
      onLine: (callback) => (deliver = callback),
      onExit: (callback) => (exit = callback),
      kill: () => exit({ code: 1, stderr: '\x1b[31mERROR\x1b[0m something broke' })
    }
    const client = new CodexClient(transport)
    const notes: string[] = []
    client.onNotification((method) => notes.push(method))
    client.onRequest(async (method) => ({ decision: method === 'approve' ? 'accept' : 'decline' }))
    const answer = client.request<{ ok: boolean }>('thread/start', { cwd: '/' })
    expect(JSON.parse(sent[0])).toEqual({ id: 1, method: 'thread/start', params: { cwd: '/' } })
    deliver(JSON.stringify({ id: 1, result: { ok: true } }))
    expect(await answer).toEqual({ ok: true })
    deliver(JSON.stringify({ method: 'turn/started', params: {} }))
    deliver('not json')
    expect(notes).toEqual(['turn/started'])
    deliver(JSON.stringify({ id: 7, method: 'approve', params: {} }))
    await new Promise((r) => setTimeout(r, 0))
    expect(JSON.parse(sent[1])).toEqual({ id: 7, result: { decision: 'accept' } })
    const failing = client.request('thread/resume', {})
    deliver(JSON.stringify({ id: 2, error: { code: -32600, message: 'no rollout found' } }))
    await expect(failing).rejects.toMatchObject({ message: 'no rollout found', code: -32600 })
    const pending = client.request('turn/start', {})
    client.close()
    await expect(pending).rejects.toThrow('Codex stopped (exit code 1): ERROR something broke')
  })
})

describe('ChatGPT sign-in', () => {
  function account(platform: NodeJS.Platform = 'linux', state = fakeCodexState({ signedIn: false, sandboxReady: false })) {
    const changes: CodexStatus[] = []
    const opened: string[] = []
    const acc = new CodexAccount({
      spawn: createFakeCodex(state),
      env: () => ({}),
      cwd: '/tmp',
      version: '0.0.0',
      platform,
      openUrl: async (url) => void opened.push(url),
      onChange: (status) => changes.push(status)
    })
    return { acc, changes, opened, state }
  }

  it('signs in through the browser and out again, without the email address', async () => {
    const { acc, changes, opened } = account()
    expect(await acc.status()).toMatchObject({ installed: true, signedIn: false, sandbox: 'not-needed' })
    const started = await acc.startSignIn()
    expect(started.signingIn).toBe(true)
    expect(opened).toEqual(['https://auth.example.invalid/sign-in'])
    const done = await new Promise<CodexStatus>((resolve) => {
      const timer = setInterval(() => {
        const last = changes.at(-1)
        if (last?.signedIn) {
          clearInterval(timer)
          resolve(last)
        }
      }, 10)
    })
    expect(done).toMatchObject({ signedIn: true, plan: 'plus', signingIn: false, error: '' })
    expect(JSON.stringify(done)).not.toContain('@')
    expect(await acc.signOut()).toMatchObject({ signedIn: false })
  })

  it('cancels a sign-in that waits for the browser', async () => {
    const { acc } = account('linux', fakeCodexState({ signedIn: false }))
    await acc.startSignIn()
    await acc.cancelSignIn()
    await new Promise((r) => setTimeout(r, 400))
    expect(await acc.status()).toMatchObject({ signedIn: false, signingIn: false, error: '' })
  })

  it('sets up the sandbox on Windows', async () => {
    const { acc, state } = account('win32')
    expect(await acc.status()).toMatchObject({ sandbox: 'not-set-up', sandboxMode: '' })
    // Without administrator rights, then with them: only the latter keeps commands from the locked folders.
    expect(await acc.setUpSandbox('unelevated')).toMatchObject({ sandbox: 'ready', sandboxMode: 'unelevated', settingUp: false, error: '' })
    expect(await acc.setUpSandbox('elevated')).toMatchObject({ sandbox: 'ready', sandboxMode: 'elevated', settingUp: false, error: '' })
    expect(state.sandboxReady).toBe(true)
  })

  it('uses the isolation of Windows itself (MXC) without a setup, and asks once', async () => {
    const state = fakeCodexState({ signedIn: false, sandboxReady: false, mxc: true })
    let started = 0
    const fake = createFakeCodex(state)
    const acc = new CodexAccount({
      spawn: (options) => {
        started++
        return fake(options)
      },
      env: () => ({}),
      cwd: '/tmp',
      version: '0.0.0',
      platform: 'win32',
      openUrl: async () => undefined,
      onChange: () => undefined
    })
    expect(await acc.status()).toMatchObject({ sandbox: 'ready', sandboxMode: 'mxc' })
    expect(await acc.mxc()).toBe(true)
    await acc.status()
    // Two calls for the status and one for the check, which is not asked again.
    expect(started).toBe(3)
    // Without MXC, the check finds nothing set up in its new folder, even when the sandbox of the app is.
    const without = account('win32', fakeCodexState({ sandboxReady: true, sandboxMode: 'unelevated' })).acc
    expect(await without.status()).toMatchObject({ sandbox: 'ready', sandboxMode: 'unelevated' })
    expect(await without.mxc()).toBe(false)
    expect(await account('linux', fakeCodexState({ mxc: true })).acc.mxc()).toBe(false)
  })

  it('says when Codex is missing', async () => {
    const acc = new CodexAccount({ spawn: null, env: () => ({}), cwd: '/tmp', version: '0', platform: 'linux', openUrl: async () => undefined, onChange: () => undefined })
    expect(await acc.status()).toMatchObject({ installed: false })
    expect(await acc.models()).toBeNull()
  })
})

describe('Codex models', () => {
  it('takes names, efforts and defaults from the list of Codex', () => {
    const effort = (reasoningEffort: string) => ({ reasoningEffort, description: '' })
    const models = codexModels([
      { id: 'a', model: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', hidden: false, supportedReasoningEfforts: ['low', 'medium', 'max', 'ultra'].map(effort), defaultReasoningEffort: 'low' },
      { id: 'b', model: 'gpt-6.2-sol', displayName: 'Again', hidden: false, supportedReasoningEfforts: [], defaultReasoningEffort: 'low' },
      { id: 'c', model: 'secret', displayName: 'Secret', hidden: true, supportedReasoningEfforts: [effort('low')], defaultReasoningEffort: 'low' },
      { id: 'gpt-5.5', model: '', displayName: '', supportedReasoningEfforts: [effort('high'), effort('low')], defaultReasoningEffort: 'ultra', upgrade: 'gpt-6.2-sol' },
      { id: 'd', model: 'gpt-6-luna', displayName: 'GPT-6-Luna', upgrade: 'gpt-6-luna', supportedReasoningEfforts: [effort('low')], defaultReasoningEffort: 'low' },
      null
    ])
    // Models Codex leaves out of its own list come last, marked; one with a newer model recommended is “(older)”.
    expect(models).toEqual([
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', efforts: ['low', 'medium', 'max'], defaultEffort: 'low' },
      { id: 'gpt-5.5', name: 'gpt-5.5 (older)', efforts: ['low', 'high'], defaultEffort: 'low' },
      { id: 'gpt-6-luna', name: 'GPT-6 Luna', efforts: ['low'], defaultEffort: 'low' },
      { id: 'secret', name: 'Secret', efforts: ['low'], defaultEffort: 'low', more: true }
    ])
    expect(modelLabel('GPT-6.1 Terra')).toBe('GPT-6.1 Terra')
    expect(modelLabel('GPT-5.5')).toBe('GPT-5.5')
  })

  it('asks Codex once, page by page, and again after a new sign-in', async () => {
    const state = fakeCodexState()
    const fake = createFakeCodex(state)
    let started = 0
    const spawn: SpawnCodex = (options) => {
      started++
      return fake(options)
    }
    const told: string[][] = []
    const acc = new CodexAccount({
      spawn,
      env: () => ({}),
      cwd: '/tmp',
      version: '0.0.0',
      platform: 'linux',
      openUrl: async () => undefined,
      onChange: () => undefined,
      onModels: (models) => told.push(models.map((m) => m.name))
    })
    const [first, second] = await Promise.all([acc.models(), acc.models()])
    expect(first?.map((m) => m.id)).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.5', 'codex-review'])
    expect(first?.find((m) => m.id === 'codex-review')?.more).toBe(true)
    expect(second).toBe(first)
    expect(told).toEqual([['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.1 Terra', 'GPT-6 Luna', 'GPT-5.5 (older)', 'Codex Review']])
    expect(first?.[0]).toMatchObject({ efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' })
    expect(started).toBe(1)
    await acc.models()
    expect(started).toBe(1)
    // Signed out: the list is asked for again.
    await acc.status()
    await acc.signOut()
    await acc.models()
    expect(told).toHaveLength(2)
    // The check for new models asks anew within the half hour, and the list it gets holds from then on.
    const fresh = await acc.freshModels()
    expect(fresh.map((m) => m.id)).toContain('gpt-6.2-astra')
    expect(told).toHaveLength(3)
    expect(await acc.models()).toBe(fresh)
  })

  it('says why the check for new models gets no list from Codex', async () => {
    const missing = new CodexAccount({ spawn: null, env: () => ({}), cwd: '/tmp', version: '0', platform: 'linux', openUrl: async () => undefined, onChange: () => undefined })
    await expect(missing.freshModels()).rejects.toThrow('Codex is missing.')
  })
})
