// A stand-in for wsl.exe and the Linux “Opergent”, for the tests and for the
// app with OPERGENT_FAKE_CLAUDE_SANDBOX: it answers the commands of the Claude
// sandbox as WSL would, from a state that “Set up” changes, and signs in like
// the stand-in of Claude Code.

import type { ClaudeCommand } from '../claudeAccount'
import { createFakeClaudeRunner } from '../fake'
import { SANDBOX_DISTRO } from './launch'
import { PENDING_MARK, type RunWsl, type StartWsl, type WslResult } from './setup'

/** How the stand-in starts: without WSL, without “Opergent”, with “Opergent” not set up, set up with an older Claude Code, or ready. */
export type FakeWslStart = 'missing-wsl' | 'missing' | 'not-set-up' | 'outdated' | 'ready'

export interface FakeWslState {
  wsl: boolean
  distro: boolean
  /** bubblewrap and socat. */
  tools: boolean
  /** /etc/wsl.conf. */
  conf: string
  /** wsl.conf changed since “Opergent” started. */
  pending: boolean
  /** Claude Code in “Opergent”; empty when it is missing. */
  claudeVersion: string
  signedIn: boolean
}

export const FAKE_WSL_HOME = '/home/box'
export const FAKE_WSL_CLAUDE = `${FAKE_WSL_HOME}/.local/bin/claude`

export function fakeWslState(start: string, version: string): FakeWslState {
  const setUp = start === 'ready' || start === 'outdated'
  return {
    wsl: start !== 'missing-wsl',
    distro: start !== 'missing-wsl' && start !== 'missing',
    tools: setUp,
    conf: setUp ? '[boot]\nsystemd=true\n\n[interop]\nenabled=false\nappendWindowsPath=false\n' : '[boot]\nsystemd=true\n',
    pending: false,
    claudeVersion: start === 'ready' ? version : start === 'outdated' ? '2.1.300' : '',
    signedIn: setUp
  }
}

/** What the probe of the app prints in “Opergent”. */
function probeOutput(state: FakeWslState): string {
  return [
    'opergent-probe=1',
    'user=box',
    'uid=1000',
    `home=${FAKE_WSL_HOME}`,
    'kernel=6.6.87.2-microsoft-standard-WSL2',
    `bwrap=${state.tools ? 1 : 0}`,
    `socat=${state.tools ? 1 : 0}`,
    ...(state.claudeVersion ? [`claude=${FAKE_WSL_CLAUDE}`, `claude_version=${state.claudeVersion} (Claude Code)`] : []),
    `pending=${state.pending ? 1 : 0}`,
    'conf<<',
    state.conf.replace(/\n$/, ''),
    '',
    '>>conf',
    ''
  ].join('\n')
}

/** A command of the stand-in that only prints and ends. */
function printed(text: string, code: number): ClaudeCommand {
  const listeners: ((text: string) => void)[] = []
  setTimeout(() => listeners.forEach((listener) => listener(text)), 0)
  return {
    onOutput: (listener) => listeners.push(listener),
    done: new Promise((resolve) => setTimeout(() => resolve(code), 5)),
    kill: () => undefined
  }
}

/** wsl.exe as a stand-in: the commands of Settings and of the turns change and read the state. */
export function createFakeWsl(state: FakeWslState, options: { delayMs?: number } = {}): { run: RunWsl; start: StartWsl } {
  const delay = options.delayMs ?? 200
  const pause = () => new Promise<void>((resolve) => setTimeout(resolve, delay))
  const result = (output: string, code: number | null = 0): WslResult => ({ code, output })

  const run: RunWsl = async (args, { input = '' } = {}) => {
    if (!state.wsl) return { code: null, output: '\nwsl.exe is missing.\n', missing: true }
    const line = args.join(' ')
    if (line === '-l -q') return result(['Ubuntu', ...(state.distro ? [SANDBOX_DISTRO] : [])].map((name) => `${name}\r\n`).join(''))
    if (line === '--version') return result('WSL version: 2.6.1.0\n')
    if (line === `--terminate ${SANDBOX_DISTRO}`) {
      state.pending = false
      return result('The operation completed successfully.\n')
    }
    if (args[0] !== '-d' || args[1] !== SANDBOX_DISTRO) return result(`Unknown command: ${line}\n`, 1)
    if (!state.distro) return result('There is no distribution with the supplied name.\nError code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\n', 1)
    const rest = args.slice(2)
    // realpath -m -z -- …: the stand-in has no links.
    if (rest.includes('realpath')) return result(rest.slice(rest.indexOf('--') + 1).map((p) => `${p}\u0000`).join(''))
    if (input.includes('opergent-probe=1')) return result(probeOutput(state))
    if (rest[0] === '-u' && rest[1] === 'root') {
      await pause()
      if (input.includes('apt-get')) {
        state.tools = true
        return result('Setting up bubblewrap …\nSetting up socat …\n')
      }
      const conf = /printf '%s' '([A-Za-z0-9+/=]*)' \| base64 -d > \/etc\/wsl\.conf\.opergent/.exec(input)
      if (conf) {
        state.conf = Buffer.from(conf[1], 'base64').toString('utf8')
        state.pending = input.includes(`touch ${PENDING_MARK}`)
        return result('')
      }
      return result('sh: the stand-in does not know this script\n', 1)
    }
    const install = /install\.sh[^\n]*\| bash -s (\S+)/.exec(input)
    if (install) {
      await pause()
      state.claudeVersion = install[1]
      return result(`Claude Code successfully installed!\n${install[1]} (Claude Code)\n`)
    }
    return result(`Unknown command: ${line}\n`, 1)
  }

  // The sign-in page cannot return to Claude Code in Linux: the sign-in waits for its code.
  const claude = createFakeClaudeRunner(state, { needsCode: true })
  const start: StartWsl = (args) => {
    const exec = args.indexOf('--exec')
    if (!state.wsl) return printed('\nwsl.exe is missing.\n', 1)
    if (args[1] !== SANDBOX_DISTRO || !state.distro) return printed('There is no distribution with the supplied name.\n', 1)
    if (exec < 0 || args[exec + 1] !== FAKE_WSL_CLAUDE || !state.claudeVersion) return printed(`${args[exec + 1] ?? ''}: not found\n`, 127)
    return claude(args.slice(exec + 2))
  }
  return { run, start }
}
