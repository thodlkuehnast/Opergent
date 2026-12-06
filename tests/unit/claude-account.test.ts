// The Claude sign-in in the settings: what Claude Code's “auth” commands say,
// with scripted commands, a small program for the start of a process, and,
// on request, the real Claude Code with a home folder of its own:
//   OPERGENT_REAL_CLAUDE=1 npx vitest run tests/unit/claude-account.test.ts

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ClaudeAccount,
  claudeRunner,
  findClaude,
  signInAddress,
  statusFromJson,
  type ClaudeCommand,
  type RunClaude
} from '../../src/main/agents/claudeAccount'
import type { ClaudeStatus } from '../../src/shared/types'

/** A command the test drives: it prints and ends when the test says so. */
interface Scripted {
  args: string[]
  say(text: string): void
  exit(code: number | null): void
  killed: boolean
}

function scripted(onStart: (command: Scripted) => void): { run: RunClaude; started: Scripted[] } {
  const started: Scripted[] = []
  const run: RunClaude = (args) => {
    const listeners: ((text: string) => void)[] = []
    let finish: (code: number | null) => void = () => undefined
    const done = new Promise<number | null>((resolve) => (finish = resolve))
    const command: Scripted = {
      args,
      killed: false,
      say: (text) => listeners.forEach((listener) => listener(text)),
      exit: (code) => finish(code)
    }
    started.push(command)
    const result: ClaudeCommand = {
      onOutput: (listener) => listeners.push(listener),
      done,
      kill: () => {
        command.killed = true
        finish(null)
      }
    }
    // Like a process: the output comes after the start.
    setTimeout(() => onStart(command), 0)
    return result
  }
  return { run, started }
}

/** Claude Code with a sign-in state: status, logout, and a login the test finishes. */
function claudeCode(state: { signedIn: boolean; plan?: string }) {
  const logins: Scripted[] = []
  const { run, started } = scripted((command) => {
    switch (command.args.join(' ')) {
      case 'auth status --json':
        command.say(
          state.signedIn
            ? JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'someone@example.invalid', subscriptionType: state.plan ?? 'max' })
            : JSON.stringify({ loggedIn: false, authMethod: 'none' })
        )
        command.exit(state.signedIn ? 0 : 1)
        break
      case 'auth logout':
        state.signedIn = false
        command.say('Successfully logged out from your Anthropic account.\n')
        command.exit(0)
        break
      case 'auth login --claudeai':
        command.say("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?code=true\nPaste code here if prompted > ")
        logins.push(command)
        break
      default:
        command.exit(1)
    }
  })
  return { run, started, logins, state }
}

function account(run: RunClaude | null) {
  const changes: ClaudeStatus[] = []
  const opened: string[] = []
  const claude = new ClaudeAccount({
    run,
    openUrl: async (url) => void opened.push(url),
    onChange: (status) => changes.push(status)
  })
  return { claude, changes, opened }
}

async function until(check: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 3000
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('what Claude Code says', () => {
  it('reads the status: the plan, an API key, or not signed in', () => {
    expect(statusFromJson({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'a@b.invalid' })).toEqual({
      signedIn: true,
      method: 'subscription',
      plan: 'max'
    })
    expect(statusFromJson({ loggedIn: true, authMethod: 'oauth_token' })).toEqual({ signedIn: true, method: 'subscription', plan: '' })
    expect(statusFromJson({ loggedIn: true, authMethod: 'api_key', apiKeySource: '/login managed key' })).toEqual({
      signedIn: true,
      method: 'api-key',
      plan: ''
    })
    expect(statusFromJson({ loggedIn: true, authMethod: 'third_party' })).toEqual({ signedIn: true, method: 'other', plan: '' })
    expect(statusFromJson({ loggedIn: false, authMethod: 'none' })).toEqual({ signedIn: false, method: '', plan: '' })
    expect(statusFromJson(null)).toEqual({ signedIn: false, method: '', plan: '' })
  })

  it('takes only an https page of Anthropic as the sign-in page', () => {
    expect(signInAddress('visit:\nhttps://claude.ai/oauth/authorize?code=true&x=1\nPaste code')).toBe('https://claude.ai/oauth/authorize?code=true&x=1')
    expect(signInAddress('https://platform.claude.com/oauth/authorize?a=b')).toBe('https://platform.claude.com/oauth/authorize?a=b')
    expect(signInAddress('http://claude.ai/oauth/authorize')).toBe('')
    expect(signInAddress('https://claude.ai.example.com/oauth https://example.com/claude.ai')).toBe('')
    expect(signInAddress('Opening browser to sign in…')).toBe('')
  })
})

describe('the sign-in in the settings', () => {
  it('says when Claude Code is missing', async () => {
    const { claude } = account(null)
    expect(await claude.status()).toMatchObject({ installed: false, signedIn: false })
  })

  it('shows the plan, and never the email address', async () => {
    const { claude } = account(claudeCode({ signedIn: true, plan: 'pro' }).run)
    const status = await claude.status()
    expect(status).toEqual({
      installed: true,
      signedIn: true,
      method: 'subscription',
      plan: 'pro',
      signingIn: false,
      signInPage: false,
      error: ''
    })
    expect(JSON.stringify(status)).not.toContain('example.invalid')
  })

  it('signs in through the browser and signs out', async () => {
    const code = claudeCode({ signedIn: false })
    const { claude, changes, opened } = account(code.run)
    expect((await claude.status()).signedIn).toBe(false)

    const waiting = await claude.startSignIn()
    expect(waiting).toMatchObject({ signingIn: true, signInPage: false })
    expect(code.started.at(-1)?.args).toEqual(['auth', 'login', '--claudeai'])
    // Once Claude Code printed the address, the page can be opened again.
    await until(() => changes.some((s) => s.signInPage), 'the sign-in page')
    await claude.openSignInPage()
    expect(opened).toEqual(['https://claude.ai/oauth/authorize?code=true'])
    // A second click while it waits starts nothing new.
    expect(await claude.startSignIn()).toMatchObject({ signingIn: true })
    expect(code.logins).toHaveLength(1)

    // The browser part is done: Claude Code keeps the sign-in and ends, and the settings show the plan.
    code.state.signedIn = true
    code.logins[0].say('Login successful.\n')
    code.logins[0].exit(0)
    await until(() => changes.at(-1)?.signingIn === false, 'the end of the sign-in')
    expect(changes.at(-1)).toMatchObject({ signedIn: true, method: 'subscription', plan: 'max', signingIn: false, signInPage: false, error: '' })

    const out = await claude.signOut()
    expect(out).toMatchObject({ signedIn: false, error: '' })
    expect(changes.at(-1)).toMatchObject({ signedIn: false })
    expect(code.started.map((c) => c.args.join(' '))).toContain('auth logout')
  })

  it('says when the sign-in did not finish, and is quiet when you cancel it', async () => {
    const code = claudeCode({ signedIn: false })
    const { claude, changes } = account(code.run)
    await claude.startSignIn()
    await until(() => code.logins.length === 1, 'the login')
    code.logins[0].say('OAuth error: the code has expired\n')
    code.logins[0].exit(1)
    await until(() => changes.some((s) => s.error !== ''), 'the error')
    expect(changes.at(-1)).toMatchObject({ signingIn: false, error: 'The sign-in did not finish: OAuth error: the code has expired' })

    await claude.startSignIn()
    await until(() => code.logins.length === 2, 'the second login')
    const status = await claude.cancelSignIn()
    expect(code.logins[1].killed).toBe(true)
    expect(status).toMatchObject({ signingIn: false, signedIn: false, error: '' })
  })

  it('ends a waiting sign-in when the app quits', async () => {
    const code = claudeCode({ signedIn: false })
    const { claude } = account(code.run)
    await claude.startSignIn()
    await until(() => code.logins.length === 1, 'the login')
    claude.close()
    expect(code.logins[0].killed).toBe(true)
  })
})

describe('the program', () => {
  it('starts a command and reads what it prints', async () => {
    const run = claudeRunner(process.execPath, () => ({ PATH: process.env.PATH }), os.tmpdir())
    const command = run(['-e', 'process.stdout.write("out "); process.stderr.write("err"); process.exit(3)'])
    let output = ''
    command.onOutput((text) => (output += text))
    expect(await command.done).toBe(3)
    expect(output).toContain('out')
    expect(output).toContain('err')
  })

  it('says when the program cannot start', async () => {
    const run = claudeRunner(path.join(os.tmpdir(), 'no-such-claude'), () => ({}), os.tmpdir())
    const command = run(['auth', 'status'])
    let output = ''
    command.onOutput((text) => (output += text))
    expect(await command.done).toBeNull()
    expect(output).toContain('Claude Code could not start')
  })

  it('finds no Claude Code for a system it does not come for', () => {
    expect(findClaude('plan9', 'mips')).toBeNull()
  })

  // The real Claude Code, with a home of its own: never the sign-in of this computer.
  it.runIf(process.env.OPERGENT_REAL_CLAUDE === '1' && process.platform !== 'win32')('asks the real Claude Code', async () => {
    const binary = findClaude()
    expect(binary).not.toBeNull()
    const home = await mkdtemp(path.join(os.tmpdir(), 'opergent-claude-home-'))
    try {
      const { claude } = account(claudeRunner(binary!, () => ({ HOME: home, PATH: '/usr/bin:/bin' }), home))
      expect(await claude.status()).toMatchObject({ installed: true, signedIn: false, method: '', error: '' })
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})
