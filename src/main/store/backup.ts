// Daily copy of the data folder to backup in it.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { exists, folderSize, localDate, renameWithRetry } from './fsutil'
import type { Layout } from './layout'

/** A backup is due when none ran today (local date). */
export function isBackupDue(lastBackup: string | null, now: Date = new Date()): boolean {
  if (!lastBackup) return true
  const last = new Date(lastBackup)
  if (Number.isNaN(last.getTime())) return true
  return localDate(last) !== localDate(now)
}

/**
 * Copies data to backup.new first and swaps it in afterwards, so a failed
 * copy never destroys the previous backup. The backup itself and your
 * private folder are not copied.
 */
export async function runBackup(layout: Layout): Promise<void> {
  if (!(await exists(layout.data))) return
  const fresh = `${layout.backup}.new`
  const old = `${layout.backup}.old`
  const skip = new Set([layout.backup, fresh, old, layout.privateDir].map((dir) => path.basename(dir)))
  await fs.rm(fresh, { recursive: true, force: true })
  await fs.mkdir(fresh, { recursive: true })
  for (const name of await fs.readdir(layout.data)) {
    if (skip.has(name)) continue
    await fs.cp(path.join(layout.data, name), path.join(fresh, name), { recursive: true, force: true, errorOnExist: false })
  }
  if (await exists(layout.backup)) {
    await fs.rm(old, { recursive: true, force: true })
    await renameWithRetry(layout.backup, old)
  }
  await renameWithRetry(fresh, layout.backup)
  await fs.rm(old, { recursive: true, force: true })
}

/** The size of the backup in bytes, measured on disk; null while there is none. */
export function backupSize(layout: Layout): Promise<number | null> {
  return folderSize(layout.backup)
}
