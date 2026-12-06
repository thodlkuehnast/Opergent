import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// Claude personas in the Claude sandbox, with the stand-in for WSL from
// src/main/agents/wsl/fake.ts. “Opergent” is there but not set up yet, so the
// settings have to set it up and sign in to Claude Code in it.

let app: ElectronApplication
let page: Page
let base: string
let userData: string
const screenshots = process.env.OPERGENT_SCREENSHOTS
const pageErrors: string[] = []

async function shot(name: string): Promise<void> {
  if (!screenshots) return
  await mkdir(screenshots, { recursive: true })
  await page.addStyleTag({ content: '.notices { display: none !important; }' })
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(screenshots, `${name}.png`) })
}

async function post(text: string): Promise<void> {
  await page.getByLabel('Message', { exact: true }).fill(text)
  await page.keyboard.press('Enter')
}

test.beforeAll(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'opergent-e2e-claude-sandbox-'))
  userData = await mkdtemp(path.join(os.tmpdir(), 'opergent-userdata-claude-sandbox-'))
  const args = ['.']
  if (process.platform === 'linux') args.unshift('--no-sandbox')
  if (process.env.OPERGENT_SCALE) args.unshift(`--force-device-scale-factor=${process.env.OPERGENT_SCALE}`)
  app = await electron.launch({
    args,
    env: {
      ...process.env,
      OPERGENT_BASE: base,
      OPERGENT_USER_DATA: userData,
      OPERGENT_FAKE_CLAUDE: '1',
      OPERGENT_FAKE_CLAUDE_SANDBOX: 'not-set-up'
    }
  })
  page = await app.firstWindow()
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') pageErrors.push(msg.text())
  })
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await page.waitForSelector('.topbar')
})

test.afterAll(async () => {
  await app?.close()
  await rm(base, { recursive: true, force: true })
  await rm(userData, { recursive: true, force: true })
})

test('Claude personas in the sandbox: set up, sign in, commands, deleting and sites', async () => {
  // Not set up yet: Settings shows what is there and what is missing
  await page.getByRole('button', { name: 'Settings' }).click()
  const sandbox = page.getByTestId('claude-sandbox-settings')
  await expect(sandbox).toContainText('Claude sandbox on this computer')
  await expect(sandbox.locator('.sandbox-need.on', { hasText: 'WSL 2' })).toBeVisible()
  await expect(sandbox.locator('.sandbox-need.on', { hasText: 'The Linux “Opergent”' })).toBeVisible()
  await expect(sandbox.locator('.sandbox-need.off', { hasText: 'bubblewrap and socat' })).toBeVisible()
  await expect(sandbox.locator('.sandbox-need.off', { hasText: 'Windows programs switched off' })).toBeVisible()
  await expect(sandbox.locator('.sandbox-need.off', { hasText: /Claude Code \d+\.\d+\.\d+/ })).toBeVisible()
  await expect(sandbox.getByText('Not set up', { exact: true })).toBeVisible()
  await expect(sandbox.getByRole('button', { name: 'Set up', exact: true })).toBeVisible()
  // Without Claude Code in Linux there is nothing to sign in to yet
  await expect(sandbox.getByRole('button', { name: 'Sign in to Claude Code' })).toHaveCount(0)
  await shot('41-claude-sandbox-not-set-up')

  // A persona that may run commands, with the sandbox on: the profile says it is not set up yet
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.getByRole('button', { name: 'New persona' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Mira')
  await expect(page.getByText('The Claude sandbox is not set up on this computer yet')).toBeVisible()
  await page.getByRole('button', { name: 'Create persona' }).click()
  await expect(page.locator('.list-item', { hasText: 'Mira' })).toBeVisible()

  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByRole('button', { name: 'New topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Sandbox check')
  await page.locator('.dialog').getByRole('button', { name: '+ Add participant' }).click()
  await page.getByRole('listbox', { name: 'AI profiles' }).getByRole('option', { name: /^Mira\b/ }).click()
  await page.getByRole('button', { name: 'Create topic' }).click()
  await expect(page.locator('.room-item', { hasText: 'Main room' })).toBeVisible()
  const chat = page.locator('[data-pane="chat"]')
  const approval = page.locator('.approval-card')

  // Until it is set up, Mira runs commands in Windows, each with a card; the room learns it once
  await post('run a command')
  await expect(approval).toContainText('echo hello')
  await expect(
    chat.getByText(
      'The Claude sandbox is not set up on this computer yet, so Mira runs commands in Windows, each with your approval. Set it up under Settings, at “Claude sandbox on this computer”.'
    )
  ).toBeVisible()
  await approval.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(page.locator('.message', { hasText: 'The command printed hello.' })).toHaveCount(1)

  // Set up: every step shows, then the sandbox is ready; Claude Code in Linux signs in on its own
  await page.getByRole('button', { name: 'Settings' }).click()
  await sandbox.getByRole('button', { name: 'Set up', exact: true }).click()
  const steps = sandbox.getByTestId('claude-sandbox-steps')
  await expect(steps).toContainText('Install bubblewrap and socat in “Opergent” (as root there)')
  await expect(steps).toContainText('Switch off Windows programs in “Opergent”')
  await expect(sandbox.getByText('Ready', { exact: true })).toBeVisible()
  await expect(steps.locator('.setup-step.done')).toHaveCount(5)
  await expect(sandbox.locator('.sandbox-need.off')).toHaveCount(0)
  await expect(sandbox.getByText('Not signed in', { exact: true })).toBeVisible()
  await sandbox.getByRole('button', { name: 'Sign in to Claude Code' }).click()
  // The sign-in page cannot return to Claude Code in Linux: its code goes there from Settings
  await expect(sandbox.getByText('Sign in on the page in your browser …')).toBeVisible()
  const code = sandbox.getByLabel('Code of the sign-in page')
  await code.fill('not a code')
  await sandbox.getByRole('button', { name: 'Send code' }).click()
  await expect(sandbox.getByRole('alert')).toContainText('That does not look like the full code.')
  await shot('42-claude-sandbox-code')
  await code.fill('stand-in#code')
  await sandbox.getByRole('button', { name: 'Send code' }).click()
  await expect(sandbox.getByText('Signed in', { exact: true })).toBeVisible()
  await expect(sandbox).toContainText('Claude Max')
  await expect(sandbox).not.toContainText('@')
  await shot('42-claude-sandbox-ready')

  // The profile now says where Claude Code runs
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.locator('.list-item', { hasText: 'Mira' }).click()
  await expect(page.getByText('With the right “commands” and the sandbox on, Claude Code runs in the Claude sandbox on this computer')).toBeVisible()

  // In the sandbox the command runs without a card
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.locator('.card', { hasText: 'Sandbox check' }).click()
  await post('run a command')
  await expect(page.locator('.message', { hasText: 'The command printed hello.' })).toHaveCount(2)
  await expect(page.getByTestId('live-turn')).toHaveCount(0)
  await expect(approval).toHaveCount(0)

  // Deleting files comes as a card, also in the sandbox, without “Always allow”
  await post('delete the file')
  await expect(approval).toContainText('rm notes.txt')
  await expect(approval).toContainText('Deleting files needs your approval, also in the sandbox.')
  await expect(approval.getByRole('button')).toHaveText(['Allow', 'Deny'])
  await shot('43-claude-sandbox-delete')
  await approval.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(page.locator('.message', { hasText: 'The file is gone.' })).toBeVisible()

  // A site the topic does not allow comes as a card; “Always allow in this topic” lets it through from then on
  await post('fetch a page with curl')
  await expect(approval).toContainText('Wants to connect to the network')
  await expect(approval.locator('.approval-detail')).toHaveText('example.com')
  await expect(approval).toContainText('Commands in the sandbox reach only the sites you allowed for this topic.')
  await shot('44-claude-sandbox-network')
  await approval.getByRole('button', { name: 'Always allow in this topic' }).click()
  await expect(page.locator('.message', { hasText: 'The page says Example Domain.' })).toHaveCount(1)
  await post('fetch a page with curl again')
  await expect(page.locator('.message', { hasText: 'The page says Example Domain.' })).toHaveCount(2)
  await expect(approval).toHaveCount(0)

  expect(pageErrors).toEqual([])
})
