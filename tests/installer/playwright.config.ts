import { defineConfig } from '@playwright/test'

// The check of the installed app (installed.spec.ts). The workflow in
// .github/workflows/installer.yml runs it on Windows, after the installer.
export default defineConfig({
  testDir: '.',
  timeout: 300_000,
  workers: 1,
  reporter: [['list']],
  use: { trace: 'off' }
})
