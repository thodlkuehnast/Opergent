import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// Windows with its own process isolation (MXC): Codex uses it without a setup,
// with the stand-in from src/main/agents/codex/fake.ts.

let app: ElectronApplication
let page: Page
let base: string
let userData: string
const screenshots = process.env.OPERGENT_SCREENSHOTS

test.beforeAll(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'opergent-e2e-mxc-'))
  userData = await mkdtemp(path.join(os.tmpdir(), 'opergent-userdata-mxc-'))
  const args = ['.']
  if (process.platform === 'linux') args.unshift('--no-sandbox')
  app = await electron.launch({
    args,
    env: {
      ...process.env,
      OPERGENT_BASE: base,
      OPERGENT_USER_DATA: userData,
      OPERGENT_FAKE_CLAUDE: '1',
      OPERGENT_FAKE_WINDOWS: '1',
      OPERGENT_FAKE_CODEX_SANDBOX: '0',
      OPERGENT_FAKE_CODEX_MXC: '1'
    }
  })
  page = await app.firstWindow()
  await page.waitForSelector('.topbar')
})

test.afterAll(async () => {
  await app?.close()
  await rm(base, { recursive: true, force: true })
  await rm(userData, { recursive: true, force: true })
})

test('the isolation of Windows needs no setup', async () => {
  await page.getByRole('button', { name: 'Settings' }).click()
  const codex = page.getByTestId('codex-settings')
  await expect(codex).toContainText('Ready, with the isolation of Windows (MXC)')
  await expect(codex).toContainText('no setup and no administrator rights are needed')
  await expect(codex.getByRole('button', { name: /^Set up/ })).toHaveCount(0)
  if (screenshots) {
    await mkdir(screenshots, { recursive: true })
    await codex.screenshot({ path: path.join(screenshots, '40-codex-mxc.png') })
  }
})
