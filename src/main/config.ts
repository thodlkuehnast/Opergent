// Small start-up config in Electron's userData folder. It only says where the
// base folder is and when the last backup ran; everything else lives in data/.

import { app } from 'electron'
import path from 'node:path'
import { readTextIfExists, writeFileAtomic } from './store/fsutil'
import { defaultBase } from './store/layout'

export interface BootConfig {
  baseFolder?: string
  lastBackup?: string
}

function configFile(): string {
  return path.join(app.getPath('userData'), 'opergent.json')
}

export async function readConfig(): Promise<BootConfig> {
  const text = await readTextIfExists(configFile())
  if (!text) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? (parsed as BootConfig) : {}
  } catch {
    return {}
  }
}

export async function writeConfig(config: BootConfig): Promise<void> {
  await writeFileAtomic(configFile(), `${JSON.stringify(config, null, 2)}\n`)
}

/** OPERGENT_BASE (for tests) wins, then the saved choice, then the default (see defaultBase). */
export async function resolveBaseFolder(): Promise<string> {
  if (process.env.OPERGENT_BASE) return path.resolve(process.env.OPERGENT_BASE)
  const config = await readConfig()
  if (config.baseFolder) return path.resolve(config.baseFolder)
  return defaultBase(app.getPath('documents'), app.getPath('desktop'))
}
