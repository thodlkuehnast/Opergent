// Paths between Windows and the Linux of the Claude sandbox. Linux in WSL
// sees the drives of Windows under /mnt (C:\Users → /mnt/c/Users). Claude Code
// in the sandbox names its files as Linux does, the app checks them as
// Windows paths: these functions turn one into the other.

import path from 'node:path'

/** How the paths of the app and of Linux in the sandbox map onto each other. */
export interface PathMap {
  /** The Linux path of a path of the app; null when Linux cannot reach it, e.g. a network folder. */
  toLinux(hostPath: string): string | null
  /** The path of the app for a Linux path; null when it lies only in Linux. */
  toHost(linuxPath: string): string | null
  /** How a path that lies only in Linux is shown and checked: outside every folder of the app. */
  linuxOnly(linuxPath: string): string
}

/** A Windows path as Linux in WSL sees it: C:\Users\x → /mnt/c/Users/x. Null for a network path or one that is not absolute. */
export function toLinuxPath(windowsPath: string): string | null {
  const plain = windowsPath.startsWith('\\\\?\\') ? windowsPath.slice(4) : windowsPath
  const drive = /^([a-zA-Z]):(?:[\\/](.*))?$/.exec(plain)
  if (!drive) return null
  const parts = (drive[2] ?? '').split(/[\\/]+/).filter(Boolean)
  return path.posix.normalize(['', 'mnt', drive[1].toLowerCase(), ...parts].join('/'))
}

/** A Linux path back as a Windows path: /mnt/c/Users/x → C:\Users\x. Null for a path that lies only in Linux. */
export function toWindowsPath(linuxPath: string): string | null {
  if (!linuxPath.startsWith('/')) return null
  const drive = /^\/mnt\/([a-z])(?:\/(.*))?$/.exec(path.posix.normalize(linuxPath))
  if (!drive) return null
  const parts = (drive[2] ?? '').split('/').filter(Boolean)
  return `${drive[1].toUpperCase()}:\\${parts.join('\\')}`
}

/** The drives of Windows as WSL mounts them; a path only in Linux shows as \\wsl.localhost\<distro>\…. */
export function windowsPathMap(distro: string): PathMap {
  return {
    toLinux: toLinuxPath,
    toHost: toWindowsPath,
    linuxOnly: (linuxPath) => `\\\\wsl.localhost\\${distro}${path.posix.normalize(linuxPath).replace(/\/+$/, '').replace(/\//g, '\\')}`
  }
}

/**
 * For the tests on Linux: the files of the app appear in "Linux" under a
 * folder of their own (e.g. /mnt/host), and a path only in Linux under
 * another one that the app never uses.
 */
export function mountedPathMap(root: string, linuxOnlyRoot = '/linux-only'): PathMap {
  return {
    toLinux: (hostPath) => (path.posix.isAbsolute(hostPath) ? path.posix.join(root, hostPath) : null),
    toHost: (linuxPath) => {
      const normal = path.posix.normalize(linuxPath)
      if (normal === root) return '/'
      return normal.startsWith(`${root}/`) ? normal.slice(root.length) : null
    },
    linuxOnly: (linuxPath) => path.posix.join(linuxOnlyRoot, linuxPath)
  }
}

/** Where a tool runs in Linux: its work folder and the home folder of the Linux user. */
export interface LinuxPlace {
  map: PathMap
  /** The work folder, as Linux names it. */
  cwd: string
  home: string
}

/** The file tools whose paths the app checks, and the keys of their paths. */
const PATH_KEYS: Record<string, string> = {
  Read: 'file_path',
  Edit: 'file_path',
  Write: 'file_path',
  NotebookEdit: 'notebook_path',
  Glob: 'path',
  Grep: 'path'
}

/** The pattern of a search that may start a path of its own: Glob's pattern, Grep's file filter. */
const PATTERN_KEYS: Record<string, string> = { Glob: 'pattern', Grep: 'glob' }

/** Whether a path of a tool is a Linux path of its own rather than one relative to the work folder. */
function absoluteInLinux(p: string): boolean {
  return p.startsWith('/') || p === '~' || p.startsWith('~/')
}

/** A path of a file tool as Linux reads it: ~ is the home folder there, other paths count from the work folder. */
export function linuxAbsolute(p: string, place: Pick<LinuxPlace, 'cwd' | 'home'>): string {
  if (p === '~') return place.home
  if (p.startsWith('~/')) return path.posix.join(place.home, p.slice(2))
  return path.posix.resolve(place.cwd, p)
}

/** The fixed folder a search pattern starts in (the part before the folder with the first wildcard), and the rest of it. */
function splitPattern(pattern: string): { folder: string; rest: string } {
  const wildcard = pattern.search(/[*?[{]/)
  if (wildcard < 0) return { folder: pattern, rest: '' }
  const cut = pattern.lastIndexOf('/', wildcard)
  if (cut < 0) return { folder: '.', rest: pattern }
  return { folder: pattern.slice(0, cut) || '/', rest: pattern.slice(cut) }
}

export interface HostInput {
  /** The input with its Linux paths as paths of the app, for the checks and the card. */
  input: Record<string, unknown>
  /** It names a path that lies only in Linux, e.g. /etc or a home folder there. */
  linuxOnly: boolean
}

/**
 * The input of a file tool with the paths of the app instead of Linux paths,
 * so that the app checks it as it checks every other tool. Relative paths
 * stay: they count from the work folder on both sides.
 */
export function hostInput(tool: string, input: Record<string, unknown>, place: LinuxPlace): HostInput {
  const out = { ...input }
  let linuxOnly = false
  const host = (linuxPath: string): string => {
    const mapped = place.map.toHost(linuxPath)
    if (mapped !== null) return mapped
    linuxOnly = true
    return place.map.linuxOnly(linuxPath)
  }
  const key = PATH_KEYS[tool]
  const value = key ? input[key] : undefined
  if (key && typeof value === 'string' && absoluteInLinux(value)) out[key] = host(linuxAbsolute(value, place))
  const patternKey = PATTERN_KEYS[tool]
  const pattern = patternKey ? input[patternKey] : undefined
  if (patternKey && typeof pattern === 'string' && absoluteInLinux(pattern)) {
    const expanded = pattern === '~' || pattern.startsWith('~/') ? linuxAbsolute(pattern, place) : pattern
    const { folder, rest } = splitPattern(expanded)
    out[patternKey] = host(path.posix.normalize(folder)) + rest
  }
  return { input: out, linuxOnly }
}

/**
 * Every Linux path a file tool reaches: its file or folder and, for a search,
 * the fixed start of its pattern, counted from the folder it searches.
 */
export function linuxToolPaths(tool: string, input: Record<string, unknown>, place: Pick<LinuxPlace, 'cwd' | 'home'>): string[] {
  const key = PATH_KEYS[tool]
  if (!key) return []
  const value = typeof input[key] === 'string' ? (input[key] as string) : ''
  const base = value ? linuxAbsolute(value, place) : place.cwd
  const paths = value ? [base] : []
  const patternKey = PATTERN_KEYS[tool]
  const pattern = patternKey && typeof input[patternKey] === 'string' ? (input[patternKey] as string) : ''
  if (pattern) {
    const { folder } = splitPattern(pattern)
    paths.push(absoluteInLinux(folder) ? linuxAbsolute(folder, place) : path.posix.resolve(base, folder))
  }
  return paths.length ? paths : [place.cwd]
}

function insidePosix(parent: string, child: string): boolean {
  const relative = path.posix.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.posix.isAbsolute(relative))
}

/**
 * Why a file tool may not reach a Linux path at all, not even with your
 * approval: Claude Code's own folder in Linux holds its sign-in and sessions,
 * and a search over all drives would go through the folders no AI may read.
 * Null when nothing is locked.
 */
export function linuxLockReason(tool: string, linuxPaths: string[], home: string): string | null {
  const search = tool === 'Glob' || tool === 'Grep'
  const claudeFolders = [home, '/root'].map((h) => path.posix.join(h, '.claude'))
  for (const raw of linuxPaths) {
    const target = path.posix.normalize(raw)
    for (const folder of claudeFolders) {
      if (insidePosix(folder, target) || target.startsWith(`${folder}.json`)) {
        return 'This is in the folder of Claude Code in the sandbox, with its sign-in and sessions. No AI may read or change files there, also not with the approval of the user.'
      }
      if (search && insidePosix(target, folder)) {
        return 'This search would go through the folder of Claude Code in the sandbox, which no AI may read. Search a folder that does not hold it.'
      }
    }
    if (search && (target === '/' || target === '/mnt')) {
      return 'This search would go through all drives of this computer, with folders no AI may read. Search a folder that does not hold them.'
    }
  }
  return null
}
