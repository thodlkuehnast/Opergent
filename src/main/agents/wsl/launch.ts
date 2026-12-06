// How Claude Code starts in the Claude sandbox: in the Linux "Opergent" of
// WSL2, through wsl.exe, with the sandbox of Claude Code switched on. Only the
// variables Claude Code needs go to Linux, and the settings come from the app,
// over stdin rather than on the command line.

import { spawn as nodeSpawn } from 'node:child_process'
import path from 'node:path'
import type { SandboxSettings, SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import { parseRule } from '../../../shared/rules'
import type { PathMap } from './paths'

/** The Linux of the sandbox: a WSL distribution of its own, so no other Linux on the computer changes. */
export const SANDBOX_DISTRO = 'Opergent'

/**
 * wsl.exe of WSL itself, in Program Files. The one in System32 stands in for
 * it while WSL is missing and then offers to install it, so the app never
 * starts that one: without WSL, the app finds no wsl.exe and says so.
 */
export function wslExe(env: NodeJS.ProcessEnv = process.env): string {
  const programs = env.ProgramW6432 || env.ProgramFiles || 'C:\\Program Files'
  return path.win32.join(programs, 'WSL', 'wsl.exe')
}

/** The variables that go on to Linux: those of Claude Code, of the Agent SDK and of the turn (e.g. an API key). */
const FORWARDED = /^(?:CLAUDE_CODE_\w+|CLAUDE_AGENT_SDK_\w+|ANTHROPIC_\w+|DISABLE_\w+|BUN_ENABLE_CRASH_REPORTING|DEBUG)$/
/** A value that names a place in Windows means nothing in Linux. */
const WINDOWS_VALUE = /^[a-zA-Z]:[\\/]|\\/

/**
 * The environment for wsl.exe. WSLENV lists the variables Linux gets, so your
 * Windows PATH and every other variable stay in Windows. An API key goes over
 * the environment too, never on the command line.
 */
export function wslEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const [name, value] of Object.entries(env)) {
    if (name.toUpperCase() !== 'WSLENV') out[name] = value
  }
  // Claude Code in the sandbox keeps the version the app set up.
  out.DISABLE_AUTOUPDATER = '1'
  const names = Object.keys(out).filter((name) => {
    const value = out[name]
    return FORWARDED.test(name) && typeof value === 'string' && !WINDOWS_VALUE.test(value)
  })
  out.WSLENV = names.map((name) => `${name}/u`).join(':')
  // wsl.exe writes its own messages in UTF-8 rather than UTF-16.
  out.WSL_UTF8 = '1'
  return out
}

/** The arguments of wsl.exe that start a program in the Linux of the sandbox, in a folder there, without a shell. */
export function wslStartArgs(distro: string, linuxCwd: string, command: string, args: string[]): string[] {
  return ['-d', distro, '--cd', linuxCwd, '--exec', command, ...args]
}

/** Starts Claude Code in the Linux of the sandbox, for the Agent SDK. */
export function wslSpawner(deps: {
  exe: string
  distro: string
  map: PathMap
  spawn?: typeof nodeSpawn
}): (options: SpawnOptions) => SpawnedProcess {
  return (options) => {
    const cwd = options.cwd ? deps.map.toLinux(options.cwd) : null
    if (!cwd) throw new Error(`The sandbox cannot reach the work folder ${options.cwd ?? ''}: Linux sees only the drives of this computer.`)
    const start = deps.spawn ?? nodeSpawn
    return start(deps.exe, wslStartArgs(deps.distro, cwd, options.command, options.args), {
      env: wslEnv(options.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      signal: options.signal
    })
  }
}

/** Commands that delete, as rules of Claude Code: they come as a card also in the sandbox. */
const DELETE_COMMANDS = ['rm', 'rmdir', 'unlink', 'shred', 'git clean', 'git rm', 'git reset --hard']

/** Ask rules for the commands that delete; “cmd *” covers the command with and without arguments. */
export const DELETE_RULES = [...DELETE_COMMANDS.map((command) => `Bash(${command} *)`), 'Bash(find * -delete *)']

/** Whether a command deletes files, as the ask rules see it: one of its parts starts with such a command. */
export function isDeleteCommand(command: string): boolean {
  return command
    .split(/&&|\|\||[;|\n&]/)
    .map((part) => part.trim().replace(/^(?:\w+=\S*\s+)+/, ''))
    .some(
      (part) =>
        /^(?:rm|rmdir|unlink|shred)(?:\s|$)/.test(part) ||
        /^git\s+(?:clean|rm)(?:\s|$)/.test(part) ||
        /^git\s+reset\s+(?:\S+\s+)*--hard(?:\s|$)/.test(part) ||
        /^find\s(?:.*\s)?-delete(?:\s|$)/.test(part)
    )
}

/** What a turn in the sandbox may reach, as Linux names it. */
export interface SandboxPlan {
  /** The work folder of the topic. */
  work: string
  /** Your private folder, when the persona may read it. */
  privateFolder: string | null
  /** The folders no AI may reach that Linux can see: data of the app, its program, AppData, Claude Code, copies of the chat. */
  locked: string[]
  /** The commands of the persona and the rules of the topic, which Claude Code applies without asking. */
  allowRules: string[]
}

function insidePosix(parent: string, child: string): boolean {
  const relative = path.posix.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.posix.isAbsolute(relative))
}

/** The sites of the topic's web rules (“WebFetch(domain:…)”): commands in the sandbox reach them without a card. */
export function allowedDomains(rules: string[]): string[] {
  const domains = new Set<string>()
  for (const rule of rules) {
    const parsed = parseRule(rule)
    const domain = parsed?.tool === 'WebFetch' && parsed.content?.startsWith('domain:') ? parsed.content.slice('domain:'.length).trim() : ''
    if (domain) domains.add(domain)
  }
  return [...domains]
}

/** A rule for a path from the root, in Claude Code's notation (“//mnt/c/…”); null when its name would break the rule. */
function rootRule(tool: 'Read' | 'Edit', linuxPath: string, all: boolean): string | null {
  if (/[()\n]/.test(linuxPath)) return null
  return `${tool}(/${linuxPath}${all ? '/**' : ''})`
}

/**
 * The sandbox of Claude Code and the rules for a turn. Commands run in the
 * sandbox without a card and may not leave it; if it cannot start, no
 * command runs. They write only in the work folder, read only it (and the
 * private folder, if the persona may), reach only the allowed sites and ask
 * before they delete. The file tools of Claude Code run outside the sandbox:
 * the rules keep them from the folders no AI may reach, also through links.
 */
export function sandboxOptions(plan: SandboxPlan): { sandbox: SandboxSettings; settings: Record<string, unknown> } {
  // Copies of the chat may lie inside the work folder: they stay closed there too.
  const lockedInWork = plan.locked.filter((folder) => insidePosix(plan.work, folder))
  const deny = plan.locked.flatMap((folder) =>
    [rootRule('Read', folder, false), rootRule('Read', folder, true), rootRule('Edit', folder, false), rootRule('Edit', folder, true)].filter(
      (rule): rule is string => rule !== null
    )
  )
  const sandbox: SandboxSettings = {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    filesystem: {
      denyRead: ['/mnt', '/home', '/root', ...lockedInWork],
      allowRead: [plan.work, ...(plan.privateFolder ? [plan.privateFolder] : [])],
      ...(lockedInWork.length ? { denyWrite: lockedInWork } : {})
    },
    network: { allowedDomains: allowedDomains(plan.allowRules) }
  }
  const settings = {
    permissions: {
      allow: plan.allowRules,
      ask: DELETE_RULES,
      deny: [...deny, 'Read(~/.claude)', 'Read(~/.claude/**)', 'Edit(~/.claude)', 'Edit(~/.claude/**)', 'Read(~/.claude.json*)', 'Edit(~/.claude.json*)']
    }
  }
  return { sandbox, settings }
}

/** The Claude sandbox on this computer, as a turn needs it. */
export interface SandboxHost {
  /** Whether Claude Code can run in the sandbox now; asks WSL when it is not known yet. */
  check(): Promise<SandboxCheck>
  /** Claude Code did not start in the sandbox: the next check asks WSL again. */
  failed?(): void
}

export type SandboxCheck =
  /** Not set up on this computer: personas with the sandbox switch run commands in Windows, each with a card. */
  | { state: 'missing' }
  /** Set up, but it cannot run now: the persona answers with the problem instead of working without protection. */
  | { state: 'broken'; problem: string }
  | { state: 'ready'; launch: SandboxLaunch }

/** What starts Claude Code in the sandbox. */
export interface SandboxLaunch {
  map: PathMap
  /** The home folder of the Linux user. */
  home: string
  /** Claude Code in Linux. */
  claudePath: string
  spawn(options: SpawnOptions): SpawnedProcess
  /** Where Linux paths really lead, through links; null when Linux could not tell. */
  realPaths(paths: string[]): Promise<string[] | null>
}
