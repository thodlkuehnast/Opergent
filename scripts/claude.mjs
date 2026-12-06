// Starts the Claude Code that comes with the app, for example to sign in once:
//   npm run login                   signs in with your Claude subscription
//   npm run claude -- auth status   shows whether you are signed in
// Opergent never reads or passes on this login; Claude Code keeps it itself.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const base = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`
const packages = process.platform === 'linux' ? [base, `${base}-musl`] : [base]
const file = process.platform === 'win32' ? 'claude.exe' : 'claude'

function findClaude() {
  for (const name of packages) {
    try {
      const resolved = require.resolve(`${name}/${file}`)
      if (existsSync(resolved)) return resolved
    } catch {
      // not installed for this system, try the next one
    }
  }
  return null
}

const binary = findClaude()
if (!binary) {
  console.error('Claude Code was not found. Run “npm ci” in the app folder first.')
  process.exit(1)
}
// No surveys or feedback prompts, as in the app.
const env = { ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_FEEDBACK_COMMAND: '1' }
const child = spawn(binary, process.argv.slice(2), { stdio: 'inherit', env })
child.on('error', (err) => {
  console.error(`Claude Code could not start: ${err.message}`)
  process.exit(1)
})
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
