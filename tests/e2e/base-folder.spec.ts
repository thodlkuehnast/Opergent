import { _electron as electron, expect, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// Without a chosen base folder, the app works in Opergent in Documents, or in
// the base folder of earlier versions on the desktop while that one holds data.
// A temporary home folder stands in for yours: on Linux, Electron finds
// Documents and Desktop in it, as user-dirs.dirs of a desktop names them.
// Elsewhere it would find your real ones, so these tests run only on Linux.

test.skip(process.platform !== 'linux', 'Electron finds Documents and Desktop through HOME only on Linux')

let home: string
let userData: string

test.beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'opergent-home-'))
  await mkdir(path.join(home, '.config'))
  await writeFile(path.join(home, '.config', 'user-dirs.dirs'), 'XDG_DESKTOP_DIR="$HOME/Desktop"\nXDG_DOCUMENTS_DIR="$HOME/Documents"\n')
  userData = await mkdtemp(path.join(os.tmpdir(), 'opergent-userdata-base-'))
})

test.afterEach(async () => {
  await rm(home, { recursive: true, force: true })
  await rm(userData, { recursive: true, force: true })
})

/** Starts the app in the temporary home folder and reads the base folder under Settings. */
async function baseFolderShown(): Promise<string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
  delete env.OPERGENT_BASE
  delete env.XDG_CONFIG_HOME
  Object.assign(env, { HOME: home, OPERGENT_USER_DATA: userData, OPERGENT_FAKE_CLAUDE: '1' })
  const app = await electron.launch({ args: ['--no-sandbox', '.'], env })
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('.topbar')
    await page.getByRole('button', { name: 'Settings' }).click()
    const field = page.locator('.field', { has: page.locator('.field-label', { hasText: /^Base folder$/ }) })
    return (await field.locator('.path').textContent()) ?? ''
  } finally {
    await app.close()
  }
}

test('the base folder is Opergent in Documents', async () => {
  expect(await baseFolderShown()).toBe(path.join(home, 'Documents', 'Opergent'))
  expect(existsSync(path.join(home, 'Documents', 'Opergent', 'data', 'GENERAL_RULES.md'))).toBe(true)
  expect(existsSync(path.join(home, 'Desktop', 'ai_lokal_chatroom'))).toBe(false)
})

test('the base folder of earlier versions stays in use while it holds data', async () => {
  const earlier = path.join(home, 'Desktop', 'ai_lokal_chatroom')
  await mkdir(path.join(earlier, 'data'), { recursive: true })
  expect(await baseFolderShown()).toBe(earlier)
  expect(existsSync(path.join(earlier, 'data', 'GENERAL_RULES.md'))).toBe(true)
  expect(existsSync(path.join(home, 'Documents', 'Opergent'))).toBe(false)
})
