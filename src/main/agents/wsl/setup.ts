// The Claude sandbox on this computer, for Settings and for the turns: the
// Linux “Opergent” in WSL2 with bubblewrap and socat, which the sandbox of
// Claude Code needs, and Claude Code in the version of the app. “Set up”
// installs them as root inside “Opergent” only and switches off the start of
// Windows programs there; no other Linux on the computer changes, and Windows
// needs no administrator rights. Claude Code in Linux has a sign-in of its
// own, made in the browser as in Windows; the app never sees it.

import { spawn } from 'node:child_process'
import type { ClaudeSandboxStatus, ClaudeStatus, SandboxSetupStep } from '../../../shared/types'
import { ClaudeAccount, type ClaudeCommand } from '../claudeAccount'
import { wslEnv, wslSpawner, type SandboxCheck, type SandboxHost } from './launch'
import type { PathMap } from './paths'

/** What a command of wsl.exe did: its exit code (null when it could not start or took too long) and what it printed. */
export interface WslResult {
  code: number | null
  output: string
  /** wsl.exe itself is missing. */
  missing?: boolean
}

/** Runs wsl.exe and waits for it, with a script on stdin if given. */
export type RunWsl = (args: string[], options?: { input?: string; timeoutMs?: number }) => Promise<WslResult>

/** Starts wsl.exe for a longer command, such as the sign-in. */
export type StartWsl = (args: string[]) => ClaudeCommand

/** wsl.exe as the app runs it, with the environment of the turns. */
export function wslRunner(exe: string, env: () => Record<string, string | undefined>): { run: RunWsl; start: StartWsl } {
  const start: StartWsl = (args) => {
    const listeners: ((text: string) => void)[] = []
    const emit = (text: string) => {
      for (const listener of listeners) listener(text)
    }
    const child = spawn(exe, args, { env: wslEnv(env()), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    // wsl.exe of older versions writes UTF-16; the NUL bytes of its ASCII go.
    const text = (chunk: Buffer) => chunk.toString('utf8').replace(/\u0000/g, '')
    child.stdout?.on('data', (chunk: Buffer) => emit(text(chunk)))
    child.stderr?.on('data', (chunk: Buffer) => emit(text(chunk)))
    child.stdin?.on('error', () => undefined)
    const done = new Promise<number | null>((resolve) => {
      child.on('error', (err) => {
        emit(`\n${(err as NodeJS.ErrnoException).code === 'ENOENT' ? 'wsl.exe is missing.' : `wsl.exe could not start: ${err.message}`}\n`)
        resolve(null)
      })
      child.on('close', (code) => resolve(code))
    })
    return {
      onOutput: (listener) => listeners.push(listener),
      done,
      kill: () => {
        if (child.exitCode === null && !child.killed) child.kill()
      },
      input: (text: string) => {
        child.stdin?.write(text)
      },
      write: (input: string) => {
        child.stdin?.end(input)
      }
    } as ClaudeCommand & { write(input: string): void }
  }
  const run: RunWsl = async (args, options = {}) => {
    const command = start(args) as ClaudeCommand & { write(input: string): void }
    let output = ''
    command.onOutput((text) => (output += text))
    command.write(options.input ?? '')
    let timer: NodeJS.Timeout | undefined
    const code = await Promise.race([
      command.done,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          command.kill()
          output += '\nIt took too long and was stopped.'
          resolve(null)
        }, options.timeoutMs ?? 30_000)
      })
    ])
    if (timer) clearTimeout(timer)
    return { code, output, missing: code === null && output.includes('wsl.exe is missing.') }
  }
  return { run, start }
}

/** What the app learns from inside “Opergent”. */
export interface Probe {
  user: string
  uid: number
  home: string
  kernel: string
  bwrap: boolean
  socat: boolean
  /** Claude Code in Linux; empty when it is missing. */
  claudePath: string
  claudeVersion: string
  /** /etc/wsl.conf as it is now. */
  conf: string
  /** wsl.conf changed and takes effect at the next start of “Opergent”. */
  pending: boolean
}

/** Marks that wsl.conf changed; /run empties when “Opergent” starts again, and with it the change takes effect. */
export const PENDING_MARK = '/run/opergent-wslconf-pending'

/** Looks around inside “Opergent” as the Linux user; nothing changes. */
export const PROBE_SCRIPT = `echo "opergent-probe=1"
echo "user=$(id -un)"
echo "uid=$(id -u)"
echo "home=$HOME"
echo "kernel=$(uname -r)"
if command -v bwrap >/dev/null 2>&1; then echo "bwrap=1"; else echo "bwrap=0"; fi
if command -v socat >/dev/null 2>&1; then echo "socat=1"; else echo "socat=0"; fi
claude="$HOME/.local/bin/claude"
if [ -x "$claude" ]; then echo "claude=$claude"; echo "claude_version=$("$claude" --version </dev/null 2>/dev/null | head -n 1)"; fi
if [ -e ${PENDING_MARK} ]; then echo "pending=1"; else echo "pending=0"; fi
echo "conf<<"
cat /etc/wsl.conf 2>/dev/null
echo ""
echo ">>conf"
`

/** What the probe found; null when it did not run. */
export function parseProbe(output: string): Probe | null {
  const text = output.replace(/\r\n/g, '\n')
  if (!text.includes('opergent-probe=1')) return null
  const value = (key: string) => new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]?.trim() ?? ''
  const conf = /^conf<<\n([\s\S]*?)\n?>>conf$/m.exec(text)?.[1] ?? ''
  const version = /\d+\.\d+\.\d+/.exec(value('claude_version'))?.[0] ?? ''
  return {
    user: value('user'),
    uid: Number.parseInt(value('uid'), 10),
    home: value('home'),
    kernel: value('kernel'),
    bwrap: value('bwrap') === '1',
    socat: value('socat') === '1',
    claudePath: value('claude'),
    claudeVersion: value('claude') ? version : '',
    conf,
    pending: value('pending') === '1'
  }
}

/** The lines of a section of wsl.conf, from its header to the next one. */
function sectionOf(lines: string[], name: string): { start: number; end: number } | null {
  const start = lines.findIndex((line) => new RegExp(`^\\s*\\[${name}\\]\\s*$`, 'i').test(line))
  if (start < 0) return null
  const next = lines.findIndex((line, i) => i > start && /^\s*\[[^\]]+\]\s*$/.test(line))
  return { start, end: next < 0 ? lines.length : next }
}

/** The settings of wsl.conf that keep Windows programs out: no start of them, and no Windows folders in PATH. */
const INTEROP: [string, string][] = [
  ['enabled', 'false'],
  ['appendWindowsPath', 'false']
]

/** Whether wsl.conf keeps Windows programs out of “Opergent”. */
export function interopOff(conf: string): boolean {
  const lines = conf.replace(/\r\n/g, '\n').split('\n')
  const section = sectionOf(lines, 'interop')
  if (!section) return false
  return INTEROP.every(([key, wanted]) =>
    lines
      .slice(section.start + 1, section.end)
      .some((line) => new RegExp(`^\\s*${key}\\s*=\\s*${wanted}\\s*(?:#.*)?$`, 'i').test(line))
  )
}

/** wsl.conf with Windows programs switched off; every other setting stays as it is. */
export function mergeWslConf(conf: string): string {
  const lines = conf.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n')
  if (lines.length === 1 && lines[0] === '') lines.length = 0
  const section = sectionOf(lines, 'interop')
  if (!section) {
    if (lines.length) lines.push('')
    lines.push('[interop]', ...INTEROP.map(([key, value]) => `${key}=${value}`))
    return `${lines.join('\n')}\n`
  }
  const missing: string[] = []
  for (const [key, value] of INTEROP) {
    let found = false
    for (let i = section.start + 1; i < section.end; i++) {
      if (new RegExp(`^\\s*${key}\\s*=`, 'i').test(lines[i])) {
        lines[i] = `${key}=${value}`
        found = true
      }
    }
    if (!found) missing.push(`${key}=${value}`)
  }
  lines.splice(section.start + 1, 0, ...missing)
  return `${lines.join('\n')}\n`
}

/** The end of the text of a step that failed, for Settings. */
function tail(output: string, lines = 6): string {
  return output
    .split(/\r?\n/)
    .map((line) => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim())
    .filter(Boolean)
    .slice(-lines)
    .join('\n')
}

function wsl1Problem(distro: string): string {
  return `The Linux “${distro}” runs on WSL 1, and the sandbox needs WSL 2. In PowerShell: wsl --set-version ${distro} 2`
}

/** What the app knows about the sandbox on this computer, from its last look. */
interface Look {
  at: number
  wsl: boolean
  distro: ClaudeSandboxStatus['distro']
  probe: Probe | null
  /** Why “Opergent” did not answer, when it did not. */
  detail: string
}

/** How long a look counts: longer when everything was in order. */
const READY_FOR_MS = 5 * 60_000
const NOT_READY_FOR_MS = 30_000

export interface ClaudeSandboxDeps {
  /** The sandbox runs through WSL; only on Windows. */
  supported: boolean
  distro: string
  run: RunWsl
  start: StartWsl
  /** Starts Claude Code for a turn; the tests give a stand-in. */
  spawnTurn: ReturnType<typeof wslSpawner>
  map: PathMap
  /** The version of Claude Code that comes with the app. */
  version: string
  openUrl(url: string): Promise<void>
  onChange(status: ClaudeSandboxStatus): void
}

const STEPS = [
  'Install bubblewrap and socat in “Opergent” (as root there)',
  'Switch off Windows programs in “Opergent”',
  'Install Claude Code',
  'Restart “Opergent”',
  'Check the sandbox'
]

/** The Claude sandbox on this computer: status, “Set up”, sign-in, and the start of turns there. */
export class ClaudeSandbox implements SandboxHost {
  private look: Look | null = null
  private looking: Promise<Look> | null = null
  private settingUp = false
  private steps: SandboxSetupStep[] = []
  private error = ''
  private account: ClaudeStatus | null = null
  private readonly claude: ClaudeAccount

  constructor(private readonly deps: ClaudeSandboxDeps) {
    this.claude = new ClaudeAccount({
      run: (args) => {
        const path = this.look?.probe?.claudePath
        if (!path) throw new Error('Claude Code is not set up in “Opergent” yet.')
        return deps.start(['-d', deps.distro, '--cd', '~', '--exec', path, ...args])
      },
      openUrl: (url) => deps.openUrl(url),
      // Claude Code in Linux cannot open the browser of Windows.
      openPageItself: true,
      onChange: (status) => {
        this.account = status
        this.changed()
      }
    })
  }

  /** Whether the app offers the sandbox on this computer: only on Windows, through WSL. */
  get supported(): boolean {
    return this.deps.supported
  }

  /** The status for Settings, after a fresh look into WSL. */
  async status(): Promise<ClaudeSandboxStatus> {
    if (!this.deps.supported) return this.current()
    if (!this.settingUp) await this.refresh()
    if (this.look?.probe?.claudePath) this.account = await this.claude.status()
    return this.current()
  }

  /** The status as the app last saw it, without the sign-in; a new look into WSL only when that one is old. For hints, e.g. in the profile. */
  async known(): Promise<ClaudeSandboxStatus> {
    if (!this.deps.supported) return this.current()
    const fresh = this.look && Date.now() - this.look.at < (this.judge(this.look).ready ? READY_FOR_MS : NOT_READY_FOR_MS)
    if (!fresh && !this.settingUp) await this.refresh()
    return this.current()
  }

  /** For a turn: whether Claude Code can run in the sandbox now. */
  async check(): Promise<SandboxCheck> {
    if (!this.deps.supported) return { state: 'missing' }
    const fresh = this.look && Date.now() - this.look.at < (this.judge(this.look).ready ? READY_FOR_MS : NOT_READY_FOR_MS)
    const look = this.settingUp || fresh ? this.look : await this.refresh()
    if (!look) return { state: 'missing' }
    if (this.settingUp && this.judge(look).setUp) return { state: 'broken', problem: 'It is being set up under Settings. Post again when that is done.' }
    if (look.distro === 'error') return { state: 'broken', problem: look.detail }
    const judged = this.judge(look)
    if (!judged.setUp) return { state: 'missing' }
    if (judged.problem) return { state: 'broken', problem: judged.problem }
    const probe = look.probe!
    return {
      state: 'ready',
      launch: {
        map: this.deps.map,
        home: probe.home,
        claudePath: probe.claudePath,
        spawn: (options) => this.deps.spawnTurn(options),
        realPaths: (paths) => this.realPaths(paths)
      }
    }
  }

  /** Claude Code did not start in the sandbox: the next check asks WSL again. */
  failed(): void {
    if (this.look) this.look.at = 0
  }

  /** Sets up the sandbox, or brings Claude Code up to the version of the app. */
  async setUp(): Promise<ClaudeSandboxStatus> {
    if (!this.deps.supported || this.settingUp) return this.current()
    this.error = ''
    if (!/^\d+\.\d+\.\d+$/.test(this.deps.version)) {
      this.error = 'The app cannot tell which version of Claude Code it comes with. Run the installer again (from source: “npm install” in the app folder) and start the app again.'
      return this.changed()
    }
    const look = await this.refresh()
    const before = look.probe
    if (look.distro === 'no-user') {
      this.error = `“${this.deps.distro}” has no Linux user yet. Remove it with “wsl --unregister ${this.deps.distro}” and install it again with the command above; at its first start it asks for a user name and a password.`
      return this.changed()
    }
    if (look.distro === 'error') {
      this.error = look.detail
      return this.changed()
    }
    if (look.distro === 'wsl1') {
      this.error = wsl1Problem(this.deps.distro)
      return this.changed()
    }
    if (!look.wsl || look.distro !== 'ready' || !before) {
      this.error = `First install WSL and the Linux “${this.deps.distro}” with the commands above.`
      return this.changed()
    }
    this.settingUp = true
    const confChanges = !interopOff(before.conf)
    this.steps = STEPS.map((label, i) => ({
      label: i === 2 ? `Install Claude Code ${this.deps.version}` : label,
      state: 'waiting',
      detail: ''
    }))
    this.changed()
    const { distro } = this.deps
    const root = (script: string, timeoutMs: number) => this.deps.run(['-d', distro, '-u', 'root', '--exec', '/bin/sh', '-s'], { input: script, timeoutMs })
    try {
      await this.step(0, async () => {
        if (before.bwrap && before.socat) return null
        return root(
          [
            'set -e',
            'export DEBIAN_FRONTEND=noninteractive',
            'apt-get -o DPkg::Lock::Timeout=300 update </dev/null',
            'apt-get -o DPkg::Lock::Timeout=300 install -y --no-install-recommends bubblewrap socat curl ca-certificates </dev/null',
            ''
          ].join('\n'),
          20 * 60_000
        )
      })
      await this.step(1, async () => {
        if (!confChanges) return null
        // As base64, so no line of the file can end the script early.
        const conf = Buffer.from(mergeWslConf(before.conf), 'utf8').toString('base64')
        return root(
          [
            'set -e',
            `printf '%s' '${conf}' | base64 -d > /etc/wsl.conf.opergent`,
            'mv /etc/wsl.conf.opergent /etc/wsl.conf',
            `touch ${PENDING_MARK}`,
            ''
          ].join('\n'),
          60_000
        )
      })
      await this.step(2, async () => {
        if (before.claudeVersion === this.deps.version) return null
        return this.deps.run(['-d', distro, '--cd', '~', '--exec', '/bin/sh', '-s'], {
          input: [
            'set -e',
            `curl -fsSL https://claude.ai/install.sh </dev/null | bash -s ${this.deps.version}`,
            '"$HOME/.local/bin/claude" --version </dev/null',
            ''
          ].join('\n'),
          timeoutMs: 20 * 60_000
        })
      })
      // Only a changed wsl.conf needs a new start, which would also end turns running there.
      await this.step(3, async () => (confChanges || before.pending ? this.deps.run(['--terminate', distro], { timeoutMs: 60_000 }) : null))
      await this.step(4, async () => {
        const after = await this.refresh()
        const judged = this.judge(after)
        if (after.distro === 'error') return { code: 1, output: after.detail }
        if (!judged.ready) return { code: 1, output: judged.problem || 'Something is still missing.' }
        return null
      })
    } catch (err) {
      this.error = `“Set up” did not finish: ${err instanceof Error ? err.message : String(err)}`
    } finally {
      this.settingUp = false
    }
    if (this.look?.probe?.claudePath) this.account = await this.claude.status()
    return this.changed()
  }

  async signIn(): Promise<ClaudeSandboxStatus> {
    this.account = await this.claude.startSignIn()
    return this.changed()
  }

  openSignInPage(): Promise<void> {
    return this.claude.openSignInPage()
  }

  /** The code the sign-in page shows: the page cannot return to Claude Code in Linux by itself. */
  async sendCode(code: string): Promise<ClaudeSandboxStatus> {
    this.account = await this.claude.sendCode(code)
    return this.changed()
  }

  async cancelSignIn(): Promise<ClaudeSandboxStatus> {
    this.account = await this.claude.cancelSignIn()
    return this.changed()
  }

  async signOut(): Promise<ClaudeSandboxStatus> {
    this.account = await this.claude.signOut()
    return this.changed()
  }

  close(): void {
    this.claude.close()
  }

  /** Where Linux paths really lead, through links; null when Linux could not tell. */
  async realPaths(paths: string[]): Promise<string[] | null> {
    if (!paths.length) return []
    const result = await this.deps.run(['-d', this.deps.distro, '--exec', 'realpath', '-m', '-z', '--', ...paths], { timeoutMs: 20_000 })
    if (result.code !== 0) return null
    const real = result.output.split('\u0000').slice(0, paths.length)
    return real.length === paths.length && real.every((p) => p.startsWith('/')) ? real : null
  }

  /** Runs one step of “Set up”; a step that has nothing to do is done at once. */
  private async step(index: number, work: () => Promise<WslResult | null>): Promise<void> {
    const step = this.steps[index]
    step.state = 'running'
    this.changed()
    const result = await work()
    if (result && result.code !== 0) {
      step.state = 'failed'
      step.detail = tail(result.output) || 'It failed without a message.'
      this.changed()
      throw new Error(`${step.label} failed.`)
    }
    step.state = 'done'
    this.changed()
  }

  /** Looks into WSL and “Opergent” again; one look at a time. */
  private refresh(): Promise<Look> {
    if (!this.looking) {
      this.looking = this.lookNow().finally(() => {
        this.looking = null
      })
    }
    return this.looking
  }

  private async lookNow(): Promise<Look> {
    const { run, distro } = this.deps
    const at = Date.now()
    // Without any Linux the list fails; WSL itself then still tells its version.
    const list = await run(['-l', '-q'], { timeoutMs: 20_000 })
    const wsl = list.code === 0 || (!list.missing && (await run(['--version'], { timeoutMs: 20_000 })).code === 0)
    if (!wsl) {
      this.look = { at, wsl: false, distro: 'missing', probe: null, detail: '' }
      return this.look
    }
    const names = list.code === 0 ? list.output.split(/\r?\n/).map((line) => line.replace(/^﻿/, '').trim()) : []
    if (!names.some((name) => name.toLowerCase() === distro.toLowerCase())) {
      this.look = { at, wsl: true, distro: 'missing', probe: null, detail: '' }
      return this.look
    }
    const probed = await run(['-d', distro, '--cd', '~', '--exec', '/bin/sh', '-s'], { input: PROBE_SCRIPT, timeoutMs: 60_000 })
    const probe = probed.code === 0 ? parseProbe(probed.output) : null
    if (!probe) {
      const detail = `WSL could not start “${distro}”${tail(probed.output, 3) ? `: ${tail(probed.output, 3)}` : '.'}`
      this.look = { at, wsl: true, distro: 'error', probe: null, detail }
      return this.look
    }
    const wsl2 = /microsoft-standard|wsl2/i.test(probe.kernel)
    this.look = { at, wsl: true, distro: probe.uid === 0 ? 'no-user' : wsl2 ? 'ready' : 'wsl1', probe, detail: '' }
    return this.look
  }

  /** What a look means: what is set up, and what stands in the way. */
  private judge(look: Look): { setUp: boolean; ready: boolean; problem: string; tools: boolean; windowsOff: boolean } {
    const probe = look.probe
    const tools = Boolean(probe?.bwrap && probe.socat)
    const confOff = probe ? interopOff(probe.conf) : false
    const windowsOff = confOff && !probe?.pending
    const setUp = (look.distro === 'ready' || look.distro === 'wsl1') && tools && confOff && Boolean(probe?.claudeVersion)
    let problem = ''
    if (setUp && look.distro === 'wsl1') {
      problem = wsl1Problem(this.deps.distro)
    } else if (setUp && probe!.claudeVersion !== this.deps.version) {
      problem = `Claude Code in the sandbox has version ${probe!.claudeVersion}, and the app needs ${this.deps.version}. Click “Update” under Settings, at “Claude sandbox on this computer”.`
    } else if (setUp && !windowsOff) {
      problem = `“${this.deps.distro}” has to start again before Windows programs are off. Click “Set up” under Settings once more.`
    }
    return { setUp, ready: setUp && !problem, problem, tools, windowsOff }
  }

  /** The status as the app knows it now, without a new look. */
  private current(): ClaudeSandboxStatus {
    const look = this.look
    const judged = look ? this.judge(look) : { setUp: false, ready: false, problem: '', tools: false, windowsOff: false }
    const account = this.account
    const signedIn = Boolean(look?.probe?.claudePath && account?.signedIn)
    return {
      supported: this.deps.supported,
      wsl: look?.wsl ?? false,
      distro: look?.distro ?? 'missing',
      tools: judged.tools,
      windowsOff: judged.windowsOff,
      claudeVersion: look?.probe?.claudeVersion ?? '',
      wantedVersion: this.deps.version,
      setUp: judged.setUp,
      ready: judged.ready,
      problem: look?.distro === 'error' ? look.detail : judged.problem,
      settingUp: this.settingUp,
      steps: this.steps.map((step) => ({ ...step })),
      signedIn,
      method: signedIn ? (account?.method ?? '') : '',
      plan: signedIn ? (account?.plan ?? '') : '',
      signingIn: account?.signingIn ?? false,
      signInPage: account?.signInPage ?? false,
      codeSent: account?.codeSent ?? false,
      error: this.error || account?.error || ''
    }
  }

  private changed(): ClaudeSandboxStatus {
    const status = this.current()
    this.deps.onChange(status)
    return status
  }
}
