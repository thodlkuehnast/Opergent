// Finds the Codex program that comes with the app (npm package @openai/codex,
// which installs the build for this system as an optional package).

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const TARGETS: Record<string, { pkg: string; triple: string }> = {
  'linux-x64': { pkg: '@openai/codex-linux-x64', triple: 'x86_64-unknown-linux-musl' },
  'linux-arm64': { pkg: '@openai/codex-linux-arm64', triple: 'aarch64-unknown-linux-musl' },
  'darwin-x64': { pkg: '@openai/codex-darwin-x64', triple: 'x86_64-apple-darwin' },
  'darwin-arm64': { pkg: '@openai/codex-darwin-arm64', triple: 'aarch64-apple-darwin' },
  'win32-x64': { pkg: '@openai/codex-win32-x64', triple: 'x86_64-pc-windows-msvc' },
  'win32-arm64': { pkg: '@openai/codex-win32-arm64', triple: 'aarch64-pc-windows-msvc' }
}

/**
 * The folder of the Codex program: the package for this system, with the
 * program in vendor/<triple>/bin. Codex's sandbox runs Codex from there.
 */
export function codexFolder(binary: string): string {
  return path.resolve(path.dirname(binary), '..', '..', '..')
}

/** The path of the Codex program for this system, or null when it is not installed. */
export function findCodex(platform: string = process.platform, arch: string = process.arch): string | null {
  const target = TARGETS[`${platform}-${arch}`]
  if (!target) return null
  try {
    // The main process is CommonJS; tests may run it as a module.
    const require = createRequire(typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.js'))
    const root = path.dirname(require.resolve(`${target.pkg}/package.json`))
    const file = path.join(root, 'vendor', target.triple, 'bin', platform === 'win32' ? 'codex.exe' : 'codex')
    return existsSync(file) ? file : null
  } catch {
    return null
  }
}
