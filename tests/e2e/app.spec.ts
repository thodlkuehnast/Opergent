import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// Starts the built app (npm run test:e2e builds it first) with its own
// temporary base folder, so nothing touches real data. Claude Code is replaced
// by the stand-in from src/main/agents/fake.ts, so no AI is asked for real.

let app: ElectronApplication
let page: Page
let base: string
let userData: string
const screenshots = process.env.OPERGENT_SCREENSHOTS
const pageErrors: string[] = []

/** The commits of a memory, newest first: “author | message”. */
function history(dir: string): Promise<string[]> {
  return new Promise((resolve, reject) =>
    execFile('git', ['log', '--format=%an | %s'], { cwd: dir }, (err, stdout) => (err ? reject(err) : resolve(stdout.trim().split('\n'))))
  )
}

function monthKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** The chat of the open room; the log below the files shows the same texts. */
function chat(page: Page): Locator {
  return page.locator('[data-pane="chat"]')
}

/** The background color the window computes for an element. */
function background(locator: Locator): Promise<string> {
  type View = { getComputedStyle(element: unknown): { backgroundColor: string } }
  return locator.evaluate((el) => (globalThis as unknown as View).getComputedStyle(el).backgroundColor)
}

/** The fill the window computes for a part of a picture, such as the mark of a provider. */
function fill(locator: Locator): Promise<string> {
  type View = { getComputedStyle(element: unknown): { fill: string } }
  return locator.evaluate((el) => (globalThis as unknown as View).getComputedStyle(el).fill)
}

/** + Add participant in the topic dialog, then the AI from the list. */
async function addParticipant(name: string): Promise<void> {
  await page.locator('.dialog').getByRole('button', { name: '+ Add participant' }).click()
  await page.getByRole('listbox', { name: 'AI profiles' }).getByRole('option', { name: new RegExp(`^${name}\\b`) }).click()
  await expect(page.locator('.dialog .participant:not(.former)', { hasText: name })).toBeVisible()
}

async function shot(name: string): Promise<void> {
  if (!screenshots) return
  await mkdir(screenshots, { recursive: true })
  // Without the notices, which come and go; they are back after the picture.
  const style = await page.addStyleTag({ content: '.notices { display: none !important; }' })
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(screenshots, `${name}.png`) })
  await style.evaluate((el) => (el as unknown as { remove(): void }).remove())
}

test.beforeAll(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'opergent-e2e-'))
  userData = await mkdtemp(path.join(os.tmpdir(), 'opergent-userdata-'))
  const args = ['.']
  if (process.platform === 'linux') args.unshift('--no-sandbox')
  // A pretend microphone that beeps, for voice input.
  args.unshift('--use-fake-device-for-media-stream')
  if (process.env.OPERGENT_SCALE) args.unshift(`--force-device-scale-factor=${process.env.OPERGENT_SCALE}`)
  app = await electron.launch({
    args,
    env: { ...process.env, OPERGENT_BASE: base, OPERGENT_USER_DATA: userData, OPERGENT_FAKE_CLAUDE: '1' },
    // The app sets light or dark itself (Settings → Appearance); Playwright would hold the page to light.
    colorScheme: null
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

test('personas, General Rules, topic, rooms and log', async () => {
  await expect(page.getByRole('heading', { name: 'Topics', exact: true })).toBeVisible()
  expect(existsSync(path.join(base, 'data', 'GENERAL_RULES.md'))).toBe(true)
  expect(existsSync(path.join(base, 'data', 'private'))).toBe(true)

  // Your name
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Your name', { exact: true }).fill('Alex')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible()

  // The backup: when it ran last and how big it is, without your private folder
  await writeFile(path.join(base, 'data', 'big.bin'), Buffer.alloc(3 * 1024 * 1024))
  await writeFile(path.join(base, 'data', 'private', 'big.bin'), Buffer.alloc(5 * 1024 * 1024))
  await page.getByRole('button', { name: 'Back up now' }).click()
  await expect(page.getByText('Backup done.', { exact: true })).toBeVisible()
  const lastBackup = page.getByTestId('last-backup')
  await expect(lastBackup).toHaveText(/^Last backup: .+ · 3\.0\d MB$/)
  await lastBackup.scrollIntoViewIfNeeded()
  await shot('01-backup-size')
  await rm(path.join(base, 'data', 'big.bin'))
  await rm(path.join(base, 'data', 'private', 'big.bin'))

  // Two personas; a new one gets a shade of its provider that no other persona has
  await page.getByRole('button', { name: 'Personas' }).click()
  const color = page.getByLabel('Color', { exact: true })
  await expect(color).toHaveValue('#d97757')
  await page.getByLabel('Name', { exact: true }).fill('Mira')
  await page.getByLabel('Task', { exact: true }).fill('Software architect of the team.')
  await page.getByLabel('Expertise', { exact: true }).fill('TypeScript, Electron, data models.')
  await page.getByLabel('Rules', { exact: true }).fill('- Justify every architecture decision in two sentences.')
  // Every model of the provider in the list, and any other model ID by hand
  const model = page.getByLabel('Model', { exact: true })
  await expect(model).toHaveValue('claude-opus-5-5')
  await expect(model.locator('option')).toHaveText(['Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Haiku 5.5', 'Claude Fable 5.2', 'Other model…'])
  await model.selectOption({ label: 'Other model…' })
  await expect(page.getByLabel('Model ID', { exact: true })).toHaveValue('claude-opus-5-5')
  await model.selectOption('claude-opus-5-5')
  await expect(page.getByLabel('Model ID', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Create persona' }).click()
  await expect(page.locator('.list-item', { hasText: 'Mira' })).toBeVisible()

  await page.getByRole('button', { name: 'New persona' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Kim')
  await expect(color).toHaveValue('#b45309')
  // Closing the color window without a new color is no choice of yours
  await color.dispatchEvent('change')
  await expect(page.getByText('Follows the provider')).toBeVisible()
  // A color you choose stays when the provider changes; Auto goes back to a shade that follows it
  await color.fill('#123456')
  await page.getByLabel('Provider', { exact: true }).selectOption('openai')
  await expect(color).toHaveValue('#123456')
  await page.getByRole('button', { name: 'Auto', exact: true }).click()
  await expect(color).toHaveValue('#4b5563')
  await expect(page.getByText('Follows the provider')).toBeVisible()
  await page.getByLabel('Task', { exact: true }).fill('Reviewer. Checks drafts for gaps.')
  await page.getByLabel('Rights', { exact: true }).selectOption('read')
  await page.getByRole('button', { name: 'Create persona' }).click()
  await expect(page.locator('.list-item', { hasText: 'Kim' })).toBeVisible()
  await page.locator('.list-item', { hasText: 'Mira' }).click()
  await shot('2-personas')

  const kim = await readFile(path.join(base, 'data', 'personas', 'kim', 'persona.md'), 'utf8')
  expect(kim).toContain('provider: openai')
  expect(kim).toContain('model: gpt-6.2-sol')
  expect(kim).toContain('rights: read')
  expect(kim).toContain('sandbox: true')
  expect(existsSync(path.join(base, 'data', 'personas', 'mira', 'memory', 'Memory.md'))).toBe(true)

  // General Rules, at the top of the page Rules
  await page.locator('.topbar').getByRole('button', { name: 'Rules', exact: true }).click()
  const general = page.getByTestId('general-rules')
  await general.getByLabel('General Rules', { exact: true }).fill('# General Rules\n\n- Answer in English.\n- Say briefly what you did.\n')
  await general.getByRole('button', { name: 'Save' }).click()
  await expect(general.getByText('All changes saved.')).toBeVisible()
  expect(await readFile(path.join(base, 'data', 'GENERAL_RULES.md'), 'utf8')).toContain('- Answer in English.')

  // A topic with both personas
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByRole('button', { name: 'New topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Website relaunch')
  await page.getByLabel('Description', { exact: true }).fill('The website gets a new design and faster pages.')
  await addParticipant('Mira')
  await addParticipant('Kim')
  await shot('1-new-topic')
  await page.getByRole('button', { name: 'Create topic' }).click()

  await expect(page.locator('.room-item', { hasText: 'Main room' })).toBeVisible()
  await expect(chat(page).getByText('Main room created. All participants of the topic are here: Mira, Kim.')).toBeVisible()
  const [topicId] = await readdir(path.join(base, 'data', 'topics'))
  expect(topicId).toMatch(/^[a-z0-9]{12}$/)
  const workFolder = path.join(base, 'work', topicId)
  expect(existsSync(path.join(base, 'data', 'personas', 'kim', 'memory', 'topics', topicId, 'Memory.md'))).toBe(true)

  // Files appear in the explorer by themselves
  await mkdir(path.join(workFolder, 'draft'), { recursive: true })
  await writeFile(path.join(workFolder, 'draft', 'home.html'), '<h1>Welcome</h1>\n')
  await writeFile(path.join(workFolder, 'Requirements.md'), '# Requirements\n')
  await expect(page.locator('.tree-row', { hasText: 'Requirements.md' })).toBeVisible({ timeout: 10_000 })
  await page.locator('.tree-row', { hasText: 'draft' }).click()
  await expect(page.locator('.tree-row', { hasText: 'home.html' })).toBeVisible()

  // Below the files, the log of the open room shows as it grows
  const liveLog = page.getByTestId('live-log')
  await expect(liveLog.locator('.editor-title')).toContainText('Log of # Main room')
  await expect(liveLog).toContainText('Main room created.')

  // Your message goes into the log in the data folder
  await page.getByLabel('Message', { exact: true }).fill('Hello team! We are rebuilding the website.\nThe home page first, then the rest.')
  await page.keyboard.press('Enter')
  await expect(page.locator('.message', { hasText: 'Hello team! We are rebuilding the website.' })).toBeVisible()
  await expect(page.locator('.message .author', { hasText: 'Alex' })).toBeVisible()
  // Mira answers through Claude Code, Kim through Codex
  await expect(page.locator('.message', { hasText: 'Hello, this is Mira. I read your post.' })).toBeVisible()
  await expect(page.locator('.message', { hasText: 'Hello, this is Kim. I read your post.' })).toBeVisible()
  // Each post shows the mark of the provider and the effort next to the model
  const miraMeta = page.locator('.message', { hasText: 'Hello, this is Mira.' }).locator('.meta')
  const kimMeta = page.locator('.message', { hasText: 'Hello, this is Kim.' }).locator('.meta')
  await expect(miraMeta).toContainText('Claude Opus 5.5 · medium')
  await expect(miraMeta.locator('.meta-mark')).toHaveAttribute('title', 'Claude')
  await expect(miraMeta.locator('.meta-mark text')).toHaveText('C')
  await expect(kimMeta).toContainText('GPT-6.2 Sol · medium')
  await expect(kimMeta.locator('.meta-mark')).toHaveAttribute('title', 'OpenAI')
  await expect(kimMeta.locator('.meta-mark text')).toHaveText('O')
  await expect(page.locator('.column-head .avatar-mark[data-provider="openai"]')).toHaveCount(1)
  await expect(page.getByTestId('live-turn')).toHaveCount(0)
  await expect(page.getByTestId('agents-status')).toHaveCount(0)
  const month = `${monthKey()}.md`
  const log = await readFile(path.join(base, 'data', 'topics', topicId, 'rooms', 'main', month), 'utf8')
  expect(log).toContain('Hello team! We are rebuilding the website.\nThe home page first, then the rest.')
  // Each entry starts with “##>”, that of an AI with its model and effort
  expect(log).toMatch(/^##> \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} · Alex$/m)
  expect(log).toMatch(/^##> \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} · Mira · Claude Opus 5\.5 · effort medium$/m)
  expect(log).toMatch(/^##> \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} · Kim · GPT-6\.2 Sol · effort medium$/m)
  // The log is only in the data folder: no copy in the work folder
  expect(existsSync(path.join(workFolder, 'Log'))).toBe(false)
  expect(existsSync(path.join(base, 'data', 'topics', topicId, 'rooms', 'main', 'sessions.json'))).toBe(true)
  // The log below the files grew with every post and stays at its end
  await expect(liveLog).toContainText('Hello team! We are rebuilding the website.')
  await expect(liveLog).toContainText('Hello, this is Kim. I read your post.')
  await expect(liveLog).not.toContainText('opergent:entry')
  await expect(liveLog.locator('h3', { hasText: /^##> .* · Kim · GPT-6\.2 Sol · effort medium$/ }).first()).toBeVisible()
  const logBody = page.getByTestId('live-log-body')
  await expect.poll(() => logBody.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(40)
  await shot('3-workspace')

  // A second room with Mira only
  await page.getByRole('button', { name: 'New room' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Design review')
  await page.locator('.dialog .check', { hasText: 'Mira' }).click()
  await page.getByRole('button', { name: 'Create room' }).click()
  await expect(page.locator('.room-item.active', { hasText: 'Design review' })).toBeVisible()
  await expect(chat(page).getByText('Room “Design review” created. Participants: Mira.')).toBeVisible()
  await expect(page.locator('.message', { hasText: 'Hello team!' })).toHaveCount(0)
  // The log follows the room; × closes it, "Log" or another room brings it back
  await expect(liveLog.locator('.editor-title')).toContainText('Log of # Design review')
  await expect(liveLog).toContainText('Room “Design review” created.')
  await expect(liveLog).not.toContainText('Hello team!')
  const showLog = page.locator('[data-pane="files"]').getByRole('button', { name: 'Log', exact: true })
  await expect(showLog).toHaveCount(0)
  await liveLog.getByRole('button', { name: 'Close the log' }).click()
  await expect(liveLog).toHaveCount(0)
  await showLog.click()
  await expect(liveLog).toContainText('Room “Design review” created.')
  await liveLog.getByRole('button', { name: 'Close the log' }).click()
  await expect(liveLog).toHaveCount(0)

  await page.locator('.room-item', { hasText: 'Main room' }).click()
  await expect(page.locator('.message', { hasText: 'Hello team!' })).toBeVisible()
  await expect(liveLog).toContainText('Hello team!')

  // Restart keeps everything
  await page.reload()
  await page.waitForSelector('.topbar')
  await page.locator('.card', { hasText: 'Website relaunch' }).click()
  await expect(page.locator('.room-item', { hasText: 'Design review' })).toBeVisible()
  await expect(page.locator('.message', { hasText: 'Hello team!' })).toBeVisible()

  // An old copy of the chat, as earlier versions wrote it: Settings lists it and removes only the files of the app
  await mkdir(path.join(workFolder, 'Log', 'main'), { recursive: true })
  await writeFile(path.join(workFolder, 'Log', 'main', '2026-11.md'), '# Log · Main room · Website relaunch · November 2026\n')
  await writeFile(path.join(workFolder, 'Log', '.rgignore'), '*\n')
  await writeFile(path.join(workFolder, 'Log', 'mine.txt'), 'my own file')
  await page.getByRole('button', { name: 'Settings' }).click()
  const copies = page.getByTestId('old-copies')
  await expect(copies).toContainText('Website relaunch')
  await expect(copies).toContainText('2 files')
  await copies.scrollIntoViewIfNeeded()
  await shot('41-old-copies')
  await copies.getByRole('button', { name: 'Remove' }).click()
  const removeCopy = page.getByRole('dialog', { name: 'Remove the old copy of the chat?' })
  await expect(removeCopy).toContainText('deletes the 2 files it wrote to')
  await removeCopy.getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByText('Removed 2 files. The folder stays, since files of yours are in it.')).toBeVisible()
  await expect(copies).toHaveCount(0)
  expect(existsSync(path.join(workFolder, 'Log', 'main'))).toBe(false)
  expect(await readFile(path.join(workFolder, 'Log', 'mine.txt'), 'utf8')).toBe('my own file')
  await rm(path.join(workFolder, 'Log'), { recursive: true })
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.locator('.card', { hasText: 'Website relaunch' }).click()
  await expect(page.locator('.room-item', { hasText: 'Design review' })).toBeVisible()

  expect(pageErrors).toEqual([])
})

test('Claude asks for approval, remembers “Always allow” and stops', async () => {
  // Design review: only Mira is in this room
  await page.locator('.room-item', { hasText: 'Design review' }).click()
  const message = page.getByLabel('Message', { exact: true })

  // An approval card before the command; Allow runs it once
  await message.fill('Please run a command to check the build.')
  await page.keyboard.press('Enter')
  const approval = page.locator('.approval-card')
  await expect(approval).toBeVisible()
  await expect(approval).toContainText('Wants to run a command')
  await expect(approval.locator('.approval-detail')).toHaveText('echo hello')
  await expect(page.getByTestId('agents-status')).toContainText('1 waiting for your approval')
  await shot('4-approval')
  await approval.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(page.locator('.message', { hasText: 'The command printed hello.' })).toBeVisible()
  await expect(page.locator('.approval-entry', { hasText: 'Allowed by Alex.' })).toBeVisible()
  await expect(page.locator('.approval-entry', { hasText: 'Allowed by Alex.' }).locator('time')).toHaveText(/^\d\d:\d\d$/)
  const toolEntry = page.locator('.tool-entry', { hasText: 'ran a command' })
  await expect(toolEntry).toBeVisible()
  await expect(toolEntry.locator('summary time')).toHaveText(/^\d\d:\d\d$/)
  await expect(approval).toHaveCount(0)
  // Folded; a click shows the command and what it printed
  await toolEntry.locator('summary').click()
  await expect(toolEntry.locator('pre')).toHaveText(['echo hello', 'hello'])

  // Always allow: saved with the persona, the next time without a card
  await message.fill('run a command again')
  await page.keyboard.press('Enter')
  await approval.getByRole('button', { name: 'Always allow for Mira' }).click()
  await expect(page.locator('.approval-entry', { hasText: 'Always allowed by Alex for Mira' })).toBeVisible()
  await expect(page.getByTestId('live-turn')).toHaveCount(0)
  expect(await readFile(path.join(base, 'data', 'personas', 'mira', 'persona.md'), 'utf8')).toContain('Bash(echo:*)')
  await message.fill('run a command once more')
  await page.keyboard.press('Enter')
  await expect(page.locator('.message', { hasText: 'The command printed hello.' })).toHaveCount(3)
  await expect(page.locator('.approval-entry')).toHaveCount(2)

  // Steps one after the other fold into one line; a post folds to its first line, one by one or all at once
  await message.fill('run two commands')
  await page.keyboard.press('Enter')
  await expect(page.locator('.message', { hasText: 'The command printed hello.' })).toHaveCount(4)
  const steps = page.getByTestId('steps')
  await expect(steps).toHaveText(/^▾\d\d:\d\d 2 steps by Mira$/)
  await expect(page.locator('.in-steps .tool-entry')).toHaveCount(2)
  await steps.click()
  await expect(steps).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.in-steps')).toHaveCount(0)
  const lastAnswer = page.locator('.message:not(.mine)').last()
  await lastAnswer.getByRole('button', { name: 'Collapse this post' }).click()
  await expect(lastAnswer.getByTestId('folded-text')).toHaveText('The command printed hello.')
  await lastAnswer.getByTestId('folded-text').click()
  await expect(lastAnswer.getByRole('button', { name: 'Collapse this post' })).toBeVisible()
  const head = page.locator('.column-head')
  await head.getByRole('button', { name: 'Collapse all' }).click()
  await expect(page.getByRole('button', { name: 'Collapse this post' })).toHaveCount(0)
  await expect(page.locator('.message.mine').getByTestId('folded-text').first()).toHaveText('Please run a command to check the build.')
  await shot('5-folded')
  await head.getByRole('button', { name: 'Expand all' }).click()
  await expect(page.getByTestId('folded-text')).toHaveCount(0)
  await expect(steps).toHaveAttribute('aria-expanded', 'true')
  await expect(head.getByRole('button', { name: 'Collapse all' })).toBeVisible()

  // Stop all ends a long turn
  await message.fill('take your time with this one')
  await page.keyboard.press('Enter')
  const live = page.getByTestId('live-turn')
  await expect(live).toContainText('Working on it')
  await expect(page.getByTestId('agents-status')).toContainText('1 AI at work')
  // Next to it the mark of the provider of each AI at work, which names the AI
  await expect(page.getByTestId('agents-status').getByRole('img')).toHaveCount(1)
  await expect(page.getByTestId('agents-status').getByRole('img', { name: 'Mira, Claude' })).toBeVisible()
  // The green lamp also shines next to the room where the AI works, and in the overview next to its topic
  await expect(page.locator('.room-item', { hasText: 'Design review' }).getByTestId('room-working')).toHaveAttribute('title', 'Mira is at work')
  await expect(page.getByTestId('room-working')).toHaveCount(1)
  await page.getByRole('button', { name: 'Topics' }).click()
  const topicLamp = page.getByTestId('topic-card').filter({ hasText: 'Website relaunch' }).getByTestId('topic-working')
  await expect(topicLamp).toHaveAttribute('aria-label', 'Mira is at work')
  await expect(page.getByTestId('topic-working')).toHaveCount(1)
  await page.locator('.card', { hasText: 'Website relaunch' }).click()
  await page.locator('.room-item', { hasText: 'Design review' }).click()
  await expect(live).toContainText('Working on it')
  await shot('5-live')
  await page.getByTestId('agents-status').getByRole('button', { name: 'Stop all' }).click()
  await expect(chat(page).getByText('Mira was stopped.')).toBeVisible()
  await expect(live).toHaveCount(0)
  await expect(page.getByTestId('agents-status')).toHaveCount(0)
  await expect(page.getByTestId('room-working')).toHaveCount(0)

  // A link in an answer shows where it leads before you click it
  await message.fill('share a link to the plan')
  await page.keyboard.press('Enter')
  await expect(page.locator('.message').getByRole('link', { name: 'the plan' })).toHaveAttribute('title', 'https://example.com/plan')

  // The persona shows the command it may always run, and it can be removed
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.locator('.list-item', { hasText: 'Mira' }).click()
  const rule = page.locator('.rule-list li', { hasText: 'Bash(echo:*)' })
  await expect(rule).toContainText('commands that start with “echo”')
  await rule.getByRole('button', { name: 'Remove' }).click()
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.rule-list')).toHaveCount(0)
  // The list empties before the file is saved
  await expect.poll(() => readFile(path.join(base, 'data', 'personas', 'mira', 'persona.md'), 'utf8')).not.toContain('Bash(echo:*)')

  expect(pageErrors).toEqual([])
})

test('titles, your color, tokens, editors, room rules, windows and black box', async () => {
  const [topicId] = await readdir(path.join(base, 'data', 'topics'))
  const workFolder = path.join(base, 'work', topicId)

  // A title for Mira, shown as “Mira, Admin”
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.locator('.list-item', { hasText: 'Mira' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Admin')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.form-card h2')).toHaveText('Mira, Admin')
  await expect(page.locator('.list-item', { hasText: 'Mira, Admin' })).toBeVisible()
  expect(await readFile(path.join(base, 'data', 'personas', 'mira', 'persona.md'), 'utf8')).toContain('title: Admin\n')

  // A black box persona: no profile, no rights
  await page.getByRole('button', { name: 'New persona' }).click()
  await page.locator('.black-box-switch input').check()
  await expect(page.getByLabel('Task', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Rights', { exact: true })).toHaveCount(0)
  await page.getByLabel('Name', { exact: true }).fill('Box')
  await page.getByRole('button', { name: 'Create persona' }).click()
  await expect(page.locator('.list-item', { hasText: 'Black box' })).toContainText('Box')
  const box = await readFile(path.join(base, 'data', 'personas', 'box', 'persona.md'), 'utf8')
  expect(box).toContain('black_box: true')
  expect(box).toContain('rights: talk')

  // Box joins the topic through + Add participant
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.locator('.card', { hasText: 'Website relaunch' }).click()
  await expect(page.locator('.room-item.active', { hasText: 'Main room' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit topic' }).click()
  await expect(page.locator('.dialog .participant', { hasText: 'Mira, Admin' })).toBeVisible()
  await addParticipant('Box')
  await page.locator('.dialog').getByRole('button', { name: 'Save' }).click()
  await expect(chat(page).getByText('Topic participants changed. Added: Box.')).toBeVisible()

  // Mira answers with title, tokens and limits; Box gets nothing but its name and the posts
  await page.getByLabel('Message', { exact: true }).fill('Hello again, what do you get')
  await page.keyboard.press('Enter')
  const boxAnswer = page.locator('.message', { hasText: 'System prompt: "You are Box.". Tools: none.' }).first()
  await expect(boxAnswer).toBeVisible()
  await expect(boxAnswer).toContainText('[Alex]\\nHello again, what do you get')
  await expect(boxAnswer).not.toContainText('Opergent')
  // All answered, so all react once: Mira and Kim agree, Box answers what it read
  await expect(chat(page).getByText('Reaction round: Mira, Kim and Box.')).toBeVisible()
  // Every line of the chat shows its time, also the lines of the app
  await expect(page.locator('.event', { hasText: 'Reaction round: Mira, Kim and Box.' }).locator('time')).toHaveText(/^\d\d:\d\d$/)
  // The first round reacted too; quotes of the posts in other answers do not count
  const reaction = (name: string) => page.locator('.message p', { hasText: new RegExp(`^${name} agrees with the others\\.$`) })
  await expect(reaction('Mira')).toHaveCount(2)
  await expect(reaction('Kim')).toHaveCount(2)
  await expect(page.locator('.message', { hasText: 'System prompt: "You are Box.". Tools: none.' })).toHaveCount(2)
  const miraAnswer = page.locator('.row', { has: page.locator('.message', { hasText: 'System prompt: from the app.' }) })
  await expect(miraAnswer.locator('.meta')).toContainText('Mira, Admin')
  await expect(miraAnswer.locator('.meta')).toContainText('Claude Opus 5.5')
  // What is left of the limits shows at the top right, next to the circles of the AIs, not on each post
  const roomLimits = page.locator('.column-head').getByTestId('room-limits')
  await expect(roomLimits).toContainText('Weekly 66% left')
  await expect(roomLimits).toContainText('5h 88% left')
  await expect(miraAnswer.locator('.meta')).not.toContainText('Weekly')
  const cell = miraAnswer.getByTestId('token-cell')
  await expect(cell).toContainText('In800')
  await expect(cell).toContainText('Cache3,000')
  await expect(cell).toContainText('Context')
  // The line Topic: all tokens of Mira in this topic so far, in all its rooms
  await expect(cell.locator('div[title*="tokens of Mira in this topic so far"]')).toContainText('Topic')
  // Box repeats all it read, word by word, so its reaction takes some seconds
  await expect(page.getByTestId('live-turn')).toHaveCount(0, { timeout: 15_000 })

  // Your posts sit on the right in your color; a click on your circle changes it
  const bubble = page.locator('.message.mine .bubble').last()
  await expect(bubble).toContainText('Hello again, what do you get')
  const yellow = await background(bubble)
  await page.getByRole('button', { name: 'Change your color' }).last().click()
  const colors = page.getByRole('dialog', { name: 'Your color' })
  await expect(colors).toBeVisible()
  await shot('6-color')
  await colors.getByRole('button', { name: 'Color #3B82F6' }).click()
  await expect(colors).toHaveCount(0)
  await expect.poll(() => background(bubble)).not.toBe(yellow)
  await expect
    .poll(async () => JSON.parse(await readFile(path.join(base, 'data', 'settings.json'), 'utf8')).userColor)
    .toBe('#3B82F6')

  // Rules of the room: a click on the room opens them, a second one hides them
  await page.locator('.room-item', { hasText: 'Main room' }).click()
  const rules = page.getByTestId(`editor-rules:${topicId}:main`)
  await expect(rules).toBeVisible()
  const saveRules = rules.getByRole('button', { name: 'Save' })
  const discardRules = rules.getByRole('button', { name: 'Discard' })
  await expect(saveRules).toBeDisabled()
  await expect(discardRules).toBeDisabled()
  await rules.getByLabel('Rules of # Main room').fill('- Answer in one sentence.')
  await expect(saveRules).toBeEnabled()
  await expect(saveRules).toHaveClass(/primary/)
  await expect(discardRules).toHaveClass(/highlight/)
  await saveRules.click()
  await expect(saveRules).toBeDisabled()
  expect(await readFile(path.join(base, 'data', 'topics', topicId, 'rooms', 'main', 'RULES.md'), 'utf8')).toBe(
    '- Answer in one sentence.\n'
  )
  await rules.getByLabel('Rules of # Main room').fill('- Answer in one sentence.\n- Something else')
  await discardRules.click()
  await expect(rules.getByLabel('Rules of # Main room')).toHaveValue('- Answer in one sentence.')
  await shot('7-room-rules')
  await page.locator('.room-item', { hasText: 'Main room' }).click()
  await expect(rules).toHaveCount(0)

  // Markdown files open in the editor below the work folder
  await page.locator('.tree-row', { hasText: 'Requirements.md' }).click()
  const editor = page.getByTestId(`editor-file:${topicId}:Requirements.md`)
  const text = editor.getByLabel('Requirements.md')
  await expect(text).toHaveValue('# Requirements\n')
  await expect(editor.getByRole('button', { name: 'Save' })).toBeDisabled()
  await text.fill('# Requirements\n\n- Fast pages\n')
  // Another file asks before your changes are lost
  await page.locator('.tree-row', { hasText: 'draft' }).click()
  await expect(page.getByRole('heading', { name: 'Discard your changes?' })).toBeVisible()
  await page.locator('.dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(text).toHaveValue('# Requirements\n\n- Fast pages\n')
  await shot('8-editor')
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(editor.getByRole('button', { name: 'Save' })).toBeDisabled()
  expect(await readFile(path.join(workFolder, 'Requirements.md'), 'utf8')).toBe('# Requirements\n\n- Fast pages\n')

  // The windows: drag a line to change the width, drag ⠿ onto another window to swap them
  const rooms = page.locator('[data-pane="rooms"]')
  const before = (await rooms.boundingBox())!.width
  const line = (await page.getByTestId('divider-1').boundingBox())!
  await page.mouse.move(line.x + line.width / 2, line.y + 200)
  await page.mouse.down()
  await page.mouse.move(line.x + line.width / 2 + 60, line.y + 200, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => Math.round((await rooms.boundingBox())!.width)).toBe(Math.round(before + 60))
  await page.getByTestId('grip-chat').dragTo(rooms)
  await expect(page.locator('.workspace > .column').first()).toHaveAttribute('data-pane', 'chat')
  await expect(page.locator('.workspace > .column').last()).toHaveAttribute('data-pane', 'rooms')
  await shot('9-moved-windows')
  await page.reload()
  await page.waitForSelector('.topbar')
  await page.locator('.card', { hasText: 'Website relaunch' }).click()
  await expect(page.locator('.workspace > .column').first()).toHaveAttribute('data-pane', 'chat')
  await page.getByTestId('grip-rooms').dragTo(page.locator('[data-pane="chat"]'))
  await expect(page.locator('.workspace > .column').first()).toHaveAttribute('data-pane', 'rooms')

  // – collapses a window to a narrow bar, and the others get its room; opened again, it is as it was
  const files = page.locator('[data-pane="files"]')
  const roomsWidth = (await rooms.boundingBox())!.width
  const chatWidth = (await chat(page).boundingBox())!.width
  await page.locator('.tree-row', { hasText: 'Requirements.md' }).click()
  await text.fill('# Requirements\n\n- Fast pages\n- Not saved yet\n')
  await page.getByTestId('collapse-files').click()
  await expect(files.locator('.column-head')).toBeHidden()
  await expect(files.getByRole('button', { name: 'Expand Work folder' })).toBeVisible()
  await expect.poll(async () => Math.round((await files.boundingBox())!.width)).toBe(34)
  await expect.poll(async () => (await chat(page).boundingBox())!.width).toBeGreaterThan(chatWidth + 400)
  await files.getByRole('button', { name: 'Expand Work folder' }).click()
  await expect(text).toHaveValue('# Requirements\n\n- Fast pages\n- Not saved yet\n')
  await editor.getByRole('button', { name: 'Discard' }).click()
  await expect(text).toHaveValue('# Requirements\n\n- Fast pages\n')
  // The last open window stays open, and the windows stay collapsed after a restart
  await page.getByTestId('collapse-rooms').click()
  await page.getByTestId('collapse-files').click()
  await expect(page.getByTestId('collapse-chat')).toBeDisabled()
  await shot('9b-collapsed-windows')
  await page.reload()
  await page.waitForSelector('.topbar')
  await page.locator('.card', { hasText: 'Website relaunch' }).click()
  await expect(page.locator('.workspace > .column.collapsed')).toHaveCount(2)
  await page.getByTestId('expand-rooms').click()
  await page.getByTestId('expand-files').click()
  await expect(page.locator('.workspace > .column.collapsed')).toHaveCount(0)
  await expect.poll(async () => Math.round((await rooms.boundingBox())!.width)).toBe(Math.round(roomsWidth))

  // A participant with data turns grey when removed; × again deletes its data for good
  await page.getByRole('button', { name: 'Edit topic' }).click()
  await page.getByRole('button', { name: 'Remove Kim' }).click()
  await expect(page.locator('.dialog .participant.former', { hasText: 'Kim' })).toContainText('Left the topic · kept:')
  await page.getByRole('button', { name: 'Remove Mira' }).click()
  const grey = page.locator('.dialog .participant.former', { hasText: 'Mira, Admin' })
  await expect(grey).toContainText('Left the topic · kept:')
  await expect(page.locator('.dialog .participant').last()).toHaveClass(/former/)
  await shot('10-former-participant')
  await page.getByRole('button', { name: 'Delete Mira for good' }).click()
  await page.getByRole('button', { name: 'Delete for good' }).click()
  await expect(grey).toHaveCount(0)
  await page.locator('.dialog').getByRole('button', { name: 'Save' }).click()
  await expect(chat(page).getByText('Memory and sessions in this topic deleted for good: Mira. Their posts stay in the log.')).toBeVisible()
  await expect(page.locator('.message', { hasText: 'Hello, this is Mira. I read your post.' }).first()).toBeVisible()
  expect(existsSync(path.join(base, 'data', 'personas', 'mira', 'memory', 'topics', topicId))).toBe(false)
  const sessions = JSON.parse(await readFile(path.join(base, 'data', 'topics', topicId, 'rooms', 'main', 'sessions.json'), 'utf8'))
  expect(Object.keys(sessions.personas).sort()).toEqual(['box', 'kim'])

  // A black box topic: every AI in it gets only its name and the posts
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByRole('button', { name: 'New topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Sealed')
  await page.locator('.dialog .black-box-switch input').check()
  await addParticipant('Mira')
  await page.getByRole('button', { name: 'Create topic' }).click()
  await expect(page.locator('.topic-title .badge')).toHaveText('Black box')
  await page.getByLabel('Message', { exact: true }).fill('what do you get')
  await page.keyboard.press('Enter')
  await expect(page.locator('.message', { hasText: 'System prompt: "You are Mira.". Tools: none. Message: "what do you get"' })).toBeVisible()

  expect(pageErrors).toEqual([])
})

test('memories, window heights and the General page', async () => {
  // Still in the black box topic “Sealed”, with Mira
  let sealedId = ''
  for (const id of await readdir(path.join(base, 'data', 'topics'))) {
    if ((await readFile(path.join(base, 'data', 'topics', id, 'topic.md'), 'utf8')).includes('title: Sealed')) sealedId = id
  }
  expect(sealedId).not.toBe('')

  // The memories of the topic sit below the rooms; a click opens one in the editor
  const list = page.getByTestId('memory-list')
  await expect(list.locator('.memory-item')).toHaveText([/Decisions/, /Mira.*personal/, /Mira.*in this topic/])
  await list.locator('.memory-item', { hasText: 'personal' }).click()
  const memory = page.getByTestId(`editor-memory:${sealedId}:persona:mira`)
  const memoryText = memory.getByLabel('Memory of Mira')
  await expect(memoryText).toHaveValue('# Memory of Mira\n\n')
  await expect(page.locator('[data-pane="rooms"] .side-panel')).toContainText('Black box: Mira does not read this file.')
  await memoryText.fill('# Memory of Mira\n\n- Likes tea.\n')
  await memory.getByRole('button', { name: 'Save' }).click()
  await expect(memory.getByRole('button', { name: 'Save' })).toBeDisabled()
  await expect.poll(() => readFile(path.join(base, 'data', 'personas', 'mira', 'memory', 'Memory.md'), 'utf8')).toBe('# Memory of Mira\n\n- Likes tea.\n')

  /** Drags a line up (negative) or down by dy pixels. */
  const drag = async (testId: string, dy: number) => {
    const line = (await page.getByTestId(testId).boundingBox())!
    await page.mouse.move(line.x + line.width / 2, line.y + line.height / 2)
    await page.mouse.down()
    await page.mouse.move(line.x + line.width / 2, line.y + line.height / 2 + dy, { steps: 5 })
    await page.mouse.up()
  }
  const height = async (locator: Locator) => Math.round((await locator.boundingBox())!.height)

  // The line between the lists and the editor moves up and down
  const lower = page.locator('[data-pane="rooms"] .side-panel')
  const lowerBefore = await height(lower)
  await drag('split-rooms', -80)
  await expect.poll(() => height(lower)).toBeGreaterThan(lowerBefore + 60)
  await shot('11-memory')
  await list.locator('.memory-item', { hasText: 'personal' }).click()
  await expect(memory).toHaveCount(0)

  // The message box gets higher
  const box = page.getByLabel('Message', { exact: true })
  const boxBefore = await height(box)
  await drag('split-message', -60)
  await expect.poll(() => height(box)).toBe(boxBefore + 60)

  // The line above a file in the work folder
  await writeFile(path.join(base, 'work', sealedId, 'Notes.md'), '# Notes\n')
  await expect(page.locator('.tree-row', { hasText: 'Notes.md' })).toBeVisible({ timeout: 10_000 })
  await page.locator('.tree-row', { hasText: 'Notes.md' }).click()
  const fileEditor = page.locator('[data-pane="files"] .side-panel')
  await expect(fileEditor).toBeVisible()
  const fileBefore = await height(fileEditor)
  await drag('split-files', 70)
  await expect.poll(() => height(fileEditor)).toBeLessThan(fileBefore - 50)

  // The sizes stay after a restart of the window
  await page.reload()
  await page.waitForSelector('.topbar')
  await page.locator('.card', { hasText: 'Sealed' }).click()
  await expect.poll(() => height(page.getByLabel('Message', { exact: true }))).toBe(boxBefore + 60)

  // General: the structure, the personas and the tokens of each access
  await page.getByRole('button', { name: 'General', exact: true }).click()
  const general = page.getByTestId('general')
  await expect(general.getByTestId('structure-topic')).toHaveCount(2)
  await expect(general.getByTestId('structure-topic').filter({ hasText: 'Sealed' })).toContainText('Black box')
  await expect(general.getByTestId('persona-row').filter({ hasText: 'Box' })).toContainText('Website relaunch: # Main room')
  const claude = general.getByTestId('access-claude-subscription')
  await expect(claude).toContainText('In use')
  await expect(claude).toContainText('weekly 66% left')
  expect(Number(await claude.locator('td.num').first().textContent())).toBeGreaterThan(3)
  const chatgpt = general.getByTestId('access-chatgpt-subscription')
  await expect(chatgpt).toContainText('In use')
  await expect(chatgpt).toContainText('weekly 57% left')
  await shot('12-general')
  // A click on a room opens it
  await general.getByTestId('structure-topic').filter({ hasText: 'Website relaunch' }).getByRole('button', { name: /Main room/ }).click()
  await expect(page.locator('.crumb')).toHaveText('Topic: Website relaunch')
  await expect(page.locator('.room-item.active', { hasText: 'Main room' })).toBeVisible()

  expect(pageErrors).toEqual([])
})

test('the course of a room: reactions, @Name, continue without, handovers and summary', async () => {
  // Two more Claude personas and a topic with three AIs
  await page.getByRole('button', { name: 'Personas' }).click()
  for (const name of ['Lena', 'Noah']) {
    await page.getByRole('button', { name: 'New persona' }).click()
    await page.getByLabel('Name', { exact: true }).fill(name)
    await page.getByRole('button', { name: 'Create persona' }).click()
    await expect(page.locator('.list-item', { hasText: name })).toBeVisible()
  }
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByRole('button', { name: 'New topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Team')
  await addParticipant('Mira')
  await addParticipant('Lena')
  await addParticipant('Noah')
  await page.getByRole('button', { name: 'Create topic' }).click()
  await expect(page.locator('.room-item.active', { hasText: 'Main room' })).toBeVisible()
  const message = page.getByLabel('Message', { exact: true })
  const send = async (text: string) => {
    await message.fill(text)
    await page.keyboard.press('Enter')
  }
  // Posts of the AIs, not yours, and not the answer that is still being written
  const posts = (text: string) => page.locator('.message:not(.mine):not(.live)', { hasText: text })
  const live = page.getByTestId('live-turn')

  // Your post: all three answer, then each reacts once, then it is quiet
  await send('Hello team!')
  for (const name of ['Mira', 'Lena', 'Noah']) await expect(posts(`Hello, this is ${name}. I read your post.`)).toBeVisible()
  await expect(chat(page).getByText('Reaction round: Mira, Lena and Noah.')).toBeVisible()
  for (const name of ['Mira', 'Lena', 'Noah']) await expect(posts(`${name} agrees with the others.`)).toBeVisible()
  await expect(live).toHaveCount(0)

  // A slow AI: “Continue without …” starts the reaction round without it
  await send('slow noah')
  const skip = page.getByRole('button', { name: 'Continue without Noah' })
  await expect(skip).toBeVisible()
  await expect(posts('Hello, this is Lena. I read your post.')).toHaveCount(2)
  await shot('13-continue-without')
  await skip.click()
  await expect(chat(page).getByText('Continuing without Noah.')).toBeVisible()
  await expect(chat(page).getByText('Reaction round: Mira and Lena.')).toBeVisible()
  await expect(posts('Lena agrees with the others.')).toHaveCount(2)
  await expect(live).toHaveCount(1)
  await expect(skip).toHaveCount(0)
  await page.getByTestId('agents-status').getByRole('button', { name: 'Stop all' }).click()
  await expect(chat(page).getByText('Noah was stopped.')).toBeVisible()

  // @Name: only Mira answers, and she hands over to Noah
  await send('@Mira please call Noah. slow noah')
  await expect(posts('@noah, over to you.')).toBeVisible()
  await expect(live.locator('.turn-reason')).toHaveText('Called by Mira')
  await expect(live).toContainText('Working on it')
  await shot('14-handover')
  await page.getByTestId('agents-status').getByRole('button', { name: 'Stop all' }).click()
  await expect(live).toHaveCount(0)
  await expect(chat(page).getByText('Reaction round:')).toHaveCount(2)

  // Ping-pong: after five handovers the app asks
  await send('@Mira ping pong with Lena')
  const handovers = page.getByRole('group', { name: 'Handovers' })
  await expect(handovers).toContainText('The AIs handed over 5 times without you.')
  await expect(handovers).toContainText('Mira was called next. Shall it go on?')
  await expect(posts('ping pong')).toHaveCount(6)
  await expect(live).toHaveCount(0)
  await shot('15-handovers')
  await handovers.getByRole('button', { name: 'Stop here' }).click()
  await expect(chat(page).getByText('The handovers stop here.')).toBeVisible()
  await expect(handovers).toHaveCount(0)

  // A summary after the reaction round, by the AI the room names
  await page.getByRole('button', { name: 'Edit room' }).click()
  await page.getByLabel('Summary after the reaction round', { exact: true }).selectOption('lena')
  await page.locator('.dialog').getByRole('button', { name: 'Save' }).click()
  const topics = await readdir(path.join(base, 'data', 'topics'))
  let teamId = ''
  for (const id of topics) {
    if ((await readFile(path.join(base, 'data', 'topics', id, 'topic.md'), 'utf8')).includes('title: Team')) teamId = id
  }
  await expect
    .poll(() => readFile(path.join(base, 'data', 'topics', teamId, 'rooms', 'main', 'room.md'), 'utf8'))
    .toContain('summary: lena')
  await send('What do we do first?')
  await expect(posts('Summary: everyone agrees.')).toBeVisible()
  await expect(live).toHaveCount(0)
  await expect(posts('agrees with the others.')).toHaveCount(5 + 3)

  // 📌 pins a post as a decision: it goes into DECISIONS.md, which every AI of the topic reads
  const summary = posts('Summary: everyone agrees.')
  await summary.hover()
  await shot('16-pin')
  await summary.getByRole('button', { name: 'Pin as a decision' }).click()
  await expect(summary.getByRole('button', { name: 'Unpin this decision' })).toHaveText('📌 Decision')
  const decisionsFile = path.join(base, 'data', 'topics', teamId, 'DECISIONS.md')
  await expect.poll(() => readFile(decisionsFile, 'utf8')).toContain('· Lena · # Main room\n\nSummary: everyone agrees.')
  // The decisions in the memory list show it, and follow the next pin while open
  await page.getByTestId('memory-list').locator('.memory-item', { hasText: 'Decisions' }).click()
  const decisions = page.getByTestId(`editor-memory:${teamId}:decisions`).getByLabel('Decisions of the topic')
  await expect(decisions).toHaveValue(/Summary: everyone agrees\./)
  const mine = page.locator('.message.mine', { hasText: 'What do we do first?' })
  await mine.hover()
  await mine.getByRole('button', { name: 'Pin as a decision' }).click()
  await expect(decisions).toHaveValue(/· Alex · # Main room\n\nWhat do we do first\?/)
  await shot('17-decisions')
  // A second click takes it out again
  await summary.getByRole('button', { name: 'Unpin this decision' }).click()
  await expect(summary.getByRole('button', { name: 'Pin as a decision' })).toBeAttached()
  await expect(decisions).not.toHaveValue(/Summary: everyone agrees/)
  expect(await readFile(decisionsFile, 'utf8')).not.toContain('Summary: everyone agrees.')

  // @ lists the names in the room: letters narrow them down, Enter, Tab or a click writes one
  const names = page.getByRole('listbox', { name: 'Names in this room' })
  // The pointer goes off the chat: the list opens where the last click was, and a name under the pointer is the chosen one.
  await page.mouse.move(0, 0)
  await message.fill('')
  await message.pressSequentially('@')
  await expect(names.getByRole('option')).toHaveText([/Mira/, /Lena/, /Noah/])
  await shot('29-names')
  await message.pressSequentially('n')
  await expect(names.getByRole('option')).toHaveText([/Noah/])
  await page.keyboard.press('Enter')
  await expect(message).toHaveValue('@Noah ')
  await expect(names).toBeHidden()
  await message.pressSequentially('and @')
  await page.keyboard.press('ArrowDown')
  await expect(names.getByRole('option', { selected: true })).toHaveText(/Lena/)
  await page.keyboard.press('Tab')
  await expect(message).toHaveValue('@Noah and @Lena ')
  await expect(message).toBeFocused()
  // Escape closes the list, and a name written out in full needs none
  await message.pressSequentially('@')
  await expect(names).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(names).toBeHidden()
  await message.fill('')
  await message.pressSequentially('@Lena')
  await expect(names).toBeHidden()
  await message.fill('')
  await message.pressSequentially('@')
  await names.getByRole('option', { name: /Mira/ }).click()
  await expect(message).toHaveValue('@Mira ')
  await expect(message).toBeFocused()
  await message.fill('')

  // An @Name that calls nobody: the post stays in the box with a hint, until you correct the name
  await send('@Mra and @Lena, what do you think?')
  const hint = page.getByTestId('mention-hint')
  await expect(hint).toContainText('Nobody in this room is called “Mra”. Did you mean Mira? Your post is still here.')
  await expect(message).toHaveValue('@Mra and @Lena, what do you think?')
  await shot('31-mention-hint')
  await message.fill('@Mira and @Lena, what do you think?')
  await expect(hint).toHaveCount(0)
  await message.fill('')

  // Reactions next to Send: ▲▼ for every AI, and a click shows each AI with a number of its own
  const roomFile = path.join(base, 'data', 'topics', teamId, 'rooms', 'main', 'room.md')
  const everyAi = page.getByRole('group', { name: 'Reaction rounds of every AI', exact: true })
  await expect(everyAi.locator('.stepper-value')).toHaveText('1')
  await everyAi.getByRole('button', { name: 'More: Reaction rounds of every AI', exact: true }).click()
  await expect(everyAi.locator('.stepper-value')).toHaveText('2')
  await expect.poll(() => readFile(roomFile, 'utf8')).toContain('reactions: 2')
  await page.getByRole('button', { name: 'Reactions', exact: true }).click()
  const perAi = page.getByRole('dialog', { name: 'Reaction rounds' })
  const noah = perAi.getByRole('group', { name: 'Reaction rounds of Noah' })
  await noah.getByRole('button', { name: 'Fewer: Reaction rounds of Noah' }).click()
  await noah.getByRole('button', { name: 'Fewer: Reaction rounds of Noah' }).click()
  await expect(noah.locator('.stepper-value')).toHaveText('0')
  await expect(noah.getByRole('button', { name: 'Fewer: Reaction rounds of Noah' })).toBeDisabled()
  await expect(everyAi.locator('.stepper-value')).toHaveText('0–2')
  await expect.poll(() => readFile(roomFile, 'utf8')).toContain('noah: 0')
  await shot('30-reactions')
  // Escape or a click outside closes the list. Mira and Lena react twice, Noah not at all, then Lena sums up.
  await page.keyboard.press('Escape')
  await expect(perAi).toBeHidden()
  await page.getByRole('button', { name: 'Reactions', exact: true }).click()
  await expect(perAi).toBeVisible()
  await message.click({ position: { x: 12, y: 12 } })
  await expect(perAi).toBeHidden()
  const noahReactions = await posts('Noah agrees with the others.').count()
  // “Send anyway” sends a post whose @ calls nobody, to every AI of the room
  await send('@everyone Two rounds, please.')
  await expect(hint).toContainText('Nobody in this room is called “everyone”.')
  await hint.getByRole('button', { name: 'Send anyway' }).click()
  await expect(hint).toHaveCount(0)
  await expect(message).toHaveValue('')
  await expect(chat(page).getByText('Reaction round 2: Mira and Lena.')).toBeVisible()
  await expect(posts('Summary: everyone agrees.')).toHaveCount(2)
  await expect(live).toHaveCount(0)
  await expect(posts('agrees with the others.')).toHaveCount(8 + 4)
  await expect(posts('Noah agrees with the others.')).toHaveCount(noahReactions)
  // ▼ for every AI gives all of them the same number again
  await everyAi.getByRole('button', { name: 'Fewer: Reaction rounds of every AI', exact: true }).click()
  await expect(everyAi.locator('.stepper-value')).toHaveText('1')
  await expect.poll(() => readFile(roomFile, 'utf8')).not.toContain('reactions')

  expect(pageErrors).toEqual([])
})

test('the tools of the AIs: notes, look up, decisions and a post to the main room', async () => {
  // Still in “Team”: a room with Mira only, with a memory of its own
  let teamId = ''
  for (const id of await readdir(path.join(base, 'data', 'topics'))) {
    if ((await readFile(path.join(base, 'data', 'topics', id, 'topic.md'), 'utf8')).includes('title: Team')) teamId = id
  }
  expect(teamId).not.toBe('')
  await page.getByRole('button', { name: 'New room' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Research')
  await page.locator('.dialog .check', { hasText: 'Mira' }).click()
  await page.locator('.dialog .switch-row', { hasText: 'Room memory' }).locator('input').check()
  await page.getByRole('button', { name: 'Create room' }).click()
  await expect(page.locator('.room-item.active', { hasText: 'Research' })).toBeVisible()
  const message = page.getByLabel('Message', { exact: true })
  const send = async (text: string) => {
    await message.fill(text)
    await page.keyboard.press('Enter')
  }
  const posts = (text: string) => page.locator('.message:not(.mine):not(.live)', { hasText: text })
  const live = page.getByTestId('live-turn')
  const topicMemoryDir = path.join(base, 'data', 'personas', 'mira', 'memory', 'topics', teamId)

  // A note in Mira's memory for the topic: the open editor follows, and Git keeps the change with its reason
  await page.getByTestId('memory-list').locator('.memory-item', { hasText: /Mira.*in this topic/ }).click()
  const topicMemory = page.getByTestId(`editor-memory:${teamId}:topic:mira`).getByLabel('Mira in this topic')
  await expect(topicMemory).toBeEnabled()
  await expect(topicMemory).toHaveValue('# Mira in the topic Team\n\n')
  await send('remember topic: The client prefers blue.')
  await expect(posts('Done. Noted in your memory for this topic.')).toBeVisible()
  const note = page.getByTestId('memory-entry')
  await expect(note).toHaveCount(1)
  await expect(note.locator('summary')).toHaveText(/^\d\d:\d\d Mira noted in the topic memory$/)
  await note.locator('summary').click()
  await expect(note).toContainText('Reason: Asked for it in the chat.')
  await expect(topicMemory).toHaveValue(/^# Mira in the topic Team\n\n- \d{4}-\d{2}-\d{2}: The client prefers blue\.\n$/)
  // The heading from the invitation comes first in the history, as the text from before it.
  expect(await history(topicMemoryDir)).toEqual(['Mira | Note: Asked for it in the chat.', 'Opergent | Earlier changes'])

  // A note in the memory of the room, which goes into the history of the topic
  await send('remember room: Use the old logo.')
  await expect(posts('Done. Noted in the memory of this room.')).toBeVisible()
  await expect(page.getByTestId('memory-entry').nth(1).locator('summary')).toHaveText(/^\d\d:\d\d Mira noted in the room memory$/)
  const roomMemory = await readFile(path.join(base, 'data', 'topics', teamId, 'rooms', 'research', 'Memory.md'), 'utf8')
  expect(roomMemory).toMatch(/^# Memory of the room Research\n\n- \d{4}-\d{2}-\d{2}: Use the old logo\.\n$/)
  expect((await history(path.join(base, 'data', 'topics', teamId)))[0]).toBe('Mira | Note: Asked for it in the chat.')

  // Reading a memory and looking up earlier posts
  await send('read memory topic')
  await expect(posts('Done. # Mira in the topic Team')).toContainText('The client prefers blue.')

  // What did Mira see? The instructions, the message, the tools and the earlier turns of her session
  const readAnswer = posts('Done. # Mira in the topic Team')
  await readAnswer.hover()
  await readAnswer.getByRole('button', { name: 'What did Mira see?' }).click()
  const inspector = page.getByRole('dialog', { name: 'What Mira saw' })
  await expect(inspector).toContainText('Claude Opus 5.5 · medium')
  await expect(inspector).toContainText('Session continued, turn 3')
  await expect(inspector.locator('.inspector-part', { hasText: 'Message of this turn' }).first()).toContainText('read memory topic')
  await inspector.locator('summary', { hasText: 'Instructions from the app' }).click()
  await inspector.locator('summary', { hasText: 'Your memory for this topic' }).click()
  await expect(inspector).toContainText('- 20')
  await expect(inspector).toContainText(': The client prefers blue.')
  await inspector.locator('summary', { hasText: 'Earlier in this session' }).click()
  await expect(inspector).toContainText('2 turns')
  await inspector.locator('summary', { hasText: /^Tools/ }).click()
  await expect(inspector).toContainText('remember, change_note, read_memory, look_up, record_decision, post_to_main_room')
  await shot('26-what-mira-saw')
  await inspector.getByRole('button', { name: 'Close' }).click()
  await expect(inspector).toHaveCount(0)
  // The tokens of a post open it too
  await page.getByRole('button', { name: 'What did Mira see?' }).last().click()
  await expect(page.getByRole('dialog', { name: 'What Mira saw' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'What Mira saw' })).toHaveCount(0)
  await send('look up prefers blue')
  await expect(posts('Done.').last()).toContainText('remember topic: The client prefers blue.')
  await expect(live).toHaveCount(0)

  // A note that is outdated: Mira changes it in its place, then removes it; the other note stays, the open editor follows, and Git keeps both steps
  await send('remember topic: The logo is square.')
  await expect(posts('Done. Noted in your memory for this topic.')).toHaveCount(2)
  await send('change note topic: logo is square -> The logo is round.')
  await expect(posts('Done. Changed the note in your memory for this topic.')).toBeVisible()
  const changedNote = page.getByTestId('memory-entry').filter({ hasText: 'changed a note' })
  await expect(changedNote.locator('summary')).toHaveText(/^\d\d:\d\d Mira changed a note in the topic memory$/)
  await changedNote.locator('summary').click()
  await expect(changedNote).toContainText('The logo is round.')
  await expect(changedNote.locator('blockquote')).toContainText(': The logo is square.')
  await expect(topicMemory).toHaveValue(/^# Mira in the topic Team\n\n- \d{4}-\d{2}-\d{2}: The client prefers blue\.\n- \d{4}-\d{2}-\d{2}: The logo is round\.\n$/)
  await send('remove note topic: logo is round')
  await expect(posts('Done. Removed the note from your memory for this topic.')).toBeVisible()
  const removedNote = page.getByTestId('memory-entry').filter({ hasText: 'removed a note' })
  await expect(removedNote.locator('summary')).toHaveText(/^\d\d:\d\d Mira removed a note from the topic memory$/)
  await expect(topicMemory).toHaveValue(/^# Mira in the topic Team\n\n- \d{4}-\d{2}-\d{2}: The client prefers blue\.\n$/)
  expect((await history(topicMemoryDir)).slice(0, 4)).toEqual([
    'Mira | Removed a note: Asked for it in the chat.',
    'Mira | Changed a note: Asked for it in the chat.',
    'Mira | Note: Asked for it in the chat.',
    'Mira | Note: Asked for it in the chat.'
  ])
  await expect(live).toHaveCount(0)

  // A decision: in the decisions of the topic, and 📌 takes it out again like a pinned post
  await send('decide: We launch in March.')
  const decision = page.getByTestId('decision-entry')
  await expect(decision).toContainText('We launch in March.')
  await expect(decision.locator('.turn-reason')).toHaveText('Recorded a decision')
  await expect(decision.getByRole('button', { name: 'Unpin this decision' })).toHaveText('📌 Decision')
  const decisionsFile = path.join(base, 'data', 'topics', teamId, 'DECISIONS.md')
  await expect.poll(() => readFile(decisionsFile, 'utf8')).toContain('· Mira, Admin · # Research\n\nWe launch in March.')
  expect((await history(path.join(base, 'data', 'topics', teamId)))[0]).toBe('Mira | Decision recorded')
  await expect(posts('Done. Recorded as a decision of the topic.')).toBeVisible()
  await shot('21-memory-tools')
  await decision.getByRole('button', { name: 'Unpin this decision' }).click()
  await expect(decision.getByRole('button', { name: 'Pin as a decision' })).toBeAttached()
  expect(await readFile(decisionsFile, 'utf8')).not.toContain('We launch in March.')
  await decision.hover()
  await decision.getByRole('button', { name: 'Pin as a decision' }).click()
  await expect(decision.getByRole('button', { name: 'Unpin this decision' })).toBeVisible()
  expect(await readFile(decisionsFile, 'utf8')).toContain('We launch in March.')

  // A post to the main room: there it says where it comes from, and nobody answers it
  await send('tell the main room: The research is done.')
  await expect(posts('Done. Posted to the main room.')).toBeVisible()
  await expect(page.locator('.tool-entry', { hasText: 'wrote to the main room' })).toBeVisible()
  // look_up in another room of the topic names the room of each post it finds
  await send('look up research is done in room Main room')
  await expect(posts('in # Main room · from # Research')).toContainText('The research is done.')
  await expect(live).toHaveCount(0)
  await page.locator('.room-item', { hasText: 'Main room' }).click()
  const fromResearch = posts('The research is done.')
  await expect(fromResearch).toBeVisible()
  await expect(fromResearch.locator('.from-room')).toHaveText('from # Research')
  await expect(fromResearch.locator('.meta')).toContainText('Claude Opus 5.5 · medium')
  await shot('22-from-room')
  await page.waitForTimeout(500)
  await expect(live).toHaveCount(0)

  expect(pageErrors).toEqual([])
})

test('the page Rules: every text of the app with a preview, your own texts and the pass word', async () => {
  // Coming from the main room of “Team”, where Mira is
  await page.locator('.topbar').getByRole('button', { name: 'Rules', exact: true }).click()
  const bar = page.getByTestId('preview-bar')
  await bar.getByLabel('Topic of the preview').selectOption({ label: 'Team' })
  await bar.getByLabel('Room of the preview').selectOption({ label: 'Main room' })
  await bar.getByLabel('Persona of the preview').selectOption({ label: 'Mira' })
  const intro = page.getByTestId('text-window-intro')
  const introPreview = intro.getByTestId('text-intro-preview')
  await expect(introPreview).toContainText('You are Mira, a participant in the chatroom app Opergent. You are in the room “Main room” of the topic “Team”.')
  await expect(introPreview.locator('mark')).toHaveText(['Mira', 'Main room', 'Team'])
  // Everything together: where Claude Code puts its own instructions, then the app's, the tools and the message
  const together = page.getByTestId('text-together')
  await expect(together).toContainText('Here Claude Code puts its own instructions')
  await expect(together.locator('.together-part').first()).toHaveText(/^# Opergent chatroom\n\nYou are Mira/)
  await expect(together).toContainText('remember: Keep a note in a memory')
  await expect(page.getByTestId('together-message')).toContainText('New posts in the room since your last turn, oldest first:')
  await bar.getByLabel('Kind of turn').selectOption({ label: 'Reaction round 2+' })
  await expect(page.getByTestId('together-message')).toContainText('Your turn: reaction round 2.')
  await shot('42-rules-page')

  // Your own introduction: the preview follows as you type, and Save warns of a placeholder the text cannot have
  const introText = intro.getByLabel('Text', { exact: true })
  await introText.fill('Du bist {persona} im Raum „{room}“ des Themas „{topic}“. {mood}')
  await expect(introPreview).toContainText('Du bist Mira im Raum „Main room“ des Themas „Team“. {mood}')
  await expect(together.locator('.together-part').first()).toContainText('Du bist Mira im Raum')
  await intro.getByRole('button', { name: 'Save' }).click()
  const warning = page.getByRole('dialog', { name: 'Save anyway?' })
  await expect(warning).toContainText('{mood} is no placeholder of this text and stays as written')
  await warning.getByRole('button', { name: 'Cancel' }).click()
  await introText.fill('Du bist {persona} im Raum „{room}“ des Themas „{topic}“.')
  await intro.getByRole('button', { name: 'Save' }).click()
  await expect(intro.locator('.text-changed')).toBeVisible()
  await expect(page.getByTestId('text-group-system').locator('.text-group-dot')).toBeVisible()
  const textsFile = path.join(base, 'data', 'APP_TEXTS.json')
  expect(JSON.parse(await readFile(textsFile, 'utf8')).texts.intro.text).toBe('Du bist {persona} im Raum „{room}“ des Themas „{topic}“.')
  await intro.scrollIntoViewIfNeeded()
  await shot('43-rules-own-text')
  // An empty line drops out
  const headers = page.getByTestId('text-howTo.headers')
  await headers.getByRole('textbox').fill('')
  await expect(headers).toContainText('Empty: this line is left out.')
  await page.getByTestId('text-window-howTo').getByRole('button', { name: 'Save' }).click()
  await expect(headers.locator('.text-changed')).toBeVisible()
  await expect(together).not.toContainText('New posts reach you as blocks')
  // The pass word goes into every text that names it
  const passWord = page.getByTestId('text-window-pass')
  await passWord.getByLabel('Pass word').fill('[SKIP]')
  await passWord.getByRole('button', { name: 'Save' }).click()
  await expect(passWord.locator('.text-changed')).toBeVisible()
  await expect(together).toContainText('reply with exactly [SKIP].')
  await together.scrollIntoViewIfNeeded()
  await shot('44-rules-together')

  // Mira gets the new texts at her next turn
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.locator('.card', { has: page.getByText('Team', { exact: true }) }).click()
  await page.locator('.room-item', { hasText: 'Main room' }).click()
  await page.getByLabel('Message', { exact: true }).fill('what do you get with the new texts')
  await page.keyboard.press('Enter')
  const answer = page
    .locator('.message:not(.mine):not(.live)', { hasText: 'System prompt: from the app' })
    .filter({ hasText: 'with the new texts' })
    .filter({ has: page.getByRole('button', { name: 'What did Mira see?' }) })
  await expect(answer).toBeVisible()
  await answer.hover()
  await answer.getByRole('button', { name: 'What did Mira see?' }).click()
  const inspector = page.getByRole('dialog', { name: 'What Mira saw' })
  await inspector.locator('summary', { hasText: 'Instructions from the app' }).click()
  await expect(inspector).toContainText('Du bist Mira im Raum „Main room“ des Themas „Team“.')
  await expect(inspector).toContainText('reply with exactly [SKIP].')
  await inspector.getByRole('button', { name: 'Close' }).click()

  // Reset takes the texts of the app back; with nothing of yours left, the file goes
  await page.locator('.topbar').getByRole('button', { name: 'Rules', exact: true }).click()
  await page.getByTestId('text-window-intro').getByRole('button', { name: 'Reset' }).click()
  await page.getByTestId('text-window-intro').getByRole('button', { name: 'Save' }).click()
  await page.getByTestId('text-howTo.headers').getByRole('button', { name: 'Reset' }).click()
  await page.getByTestId('text-window-howTo').getByRole('button', { name: 'Save' }).click()
  await page.getByTestId('text-window-pass').getByRole('button', { name: 'Reset' }).click()
  await page.getByTestId('text-window-pass').getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.text-changed')).toHaveCount(0)
  await expect.poll(() => existsSync(textsFile)).toBe(false)

  // Back to the main room of “Team” for the next test
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.locator('.card', { has: page.getByText('Team', { exact: true }) }).click()
  await page.locator('.room-item', { hasText: 'Main room' }).click()
  await expect(page.locator('.room-item.active', { hasText: 'Main room' })).toBeVisible()
  expect(pageErrors).toEqual([])
})

test('the archivist: a full memory, its settings, Run now and the chat line', async () => {
  // Still in the main room of “Team”
  let teamId = ''
  for (const id of await readdir(path.join(base, 'data', 'topics'))) {
    if ((await readFile(path.join(base, 'data', 'topics', id, 'topic.md'), 'utf8')).includes('title: Team')) teamId = id
  }
  expect(teamId).not.toBe('')
  const miraMemory = path.join(base, 'data', 'personas', 'mira', 'memory')

  // Mira's own memory grows past its fixed size: the archivist condenses it on its own, and the open editor follows
  const list = page.getByTestId('memory-list')
  const ownMemory = list.locator('.memory-item', { hasText: /Mira.*personal/ })
  await ownMemory.click()
  const memory = page.getByTestId(`editor-memory:${teamId}:persona:mira`)
  const memoryText = memory.getByLabel('Memory of Mira')
  await expect(memoryText).toHaveValue('# Memory of Mira\n\n- Likes tea.\n')
  const older = Array.from({ length: 200 }, (_, i) => `- 2026-10-${String((i % 28) + 1).padStart(2, '0')}: Note ${i + 1} on the colours of the old website.`)
  await memoryText.fill(['# Memory of Mira', '', ...older, '- Likes tea.', ''].join('\n'))
  await memory.getByRole('button', { name: 'Save' }).click()
  await expect(memoryText).toHaveValue(/^# Memory of Mira\n\n- Earlier notes: core\/earlier\.md\n- 2026-10-\d\d: Note \d+ /, { timeout: 15_000 })
  await expect(memoryText).toHaveValue(/- Likes tea\.\n?$/)
  expect((await memoryText.inputValue()).length).toBeLessThan(9000 * 0.8)
  const earlier = await readFile(path.join(miraMemory, 'core', 'earlier.md'), 'utf8')
  expect(earlier).toContain('- 2026-10-01: Note 1 on the colours of the old website.')
  expect(earlier).not.toContain('Likes tea.')
  expect((await history(miraMemory))[0]).toBe('Archivist | Condensed by the archivist')
  await ownMemory.click()
  await expect(memory).toHaveCount(0)

  // The archivist on its own page: Claude Sonnet 5.5 at medium, once a day and when a memory is full
  await page.getByRole('button', { name: 'Personas' }).click()
  await expect(page.locator('.list-item', { hasText: 'Archivist' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Archivist', exact: true }).click()
  const form = page.getByTestId('archivist-form')
  const logbook = page.getByTestId('archivist-logbook')
  const runNow = page.getByRole('button', { name: 'Run now' })
  await expect(form.getByLabel('Provider')).toHaveValue('anthropic')
  await expect(form.getByLabel('Model')).toHaveValue('claude-sonnet-5-5')
  await expect(form.getByLabel('Effort')).toHaveValue('medium')
  await expect(form.getByLabel('Every')).toHaveValue('1')
  await expect(form.getByLabel('Unit')).toHaveValue('days')
  await expect(form.getByLabel('When a memory is full')).toBeChecked()
  const runs = logbook.getByTestId('archivist-run')
  // The three topics so far got their icons from the archivist: those runs are listed as well
  await expect(runs.filter({ hasText: 'Icon for the topic' })).toHaveText([
    /Icon for the topic “Team”: /,
    /Icon for the topic “Sealed”: Folder, slate\./,
    /Icon for the topic “Website relaunch”: Globe, blue\./
  ])
  await expect(runs).toHaveCount(4)
  await expect(runs.first()).toContainText('A memory was full:')
  await expect(runs.first()).toContainText('Condensed the own memory of Mira:')
  await expect(runs.first()).toContainText('details moved to core/earlier.md')
  await expect(runs.first()).toContainText('Claude Sonnet 5.5 · medium · Σ')

  // Every two hours instead
  await form.getByLabel('Every').fill('2')
  await form.getByLabel('Unit').selectOption('hours')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form.getByRole('button', { name: 'Save' })).toBeDisabled()
  const settings = await readFile(path.join(base, 'data', 'personas', 'archivist', 'persona.md'), 'utf8')
  expect(settings).toContain('every: 2\nunit: hours\n')
  await expect(logbook.getByTestId('archivist-status')).toContainText('Next run by time:')

  // Run now: what is noted twice goes, and the posts get keywords for “look up”
  const topicMemoryFile = path.join(miraMemory, 'topics', teamId, 'Memory.md')
  const topicMemory = await readFile(topicMemoryFile, 'utf8')
  await writeFile(topicMemoryFile, `${topicMemory.trimEnd()}\n- 2026-11-20: The logo stays round.\n- 2026-11-21: The logo stays round.\n- 2026-11-22: The client prefers blue.\n`)
  await runNow.click()
  await expect(runs).toHaveCount(5)
  await expect(runs.first()).toContainText('Run by button:')
  await expect(runs.first()).toContainText('Removed what was noted twice in the memory of Mira for the topic “Team”:')
  await expect(runs.first()).toContainText('Keywords for')
  await expect(runNow).toBeEnabled()
  // Fewer runs than the page shows: nothing older to show
  await expect(logbook.getByRole('button', { name: 'Show older runs' })).toHaveCount(0)
  await shot('27-archivist')
  expect(await readFile(topicMemoryFile, 'utf8')).toMatch(
    /^# Mira in the topic Team\n\n- \d{4}-\d{2}-\d{2}: The client prefers blue\.\n- 2026-11-20: The logo stays round\.\n$/
  )
  const researchLog = path.join(base, 'data', 'topics', teamId, 'rooms', 'research', `${monthKey()}.md`)
  expect(await readFile(researchLog, 'utf8')).toContain('"keywords":["remember","prefers","client"]')
  // A second run finds nothing to do
  await runNow.click()
  await expect(runs).toHaveCount(6)
  await expect(runs.first()).toHaveText(/Run by button: nothing to do\.$/)

  // The chat with the archivist: a change comes on a card with before and after, and only Apply makes it
  const chat = page.getByTestId('archivist-chat')
  await expect(chat.getByTestId('archivist-chat-messages')).toContainText('No messages yet.')
  const ask = chat.getByLabel('Message to the archivist')
  await ask.fill(`remove the logo stays round from topic:${teamId}:mira`)
  await ask.press('Enter')
  const card = chat.getByTestId('proposal-card')
  await expect(card).toContainText('Proposal 1: the memory of Mira for the topic “Team”')
  await expect(card).toContainText('Remove what mentions “the logo stays round”.')
  await expect(card.locator('.diff-removed')).toHaveText(/The logo stays round\./)
  await expect(chat.getByTestId('archivist-answer')).toContainText('It waits on a card.')
  await expect(chat.getByTestId('token-cell').first()).toBeVisible()
  expect(await readFile(topicMemoryFile, 'utf8')).toContain('The logo stays round.')
  await shot('35-archivist-chat')
  await card.getByRole('button', { name: 'Apply' }).click()
  await expect(card.getByTestId('proposal-status')).toHaveText('Applied. The earlier text is in the history of the memory.')
  expect(await readFile(topicMemoryFile, 'utf8')).not.toContain('The logo stays round.')
  expect((await history(path.join(miraMemory, 'topics', teamId)))[0]).toBe('Archivist | On your request: Remove what mentions “the logo stays round”.')
  // The logbook says so as well
  await expect(runs).toHaveCount(7)
  await expect(runs.first()).toContainText('On your request: Remove what mentions “the logo stays round”.')
  // It does not empty a memory: that stays with Clear memory
  await ask.fill(`clear topic:${teamId}:mira`)
  await ask.press('Enter')
  await expect(chat.getByTestId('archivist-answer')).toHaveCount(2)
  await expect(chat.getByTestId('archivist-answer').last()).toContainText('Clear memory')
  await expect(card).toHaveCount(1)
  // New chat starts over
  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.getByTestId('archivist-chat-messages')).toContainText('No messages yet.')

  // Its tokens count on the General page, with the access it used
  await page.getByRole('button', { name: 'General', exact: true }).click()
  await expect(page.locator('.sub-row', { hasText: 'Archivist' })).toBeVisible()

  // In the main room of the topic, the chat says what the archivist did there; its own memory stays out of the chat
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByTestId('topic-card').filter({ hasText: 'Team' }).locator('.card').click()
  await page.locator('.room-item', { hasText: 'Main room' }).click()
  const tidied = page.getByTestId('memory-entry').filter({ hasText: 'noted twice' })
  await expect(tidied.locator('summary')).toHaveText(/^\d\d:\d\d Archivist removed what was noted twice in the memory of Mira for this topic$/)
  await tidied.locator('summary').click()
  await expect(tidied).toContainText('The earlier text is in the history of the memory.')
  // And what you asked it for in its chat
  const changed = page.getByTestId('memory-entry').filter({ hasText: 'on your request' })
  await expect(changed.locator('summary')).toHaveText(/^\d\d:\d\d Archivist changed the memory of Mira for this topic on your request$/)
  await expect(page.getByTestId('memory-entry').filter({ hasText: 'own memory' })).toHaveCount(0)
  expect((await history(path.join(miraMemory, 'topics', teamId))).slice(0, 3)).toEqual([
    'Archivist | On your request: Remove what mentions “the logo stays round”.',
    'Archivist | Tidied up by the archivist',
    'Opergent | Earlier changes'
  ])

  // A session that is 80 % full ends: Mira keeps notes for the topic, and her next turn starts a new session
  const message = page.getByLabel('Message', { exact: true })
  await message.fill('@Mira fill the context')
  await page.keyboard.press('Enter')
  const ended = page.locator('.event.system', { hasText: 'The session of Mira in this room was 85 % full. Its next turn starts a new session.' })
  await expect(ended).toBeVisible()
  await expect(page.getByTestId('live-turn')).toHaveCount(0)
  const kept = page.getByTestId('memory-entry').filter({ hasText: 'Mira noted in the topic memory' }).last()
  await kept.locator('summary').click()
  await expect(kept).toContainText('Before my new session: we were in the middle of the relaunch.')
  await shot('28-session-end')
  await page.getByRole('button', { name: 'What did Mira see?' }).last().click()
  const notesSeen = page.getByRole('dialog', { name: 'What Mira saw' })
  await expect(notesSeen).toContainText('End of the session: notes for later')
  await expect(notesSeen.locator('.inspector-part', { hasText: 'Message of this turn' }).first()).toContainText('Your session in this room ends now')
  await page.keyboard.press('Escape')
  expect(await readFile(path.join(base, 'data', 'topics', teamId, 'rooms', 'main', 'sessions.json'), 'utf8')).not.toContain('"mira"')
  await message.fill('@Mira And now?')
  await page.keyboard.press('Enter')
  await expect.poll(() => readFile(path.join(base, 'data', 'topics', teamId, 'rooms', 'main', 'sessions.json'), 'utf8')).toContain('"mira"')
  await expect(page.getByTestId('live-turn')).toHaveCount(0)

  expect(pageErrors).toEqual([])
})

test('clearing memories, and deleting personas and topics', async () => {
  const topicIdOf = async (title: string) => {
    for (const id of await readdir(path.join(base, 'data', 'topics'))) {
      const file = path.join(base, 'data', 'topics', id, 'topic.md')
      if (existsSync(file) && (await readFile(file, 'utf8')).includes(`title: ${title}`)) return id
    }
    return ''
  }
  const teamId = await topicIdOf('Team')
  const miraMemory = path.join(base, 'data', 'personas', 'mira', 'memory')
  const sessions = (room: string) => readFile(path.join(base, 'data', 'topics', teamId, 'rooms', room, 'sessions.json'), 'utf8')

  // In the chat, a click on an AI in the head of the room clears its memory for the topic; an open memory follows
  await expect(page.locator('.room-item.active', { hasText: 'Main room' })).toBeVisible()
  expect(await sessions('main')).toContain('"mira"')
  await page.getByTestId('memory-list').locator('.memory-item', { hasText: /Mira.*in this topic/ }).click()
  const topicMemory = page.getByTestId(`editor-memory:${teamId}:topic:mira`).getByLabel('Mira in this topic')
  await expect(topicMemory).toHaveValue(/The client prefers blue\./)
  await page.locator('.column-head').getByRole('button', { name: 'Mira: Clear memory …' }).click()
  const clear = page.getByRole('dialog', { name: 'Clear the memory of Mira?' })
  await expect(clear.getByLabel('Only its memory for this topic')).toBeChecked()
  await shot('23-clear-memory')
  await clear.getByRole('button', { name: 'Clear memory' }).click()
  await expect(clear).toHaveCount(0)
  await expect(chat(page).getByText('Memory of Mira for this topic cleared. Its sessions in this topic start new.')).toBeVisible()
  await expect(topicMemory).toHaveValue('# Mira in the topic Team\n\n')
  expect(await readFile(path.join(miraMemory, 'topics', teamId, 'Memory.md'), 'utf8')).toBe('# Mira in the topic Team\n\n')
  expect((await history(path.join(miraMemory, 'topics', teamId)))[0]).toBe('Alex | Memory cleared')
  expect(await sessions('main')).not.toContain('"mira"')
  // Its own memory stays, and so does the memory of the room
  expect(await readFile(path.join(miraMemory, 'Memory.md'), 'utf8')).toContain('- Likes tea.')
  expect(await readFile(path.join(base, 'data', 'topics', teamId, 'rooms', 'research', 'Memory.md'), 'utf8')).toContain('Use the old logo.')

  // In the profile: every memory of the persona
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.locator('.list-item', { hasText: 'Mira' }).click()
  // Its memory folders, one after the other: the room memory only where it kept a note
  const folders = page.getByTestId('memory-folders')
  const folder = (name: string) => folders.getByRole('button', { name: new RegExp(`^${name}`) })
  await expect(folder('Own memory')).toContainText('data/personas/mira/memory')
  await expect(folder('Memory core')).toContainText('data/personas/mira/memory/core')
  await expect(folder('Topic “Team”')).toContainText(`data/personas/mira/memory/topics/${teamId}`)
  await expect(folder('Room “Research” in “Team”')).toContainText(`data/topics/${teamId}/rooms/research`)
  await expect(folder('Room “Main room”')).toHaveCount(0)
  await folder('Room “Research” in “Team”').scrollIntoViewIfNeeded()
  await shot('47-memory-folders')
  // A click opens the folder in Explorer; here the app only notes which one
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    Object.assign(globalThis, { openedFolders: opened, openPathBefore: shell.openPath })
    shell.openPath = async (target: string) => {
      opened.push(target)
      return ''
    }
  })
  await folder('Room “Research” in “Team”').click()
  await folder('Topic “Team”').click()
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { openedFolders: string[] }).openedFolders))
    .toEqual([path.join(base, 'data', 'topics', teamId, 'rooms', 'research'), path.join(miraMemory, 'topics', teamId)])
  await app.evaluate(({ shell }) => {
    shell.openPath = (globalThis as unknown as { openPathBefore: typeof shell.openPath }).openPathBefore
  })
  await page.getByRole('button', { name: 'Clear memory' }).scrollIntoViewIfNeeded()
  await shot('24-persona-actions')
  await page.getByRole('button', { name: 'Clear memory' }).click()
  const clearAll = page.getByRole('dialog', { name: 'Clear the memory of Mira?' })
  await expect(clearAll).toContainText("Mira's own memory and memory core and its memory for every topic are emptied.")
  await clearAll.getByRole('button', { name: 'Clear memory' }).click()
  await expect(clearAll).toHaveCount(0)
  expect(await readFile(path.join(miraMemory, 'Memory.md'), 'utf8')).toBe('# Memory of Mira\n\n')

  // A persona that is still in a topic is not deleted
  await page.locator('.list-item', { hasText: 'Lena' }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('dialog', { name: 'Delete Lena?' }).getByRole('button', { name: 'Delete for good' }).click()
  await expect(page.getByText('The persona is still in “Team”. Remove it there first.')).toBeVisible()
  await page.getByRole('dialog', { name: 'Delete Lena?' }).getByRole('button', { name: 'Cancel' }).click()
  // A persona in no topic is
  await page.getByRole('button', { name: 'New persona' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Zoe')
  await page.getByRole('button', { name: 'Create persona' }).click()
  await expect(page.locator('.list-item', { hasText: 'Zoe' })).toBeVisible()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  const deletePersona = page.getByRole('dialog', { name: 'Delete Zoe?' })
  await expect(deletePersona).toContainText('Zoe is deleted for good, with the profile, its own memory and its memory for every topic.')
  await deletePersona.getByRole('button', { name: 'Delete for good' }).click()
  await expect(page.locator('.list-item', { hasText: 'Zoe' })).toHaveCount(0)
  expect(existsSync(path.join(base, 'data', 'personas', 'zoe'))).toBe(false)

  // A topic card: Delete for good, or Archive instead; the work folder stays
  await page.getByRole('button', { name: 'Topics' }).click()
  // Next to each card, the folders of its topic: a click opens one in Explorer, and the ⓘ says what is in it,
  // why it is a folder of its own and who has access
  const teamFolders = page.getByTestId('topic-card').filter({ hasText: 'Team' }).getByTestId('topic-folders')
  await expect(teamFolders.getByRole('button', { name: /^Memory of / })).toHaveText(['Mira', 'Lena', 'Noah'])
  // No backup has run since the topic was created
  await expect(teamFolders.getByRole('button', { name: 'Backup', exact: true })).toBeDisabled()
  const tip = page.getByRole('tooltip')
  await teamFolders.getByRole('button', { name: 'About “Work folder”' }).hover()
  await expect(tip).toContainText(path.join(base, 'work', teamId))
  await expect(tip).toContainText('You, and the AIs of the topic by their rights: Mira, Lena and Noah (read, write, commands).')
  await shot('48-topic-folders')
  await teamFolders.getByRole('button', { name: 'About “Memories of the AIs for this topic”' }).hover()
  await expect(tip).toContainText('Why a folder of its own')
  await expect(tip).toContainText('belongs to its AI, not to the topic')
  await expect(tip).toContainText(path.join(miraMemory, 'topics', teamId))
  // The box stays while the mouse moves onto it; Escape closes it
  await tip.hover()
  await expect(tip).toContainText('No other AI reads it.')
  await page.keyboard.press('Escape')
  await expect(tip).toHaveCount(0)
  await page.mouse.move(0, 0)
  await teamFolders.getByRole('button', { name: 'About “Backup”' }).focus()
  await expect(tip).toContainText('No copy yet: no backup has run since the topic was created.')
  await teamFolders.getByRole('button', { name: 'About “Backup”' }).blur()
  await expect(tip).toHaveCount(0)
  // In the black box topic, only you work in its work folder; Kim left “Website relaunch” and its memory stays
  const sealedFolders = page.getByTestId('topic-card').filter({ hasText: 'Sealed' }).getByTestId('topic-folders')
  await sealedFolders.getByRole('button', { name: 'About “Work folder”' }).hover()
  await expect(tip).toContainText('Only you. The AIs of this black box topic work in an empty folder')
  const websiteFolders = page.getByTestId('topic-card').filter({ hasText: 'Website relaunch' }).getByTestId('topic-folders')
  await expect(websiteFolders.getByRole('button', { name: /^Memory of / })).toHaveText(['Box', 'Kim (left)'])
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    Object.assign(globalThis, { openedFolders: opened, openPathBefore: shell.openPath })
    shell.openPath = async (target: string) => {
      opened.push(target)
      return ''
    }
  })
  await teamFolders.getByRole('button', { name: 'Logs and decisions', exact: true }).click()
  await teamFolders.getByRole('button', { name: 'Memory of Lena for this topic' }).click()
  await teamFolders.getByRole('button', { name: 'Work folder', exact: true }).click()
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { openedFolders: string[] }).openedFolders))
    .toEqual([
      path.join(base, 'data', 'topics', teamId),
      path.join(base, 'data', 'personas', 'lena', 'memory', 'topics', teamId),
      path.join(base, 'work', teamId)
    ])
  await app.evaluate(({ shell }) => {
    shell.openPath = (globalThis as unknown as { openPathBefore: typeof shell.openPath }).openPathBefore
  })
  const sealedId = await topicIdOf('Sealed')
  const sealedWork = path.join(base, 'work', sealedId)
  expect(existsSync(sealedWork)).toBe(true)
  await page.getByTestId('topic-card').filter({ hasText: 'Sealed' }).getByRole('button', { name: 'Delete Sealed' }).click()
  const deleteTopic = page.getByRole('dialog', { name: 'Delete topic “Sealed”?' })
  await expect(deleteTopic).toContainText('The work folder stays as it is.')
  await shot('25-delete-topic')
  await deleteTopic.getByRole('button', { name: 'Delete for good' }).click()
  await expect(page.getByTestId('topic-card').filter({ hasText: 'Sealed' })).toHaveCount(0)
  expect(existsSync(path.join(base, 'data', 'topics', sealedId))).toBe(false)
  expect(existsSync(path.join(miraMemory, 'topics', sealedId))).toBe(false)
  expect(existsSync(sealedWork)).toBe(true)
  await page.getByTestId('topic-card').filter({ hasText: 'Team' }).getByRole('button', { name: 'Delete Team' }).click()
  await page.getByRole('dialog', { name: 'Delete topic “Team”?' }).getByRole('button', { name: 'Archive instead' }).click()
  await expect(page.getByTestId('topic-card').filter({ hasText: 'Team' })).toHaveCount(0)
  expect(existsSync(path.join(base, 'data', 'topics', teamId))).toBe(false)
  expect((await readdir(path.join(base, 'data', 'archive', 'topics'))).some((name) => name.startsWith(`${teamId}_`))).toBe(true)
  await expect(page.getByTestId('topic-card')).toHaveCount(1)

  expect(pageErrors).toEqual([])
})

test('the Claude sign-in in the settings', async () => {
  // Signed in with the plan, and no email address
  await page.getByRole('button', { name: 'Settings' }).click()
  const claude = page.getByTestId('claude-settings')
  await expect(claude).toContainText('Signed in')
  await expect(claude).toContainText('Claude Max')
  await expect(claude).not.toContainText('example.invalid')
  await claude.getByRole('button', { name: 'Sign out' }).click()
  await expect(claude).toContainText('Not signed in')

  // The sign-in waits for the browser; Cancel ends it
  await claude.getByRole('button', { name: 'Sign in to Claude Code' }).click()
  await expect(claude).toContainText('Waiting for the sign-in in your browser')
  await expect(claude.getByRole('button', { name: 'Open the sign-in page' })).toBeVisible()
  await shot('31-claude-sign-in')
  await claude.getByRole('button', { name: 'Cancel' }).click()
  await expect(claude).toContainText('Not signed in')
  await expect(claude.getByRole('alert')).toHaveCount(0)

  // Signed in again once the browser part is done
  await claude.getByRole('button', { name: 'Sign in to Claude Code' }).click()
  await expect(claude).toContainText('Waiting for the sign-in in your browser')
  await expect(claude).toContainText('Claude Max', { timeout: 10_000 })
  await expect(claude.getByRole('button', { name: 'Sign out' })).toBeVisible()

  expect(pageErrors).toEqual([])
})

test('API keys in the settings, a persona on the key, the fallback and the cost', async () => {
  const anthropicKey = `sk-ant-api03-${'a'.repeat(40)}`
  await page.getByRole('button', { name: 'Settings' }).click()
  const keys = page.getByTestId('api-keys')
  const anthropic = keys.getByTestId('api-key-anthropic')
  await expect(anthropic).toContainText('Not saved')
  await expect(keys.getByTestId('api-key-openai')).toContainText('Not saved')

  // A key of the wrong form, and one the provider refuses, are not saved
  const field = anthropic.getByLabel('Anthropic API key', { exact: true })
  await field.fill('sk-proj-something-else-entirely-0000')
  await anthropic.getByRole('button', { name: 'Save the Anthropic API key' }).click()
  await expect(page.getByText('An Anthropic API key starts with sk-ant-.')).toBeVisible()
  await field.fill(`${anthropicKey}-bad`)
  await anthropic.getByRole('button', { name: 'Save the Anthropic API key' }).click()
  await expect(anthropic.getByRole('alert')).toContainText('The key was refused. Check that you copied all of it and that it is still active. The key was not saved.')
  await expect(anthropic).toContainText('Not saved')

  // A key the provider takes is saved; the field is empty again and nothing shows the key
  await field.fill(anthropicKey)
  await anthropic.getByRole('button', { name: 'Save the Anthropic API key' }).click()
  await expect(anthropic).toContainText('The key works and reaches 4 models.')
  await expect(anthropic.locator('.status')).toHaveText('Saved')
  await expect(field).toHaveValue('')
  await expect(field).toHaveAttribute('type', 'password')
  expect(await page.content()).not.toContain(anthropicKey)
  await anthropic.getByRole('button', { name: 'Check the Anthropic API key' }).click()
  await expect(anthropic).toContainText('The key works and reaches 4 models.')
  await shot('36-api-keys')

  // A persona on the key: no fallback, since the key has no plan limit
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.getByRole('button', { name: 'New persona' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Nova')
  // The models come live from Anthropic now: one the app does not list itself, one without effort levels, a deprecated one under More models
  const model = page.getByLabel('Model', { exact: true })
  await expect(model.locator('option').filter({ hasText: /^Claude Opus 5$/ })).toHaveCount(1)
  await expect(model.locator('optgroup[label="More models"] option')).toHaveText(['Claude Sonnet 4.5 (deprecated)'])
  const effort = page.getByLabel('Effort', { exact: true })
  await model.selectOption('claude-haiku-4-5')
  await expect(effort).toBeDisabled()
  await expect(effort).toHaveText('None for this model')
  await model.selectOption('claude-opus-5-5')
  await expect(effort).toBeEnabled()
  await expect(effort).toHaveValue('medium')
  await page.getByLabel('Sign-in', { exact: true }).selectOption('api-key')
  await expect(page.getByText('With your Anthropic API key, billed per use. Save the key under Settings.')).toBeVisible()
  await expect(page.getByLabel('When the usage limit is reached', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Create persona' }).click()
  await expect(page.locator('.list-item', { hasText: 'Nova' })).toBeVisible()
  expect(await readFile(path.join(base, 'data', 'personas', 'nova', 'persona.md'), 'utf8')).toContain('auth: api-key')

  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByRole('button', { name: 'New topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Budget')
  await addParticipant('Nova')
  await page.getByRole('button', { name: 'Create topic' }).click()
  await expect(page.locator('.room-item.active', { hasText: 'Main room' })).toBeVisible()
  const message = page.getByLabel('Message', { exact: true })
  await message.fill('Hello Nova!')
  await page.keyboard.press('Enter')
  const answer = chat(page).locator('.row', { has: page.locator('.message:not(.mine):not(.live)', { hasText: 'Hello, this is Nova.' }) })
  await expect(answer.getByTestId('token-cell')).toContainText('Cost')
  await expect(answer.getByTestId('token-cell')).toContainText('< $0.01')

  // On the subscription with the key as fallback: the plan reaches its limit, and Nova goes on with the key
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.locator('.list-item', { hasText: 'Nova' }).click()
  await page.getByLabel('Sign-in', { exact: true }).selectOption('subscription')
  const fallback = page.getByLabel('When the usage limit is reached', { exact: true })
  await fallback.selectOption('api-key')
  await expect(page.getByText('Goes on with your Anthropic API key, billed per use, until the limit resets. Save the key under Settings.')).toBeVisible()
  await page.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => readFile(path.join(base, 'data', 'personas', 'nova', 'persona.md'), 'utf8')).toContain('fallback: api-key')
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.locator('.card', { hasText: 'Budget' }).click()
  await message.fill('Please hit the claude limit.')
  await page.keyboard.press('Enter')
  await expect(chat(page).getByText(/The usage limit of your Claude plan is reached\. Nova goes on with the Anthropic API key, billed per use, until it resets/)).toBeVisible()
  await expect(page.locator('.message:not(.mine):not(.live)', { hasText: 'Hello, this is Nova.' })).toHaveCount(2)
  await shot('37-fallback')

  // API chat: Nova talks with the model directly on the key, without files, commands or a sign-in to choose
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.locator('.list-item', { hasText: 'Nova' }).click()
  await page.getByLabel('Work mode', { exact: true }).selectOption('api-chat')
  await expect(page.getByText('Talks with the model directly, with your Anthropic API key, billed per use.')).toBeVisible()
  await expect(page.getByLabel('Sign-in', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('When the usage limit is reached', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Rights', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Protection', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Task', { exact: true })).toBeVisible()
  await shot('38-api-chat-persona')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => readFile(path.join(base, 'data', 'personas', 'nova', 'persona.md'), 'utf8')).toContain('mode: api-chat')
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.locator('.card', { hasText: 'Budget' }).click()
  await message.fill('Nova, what do you get?')
  await page.keyboard.press('Enter')
  const apiAnswer = chat(page).locator('.row', { has: page.locator('.message:not(.mine):not(.live)', { hasText: 'System prompt: from the app. Tools: none.' }) })
  await expect(apiAnswer).toContainText('App tools: remember, change_note, read_memory, look_up, record_decision.')
  await expect(apiAnswer.getByTestId('token-cell')).toContainText('< $0.01')
  await apiAnswer.hover()
  await apiAnswer.getByRole('button', { name: 'What did Nova see?' }).last().click()
  const apiSeen = page.getByRole('dialog', { name: 'What Nova saw' })
  await expect(apiSeen).toContainText('New session')
  await apiSeen.locator('summary', { hasText: 'Instructions from the app' }).click()
  await expect(apiSeen).toContainText('The whole system prompt of the API chat: the app talks to the model directly, without Claude Code or Codex.')
  await apiSeen.locator('summary', { hasText: /^Tools/ }).click()
  await expect(apiSeen).toContainText('In API chat these are the only tools')
  await expect(apiSeen).not.toContainText('Claude Code:')
  await shot('39-api-chat-seen')
  await apiSeen.getByRole('button', { name: 'Close' }).click()

  // General: the turns on the key, with what they cost
  await page.getByRole('button', { name: 'General', exact: true }).click()
  const general = page.getByTestId('general')
  const keyRow = general.getByTestId('access-anthropic-api')
  await expect(keyRow).toContainText('In use')
  await expect(keyRow.locator('td.num').first()).toHaveText('3')
  await expect(keyRow.locator('td.num').last()).toHaveText(/^\$0\.0[12]$/)
  await expect(general.getByTestId('access-openai-api')).toContainText('No key saved')
  await expect(general.getByTestId('access-claude-subscription').locator('td.num').last()).toHaveText('–')

  // Remove asks first; then the key is gone
  await page.getByRole('button', { name: 'Settings' }).click()
  await anthropic.getByRole('button', { name: 'Remove the Anthropic API key' }).click()
  const remove = page.getByRole('dialog', { name: 'Remove the Anthropic API key?' })
  await expect(remove).toContainText('revoke it in the Anthropic Console')
  await remove.getByRole('button', { name: 'Remove' }).click()
  await expect(anthropic.locator('.status')).toHaveText('Not saved')
  // Without the key the app's own list of models holds again
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.locator('.list-item', { hasText: 'Nova' }).click()
  await expect(model.locator('option').filter({ hasText: /^Claude Opus 5\.5$/ })).toHaveCount(1)
  await expect(model.locator('option').filter({ hasText: /^Claude Opus 5$/ })).toHaveCount(0)

  expect(pageErrors).toEqual([])
})

test('the check for new models: the lists anew, what is new or gone, and newer versions of Codex and Claude Code', async () => {
  await page.getByRole('button', { name: 'Settings' }).click()
  const check = page.getByTestId('model-check')
  const button = check.getByRole('button', { name: 'Check for new models' })
  await expect(check).toContainText('The model fields of the personas, the archivist and the supervisor offer the OpenAI models that Codex lists')
  await expect(check.locator('.model-check-result')).toHaveCount(0)

  // The first check reads the lists anew and has nothing to compare them with yet
  await button.click()
  const openai = check.getByTestId('model-list-openai')
  const claude = check.getByTestId('model-list-anthropic')
  await expect(openai).toContainText(
    'OpenAI, as Codex lists them: GPT-6.2 Sol, GPT-6.2 Astra, GPT-6.1 Terra, GPT-6 Luna, GPT-5.5 (older); under More models: Codex Review'
  )
  await expect(openai).toContainText('First check of this list: the next one says what is new.')
  // Without an Anthropic API key, the app's own list of Claude models
  await expect(claude).toContainText('Claude, from the app’s own list: Claude Opus 5.5, Claude Sonnet 5.5, Claude Haiku 5.5, Claude Fable 5.2')
  // npm has a newer Codex than the one of the app, and the same Claude Code
  const codex = check.getByTestId('program-codex')
  const codexPackage = JSON.parse(await readFile(path.join('node_modules', '@openai', 'codex', 'package.json'), 'utf8')) as { version: string }
  await expect(codex).toContainText(`Codex ${codexPackage.version} comes with the app; 0.999.0 is out.`)
  await expect(codex).toContainText(
    'A new OpenAI model may need a newer Codex. The app works with the Codex it comes with; a newer one needs an update of Opergent.'
  )
  await expect(check.getByTestId('program-claude-code')).toHaveText(/^Claude Code \d+\.\d+\.\d+ comes with the app, the newest version\.$/)
  await expect(check).toContainText('Last check:')

  // The check is kept in data\models.json, with the lists the next one compares with
  const file = path.join(base, 'data', 'models.json')
  type Saved = { seen: { openai: { source: string; models: { id: string; name: string; efforts: string[]; defaultEffort: string }[] } } }
  const saved = JSON.parse(await readFile(file, 'utf8')) as Saved
  expect(saved.seen.openai.source).toBe('codex')
  const ids = saved.seen.openai.models.map((m) => m.id)
  expect(ids).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.5', 'codex-review'])

  // As if the last check had found a model that is gone now, and not yet GPT-6.2 Astra
  saved.seen.openai.models = [
    ...saved.seen.openai.models.filter((m) => m.id !== 'gpt-6.2-astra'),
    { id: 'gpt-6-astra', name: 'GPT-6 Astra', efforts: ['medium'], defaultEffort: 'medium' }
  ]
  await writeFile(file, JSON.stringify(saved))
  await button.click()
  await expect(openai.locator('.model-new')).toHaveText('New: GPT-6.2 Astra')
  await expect(openai).toContainText('Gone: GPT-6 Astra')
  await expect(claude).toContainText('Nothing new since the last check.')
  await check.scrollIntoViewIfNeeded()
  await shot('40-model-check')

  // The page shows the last check again later
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(openai.locator('.model-new')).toHaveText('New: GPT-6.2 Astra')

  // The model fields offer the lists of the check: Kim works with Codex
  await page.getByRole('button', { name: 'Personas' }).click()
  await page.locator('.list-item', { hasText: 'Kim' }).click()
  const model = page.getByLabel('Model', { exact: true })
  await expect(model).toHaveValue('gpt-6.2-sol')
  await expect(model.locator('option')).toHaveText([
    'GPT-6.2 Sol',
    'GPT-6.2 Astra',
    'GPT-6.1 Terra',
    'GPT-6 Luna',
    'GPT-5.5 (older)',
    'Codex Review',
    'Other model…'
  ])
  await expect(model.locator('optgroup[label="More models"] option')).toHaveText(['Codex Review'])

  expect(pageErrors).toEqual([])
})

test('the page of the app gets no rights of a browser', async () => {
  type Page = {
    Notification: { requestPermission(): Promise<string> }
    navigator: { permissions: { query(d: { name: string }): Promise<{ state: string }> } }
  }
  const rights = await page.evaluate(async () => {
    const view = globalThis as unknown as Page
    const asked = await view.Notification.requestPermission()
    const states: string[] = []
    for (const name of ['camera', 'microphone', 'geolocation', 'notifications']) {
      states.push(`${name}: ${(await view.navigator.permissions.query({ name })).state}`)
    }
    return { asked, states }
  })
  // The microphone only for voice input, which is on until you turn it off
  expect(rights).toEqual({
    asked: 'denied',
    states: ['camera: denied', 'microphone: granted', 'geolocation: denied', 'notifications: denied']
  })
})

test('voice input: the microphone, the download of the speech model, and Off', async () => {
  const message = page.getByLabel('Message', { exact: true })
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByTestId('topic-card').first().click()
  await message.fill('')

  // The first click offers the speech model, once
  const mic = page.getByRole('button', { name: 'Voice input', exact: true })
  await mic.click()
  const offer = page.getByRole('dialog', { name: 'Voice input' })
  await expect(offer).toContainText('Turbo')
  await expect(offer).toContainText('never saved')
  await shot('32-voice-offer')
  await offer.getByRole('button', { name: 'Download 1.6 GB' }).click()
  await expect(offer.getByRole('progressbar', { name: 'Download of Turbo' })).toBeVisible()
  await expect(page.getByText('Voice input is ready. Click the microphone and speak.')).toBeVisible({ timeout: 10_000 })
  await expect(offer).toHaveCount(0)
  expect(existsSync(path.join(userData, 'voice', 'ggml-large-v3-turbo.bin'))).toBe(true)

  // A recording shows its level and time; the text goes into the message box
  await message.fill('Note:')
  await mic.click()
  const live = page.getByTestId('voice-live')
  await expect(live.locator('.voice-time')).toHaveText('0:02', { timeout: 6000 })
  await shot('33-voice-recording')
  await page.getByRole('button', { name: 'Stop the recording' }).click()
  await expect(message).toHaveValue('Note: Hello from the microphone.')
  await expect(live).toHaveCount(0)

  // Escape drops a recording
  await mic.click()
  await expect(live).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(live).toHaveCount(0)
  await expect(message).toHaveValue('Note: Hello from the microphone.')
  await message.fill('')

  // The settings: the model is there and can be deleted; Off takes the microphone away
  await page.getByRole('button', { name: 'Settings' }).click()
  const voice = page.getByTestId('voice-settings')
  await expect(voice.getByRole('radio', { name: /^Turbo/ })).toBeChecked()
  await expect(voice).toContainText('Downloaded')
  await shot('34-voice-settings')
  await voice.getByRole('radio', { name: /^Off/ }).check()
  await expect
    .poll(async () => JSON.parse(await readFile(path.join(base, 'data', 'settings.json'), 'utf8')).voice)
    .toBe('off')
  const microphone = () =>
    page.evaluate(async () => {
      const view = globalThis as unknown as { navigator: { permissions: { query(d: { name: string }): Promise<{ state: string }> } } }
      return (await view.navigator.permissions.query({ name: 'microphone' })).state
    })
  expect(await microphone()).toBe('denied')
  await voice.getByRole('button', { name: 'Delete' }).click()
  await expect(voice).not.toContainText('Downloaded')
  // The buttons of the approval notification: off until you switch them on
  const notifications = page.getByRole('checkbox', { name: /Answer approvals from the notification/ })
  await expect(notifications).not.toBeChecked()
  await notifications.check()
  await expect
    .poll(async () => JSON.parse(await readFile(path.join(base, 'data', 'settings.json'), 'utf8')).notificationButtons)
    .toBe(true)
  expect(existsSync(path.join(userData, 'voice', 'ggml-large-v3-turbo.bin'))).toBe(false)
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByTestId('topic-card').first().click()
  await expect(message).toBeVisible()
  await expect(page.getByRole('button', { name: 'Voice input', exact: true })).toHaveCount(0)

  expect(pageErrors).toEqual([])
})

test('the right mouse button: Cut, Copy, Paste and Select all', async () => {
  // A menu of Windows cannot be clicked here: the app notes what it would show, and the menu stays closed
  await app.evaluate(({ clipboard, Menu }) => {
    const shown: string[][] = []
    Object.assign(globalThis, { contextMenus: shown, buildMenuBefore: Menu.buildFromTemplate })
    clipboard.writeText('from the clipboard')
    Menu.buildFromTemplate = (template) => {
      shown.push(template.map((item) => (item.type === 'separator' ? '—' : `${item.label}${item.enabled === false ? ' (grey)' : ''}`)))
      return { popup: () => undefined } as unknown as ReturnType<typeof Menu.buildFromTemplate>
    }
  })
  const lastMenu = async () => {
    const shown = await app.evaluate(() => (globalThis as unknown as { contextMenus: string[][] }).contextMenus)
    return shown.at(-1)
  }
  const count = () => app.evaluate(() => (globalThis as unknown as { contextMenus: string[][] }).contextMenus.length)

  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByRole('button', { name: 'New topic' }).click()
  const title = page.getByLabel('Title', { exact: true })
  await title.fill('Garden party')
  // In a text field without a selection: Paste and Select all
  await title.click({ button: 'right' })
  await expect.poll(count).toBe(1)
  expect(await lastMenu()).toEqual(['Cut (grey)', 'Copy (grey)', 'Paste', '—', 'Select all'])
  // With the text selected: Cut and Copy too
  await title.selectText()
  await title.click({ button: 'right' })
  await expect.poll(count).toBe(2)
  expect(await lastMenu()).toEqual(['Cut', 'Copy', 'Paste', '—', 'Select all'])
  // Outside a text field: Copy for selected text, and Select all
  await page.locator('.dialog h2').click({ button: 'right' })
  await expect.poll(count).toBe(3)
  expect(await lastMenu()).toEqual(['Copy (grey)', '—', 'Select all'])
  await page.locator('.dialog').getByRole('button', { name: 'Cancel' }).click()

  await app.evaluate(({ Menu }) => {
    Menu.buildFromTemplate = (globalThis as unknown as { buildMenuBefore: typeof Menu.buildFromTemplate }).buildMenuBefore
  })
  expect(pageErrors).toEqual([])
})

test('topic icons: from the archivist, or chosen with Change …', async () => {
  const topicFile = async (title: string) => {
    for (const id of await readdir(path.join(base, 'data', 'topics'))) {
      const file = path.join(base, 'data', 'topics', id, 'topic.md')
      if (existsSync(file) && (await readFile(file, 'utf8')).includes(`title: ${title}\n`)) return file
    }
    throw new Error(`No topic “${title}”`)
  }
  const card = (title: string) => page.getByTestId('topic-card').filter({ hasText: title })
  const dialog = page.locator('.dialog')
  const field = page.getByTestId('icon-field')
  const tile = page.locator('.topic-title .topic-icon')

  // Each topic got an icon and a color from the archivist when it was created
  await page.getByRole('button', { name: 'Topics' }).click()
  await expect(card('Website relaunch').locator('.topic-icon')).toHaveAttribute('data-icon', 'globe')
  await expect(card('Budget').locator('.topic-icon')).toHaveAttribute('data-icon', 'receipt')
  expect(await readFile(await topicFile('Website relaunch'), 'utf8')).toContain('icon: globe\nicon_color: "#3B82F6"\nicon_by: archivist\n')

  // A new topic shows the first letter of its title until the icon comes
  await page.getByRole('button', { name: 'New topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Garden')
  await page.getByLabel('Description', { exact: true }).fill('Raised beds and what to plant when.')
  await expect(field).toContainText('No icon yet')
  await expect(field).toContainText('The archivist suggests an icon when you create the topic.')
  await expect(field.locator('.topic-icon')).toHaveAttribute('data-letter', 'G')
  await expect(field.getByRole('button', { name: /^Suggest/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Create topic' }).click()
  await expect(tile).toHaveAttribute('data-icon', 'sprout')
  await expect(page.locator('.crumb .topic-icon')).toHaveAttribute('data-icon', 'sprout')
  await expect(page.locator('.crumb')).toHaveText('Topic: Garden')

  // Change …: the archivist's more ideas, a search in all icons, and the colors
  await page.getByRole('button', { name: 'Edit topic' }).click()
  await expect(field).toContainText('Sprout')
  await expect(field).toContainText('Suggested by the archivist from the title and description.')
  await field.getByRole('button', { name: 'Change icon' }).click()
  const grid = field.locator('.icon-grid button')
  await expect(grid).toHaveCount(4)
  await expect(grid.first()).toHaveAttribute('aria-pressed', 'true')
  await field.getByRole('button', { name: 'Trees', exact: true }).click()
  await expect(field).toContainText('Chosen by you.')
  await expect(grid).toHaveCount(4)
  await field.getByLabel('Search icons').fill('Blume')
  await expect(field).toContainText('No icon found. The icons have English names and keywords.')
  await field.getByLabel('Search icons').fill('flower')
  await field.getByRole('button', { name: 'Flower', exact: true }).click()
  await field.getByRole('button', { name: 'Pink', exact: true }).click()
  await expect(field.getByRole('button', { name: 'Pink', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(tile).toHaveAttribute('data-icon', 'flower')
  await expect(page.locator('.crumb .topic-icon')).toHaveAttribute('data-icon', 'flower')
  const garden = await readFile(await topicFile('Garden'), 'utf8')
  expect(garden).toContain('icon: flower\nicon_color: "#EC4899"\nicon_by: you\nicon_ideas:\n  - sprout\n  - flower-2\n  - trees\n  - shovel\n')

  // Suggest again reads the title and description as they are in the dialog; Cancel keeps the icon
  await page.getByRole('button', { name: 'Edit topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Holiday')
  await page.getByLabel('Description', { exact: true }).fill('')
  await field.getByRole('button', { name: 'Suggest again' }).click()
  await expect(field).toContainText('Plane')
  await expect(field).toContainText('Suggested by the archivist from the title and description.')
  await expect(field.locator('.icon-grid button')).toHaveCount(4)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(tile).toHaveAttribute('data-icon', 'flower')

  // A black box topic: the archivist reads only its title
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByRole('button', { name: 'New topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Secret')
  await page.getByLabel('Description', { exact: true }).fill('Our garden.')
  await page.locator('.dialog .black-box-switch input').check()
  await dialog.getByRole('button', { name: 'Create topic' }).click()
  await expect(tile).toHaveAttribute('data-icon', 'folder')
  await page.getByRole('button', { name: 'Edit topic' }).click()
  await expect(field).toContainText('Suggested by the archivist from the title.')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // The page General shows the tiles as well
  await page.locator('.topbar').getByRole('button', { name: 'General' }).click()
  await expect(page.getByTestId('structure-topic').filter({ hasText: 'Garden' }).locator('.topic-icon')).toHaveAttribute('data-icon', 'flower')

  expect(pageErrors).toEqual([])
})

test('inter-room work: an AI starts a round in its other room and brings the result back', async () => {
  const dialog = page.locator('.dialog')
  const message = page.getByLabel('Message', { exact: true })
  const send = async (text: string) => {
    await message.fill(text)
    await page.keyboard.press('Enter')
  }
  const posts = (text: string) => page.locator('.message:not(.mine):not(.live)', { hasText: text })

  // Off in a new topic; the limit shows once it is on
  await page.getByRole('button', { name: 'Topics' }).click()
  await page.getByRole('button', { name: 'New topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Company')
  await addParticipant('Mira')
  await addParticipant('Lena')
  const interRoom = dialog.locator('.switch-row', { hasText: 'Inter-room work' }).locator('input')
  await expect(interRoom).not.toBeChecked()
  await expect(page.getByLabel('Rounds without you')).toHaveCount(0)
  await interRoom.check()
  const rounds = page.getByLabel('Rounds without you')
  await expect(rounds).toHaveValue('5')
  await expect(rounds.locator('option')).toHaveText(['1', '2', '5', '10', 'Unlimited'])
  await rounds.selectOption('2')
  await shot('45-inter-room-work')
  await dialog.getByRole('button', { name: 'Create topic' }).click()
  await expect(page.locator('.room-item.active', { hasText: 'Main room' })).toBeVisible()
  let topicFile = ''
  for (const id of await readdir(path.join(base, 'data', 'topics'))) {
    const file = path.join(base, 'data', 'topics', id, 'topic.md')
    if (existsSync(file) && (await readFile(file, 'utf8')).includes('title: Company\n')) topicFile = file
  }
  expect(await readFile(topicFile, 'utf8')).toContain('inter_room: true\ninter_room_rounds: 2\n')

  // Mira alone in the room Chef, and with Lena in the room Office
  for (const [name, members] of [
    ['Chef', ['Mira']],
    ['Office', ['Mira', 'Lena']]
  ] as const) {
    await page.getByRole('button', { name: 'New room' }).click()
    await page.getByLabel('Name', { exact: true }).fill(name)
    for (const member of members) await dialog.locator('.check', { hasText: member }).click()
    await page.getByRole('button', { name: 'Create room' }).click()
    await expect(page.locator('.room-item.active', { hasText: name })).toBeVisible()
  }

  // From the Chef room, Mira starts a round in the Office, leads it and brings the result back
  await page.locator('.room-item', { hasText: 'Chef' }).click()
  await send('tell room Office: Please discuss the logo, then report to Chef.')
  await expect(posts('Done. Posted to the room “Office”. It starts a round there')).toBeVisible()
  await expect(page.locator('.tool-entry', { hasText: 'wrote to the room “Office”' })).toBeVisible()
  const report = posts('Report: the team has answered.')
  await expect(report).toBeVisible()
  await expect(report.locator('.from-room')).toHaveText('from # Office')
  await page.locator('.room-item', { hasText: 'Office' }).click()
  const order = posts('Please discuss the logo, then report to Chef.')
  await expect(order.locator('.from-room')).toHaveText('from # Chef')
  await expect(posts('Hello, this is Lena. I read your post.')).toBeVisible()
  await expect(page.locator('.tool-entry', { hasText: 'wrote to the room “Chef”' })).toBeVisible()
  await shot('46-inter-room-office')
  await expect(page.getByTestId('live-turn')).toHaveCount(0)

  // Switched off again, Mira no longer gets the tool
  await page.getByRole('button', { name: 'Edit topic' }).click()
  await expect(interRoom).toBeChecked()
  await expect(rounds).toHaveValue('2')
  await interRoom.uncheck()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => readFile(topicFile, 'utf8')).not.toContain('inter_room: true')

  expect(pageErrors).toEqual([])
})

test('work freely and the supervisor: no cards, or the supervisor decides and sends you what it sees a problem in', async () => {
  const message = page.getByLabel('Message', { exact: true })
  const send = async (text: string) => {
    await message.fill(text)
    await page.keyboard.press('Enter')
  }
  const personaFile = path.join(base, 'data', 'personas', 'mira', 'persona.md')
  const toggle = (title: string) => page.locator('.switch-row').filter({ has: page.locator('.title', { hasText: new RegExp(`^${title}$`) }) }).locator('input')
  const openChef = async () => {
    await page.getByRole('button', { name: 'Topics', exact: true }).click()
    await page.getByTestId('topic-card').filter({ hasText: 'Company' }).locator('.card').click()
    await page.locator('.room-item', { hasText: 'Chef' }).click()
  }
  const answers = (text: string) => page.locator('.message:not(.mine):not(.live)', { hasText: text })

  // Work freely in the profile of Mira: the sandbox and the lock on the web do not count meanwhile
  await page.getByRole('button', { name: 'Personas', exact: true }).click()
  await page.locator('.list-item', { hasText: 'Mira' }).click()
  await expect(toggle('Work freely')).not.toBeChecked()
  await expect(toggle('Supervisor approves')).not.toBeChecked()
  await expect(toggle('Sandbox')).toBeEnabled()
  await toggle('Work freely').check()
  await expect(toggle('Sandbox')).toBeDisabled()
  await expect(toggle('No open web without sandbox')).toBeDisabled()
  await page.locator('.switch-row', { hasText: 'Work freely' }).scrollIntoViewIfNeeded()
  await shot('48-work-freely')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => readFile(personaFile, 'utf8')).toContain('work_freely: true\nsupervised: false\n')

  // Mira deletes a file without a card
  await openChef()
  await send('Please delete the file.')
  await expect(answers('The file is gone.')).toBeVisible()
  await expect(page.locator('.tool-entry', { hasText: 'ran a command' }).last()).toBeVisible()
  await expect(page.locator('.approval-card')).toHaveCount(0)
  await expect(page.locator('.approval-entry')).toHaveCount(0)

  // The supervisor decides in your place, by its rules on its own page
  await page.getByRole('button', { name: 'Personas', exact: true }).click()
  await page.locator('.list-item', { hasText: 'Mira' }).click()
  await toggle('Supervisor approves').check()
  await page.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => readFile(personaFile, 'utf8')).toContain('work_freely: true\nsupervised: true\n')
  await page.getByRole('button', { name: 'Supervisor', exact: true }).click()
  const form = page.getByTestId('supervisor-form')
  await expect(form.getByLabel('Provider')).toHaveValue('anthropic')
  await expect(form.getByLabel('Model')).toHaveValue('claude-sonnet-5-5')
  await expect(form.getByLabel('Effort')).toHaveValue('low')
  await expect(form.getByLabel('Rules')).toHaveValue(/^Allow without the user:\n- Reading, listing and searching files/)
  await expect(form.getByLabel('Rules')).toHaveValue(/When in doubt, send the card to the user\.$/)
  await expect(form.getByRole('button', { name: 'Default rules' })).toBeDisabled()
  await expect(page.getByTestId('supervised-personas')).toHaveText('It approves for Mira.')
  await expect(page.getByTestId('supervisor-logbook')).toContainText('No decisions yet.')

  // It allows a command that only prints
  await openChef()
  await send('Please run a command.')
  await expect(answers('The command printed hello.')).toBeVisible()
  await expect(page.locator('.approval-card')).toHaveCount(0)

  // It sends you a command that deletes, with one sentence in plain words; the command is under Details
  await send('Please delete the file.')
  const approval = page.locator('.approval-card')
  await expect(approval).toBeVisible()
  await expect(approval.locator('.approval-from')).toHaveText('Supervisor')
  await expect(approval.getByTestId('supervisor-sentence')).toHaveText('Mira wants to delete the file notes.txt in the work folder.')
  await expect(approval.getByTestId('supervisor-why')).toHaveText('Why: Your rules do not allow deleting files without you.')
  await expect(approval.locator('.approval-detail')).toBeHidden()
  await shot('50-supervisor-card')
  await approval.locator('.approval-more summary').click()
  await expect(approval.locator('.approval-detail')).toHaveText('rm notes.txt')
  await expect(approval).toContainText('Wants to run a command')
  await approval.getByRole('button', { name: 'Deny' }).click()
  const entry = page.locator('.approval-entry').last()
  await expect(entry).toContainText('The supervisor asked you: Mira wants to delete the file notes.txt in the work folder.')
  await expect(entry).toContainText('Why: Your rules do not allow deleting files without you.')
  await expect(entry).toContainText('Denied by Alex.')
  await expect(page.getByTestId('live-turn')).toHaveCount(0)

  // Its decisions on its page, and your own rule
  await page.getByRole('button', { name: 'Supervisor', exact: true }).click()
  const decisions = page.getByTestId('supervisor-decision')
  await expect(decisions).toHaveCount(2)
  await expect(decisions.first()).toContainText('Sent the card to you for Mira: Mira wants to delete the file notes.txt in the work folder.')
  await expect(decisions.first()).toContainText('Why: Your rules do not allow deleting files without you.')
  await expect(decisions.first()).toContainText('Room “Chef” in “Company”')
  await expect(decisions.nth(1)).toContainText('Allowed for Mira: Mira wants to print a greeting.')
  await expect(decisions.nth(1)).toContainText('Why: Your rules allow a command that only prints.')
  await expect(decisions.nth(1)).toContainText('Claude Sonnet 5.5 · low · Σ')
  const rules = form.getByLabel('Rules')
  await rules.fill(`${await rules.inputValue()}\n- Always ask me before git push.`)
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form.getByRole('button', { name: 'Save' })).toBeDisabled()
  await expect
    .poll(() => readFile(path.join(base, 'data', 'supervisor', 'settings.md'), 'utf8'))
    .toMatch(/effort: low\n[\s\S]*## Rules\nAllow without the user:[\s\S]*- Always ask me before git push\.\n?$/)
  await expect(form.getByRole('button', { name: 'Default rules' })).toBeEnabled()
  await page.getByRole('heading', { name: 'Supervisor', exact: true }).scrollIntoViewIfNeeded()
  await shot('49-supervisor')

  // Its tokens count on the General page
  await page.getByRole('button', { name: 'General', exact: true }).click()
  await expect(page.getByTestId('general').locator('.sub-row', { hasText: 'Supervisor' })).toBeVisible()

  // Both off again
  await page.getByRole('button', { name: 'Personas', exact: true }).click()
  await page.locator('.list-item', { hasText: 'Mira' }).click()
  await toggle('Work freely').uncheck()
  await toggle('Supervisor approves').uncheck()
  await page.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => readFile(personaFile, 'utf8')).toContain('work_freely: false\nsupervised: false\n')

  expect(pageErrors).toEqual([])
})

test('a sentence before each step: on in the Settings, a line of the instructions of the AIs, and off again', async () => {
  const message = page.getByLabel('Message', { exact: true })
  const step = 'Before each larger step, such as a search, reading files or running a command, write one short sentence on what you do now.'
  const steps = page.getByRole('checkbox', { name: /A sentence before each step/ })
  const settingsFile = path.join(base, 'data', 'settings.json')
  // Writes in the room Chef and opens what Mira saw for her answer
  const instructionsOfMira = async (text: string) => {
    await page.getByRole('button', { name: 'Topics', exact: true }).click()
    await page.getByTestId('topic-card').filter({ hasText: 'Company' }).locator('.card').click()
    await page.locator('.room-item', { hasText: 'Chef' }).click()
    await message.fill(text)
    await page.keyboard.press('Enter')
    // Her answer comes after the post, and the turn is over
    await expect(page.locator('.message.mine', { hasText: text })).toBeVisible()
    await expect(page.locator('.message:not(.live)').last()).toContainText('Hello, this is Mira. I read your post.')
    await expect(page.getByTestId('live-turn')).toHaveCount(0)
    await page.getByRole('button', { name: 'What did Mira see?' }).last().click()
    const inspector = page.getByRole('dialog', { name: 'What Mira saw' })
    await inspector.locator('summary', { hasText: 'Instructions from the app' }).click()
    await inspector.locator('summary', { hasText: 'Participants of this room' }).click()
    const part = inspector.locator('.inspector-part', { hasText: 'Participants of this room' }).last().locator('pre')
    await expect(part).toContainText('### How this room works')
    const seen = (await part.textContent()) ?? ''
    await inspector.getByRole('button', { name: 'Close' }).click()
    return seen
  }

  // On from the start, under Progress in the Settings
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(steps).toBeChecked()
  await page.getByTestId('step-settings').scrollIntoViewIfNeeded()
  await shot('51-step-sentences')
  // A line of How this room works for Mira
  expect(await instructionsOfMira('Hello Mira, tell me each step.')).toContain(step)

  // The wording is a line of How this room works on the page Rules
  await page.getByRole('button', { name: 'Rules', exact: true }).click()
  const line = page.getByTestId('text-howTo.steps')
  await expect(line).toContainText('A sentence before each step')
  await expect(line.getByRole('textbox')).toHaveValue(`- ${step}`)

  // Off: the line is gone at the next turn
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await steps.uncheck()
  await expect.poll(async () => JSON.parse(await readFile(settingsFile, 'utf8')).stepSentences).toBe(false)
  const after = await instructionsOfMira('Hello Mira, without the steps.')
  expect(after).toContain('### How this room works')
  expect(after).not.toContain(step)

  // And on again, as it was
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await steps.check()
  await expect.poll(async () => JSON.parse(await readFile(settingsFile, 'utf8')).stepSentences).toBe(true)

  expect(pageErrors).toEqual([])
})

test('a circle: the AIs answer one after another, in the order you set and as often as you say', async () => {
  const message = page.getByLabel('Message', { exact: true })
  const posts = page.locator('.message:not(.mine):not(.live)')
  const live = page.getByTestId('live-turn')
  // A topic with three AIs
  await page.getByRole('button', { name: 'Topics', exact: true }).click()
  await page.getByRole('button', { name: 'New topic' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Round table')
  await addParticipant('Mira')
  await addParticipant('Lena')
  await addParticipant('Noah')
  await page.getByRole('button', { name: 'Create topic' }).click()
  await expect(page.locator('.room-item.active', { hasText: 'Main room' })).toBeVisible()
  let topicId = ''
  for (const id of await readdir(path.join(base, 'data', 'topics'))) {
    const file = path.join(base, 'data', 'topics', id, 'topic.md')
    if (existsSync(file) && (await readFile(file, 'utf8')).includes('title: Round table')) topicId = id
  }
  const roomFile = path.join(base, 'data', 'topics', topicId, 'rooms', 'main', 'room.md')

  // Circle instead of all at once: Noah starts, Mira follows, Lena sits out, and it goes round twice
  await page.getByRole('button', { name: 'Reactions', exact: true }).click()
  await page.getByRole('dialog', { name: 'Reaction rounds' }).getByRole('radio', { name: 'Circle' }).check()
  const circle = page.getByRole('dialog', { name: 'Circle' })
  const order = circle.getByRole('list', { name: 'Order of the circle' }).getByRole('listitem')
  await expect(order).toHaveText([/Mira/, /Lena/, /Noah/])
  await expect(circle.getByRole('button', { name: 'Mira earlier' })).toBeDisabled()
  await circle.getByRole('button', { name: 'Noah earlier' }).click()
  await circle.getByRole('button', { name: 'Noah earlier' }).click()
  await expect(order).toHaveText([/Noah/, /Mira/, /Lena/])
  await circle.getByRole('checkbox', { name: 'Lena takes part' }).uncheck()
  await circle.getByRole('checkbox', { name: 'Mira takes part' }).uncheck()
  // The last one that takes part stays in.
  await expect(circle.getByRole('checkbox', { name: 'Noah takes part' })).toBeDisabled()
  await circle.getByRole('checkbox', { name: 'Mira takes part' }).check()
  await circle.getByRole('button', { name: 'More: Times the circle goes round, in the list' }).click()
  const times = page.getByRole('group', { name: 'Times the circle goes round', exact: true })
  await expect(times.locator('.stepper-value')).toHaveText('2')
  await expect
    .poll(() => readFile(roomFile, 'utf8'))
    .toContain('circle: true\ncircle_order:\n  - noah\n  - mira\n  - lena\ncircle_out:\n  - lena\ncircles: 2\n')
  await shot('52-circle')
  await page.keyboard.press('Escape')
  await expect(circle).toBeHidden()
  await expect(page.getByRole('button', { name: 'Circle', exact: true })).toBeVisible()

  // Your post: Noah answers, Mira after him, then both once more; Lena sits out
  await message.fill('Hello circle!')
  await page.keyboard.press('Enter')
  await expect(chat(page).getByText('Circle: Noah and Mira, in this order. It goes round 2 times.')).toBeVisible()
  await expect(live.locator('.turn-reason')).toHaveText(/^Circle/)
  await expect(posts.filter({ hasText: 'Mira, round 2.' })).toBeVisible()
  await expect(live).toHaveCount(0)
  await expect(posts).toHaveText([
    /Hello, this is Noah\. I read your post\./,
    /Mira follows Noah\./,
    /Noah, round 2\./,
    /Mira, round 2\./
  ])
  await expect(chat(page).getByText('Circle, round 2 of 2.')).toBeVisible()
  await shot('53-circle-chat')

  // @Name: only Lena answers, though she sits out
  await message.fill('@Lena, your view?')
  await page.keyboard.press('Enter')
  await expect(posts.filter({ hasText: 'Hello, this is Lena. I read your post.' })).toBeVisible()
  await expect(live).toHaveCount(0)
  await expect(posts).toHaveCount(5)

  // All at once again: the order stays for the next time
  await page.getByRole('button', { name: 'Circle', exact: true }).click()
  await circle.getByRole('radio', { name: 'All at once' }).check()
  await expect(page.getByRole('dialog', { name: 'Reaction rounds' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reactions', exact: true })).toBeVisible()
  await expect.poll(() => readFile(roomFile, 'utf8')).not.toContain('circle: true')
  expect(await readFile(roomFile, 'utf8')).toContain('circle_order:\n  - noah\n  - mira\n  - lena\n')
  await page.keyboard.press('Escape')

  expect(pageErrors).toEqual([])
})

test('the theme: the colors of Windows, light or dark', async () => {
  // The page runs these in the window; the types of the tests know no window.
  type View = {
    matchMedia(query: string): { matches: boolean }
    getComputedStyle(element: unknown): { getPropertyValue(name: string): string }
    document: { documentElement: unknown }
  }
  const dark = () => page.evaluate(() => (globalThis as unknown as View).matchMedia('(prefers-color-scheme: dark)').matches)
  const pageBackground = () =>
    page.evaluate(() => {
      const view = globalThis as unknown as View
      return view.getComputedStyle(view.document.documentElement).getPropertyValue('--bg').trim()
    })
  // The OpenAI mark on the white badge of Kim's avatar under General, and next to Kim's name in a topic
  const expectOpenaiMarks = async (badge: string, next: string) => {
    await page.getByRole('button', { name: 'General', exact: true }).click()
    await expect.poll(() => fill(page.getByTestId('persona-row').locator('.avatar-mark[data-provider="openai"] circle').first())).toBe(badge)
    await page.getByRole('button', { name: 'Topics', exact: true }).click()
    await page.locator('.card', { hasText: 'Website relaunch' }).click()
    await expect.poll(() => fill(chat(page).locator('.meta-mark svg[aria-label="OpenAI"] circle').first())).toBe(next)
  }
  const settingsFile = path.join(base, 'data', 'settings.json')
  const savedTheme = async () => JSON.parse(await readFile(settingsFile, 'utf8')).theme as string | undefined

  // The colors of the system at first
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const theme = page.getByRole('radiogroup', { name: 'Theme' })
  await expect(theme.getByRole('radio', { name: /^System/ })).toBeChecked()

  // Dark: the page, its fields and the window follow at once, and the choice is kept
  await theme.getByRole('radio', { name: /^Dark/ }).check()
  await expect.poll(dark).toBe(true)
  await expect.poll(pageBackground).toBe('#14171c')
  await expect.poll(savedTheme).toBe('dark')
  await theme.scrollIntoViewIfNeeded()
  await shot('60-dark-settings')
  await page.getByRole('button', { name: 'Topics', exact: true }).click()
  await page.locator('.card', { hasText: 'Round table' }).click()
  await expect(chat(page).getByText('Hello circle!')).toBeVisible()
  await shot('61-dark-workspace')
  await page.getByRole('button', { name: 'Personas', exact: true }).click()
  await shot('62-dark-personas')
  await page.getByRole('button', { name: 'Supervisor', exact: true }).click()
  await shot('63-dark-supervisor')
  await page.getByRole('button', { name: 'General', exact: true }).click()
  await shot('64-dark-general')
  // Dark, the OpenAI mark stays black on the white badge, and turns light next to a name
  await expectOpenaiMarks('rgb(13, 13, 13)', 'rgb(230, 233, 238)')

  // Light, then the system's colors again
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await theme.getByRole('radio', { name: /^Light/ }).check()
  await expect.poll(dark).toBe(false)
  await expect.poll(pageBackground).toBe('#f5f6f8')
  await expect.poll(savedTheme).toBe('light')
  await expectOpenaiMarks('rgb(13, 13, 13)', 'rgb(13, 13, 13)')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await theme.getByRole('radio', { name: /^System/ }).check()
  await expect.poll(savedTheme).toBe('system')

  expect(pageErrors).toEqual([])
})
