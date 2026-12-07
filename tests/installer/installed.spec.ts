import { _electron as electron, expect, test } from '@playwright/test'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// Checks the app as the installer put it on this computer. The workflow in
// .github/workflows/installer.yml installs it on Windows and names the
// installed Opergent.exe in OPERGENT_INSTALLED; without it, nothing runs here.
// Unlike the other tests, this one starts the real Claude Code and Codex, but
// only to ask for their version and whether they are signed in.

const exe = process.env.OPERGENT_INSTALLED ?? ''
const modules = path.join(path.dirname(exe), 'resources', 'app', 'node_modules')

test.skip(!exe, 'Runs after the installer, with OPERGENT_INSTALLED set to the installed Opergent.exe.')

function packageJson(file: string): { version?: string; claudeCodeVersion?: string } {
  return JSON.parse(readFileSync(file, 'utf8')) as { version?: string; claudeCodeVersion?: string }
}

/** What a program prints for --version. */
function printedVersion(program: string): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(program, ['--version'], { timeout: 120_000, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout.trim())))
  )
}

test('Claude Code and Codex come with the app and start', async () => {
  const claude = path.join(modules, '@anthropic-ai', 'claude-agent-sdk-win32-x64', 'claude.exe')
  const codex = path.join(modules, '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe')
  expect(existsSync(claude), claude).toBe(true)
  expect(existsSync(codex), codex).toBe(true)

  const claudeVersion = packageJson(path.join(modules, '@anthropic-ai', 'claude-agent-sdk', 'package.json')).claudeCodeVersion
  const codexVersion = packageJson(path.join(modules, '@openai', 'codex', 'package.json')).version
  expect(claudeVersion).toMatch(/^\d+\.\d+\.\d+$/)
  expect(codexVersion).toMatch(/^\d+\.\d+\.\d+/)
  expect(await printedVersion(claude)).toContain(claudeVersion)
  expect(await printedVersion(codex)).toContain(codexVersion)
})

test('the installed app starts and finds Claude Code and Codex', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'opergent-installed-'))
  const userData = await mkdtemp(path.join(os.tmpdir(), 'opergent-installed-userdata-'))
  const pageErrors: string[] = []
  const opergent = await electron.launch({
    executablePath: exe,
    // Its own base folder and data, as in the other tests, but no stand-ins.
    env: { ...process.env, OPERGENT_BASE: base, OPERGENT_USER_DATA: userData },
    colorScheme: null
  })
  try {
    const info = await opergent.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion() }))
    expect(info).toEqual({ packaged: true, version: packageJson(path.join(__dirname, '..', '..', 'package.json')).version })

    const page = await opergent.firstWindow()
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log(`Console error in the window: ${msg.text()}`)
    })
    await page.waitForSelector('.topbar')
    await page.getByRole('button', { name: 'Settings' }).click()

    // Both answered: signed out, as on a new computer, and without an error.
    for (const id of ['claude-settings', 'codex-settings']) {
      const section = page.getByTestId(id)
      await expect(section).toContainText('Not signed in', { timeout: 120_000 })
      await expect(section.getByRole('alert')).toHaveCount(0)
    }
    expect(pageErrors).toEqual([])
  } finally {
    await opergent.close()
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
})
