import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// OpenAI personas through Codex, with the stand-in from src/main/agents/codex/fake.ts.
// The app pretends to run on Windows, starts signed out of ChatGPT and without
// the Codex sandbox, so the settings have to set both up.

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
  base = await mkdtemp(path.join(os.tmpdir(), 'opergent-e2e-codex-'))
  userData = await mkdtemp(path.join(os.tmpdir(), 'opergent-userdata-codex-'))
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
      OPERGENT_FAKE_WINDOWS: '1',
      OPERGENT_FAKE_CODEX_SIGNED_IN: '0',
      OPERGENT_FAKE_CODEX_SANDBOX: '0'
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

test('OpenAI personas: ChatGPT sign-in, Codex sandbox, approvals and limits', async () => {
  // Signed out and without sandbox at first
  await page.getByRole('button', { name: 'Settings' }).click()
  const codex = page.getByTestId('codex-settings')
  await expect(codex).toContainText('Not signed in')
  await expect(codex.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeVisible()
  await expect(codex).toContainText('Not set up')

  // Two OpenAI personas: Nova with the sandbox, Orion without
  await page.getByRole('button', { name: 'Personas' }).click()
  for (const [name, sandbox] of [
    ['Nova', true],
    ['Orion', false]
  ] as const) {
    await page.getByRole('button', { name: 'New persona' }).click()
    await page.getByLabel('Name', { exact: true }).fill(name)
    await page.getByLabel('Provider', { exact: true }).selectOption('openai')
    await expect(page.getByText('OpenAI personas use the sandbox of Codex')).toBeVisible()
    // The models come from Codex, all in the list; the ones Codex leaves out of its own list under “More models”, and without “ultra”
    const model = page.getByLabel('Model', { exact: true })
    await expect(model).toHaveValue('gpt-6.2-sol')
    await expect(model.locator('option[value="gpt-6.2-sol"]')).toHaveText('GPT-6.2 Sol')
    await expect(model.locator('option[value="gpt-5.5"]')).toHaveText('GPT-5.5 (older)')
    await expect(model.locator('optgroup[label="More models"] option[value="codex-review"]')).toHaveText('Codex Review')
    await expect(page.getByLabel('Effort', { exact: true }).locator('option')).toHaveCount(5)
    if (!sandbox) await page.locator('.switch-row', { hasText: 'Sandbox' }).first().locator('input').uncheck()
    await page.getByRole('button', { name: 'Create persona' }).click()
    await expect(page.locator('.list-item', { hasText: name })).toBeVisible()
  }

  // A topic with both
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByRole('button', { name: 'New topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Codex check')
  for (const name of ['Nova', 'Orion']) {
    await page.locator('.dialog').getByRole('button', { name: '+ Add participant' }).click()
    await page.getByRole('listbox', { name: 'AI profiles' }).getByRole('option', { name: new RegExp(`^${name}\\b`) }).click()
  }
  await page.getByRole('button', { name: 'Create topic' }).click()
  await expect(page.locator('.room-item', { hasText: 'Main room' })).toBeVisible()
  // The chat of the room; the log below the files shows the same texts
  const chat = page.locator('[data-pane="chat"]')

  // Not signed in: the note says where to sign in
  await post('Hello Codex team!')
  await expect(chat.getByText('Nova could not answer because Codex is not signed in with ChatGPT. Sign in under Settings and post again.')).toBeVisible()
  await expect(chat.getByText('Orion could not answer because Codex is not signed in with ChatGPT.')).toBeVisible()

  // Sign in: the browser part is pretend
  await page.getByRole('button', { name: 'Settings' }).click()
  await codex.getByRole('button', { name: 'Sign in with ChatGPT' }).click()
  await expect(codex).toContainText('Signed in')
  await expect(codex).toContainText('ChatGPT Plus')
  await expect(codex).not.toContainText('@')

  // Orion needs no sandbox and answers; Nova needs it
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.locator('.card', { hasText: 'Codex check' }).click()
  await post('Hello again!')
  await expect(page.locator('.message', { hasText: 'Hello, this is Orion. I read your post.' })).toBeVisible()
  await expect(
    chat.getByText('Nova could not answer: The Codex sandbox is not set up on this computer yet. Set it up under Settings, or switch off the sandbox in the profile of Nova.')
  ).toBeVisible()

  // Set up the sandbox: without administrator rights it does not lock the folders no AI may reach, so the settings offer the other setup
  await page.getByRole('button', { name: 'Settings' }).click()
  await codex.getByRole('button', { name: 'Set up without administrator rights' }).click()
  await expect(codex).toContainText('Ready, without administrator rights')
  await shot('18-codex-sandbox-unelevated')
  await codex.getByRole('button', { name: 'Set up with administrator rights' }).click()
  await expect(codex.getByText('Ready', { exact: true })).toBeVisible()
  await expect(codex.getByText('Ready, without administrator rights')).toHaveCount(0)
  await shot('18-chatgpt-settings')

  // Without sandbox, Codex asks before a command
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.locator('.card', { hasText: 'Codex check' }).click()
  await post('@Orion run a command')
  const card = page.locator('.approval-card')
  await expect(card).toContainText('echo hello')
  // The top bar shows the mark of OpenAI for Orion at work
  await expect(page.getByTestId('agents-status').getByRole('img', { name: 'Orion, OpenAI' })).toBeVisible()
  await expect(card).toContainText('Without a sandbox, commands need your approval.')
  await expect(card.getByRole('button', { name: 'Always allow for Orion' })).toBeVisible()
  await shot('19-codex-card')
  await card.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(page.locator('.message', { hasText: 'The command printed hello.' })).toHaveCount(1)

  // In the sandbox, the command runs without a card; the post shows the model, the head of the chat the limits
  await post('@Nova run a command')
  await expect(page.locator('.message', { hasText: 'The command printed hello.' })).toHaveCount(2)
  const nova = page.locator('.row', { has: page.locator('.message', { hasText: 'The command printed hello.' }) }).last()
  await expect(nova.locator('.meta')).toContainText('Nova')
  await expect(nova.locator('.meta')).toContainText('GPT-6.2 Sol')
  const roomLimits = page.locator('.column-head').getByTestId('room-limits')
  await expect(roomLimits).toContainText('Weekly 57% left')
  await expect(roomLimits).toContainText('5h 79% left')
  await expect(page.getByTestId('live-turn')).toHaveCount(0)
  await shot('20-codex-answers')

  // Nova's sandbox keeps the folders no AI may reach from her commands
  await post('@Nova what do you get')
  await expect(page.locator('.message', { hasText: /Tools: commands \(workspace-write, \d+ paths locked, on-request\)/ })).toBeVisible()

  expect(pageErrors).toEqual([])
})
