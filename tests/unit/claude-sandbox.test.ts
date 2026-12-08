import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { QueryFn } from '../../src/main/agents/claude'
import { AgentEngine } from '../../src/main/agents/engine'
import { createFakeQuery } from '../../src/main/agents/fake'
import { createFakeWsl, FAKE_WSL_CLAUDE, FAKE_WSL_HOME, fakeWslState } from '../../src/main/agents/wsl/fake'
import {
  allowedDomains,
  DELETE_RULES,
  isDeleteCommand,
  sandboxOptions,
  wslEnv,
  wslExe,
  wslSpawner,
  wslStartArgs,
  type SandboxCheck,
  type SandboxHost
} from '../../src/main/agents/wsl/launch'
import {
  hostInput,
  linuxLockReason,
  linuxToolPaths,
  mountedPathMap,
  toLinuxPath,
  toWindowsPath,
  windowsPathMap,
  type LinuxPlace
} from '../../src/main/agents/wsl/paths'
import { ClaudeSandbox, interopOff, mergeWslConf, parseProbe, PROBE_SCRIPT } from '../../src/main/agents/wsl/setup'
import { readSession } from '../../src/main/store/sessions'
import { defaultPersonaInput } from '../../src/main/store/personas'
import { Store } from '../../src/main/store/store'
import type { ClaudeSandboxStatus, LiveTurn, LogEntry } from '../../src/shared/types'

const VERSION = '2.1.333'

describe('paths between Windows and Linux', () => {
  it('turns drive paths into the paths of WSL and back', () => {
    expect(toLinuxPath('C:\\Users\\Alex\\Work')).toBe('/mnt/c/Users/Alex/Work')
    expect(toLinuxPath('d:/Data/x.txt')).toBe('/mnt/d/Data/x.txt')
    expect(toLinuxPath('\\\\?\\E:\\Long\\path')).toBe('/mnt/e/Long/path')
    expect(toLinuxPath('C:\\')).toBe('/mnt/c')
    // A network folder and a relative path are out of reach.
    expect(toLinuxPath('\\\\server\\share\\x')).toBeNull()
    expect(toLinuxPath('Work\\x')).toBeNull()
    expect(toWindowsPath('/mnt/c/Users/Alex/Work')).toBe('C:\\Users\\Alex\\Work')
    expect(toWindowsPath('/mnt/c')).toBe('C:\\')
    expect(toWindowsPath('/mnt/c/Users/../Windows')).toBe('C:\\Windows')
    expect(toWindowsPath('/home/box/.claude')).toBeNull()
    expect(toWindowsPath('/mnt/wsl/x')).toBeNull()
    expect(windowsPathMap('Opergent').linuxOnly('/home/box/.claude/')).toBe('\\\\wsl.localhost\\Opergent\\home\\box\\.claude')
  })

  const place: LinuxPlace = { map: windowsPathMap('Opergent'), cwd: '/mnt/c/Work', home: '/home/box' }

  it('gives the app the Windows paths of a file tool, and marks paths only in Linux', () => {
    expect(hostInput('Read', { file_path: '/mnt/c/Work/a.txt' }, place)).toEqual({ input: { file_path: 'C:\\Work\\a.txt' }, linuxOnly: false })
    // Relative paths count from the work folder on both sides and stay as they are.
    expect(hostInput('Edit', { file_path: 'src/a.ts', old_string: 'x' }, place)).toEqual({
      input: { file_path: 'src/a.ts', old_string: 'x' },
      linuxOnly: false
    })
    expect(hostInput('Read', { file_path: '~/.bashrc' }, place)).toEqual({
      input: { file_path: '\\\\wsl.localhost\\Opergent\\home\\box\\.bashrc' },
      linuxOnly: true
    })
    expect(hostInput('Glob', { pattern: '/mnt/d/Data/**/*.md' }, place).input).toEqual({ pattern: 'D:\\Data/**/*.md' })
    expect(hostInput('Grep', { pattern: 'TODO', path: '/etc' }, place)).toEqual({
      input: { pattern: 'TODO', path: '\\\\wsl.localhost\\Opergent\\etc' },
      linuxOnly: true
    })
  })

  it('knows every Linux path a tool reaches', () => {
    expect(linuxToolPaths('Read', { file_path: 'notes.txt' }, place)).toEqual(['/mnt/c/Work/notes.txt'])
    expect(linuxToolPaths('Glob', { pattern: '../other/**' }, place)).toEqual(['/mnt/c/other'])
    expect(linuxToolPaths('Grep', { pattern: 'x', path: '/mnt/c', glob: '~/.claude/*' }, place)).toEqual(['/mnt/c', '/home/box/.claude'])
    expect(linuxToolPaths('Glob', { pattern: '*.ts' }, place)).toEqual(['/mnt/c/Work'])
  })

  it('locks the folder of Claude Code in Linux and searches over all drives', () => {
    expect(linuxLockReason('Read', ['/home/box/.claude/.credentials.json'], '/home/box')).toContain('No AI may read or change files there')
    expect(linuxLockReason('Read', ['/home/box/.claude.json'], '/home/box')).toContain('folder of Claude Code in the sandbox')
    expect(linuxLockReason('Read', ['/root/.claude/x'], '/home/box')).toContain('folder of Claude Code in the sandbox')
    expect(linuxLockReason('Grep', ['/home'], '/home/box')).toContain('This search would go through the folder of Claude Code')
    expect(linuxLockReason('Glob', ['/mnt'], '/home/box')).toContain('all drives of this computer')
    expect(linuxLockReason('Read', ['/home/box/notes.txt'], '/home/box')).toBeNull()
    expect(linuxLockReason('Read', ['/home'], '/home/box')).toBeNull()
  })
})

describe('the start of Claude Code in the sandbox', () => {
  it('starts wsl.exe of WSL itself, never the stand-in in System32', () => {
    expect(wslExe({ ProgramFiles: 'C:\\Program Files' })).toBe('C:\\Program Files\\WSL\\wsl.exe')
    expect(wslExe({ ProgramW6432: 'D:\\Programs', ProgramFiles: 'C:\\Program Files (x86)' })).toBe('D:\\Programs\\WSL\\wsl.exe')
  })

  it('passes only the variables of Claude Code to Linux, never the Windows PATH', () => {
    const env = wslEnv({
      PATH: 'C:\\Windows\\System32',
      USERPROFILE: 'C:\\Users\\Alex',
      WSLENV: 'PATH/l',
      ANTHROPIC_API_KEY: 'sk-ant-test',
      CLAUDE_CODE_ENTRYPOINT: 'sdk-ts',
      CLAUDE_AGENT_SDK_VERSION: '0.3.333',
      CLAUDE_CODE_TMPDIR: 'C:\\Temp',
      CLAUDE_CODE_PROMPT_CACHE_TTL: '1h',
      DISABLE_TELEMETRY: '1',
      HOME: 'C:\\Users\\Alex'
    })
    const forwarded = env.WSLENV?.split(':') ?? []
    expect(forwarded).toEqual(
      expect.arrayContaining([
        'ANTHROPIC_API_KEY/u',
        'CLAUDE_CODE_ENTRYPOINT/u',
        'CLAUDE_AGENT_SDK_VERSION/u',
        'CLAUDE_CODE_PROMPT_CACHE_TTL/u',
        'DISABLE_TELEMETRY/u',
        'DISABLE_AUTOUPDATER/u'
      ])
    )
    // A Windows path means nothing in Linux; PATH, HOME and the rest stay in Windows.
    expect(forwarded.some((entry) => /^(PATH|HOME|USERPROFILE|CLAUDE_CODE_TMPDIR)\//.test(entry))).toBe(false)
    expect(env.DISABLE_AUTOUPDATER).toBe('1')
    expect(env.WSL_UTF8).toBe('1')
    // The key goes over the environment, not on the command line.
    expect(env.ANTHROPIC_API_KEY).toBe('sk-ant-test')
  })

  it('starts Claude Code in the work folder in Linux, without a shell', () => {
    expect(wslStartArgs('Opergent', '/mnt/c/Work', FAKE_WSL_CLAUDE, ['--output-format=stream-json'])).toEqual([
      '-d',
      'Opergent',
      '--cd',
      '/mnt/c/Work',
      '--exec',
      FAKE_WSL_CLAUDE,
      '--output-format=stream-json'
    ])
    const started: { exe: string; args: string[]; env: Record<string, string | undefined> }[] = []
    const spawn = wslSpawner({
      exe: 'C:\\Program Files\\WSL\\wsl.exe',
      distro: 'Opergent',
      map: windowsPathMap('Opergent'),
      spawn: ((exe: string, args: string[], options: { env: Record<string, string | undefined> }) => {
        started.push({ exe, args, env: options.env })
        return {} as never
      }) as never
    })
    spawn({ command: FAKE_WSL_CLAUDE, args: ['--verbose'], cwd: 'C:\\Work', env: { PATH: 'C:\\Windows' }, signal: new AbortController().signal })
    expect(started[0].exe).toBe('C:\\Program Files\\WSL\\wsl.exe')
    expect(started[0].args).toEqual(['-d', 'Opergent', '--cd', '/mnt/c/Work', '--exec', FAKE_WSL_CLAUDE, '--verbose'])
    expect(started[0].env.WSLENV).toBe('DISABLE_AUTOUPDATER/u')
    expect(() =>
      spawn({ command: FAKE_WSL_CLAUDE, args: [], cwd: '\\\\server\\share', env: {}, signal: new AbortController().signal })
    ).toThrow('Linux sees only the drives of this computer')
  })

  it('knows the commands that delete', () => {
    for (const command of [
      'rm notes.txt',
      'rm -rf build',
      'rmdir old',
      'unlink a',
      'shred -u secret.txt',
      'echo done && rm x',
      'ls; rm x',
      'FORCE=1 rm x',
      'git clean -fdx',
      'git rm --cached a',
      'git reset --hard',
      'git reset -q --hard HEAD~1',
      'find . -name "*.log" -delete'
    ]) {
      expect(isDeleteCommand(command), command).toBe(true)
    }
    for (const command of ['ls -la', 'firmware --list', 'git reset HEAD~1', 'echo rm', 'grep -r "rm " .', 'find . -name x', 'npm run remove']) {
      expect(isDeleteCommand(command), command).toBe(false)
    }
    expect(DELETE_RULES).toContain('Bash(rm *)')
    expect(DELETE_RULES).toContain('Bash(find * -delete *)')
  })

  it('takes the allowed sites from the web rules of the topic', () => {
    expect(allowedDomains(['WebFetch(domain:example.com)', 'Bash(npm test:*)', 'WebFetch(domain: docs.example.org )', 'WebFetch', 'WebSearch'])).toEqual([
      'example.com',
      'docs.example.org'
    ])
  })

  it('builds a sandbox that reads and writes only the work folder and reaches only the allowed sites', () => {
    const { sandbox, settings } = sandboxOptions({
      work: '/mnt/c/Work',
      privateFolder: '/mnt/c/Data/private',
      locked: ['/mnt/c/Data/app', '/mnt/c/Work/chat-copy'],
      allowRules: ['Bash(npm test:*)', 'WebFetch(domain:example.com)']
    })
    expect(sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false })
    expect(sandbox.filesystem?.denyRead).toEqual(['/mnt', '/home', '/root', '/mnt/c/Work/chat-copy'])
    expect(sandbox.filesystem?.allowRead).toEqual(['/mnt/c/Work', '/mnt/c/Data/private'])
    // A copy of the chat inside the work folder stays closed to commands.
    expect(sandbox.filesystem?.denyWrite).toEqual(['/mnt/c/Work/chat-copy'])
    expect(sandbox.network?.allowedDomains).toEqual(['example.com'])
    const permissions = (settings as { permissions: { allow: string[]; ask: string[]; deny: string[] } }).permissions
    expect(permissions.allow).toEqual(['Bash(npm test:*)', 'WebFetch(domain:example.com)'])
    expect(permissions.ask).toEqual(DELETE_RULES)
    expect(permissions.deny).toEqual(
      expect.arrayContaining(['Read(//mnt/c/Data/app)', 'Read(//mnt/c/Data/app/**)', 'Edit(//mnt/c/Data/app/**)', 'Read(~/.claude/**)', 'Edit(~/.claude.json*)'])
    )
  })
})

describe('setting up the sandbox', () => {
  it('reads what the probe found', () => {
    const output = [
      'opergent-probe=1',
      'user=box',
      'uid=1000',
      'home=/home/box',
      'kernel=6.6.87.2-microsoft-standard-WSL2',
      'bwrap=1',
      'socat=0',
      `claude=${FAKE_WSL_CLAUDE}`,
      'claude_version=2.1.333 (Claude Code)',
      'pending=0',
      'conf<<',
      '[boot]',
      'systemd=true',
      '',
      '>>conf',
      ''
    ].join('\r\n')
    expect(parseProbe(output)).toEqual({
      user: 'box',
      uid: 1000,
      home: '/home/box',
      kernel: '6.6.87.2-microsoft-standard-WSL2',
      bwrap: true,
      socat: false,
      claudePath: FAKE_WSL_CLAUDE,
      claudeVersion: '2.1.333',
      // The file as it is, with its last line break.
      conf: '[boot]\nsystemd=true\n',
      pending: false
    })
    expect(parseProbe('Error: 0x80370102')).toBeNull()
    expect(PROBE_SCRIPT).toContain('opergent-probe=1')
  })

  it('switches off Windows programs in wsl.conf and keeps every other setting', () => {
    expect(interopOff('')).toBe(false)
    expect(mergeWslConf('')).toBe('[interop]\nenabled=false\nappendWindowsPath=false\n')
    const merged = mergeWslConf('[boot]\r\nsystemd=true\r\n\r\n[interop]\r\nenabled = true # mine\r\n\r\n[user]\r\ndefault=box\r\n')
    expect(merged).toBe('[boot]\nsystemd=true\n\n[interop]\nappendWindowsPath=false\nenabled=false\n\n[user]\ndefault=box\n')
    expect(interopOff(merged)).toBe(true)
    expect(interopOff('[interop]\nenabled=false\n')).toBe(false)
    expect(interopOff('[Interop]\nEnabled=false\nappendWindowsPath = false # no PATH\n')).toBe(true)
  })

  function makeSandbox(start: string, version = VERSION, supported = true) {
    const state = fakeWslState(start, version)
    const wsl = createFakeWsl(state, { delayMs: 1 })
    const changes: ClaudeSandboxStatus[] = []
    const opened: string[] = []
    const sandbox = new ClaudeSandbox({
      supported,
      distro: 'Opergent',
      run: wsl.run,
      start: wsl.start,
      spawnTurn: () => {
        throw new Error('No Claude Code in the tests')
      },
      map: mountedPathMap('/mnt/host'),
      version,
      openUrl: async (url) => {
        opened.push(url)
      },
      onChange: (status) => changes.push(status)
    })
    return { sandbox, state, changes, opened }
  }

  it('offers nothing where the app has no WSL', async () => {
    const { sandbox } = makeSandbox('ready', VERSION, false)
    expect(sandbox.supported).toBe(false)
    expect((await sandbox.status()).supported).toBe(false)
    expect(await sandbox.check()).toEqual({ state: 'missing' })
  })

  it('tells what is missing before WSL and “Opergent” are there', async () => {
    const none = makeSandbox('missing-wsl').sandbox
    expect(await none.status()).toMatchObject({ supported: true, wsl: false, distro: 'missing', setUp: false, ready: false })
    expect(await none.check()).toEqual({ state: 'missing' })
    const noDistro = makeSandbox('missing').sandbox
    expect(await noDistro.status()).toMatchObject({ wsl: true, distro: 'missing', setUp: false })
    const after = await noDistro.setUp()
    expect(after.error).toContain('First install WSL and the Linux “Opergent”')
    expect(after.steps).toEqual([])
  })

  it('sets up the sandbox step by step and then starts turns there', async () => {
    const { sandbox, state, changes } = makeSandbox('not-set-up')
    expect(await sandbox.status()).toMatchObject({ wsl: true, distro: 'ready', tools: false, windowsOff: false, claudeVersion: '', setUp: false })
    expect(await sandbox.check()).toEqual({ state: 'missing' })
    const done = await sandbox.setUp()
    expect(done).toMatchObject({ setUp: true, ready: true, tools: true, windowsOff: true, claudeVersion: VERSION, problem: '', error: '' })
    expect(done.steps.map((step) => [step.label, step.state])).toEqual([
      ['Install bubblewrap and socat in “Opergent” (as root there)', 'done'],
      ['Switch off Windows programs in “Opergent”', 'done'],
      [`Install Claude Code ${VERSION}`, 'done'],
      ['Restart “Opergent”', 'done'],
      ['Check the sandbox', 'done']
    ])
    // Settings saw each step run.
    expect(changes.some((status) => status.settingUp && status.steps[2]?.state === 'running')).toBe(true)
    // The other settings of wsl.conf stay; the restart took the change.
    expect(state.conf).toBe('[boot]\nsystemd=true\n\n[interop]\nenabled=false\nappendWindowsPath=false\n')
    expect(state.pending).toBe(false)
    const check = (await sandbox.check()) as Extract<SandboxCheck, { state: 'ready' }>
    expect(check.state).toBe('ready')
    expect(check.launch.home).toBe(FAKE_WSL_HOME)
    expect(check.launch.claudePath).toBe(FAKE_WSL_CLAUDE)
    expect(await check.launch.realPaths(['/mnt/host/a', '/home/box/b'])).toEqual(['/mnt/host/a', '/home/box/b'])
  })

  it('asks for an update when Claude Code in Linux has another version, and never runs the old one', async () => {
    const { sandbox } = makeSandbox('outdated')
    const status = await sandbox.status()
    expect(status).toMatchObject({ setUp: true, ready: false, claudeVersion: '2.1.300' })
    expect(status.problem).toContain('has version 2.1.300, and the app needs 2.1.333')
    expect(await sandbox.check()).toMatchObject({ state: 'broken', problem: expect.stringContaining('Click “Update”') })
    const updated = await sandbox.setUp()
    expect(updated).toMatchObject({ ready: true, claudeVersion: VERSION })
    // Only Claude Code had something to do.
    expect(updated.steps.map((step) => step.state)).toEqual(['done', 'done', 'done', 'done', 'done'])
  })

  /** Waits until the sign-in that runs has ended. */
  async function signInEnded(sandbox: ClaudeSandbox): Promise<ClaudeSandboxStatus> {
    const until = Date.now() + 5000
    let status = await sandbox.status()
    while (status.signingIn && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      status = await sandbox.status()
    }
    return status
  }

  it('signs in Claude Code in Linux with the code of the sign-in page, and opens the page itself', async () => {
    const { sandbox, opened } = makeSandbox('not-set-up')
    await sandbox.setUp()
    expect((await sandbox.status()).signedIn).toBe(false)
    expect((await sandbox.sendCode('stand-in#code')).error).toContain('No sign-in is waiting for a code')
    const waiting = await sandbox.signIn()
    expect(waiting).toMatchObject({ signingIn: true, codeSent: false })
    // Linux cannot open the browser of Windows: the app opens the page.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(opened).toEqual(['https://claude.ai/oauth/authorize?stand-in=1'])
    // Only one line in the form of a code goes on to Claude Code.
    expect((await sandbox.sendCode('just words')).error).toContain('does not look like the full code')
    expect((await sandbox.sendCode('abc#def\nauth logout')).error).toContain('does not look like the full code')
    const sent = await sandbox.sendCode('  stand-in#code  ')
    expect(sent).toMatchObject({ signingIn: true, codeSent: true, error: '' })
    expect(await signInEnded(sandbox)).toMatchObject({ signedIn: true, method: 'subscription', plan: 'max', signingIn: false, codeSent: false })
    expect((await sandbox.signOut()).signedIn).toBe(false)
    sandbox.close()
  })

  it('says so when Claude Code refuses the code', async () => {
    const { sandbox } = makeSandbox('ready')
    await sandbox.status()
    await sandbox.signOut()
    await sandbox.signIn()
    await sandbox.sendCode('old#code')
    const status = await signInEnded(sandbox)
    expect(status).toMatchObject({ signedIn: false, signingIn: false })
    expect(status.error).toContain("The sign-in did not finish: Couldn't log in: That code wasn't accepted.")
    sandbox.close()
  })
})

// ---------------------------------------------------------------- the engine

let base: string
let store: Store
let engine: AgentEngine
let topicId: string
let sessions: Set<string>
let options: Options[]
let place: 'missing' | 'ready' | 'broken'
let map = mountedPathMap('/mnt/host')
/** Links that commands made in Linux, which Windows cannot follow: Linux path → where it leads. */
let links: Record<string, string>

const host: SandboxHost = {
  check: async () => {
    if (place === 'missing') return { state: 'missing' }
    if (place === 'broken') return { state: 'broken', problem: 'Claude Code in the sandbox has version 2.1.300, and the app needs 2.1.333.' }
    return {
      state: 'ready',
      launch: {
        map,
        home: FAKE_WSL_HOME,
        claudePath: FAKE_WSL_CLAUDE,
        spawn: () => {
          throw new Error('No Claude Code in the tests')
        },
        realPaths: async (paths) => paths.map((p) => links[p] ?? p)
      }
    }
  }
}

async function waitFor<T>(check: () => T | undefined | null | false, what: string, timeout = 5000): Promise<T> {
  const until = Date.now() + timeout
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

const idle = () => waitFor(() => engine.status().running === 0, 'the turns to end')
const log = (): Promise<LogEntry[]> => store.readLog(topicId, 'main', 500)
const card = () => waitFor(() => engine.liveTurns().find((t) => t.approvals.length > 0), 'an approval card') as Promise<LiveTurn>
const answers = async () => (await log()).filter((e) => e.kind === 'message' && e.author === 'mira').map((e) => e.text)
const notes = async () => (await log()).filter((e) => e.kind === 'system').map((e) => e.text)
const lastOptions = () => options[options.length - 1]

async function post(text: string): Promise<void> {
  await store.postUserMessage(topicId, 'main', text)
  await engine.onUserPost(topicId, 'main', text)
}

/** Answers the open card and waits for the turn to end. */
async function answer(choice: 'allow' | 'always' | 'deny'): Promise<void> {
  const turn = await card()
  await engine.decide(turn.id, turn.approvals[0].id, choice)
  await idle()
}

describe('turns in the Claude sandbox', () => {
  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'opergent-claude-sandbox-'))
    store = new Store(base)
    await store.init()
    await store.saveSettings({ userName: 'Alex' })
    // Mira may run commands and has the sandbox switch on, as every new persona.
    await store.createPersona({ ...defaultPersonaInput('Mira'), task: 'Architect' })
    const topic = await store.createTopic({ title: 'Website relaunch', description: '', participants: ['mira'] })
    topicId = topic.id
    await store.openTopic(topicId)
    sessions = new Set()
    options = []
    place = 'ready'
    map = mountedPathMap('/mnt/host')
    links = {}
    const fake = createFakeQuery({ sessions, delayMs: 1 })
    const query: QueryFn = (params) => {
      if (params.options) options.push(params.options)
      return fake(params)
    }
    engine = new AgentEngine({
      store,
      loadQuery: async () => query,
      env: () => ({}),
      apiKey: async () => null,
      claudeSandbox: host,
      onEvent: () => undefined,
      onStatus: () => undefined
    })
  })

  afterEach(async () => {
    engine.shutdown()
    await rm(base, { recursive: true, force: true })
  })

  it('starts Claude Code in Linux with the sandbox, and runs commands there without a card', async () => {
    await post('run a command')
    await idle()
    expect(await answers()).toEqual(['The command printed hello.'])
    expect(engine.liveTurns()).toEqual([])
    const work = await store.aiWorkFolder(topicId)
    const used = lastOptions() as Options & { settingsDelivery?: string }
    expect(used.cwd).toBe(work)
    expect(used.pathToClaudeCodeExecutable).toBe(FAKE_WSL_CLAUDE)
    expect(typeof used.spawnClaudeCodeProcess).toBe('function')
    // The rules go with the settings over stdin, none on the command line of wsl.exe.
    expect(used.settingsDelivery).toBe('initialize')
    expect(used.allowedTools).toEqual([])
    expect(used.tools).not.toContain('PowerShell')
    expect(used.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false })
    expect(used.sandbox?.filesystem?.allowRead).toEqual([`/mnt/host${work}`])
    const permissions = (used.settings as { permissions: { ask: string[]; deny: string[] } }).permissions
    expect(permissions.ask).toEqual(DELETE_RULES)
    // The data of the app stays locked for the file tools too, as Linux names it.
    expect(permissions.deny).toContain(`Read(//mnt/host${store.layout.data}/**)`)
    // Only the hook for the file tools: in the sandbox the sandbox decides on commands.
    expect(used.hooks?.PreToolUse?.map((matcher) => matcher.matcher)).toEqual(['Read|Glob|Grep|Edit|Write|NotebookEdit'])
    expect((await readSession(store.roomFolder(topicId, 'main'), 'mira'))?.place).toBe('sandbox')
  })

  it('asks before a command that deletes, without “Always allow”', async () => {
    await post('delete the file')
    const turn = await card()
    expect(turn.approvals[0]).toMatchObject({
      tool: 'Bash',
      detail: expect.stringContaining('rm notes.txt'),
      reason: 'Deleting files needs your approval, also in the sandbox.',
      always: null
    })
    await answer('allow')
    expect(await answers()).toEqual(['The file is gone.'])
  })

  it('asks before a site the topic does not allow, and allows it for the topic', async () => {
    await post('fetch a page with curl')
    const turn = await card()
    expect(turn.approvals[0]).toMatchObject({
      tool: 'SandboxNetworkAccess',
      action: 'connect to the network',
      detail: expect.stringContaining('example.com'),
      reason: 'Commands in the sandbox reach only the sites you allowed for this topic.',
      always: { scope: 'topic', label: 'Always allow in this topic', covers: 'the site example.com, for commands in the sandbox and for web pages' }
    })
    await answer('always')
    expect(await answers()).toEqual(['The page says Example Domain.'])
    const topic = (await store.listTopics()).find((t) => t.id === topicId)
    expect(topic?.alwaysAllowed).toContain('WebFetch(domain:example.com)')
    // Next time the sandbox lets the command through.
    await post('fetch a page with curl')
    await idle()
    expect(await answers()).toEqual(['The page says Example Domain.', 'The page says Example Domain.'])
    expect(lastOptions().sandbox?.network?.allowedDomains).toEqual(['example.com'])
  })

  it('lets the persona open web pages without a card in the sandbox', async () => {
    await post('open the page https://example.com/docs')
    await idle()
    expect(await answers()).toEqual(['The page says: Hello from the page.'])
  })

  it('checks the file tools with the paths of the app, also for paths only in Linux', async () => {
    await post('read the file notes.txt')
    await idle()
    await post('read the file /home/box/.claude/.credentials.json')
    await idle()
    await post(`read the file /mnt/host${store.layout.data}/settings.json`)
    await idle()
    const said = await answers()
    expect(said[0]).toBe('The file says: Line one of the file.')
    expect(said[1]).toContain('No AI may read or change files there')
    expect(said[2]).toMatch(/^I may not read it\. /)
    // A place only in Linux counts as outside the work folder.
    await post('read the file /etc/hosts')
    const turn = await card()
    expect(turn.approvals[0]).toMatchObject({ tool: 'Read', reason: 'This is outside the work folder of the topic.' })
    expect(turn.approvals[0].detail).toContain('/linux-only/etc/hosts')
    await answer('deny')
    expect((await answers())[3]).toMatch(/^I may not read it\./)
  })

  it('follows links in the work folder as Linux does, which Windows cannot', async () => {
    const work = `/mnt/host${await store.aiWorkFolder(topicId)}`
    links[`${work}/token.txt`] = `${FAKE_WSL_HOME}/.claude/.credentials.json`
    links[`${work}/keys.txt`] = `${FAKE_WSL_HOME}/.ssh/id_ed25519`
    // Into the folder of Claude Code: refused, without a card.
    await post('read the file token.txt')
    await idle()
    expect((await answers())[0]).toContain('No AI may read or change files there')
    // Elsewhere in Linux: outside the work folder, so a card.
    await post('read the file keys.txt')
    const turn = await card()
    expect(turn.approvals[0]).toMatchObject({ tool: 'Read', reason: 'This is outside the work folder of the topic.' })
    await answer('deny')
    expect((await answers())[1]).toMatch(/^I may not read it\./)
  })

  it('runs in Windows with a card until the sandbox is set up, and says so once', async () => {
    place = 'missing'
    await post('run a command')
    await answer('allow')
    await post('run a command')
    await answer('allow')
    expect(await answers()).toEqual(['The command printed hello.', 'The command printed hello.'])
    const said = (await notes()).filter((text) => text.includes('The Claude sandbox is not set up on this computer yet'))
    expect(said).toEqual([
      'The Claude sandbox is not set up on this computer yet, so Mira runs commands in Windows, each with your approval. Set it up under Settings, at “Claude sandbox on this computer”.'
    ])
    expect(lastOptions().sandbox).toBeUndefined()
    expect(lastOptions().spawnClaudeCodeProcess).toBeUndefined()
  })

  it('answers with the problem instead of working without protection', async () => {
    place = 'broken'
    await post('run a command')
    await idle()
    expect(options).toEqual([])
    expect(await notes()).toContain(
      'Mira could not answer because the Claude sandbox did not start: Claude Code in the sandbox has version 2.1.300, and the app needs 2.1.333. Check “Claude sandbox on this computer” under Settings, or switch off the sandbox in the profile of Mira.'
    )
  })

  it('says so when Linux cannot reach the work folder', async () => {
    map = { ...mountedPathMap('/mnt/host'), toLinux: () => null }
    await post('run a command')
    await idle()
    expect(options).toEqual([])
    expect((await notes()).some((text) => text.includes('the Claude sandbox did not start: It cannot reach the work folder'))).toBe(true)
  })

  it('keeps personas without the right “commands” and with the sandbox off in Windows', async () => {
    await store.updatePersona('mira', { ...defaultPersonaInput('Mira'), rights: 'write' })
    await post('what do you get')
    await idle()
    expect(lastOptions().sandbox).toBeUndefined()
    await store.updatePersona('mira', { ...defaultPersonaInput('Mira'), sandbox: false })
    await post('what do you get')
    await idle()
    expect(lastOptions().sandbox).toBeUndefined()
    expect(await notes()).toEqual([])
  })

  it('works in Windows without cards while the persona works freely, the web included', async () => {
    await store.updatePersona('mira', { ...defaultPersonaInput('Mira'), workFreely: true })
    await post('run a command')
    await idle()
    expect(lastOptions().sandbox).toBeUndefined()
    // “No open web without sandbox” is on, but does not count while it works freely.
    await post('open the page https://example.com/news')
    await idle()
    expect(await answers()).toEqual(['The command printed hello.', 'The page says: Hello from the page.'])
    expect((await log()).some((e) => e.kind === 'approval')).toBe(false)
    // No line about the sandbox; only the session ends after the web page, as always.
    expect(await notes()).toEqual(['The session of Mira in this room ends because it used the web. Its next turn starts a new session.'])
  })

  it('starts a new session when Claude Code moves between Windows and the sandbox', async () => {
    place = 'missing'
    await post('Hello team!')
    await idle()
    const first = await readSession(store.roomFolder(topicId, 'main'), 'mira')
    expect(first?.place).toBeUndefined()
    place = 'ready'
    await post('Hello again!')
    await idle()
    // A session of Windows cannot go on in Linux: a new one, with a recap.
    expect(lastOptions().resume).toBeUndefined()
    const second = await readSession(store.roomFolder(topicId, 'main'), 'mira')
    expect(second?.place).toBe('sandbox')
    expect(second?.session).not.toBe(first?.session)
    await post('And once more!')
    await idle()
    expect(lastOptions().resume).toBe(second?.session)
  })
})
