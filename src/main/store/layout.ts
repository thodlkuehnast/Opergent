// Where everything lives below the base folder. Only the app folder is the git
// repository; data and work folders stay outside of it. Everything from using
// the app is in data, which no AI reaches; the AIs work in work.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { errorCode, exists, isDirectory, renameWithRetry, writeFileAtomic } from './fsutil'

export interface Layout {
  base: string
  data: string
  personas: string
  topics: string
  archive: string
  /** Folders deleted for good pass through here; it is emptied at every start. */
  trash: string
  rulesFile: string
  /** The texts of the app you changed on the page Rules. */
  textsFile: string
  settingsFile: string
  /** The last check for new models, under Settings → Models. */
  modelsFile: string
  /** Your private folder, in data, so that it is out of reach of the AIs like everything there. */
  privateDir: string
  /** The daily copy of data, in data as well. */
  backup: string
  /** The work folders of the topics, unless a topic names another one. */
  workRoot: string
  /** The empty folder a black box AI works in. */
  blank: string
}

export function layoutFor(base: string): Layout {
  const root = path.resolve(base)
  const data = path.join(root, 'data')
  return {
    base: root,
    data,
    personas: path.join(data, 'personas'),
    topics: path.join(data, 'topics'),
    archive: path.join(data, 'archive'),
    trash: path.join(data, '.trash'),
    rulesFile: path.join(data, 'GENERAL_RULES.md'),
    textsFile: path.join(data, 'APP_TEXTS.json'),
    settingsFile: path.join(data, 'settings.json'),
    modelsFile: path.join(data, 'models.json'),
    privateDir: path.join(data, 'private'),
    backup: path.join(data, 'backup'),
    workRoot: path.join(root, 'work'),
    blank: path.join(root, 'work', 'blank')
  }
}

/**
 * The base folder when none was chosen: Opergent in Documents. The base folder
 * of earlier versions, ai_lokal_chatroom on the desktop, stays in use while it
 * holds data, so that nothing seems lost after an update.
 */
export async function defaultBase(documents: string, desktop: string): Promise<string> {
  const earlier = path.join(desktop, 'ai_lokal_chatroom')
  return (await isDirectory(path.join(earlier, 'data'))) ? earlier : path.join(documents, 'Opergent')
}

/**
 * Where private, the backup and blank were up to stage 4: next to data. The
 * first start after that moves them. A folder that is still there (because
 * it could not move) stays out of reach of the AIs like data.
 */
export function oldFolders(layout: Layout): { from: string; to: string }[] {
  const old = (name: string) => path.join(layout.base, name)
  return [
    { from: old('private'), to: layout.privateDir },
    { from: old('data_backup'), to: layout.backup },
    // Left by a backup that was cut off; the next backup clears them.
    { from: old('data_backup.new'), to: `${layout.backup}.new` },
    { from: old('data_backup.old'), to: `${layout.backup}.old` },
    { from: old('blank'), to: layout.blank }
  ]
}

async function isEmptyFolder(dir: string): Promise<boolean> {
  try {
    return (await fs.readdir(dir)).length === 0
  } catch {
    return false
  }
}

/**
 * Moves the folders of stage 4 to their new places. A folder that cannot move
 * (because a program holds a file in it open, or the new place already has
 * files) stays where it is and is tried again at the next start.
 * @returns what could not be moved, in words
 */
export async function moveOldFolders(layout: Layout): Promise<string[]> {
  const problems: string[] = []
  for (const { from, to } of oldFolders(layout)) {
    if (!(await isDirectory(from))) continue
    try {
      if (await exists(to)) {
        if (!(await isEmptyFolder(to))) {
          problems.push(`${from} was not moved, since ${to} has files already.`)
          continue
        }
        await fs.rmdir(to)
      }
      await fs.mkdir(path.dirname(to), { recursive: true })
      await renameWithRetry(from, to)
    } catch (err) {
      problems.push(`${from} could not be moved to ${to} (${errorCode(err) ?? String(err)}).`)
    }
  }
  return problems
}

export const DEFAULT_RULES = '# General Rules\n\n'

/** Creates the folders and files of the layout; moves the folders of stage 4 first. */
export async function ensureLayout(layout: Layout): Promise<string[]> {
  await fs.mkdir(layout.data, { recursive: true })
  const problems = await moveOldFolders(layout)
  for (const dir of [layout.personas, layout.topics, layout.privateDir]) {
    await fs.mkdir(dir, { recursive: true })
  }
  if (!(await exists(layout.rulesFile))) await writeFileAtomic(layout.rulesFile, DEFAULT_RULES)
  if (!(await exists(layout.settingsFile))) {
    await writeFileAtomic(layout.settingsFile, `${JSON.stringify({ version: 1, userName: '' }, null, 2)}\n`)
  }
  return problems
}
