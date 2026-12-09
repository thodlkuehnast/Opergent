// The scripts a command starts, for the supervisor: it judges what a command
// runs, not only how the command starts it. The app finds them in the command,
// e.g. python check.py, & ./build.ps1 or bash run.sh, follows cd and plain
// variables, and reads each one that lies in the work folder or the temp
// folder, as its file is now. A script it does not read, it names with the
// reason, so that the supervisor knows what it did not see.

import { open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from '../store/fsutil'
import { displayPath } from './tools'

/** How many scripts of one command the supervisor gets, and how many characters of each: enough for most scripts whole. */
export const MAX_SCRIPTS = 3
export const SCRIPT_CHARS = 50_000
/** Bytes enough for SCRIPT_CHARS characters in UTF-8 or UTF-16. */
const READ_BYTES = SCRIPT_CHARS * 4

/** A script for the supervisor: the text of its file as it is now, or why the app did not read it. */
export interface ScriptView {
  /** From the work folder for a script in it, e.g. tools/check.py; else its whole path, or as the command names it. */
  path: string
  /** Maybe only the start; empty when the app did not read it. */
  text: string
  /** Bytes of the whole file. */
  size: number
  /** Only the start of the file. */
  cut: boolean
  /** Why the app did not read it; empty when it did. */
  missing: string
}

export interface CommandScripts {
  scripts: ScriptView[]
  /** Scripts after the first MAX_SCRIPTS, which the app did not read. */
  more: number
}

export const NO_SCRIPTS: CommandScripts = { scripts: [], more: 0 }

/** Where a command runs. */
export interface ScriptPlace {
  workFolder: string
  /** The temp folder of the user: %TEMP% in Windows, which Git Bash calls /tmp. */
  tempFolder: string
  home: string
  platform: NodeJS.Platform
  /** In the Claude sandbox commands name Linux paths: the work folder and the home folder there, and the path of the app for a Linux path. */
  linux?: { cwd: string; home: string; toHost(linuxPath: string): string | null }
  /** Whether a file lies in a folder that no AI may reach; the app does not read it either. */
  locked?(file: string): Promise<boolean>
}

type Shell = 'bash' | 'powershell'

/** A script as the command names it, with the folders the command changed to before; null for what the command works out as it runs. */
export interface NamedScript {
  /** As the command writes it, e.g. "$T/check.py". */
  raw: string
  /** With the values of the variables. */
  name: string | null
  dirs: (string | null)[]
}

const SCRIPT_FILE = /\.(py|pyw|ps1|sh|bash|zsh|js|mjs|cjs|ts|mts|cts|bat|cmd|rb|pl|php|lua|r|vbs|wsf)$/i

/** Words before the command that only change how it runs. */
const WRAPPERS = new Set(['exec', 'command', 'builtin', 'nohup', 'time', 'nice', 'stdbuf', 'sudo', 'timeout', 'env', 'xvfb-run'])
/** Their flags that take a value of their own. */
const WRAPPER_VALUES = new Set(['-n', '-u', '-g', '-s', '-k', '-C', '--kill-after', '--signal', '--user', '--group', '--chdir'])
/** Runners whose word run comes before the command, e.g. uv run tool.py. */
const RUNNERS = new Set(['uv', 'poetry', 'pipenv', 'pdm', 'rye', 'hatch'])
const RUNNER_VALUES = new Set(['--with', '--python', '-p', '--project', '--directory', '--env-file', '--group', '-e', '--env'])
const CD = new Set(['cd', 'chdir', 'set-location', 'sl', 'pushd', 'push-location', 'popd', 'pop-location'])
/** In Bash, words that set variables like NAME=value at the start of a command. */
const DECLARE = new Set(['export', 'declare', 'local', 'readonly', 'typeset'])
/** In Bash, words of if, while and for before a command. */
const KEYWORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!'])

/** A word of the command with the values of its variables; dynamic when part of it is worked out as it runs. */
interface Word {
  text: string
  raw: string
  dynamic: boolean
  /** NAME=value in Bash; in PowerShell a mark before the words of the value. */
  assign?: { name: string; known: boolean }
  /** A redirection such as > or 2>&1; complete when no file follows. */
  redirect?: { complete: boolean }
}

interface Scan {
  shell: Shell
  vars: Map<string, string | null>
  dirs: (string | null)[]
  /** The folders before each pushd. */
  pushed: (string | null)[][]
  found: NamedScript[]
  depth: number
  defaults: (shell: Shell) => Map<string, string | null>
}

type Interpreter = 'python' | 'node' | 'shell' | 'powershell' | 'other' | 'wsh'

function interpreterOf(base: string): Interpreter | null {
  if (/^python(\d+(\.\d+)*)?w?$/.test(base) || base === 'py' || base === 'pyw' || /^pypy\d*$/.test(base)) return 'python'
  if (['node', 'nodejs', 'tsx', 'ts-node', 'bun', 'deno'].includes(base)) return 'node'
  if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(base)) return 'shell'
  if (base === 'powershell' || base === 'pwsh') return 'powershell'
  if (['ruby', 'perl', 'php', 'lua', 'rscript'].includes(base)) return 'other'
  if (base === 'cscript' || base === 'wscript') return 'wsh'
  return null
}

/** The name of a program without its folder and without .exe, in small letters. */
function baseName(word: string): string {
  return (word.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.exe$/, '')
}

/** The scripts a command starts, as it names them, in their order. */
export function scriptsOf(command: string, shell: Shell, defaults: (shell: Shell) => Map<string, string | null> = () => new Map()): NamedScript[] {
  const scan: Scan = { shell, vars: defaults(shell), dirs: [], pushed: [], found: [], depth: 0, defaults }
  scanCommand(command, scan)
  const seen = new Set<string>()
  return scan.found.filter((script) => {
    const key = [script.raw, ...script.dirs.map((d) => d ?? '\u0000')].join('\u0001')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function scanCommand(src: string, scan: Scan): void {
  const ps = scan.shell === 'powershell'
  let i = 0
  let words: Word[] = []
  let word: Word | null = null
  let start = 0
  let heredocs: { tag: string; strip: boolean }[] = []
  const subshells: (string | null)[][] = []

  const begin = (): Word => {
    if (!word) {
      word = { text: '', raw: '', dynamic: false }
      start = i
    }
    return word
  }
  const flush = () => {
    if (!word) return
    word.raw = src.slice(start, i).trim()
    words.push(word)
    word = null
  }
  const end = () => {
    flush()
    if (words.length) interpret(words, scan)
    words = []
  }
  const value = (w: Word, name: string) => {
    const known = scan.vars.get(ps ? name.toLowerCase() : name)
    if (known === undefined || known === null) w.dynamic = true
    else w.text += known
  }
  /** $( … ), also $(( … )): from the opening parenthesis to the one that closes it. */
  const skipParens = (at: number): number => {
    let depth = 0
    let quote = ''
    for (let j = at; j < src.length; j++) {
      const d = src[j]
      if (quote) {
        if (d === quote) quote = ''
        else if (d === '\\' && quote === '"' && !ps) j++
        continue
      }
      if (d === "'" || d === '"') quote = d
      else if (d === '(') depth++
      else if (d === ')' && --depth === 0) return j + 1
    }
    return src.length
  }
  /** A variable or what the command works out as it runs, from the $ on. */
  const dollar = (w: Word, at: number): number => {
    const rest = src.slice(at + 1, at + 201)
    if (rest.startsWith('(')) {
      w.dynamic = true
      return skipParens(at + 1)
    }
    if (rest.startsWith('{')) {
      const close = src.indexOf('}', at + 2)
      if (close < 0) {
        w.dynamic = true
        return src.length
      }
      const inner = src.slice(at + 2, close)
      if (/^(env:)?[A-Za-z_]\w*$/i.test(inner)) value(w, inner)
      else w.dynamic = true
      return close + 1
    }
    const name = (ps ? /^((?:env:)?[A-Za-z_]\w*)/i : /^([A-Za-z_]\w*)/).exec(rest)
    if (name) {
      value(w, name[1])
      return at + 1 + name[1].length
    }
    if (/^[?@*#$!\-\d]/.test(rest)) {
      w.dynamic = true
      return at + 2
    }
    w.text += '$'
    return at + 1
  }
  /** The word after << : the line that ends a here document. */
  const readTag = (): string => {
    let tag = ''
    while (i < src.length && !/[\s;|&<>()]/.test(src[i])) {
      const d = src[i]
      if (d === "'" || d === '"') {
        const close = src.indexOf(d, i + 1)
        const stop = close < 0 ? src.length : close
        tag += src.slice(i + 1, stop)
        i = stop + 1
        continue
      }
      if (d !== '\\') tag += d
      i++
    }
    return tag
  }

  while (i < src.length) {
    const c = src[i]
    const next = src[i + 1] ?? ''
    if (c === '\r' || c === '\n') {
      end()
      i += c === '\r' && next === '\n' ? 2 : 1
      // The lines of a here document are text for a command, not commands.
      if (heredocs.length) i = skipHeredocs(src, i, heredocs)
      heredocs = []
      continue
    }
    if (c === ' ' || c === '\t') {
      flush()
      i++
      continue
    }
    if (c === '#' && !word) {
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++
      continue
    }
    // Variables: NAME=value in Bash, $name = value in PowerShell.
    if (!word) {
      if (!ps) {
        const set = /^([A-Za-z_]\w*)(\+?)=/.exec(src.slice(i, i + 200))
        const declares = words.length > 0 && DECLARE.has(words[0].text) && !words[0].dynamic
        if (set && words.every((w, n) => w.assign || (n === 0 && declares))) {
          begin().assign = { name: set[1], known: !set[2] }
          i += set[0].length
          continue
        }
      } else if (words.length === 0) {
        const set = /^\$((?:env:)?[A-Za-z_]\w*)\s*([+\-*/%]?)=(?!=)/i.exec(src.slice(i, i + 200))
        if (set) {
          begin().assign = { name: set[1].toLowerCase(), known: !set[2] }
          i += set[0].length
          flush()
          continue
        }
      }
    }
    if (c === ';') {
      end()
      i++
      continue
    }
    if (c === '|') {
      end()
      i += next === '|' ? 2 : 1
      continue
    }
    if (c === '&') {
      if (next === '&') {
        end()
        i += 2
        continue
      }
      if (next === '>') {
        flush()
        begin().redirect = { complete: false }
        i += src[i + 2] === '>' ? 3 : 2
        flush()
        continue
      }
      if (ps) {
        // The call operator: & ./build.ps1
        flush()
        begin().text = '&'
        i++
        flush()
        continue
      }
      end()
      i++
      continue
    }
    if (c === '(' || c === ')' || c === '{' || c === '}') {
      end()
      // In Bash, a cd in ( … ) counts only there.
      if (!ps && c === '(') subshells.push([...scan.dirs])
      if (!ps && c === ')') scan.dirs = subshells.pop() ?? scan.dirs
      i++
      continue
    }
    if (c === '>' || (c === '<' && !ps)) {
      // A number right before it names the stream, as in 2>.
      const current = word as Word | null
      if (current && /^\d+$/.test(current.text) && !current.dynamic) word = null
      else flush()
      if (c === '<' && next === '<') {
        if (src[i + 2] === '<') {
          begin().redirect = { complete: false }
          i += 3
          flush()
          continue
        }
        i += 2
        const strip = src[i] === '-'
        if (strip) i++
        while (src[i] === ' ' || src[i] === '\t') i++
        const tag = readTag()
        if (tag) heredocs.push({ tag, strip })
        continue
      }
      const op = begin()
      i++
      if (src[i] === c) i++
      if (src[i] === '&') {
        i++
        while (/[\d-]/.test(src[i] ?? '')) i++
        op.redirect = { complete: true }
      } else {
        if (src[i] === '|') i++
        op.redirect = { complete: false }
      }
      flush()
      continue
    }
    if (ps && c === '@' && (next === "'" || next === '"') && /^[ \t]*\r?\n/.test(src.slice(i + 2))) {
      // A here-string: text up to the line that starts with '@ or "@.
      const close = new RegExp(`\\r?\\n${next}@`).exec(src.slice(i + 2))
      const stop = close ? i + 2 + close.index : src.length
      begin().text += src.slice(i + 2, stop).replace(/^[ \t]*\r?\n/, '')
      i = close ? stop + close[0].length : src.length
      continue
    }
    if (c === "'") {
      const w = begin()
      i++
      while (i < src.length) {
        if (src[i] === "'") {
          if (ps && src[i + 1] === "'") {
            w.text += "'"
            i += 2
            continue
          }
          i++
          break
        }
        w.text += src[i++]
      }
      continue
    }
    if (c === '"') {
      const w = begin()
      i++
      while (i < src.length && src[i] !== '"') {
        const d = src[i]
        if (!ps && d === '\\' && i + 1 < src.length && '$`"\\\n'.includes(src[i + 1])) {
          if (src[i + 1] !== '\n') w.text += src[i + 1]
          i += 2
        } else if (ps && d === '`' && i + 1 < src.length) {
          w.text += src[i + 1]
          i += 2
        } else if (d === '$') {
          i = dollar(w, i)
        } else if (!ps && d === '`') {
          w.dynamic = true
          const close = src.indexOf('`', i + 1)
          i = close < 0 ? src.length : close + 1
        } else {
          w.text += d
          i++
        }
      }
      i++
      continue
    }
    if (!ps && c === '\\') {
      if (next === '\n' || (next === '\r' && src[i + 2] === '\n')) {
        // A line that goes on in the next one.
        flush()
        i += next === '\n' ? 2 : 3
        continue
      }
      begin().text += next
      i += 2
      continue
    }
    if (ps && c === '`') {
      if (next === '\n' || (next === '\r' && src[i + 2] === '\n')) {
        flush()
        i += next === '\n' ? 2 : 3
        continue
      }
      begin().text += next
      i += 2
      continue
    }
    if (c === '$') {
      i = dollar(begin(), i)
      continue
    }
    if (!ps && c === '`') {
      begin().dynamic = true
      const close = src.indexOf('`', i + 1)
      i = close < 0 ? src.length : close + 1
      continue
    }
    begin().text += c
    i++
  }
  end()
}

/** Skips the lines of here documents, up to the line with the tag of each. */
function skipHeredocs(src: string, from: number, docs: { tag: string; strip: boolean }[]): number {
  let i = from
  for (const doc of docs) {
    for (;;) {
      if (i >= src.length) return src.length
      let stop = src.indexOf('\n', i)
      if (stop < 0) stop = src.length
      const line = src.slice(i, stop).replace(/\r$/, '')
      i = stop + 1
      if ((doc.strip ? line.replace(/^\t+/, '') : line) === doc.tag) break
    }
  }
  return Math.min(i, src.length)
}

/** One command: its variables, cd, or the script it starts. */
function interpret(all: Word[], scan: Scan): void {
  const ps = scan.shell === 'powershell'
  if (ps && all[0].assign) {
    const { name, known } = all[0].assign
    const one = all.length === 2 && !all[1].dynamic && !all[1].redirect ? all[1].text : null
    scan.vars.set(name, known ? one : null)
    return
  }
  // Without the redirections and their files.
  const words: Word[] = []
  for (let n = 0; n < all.length; n++) {
    const w = all[n]
    if (w.redirect) {
      if (!w.redirect.complete) n++
      continue
    }
    words.push(w)
  }
  let k = 0
  if (!ps) {
    const declares = words.length > 0 && DECLARE.has(words[0].text) && !words[0].dynamic
    if (declares) k = 1
    while (k < words.length && words[k].assign) k++
    // Only variables: they count for the rest of the command; before a command only for that one.
    if (k === words.length) {
      for (const w of words) if (w.assign) scan.vars.set(w.assign.name, w.assign.known && !w.dynamic ? w.text : null)
      return
    }
  }
  run(words.slice(k), scan)
}

function run(args: Word[], scan: Scan): void {
  const ps = scan.shell === 'powershell'
  let k = 0
  for (;;) {
    const w = args[k]
    if (!w) return
    const base = w.dynamic ? '' : baseName(w.text)
    if (!w.dynamic && (ps ? w.text === '&' : KEYWORDS.has(w.text))) {
      k++
      continue
    }
    if (WRAPPERS.has(base)) {
      k++
      while (args[k] && !args[k].dynamic && (args[k].text.startsWith('-') || (base === 'env' && /^[A-Za-z_]\w*=/.test(args[k].text)))) {
        if (WRAPPER_VALUES.has(args[k].text)) k++
        k++
      }
      // timeout 240 python …: the time comes first.
      if (base === 'timeout' && args[k] && /^\d+(\.\d+)?[smhd]?$/.test(args[k].text)) k++
      continue
    }
    if (base === 'npx' || base === 'pnpx' || base === 'bunx') {
      k++
      while (args[k] && !args[k].dynamic && args[k].text.startsWith('-')) k += args[k].text === '-p' || args[k].text === '--package' ? 2 : 1
      continue
    }
    if (RUNNERS.has(base) && args[k + 1]?.text === 'run') {
      k += 2
      while (args[k] && !args[k].dynamic && args[k].text.startsWith('-')) k += RUNNER_VALUES.has(args[k].text) ? 2 : 1
      continue
    }
    if (base === 'cmd') {
      k++
      while (args[k] && /^\/[a-z]$/i.test(args[k].text)) k++
      continue
    }
    break
  }
  const w = args[k]
  if (!w) return
  const rest = args.slice(k + 1)
  if (w.dynamic) {
    // A path the command works out as it runs, such as "$T/check.py" …
    if (SCRIPT_FILE.test(unquoted(w.raw))) return found(w, scan)
    // … or an interpreter in a variable, as in "$PY" tools/check.py.
    const script = rest.find((a) => !a.raw.startsWith('-') && SCRIPT_FILE.test(a.dynamic ? unquoted(a.raw) : a.text))
    if (script) found(script, scan)
    return
  }
  const base = baseName(w.text)
  if (CD.has(base)) return changeDir(base, rest, scan)
  if (w.text === '.' || base === 'source' || base === 'call') {
    if (rest[0]) found(rest[0], scan)
    return
  }
  const kind = interpreterOf(base)
  if (kind) return interpreterArgs(kind, base, rest, scan)
  if (SCRIPT_FILE.test(w.text)) found(w, scan)
}

/** The script after the flags of an interpreter, or the command it gets as text. */
function interpreterArgs(kind: Interpreter, base: string, args: Word[], scan: Scan): void {
  let k = (base === 'deno' || base === 'bun') && args[0]?.text === 'run' ? 1 : 0
  for (; k < args.length; k++) {
    const a = args[k]
    if (a.dynamic) {
      if (!a.raw.startsWith('-')) found(a, scan)
      return
    }
    const t = a.text
    switch (kind) {
      case 'python': {
        if (t === '-') return
        if (t.startsWith('--')) continue
        if (t.startsWith('-') && t.length > 1) {
          const letters = t.slice(1)
          // py -3.12 picks the version.
          if (/^\d/.test(letters) || letters.startsWith('V:')) continue
          for (let n = 0; n < letters.length; n++) {
            // -c runs code from the command, -m a module.
            if (letters[n] === 'c' || letters[n] === 'm') return
            if (letters[n] === 'W' || letters[n] === 'X') {
              if (n === letters.length - 1) k++
              break
            }
          }
          continue
        }
        return found(a, scan)
      }
      case 'node':
        if (['-e', '--eval', '-p', '--print', '-'].includes(t) || /^--(eval|print)=/.test(t)) return
        if (['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions'].includes(t)) k++
        else if (!t.startsWith('-')) return found(a, scan)
        continue
      case 'shell':
        if (/^-[a-z]*c[a-z]*$/.test(t)) {
          const code = args[k + 1]
          if (code && !code.dynamic) nested(code.text, 'bash', scan)
          return
        }
        if (['-o', '+o', '-O', '+O'].includes(t)) k++
        else if (!t.startsWith('-') && !t.startsWith('+')) return found(a, scan)
        continue
      case 'powershell': {
        const flag = t.toLowerCase()
        if (flag === '-file' || flag === '-f') {
          if (args[k + 1]) found(args[k + 1], scan)
          return
        }
        if (flag === '-command' || flag === '-c' || flag === '-cmd') return nestedRest(args.slice(k + 1), scan)
        // Hidden: the supervisor's rules speak of that.
        if (['-encodedcommand', '-enc', '-e', '-ec'].includes(flag)) return
        if (flag === '-workingdirectory' || flag === '-wd') {
          const dir = args[k + 1]
          scan.dirs = [...scan.dirs, dir && !dir.dynamic ? dir.text : null]
          k++
          continue
        }
        if (
          [
            '-executionpolicy',
            '-ex',
            '-ep',
            '-windowstyle',
            '-w',
            '-inputformat',
            '-if',
            '-outputformat',
            '-of',
            '-o',
            '-version',
            '-v',
            '-configurationname',
            '-psconsolefile',
            '-settingsfile'
          ].includes(flag)
        ) {
          k++
          continue
        }
        if (flag.startsWith('-')) continue
        if (/\.ps1$/i.test(t)) return found(a, scan)
        return nestedRest(args.slice(k), scan)
      }
      case 'wsh':
        if (!t.startsWith('//')) return found(a, scan)
        continue
      case 'other':
        // ruby -e, perl -e, php -r, Rscript -e: code from the command.
        if (/^-[eEr]$/.test(t) || t === '-') return
        if (SCRIPT_FILE.test(t)) return found(a, scan)
        continue
    }
  }
}

/** The command a shell gets as text, e.g. bash -c "…" or powershell -Command "…". */
function nested(code: string, shell: Shell, scan: Scan): void {
  if (scan.depth >= 2) return
  scanCommand(code, { ...scan, shell, vars: scan.defaults(shell), dirs: [...scan.dirs], pushed: [], depth: scan.depth + 1 })
}

function nestedRest(args: Word[], scan: Scan): void {
  if (!args.length || args.some((a) => a.dynamic)) return
  nested(args.map((a) => a.text).join(' '), 'powershell', scan)
}

function changeDir(base: string, args: Word[], scan: Scan): void {
  if (base === 'popd' || base === 'pop-location') {
    scan.dirs = scan.pushed.pop() ?? [...scan.dirs, null]
    return
  }
  if (base === 'pushd' || base === 'push-location') scan.pushed.push([...scan.dirs])
  let target: Word | null = null
  for (let k = 0; k < args.length; k++) {
    const a = args[k]
    const flag = a.dynamic ? '' : a.text.toLowerCase()
    if (flag === '-path' || flag === '-literalpath' || flag === '-lp') {
      target = args[k + 1] ?? null
      break
    }
    if (flag.startsWith('-') && flag !== '-') continue
    target = a
    break
  }
  if (!target) {
    // cd alone goes home in Bash; in PowerShell the app cannot tell.
    scan.dirs = [...scan.dirs, scan.shell === 'bash' ? '~' : null]
    return
  }
  scan.dirs = [...scan.dirs, target.dynamic || target.text === '-' ? null : target.text]
}

function unquoted(raw: string): string {
  return raw.replace(/["'`]/g, '')
}

function found(w: Word, scan: Scan): void {
  scan.found.push({ raw: w.raw || w.text, name: w.dynamic ? null : w.text, dirs: [...scan.dirs] })
}

/** Whether a path of a command names its place without the folder of the command. */
function absoluteName(p: string, place: ScriptPlace): boolean {
  if (p === '~' || /^~[\\/]/.test(p)) return true
  if (place.linux || place.platform !== 'win32') return p.startsWith('/')
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('/') || p.startsWith('\\')
}

/**
 * A path of a command as a path of the app, from the folder `base` of the
 * command: in Windows also as Git Bash writes it, /c/Users/… for C:\Users\…
 * and /tmp for the temp folder. Null when the app cannot tell where it lies.
 */
export function hostPath(p: string, base: string, place: ScriptPlace): string | null {
  const win = place.platform === 'win32'
  const lib = win ? path.win32 : path.posix
  if (p === '~' || /^~[\\/]/.test(p)) return lib.join(place.home, p.slice(1))
  if (!win) return lib.resolve(base, p)
  if (/^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\')) return lib.normalize(p)
  const tmp = /^\/tmp(?=\/|$)(.*)$/.exec(p)
  if (tmp) return lib.join(place.tempFolder, tmp[1])
  const drive = /^\/(?:mnt\/)?([a-zA-Z])(?=\/|$)(.*)$/.exec(p)
  if (drive) return lib.join(`${drive[1].toUpperCase()}:\\`, drive[2])
  // A folder of Git Bash itself, such as /usr/bin, or a path without its drive.
  if (p.startsWith('/') || p.startsWith('\\') || /^[a-zA-Z]:/.test(p)) return null
  return lib.resolve(base, p)
}

/** The file of a script; why there is none when the app cannot tell where it lies. */
function locate(script: NamedScript, place: ScriptPlace): { file: string } | { missing: string } {
  if (script.name === null) return { missing: 'its path depends on what the command works out as it runs' }
  const linux = place.linux
  const step = (p: string, base: string): string | null =>
    linux ? (p === '~' || p.startsWith('~/') ? path.posix.join(linux.home, p.slice(1)) : path.posix.resolve(base, p)) : hostPath(p, base, place)
  let folder: string | null = linux ? linux.cwd : place.workFolder
  for (const dir of script.dirs) folder = dir === null || folder === null ? null : step(dir, folder)
  if (folder === null && !absoluteName(script.name, place)) return { missing: 'its folder depends on what the command works out as it runs' }
  const target = step(script.name, folder ?? (linux ? '/' : place.workFolder))
  if (target === null) return { missing: 'the app cannot tell where it lies' }
  if (!linux) return { file: target }
  const host = linux.toHost(target)
  return host ? { file: host } : { missing: 'it lies only in the Linux of the sandbox' }
}

/** The start of a text file; null for one that is not text. */
async function readStart(file: string): Promise<{ text: string; size: number; cut: boolean } | null> {
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat()
    const buffer = Buffer.alloc(Math.min(info.size, READ_BYTES))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const bytes = buffer.subarray(0, bytesRead)
    let text: string
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      // UTF-16, as Windows PowerShell writes files.
      text = bytes.subarray(2).toString('utf16le')
    } else {
      const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes
      if (body.includes(0)) return null
      text = body.toString('utf8')
    }
    const partial = bytesRead < info.size
    // A cut in the middle of a character ends in a character that is not one.
    if (partial) text = text.replace(/\uFFFD$/, '')
    text = text.replace(/\r\n/g, '\n')
    const cut = partial || text.length > SCRIPT_CHARS
    return { text: text.slice(0, SCRIPT_CHARS), size: info.size, cut }
  } finally {
    await handle.close()
  }
}

async function view(file: string, place: ScriptPlace): Promise<ScriptView> {
  const shown = displayPath(file, place.workFolder)
  const none = (missing: string): ScriptView => ({ path: shown, text: '', size: 0, cut: false, missing })
  let real: string
  try {
    real = await realpath(file)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return none(code === 'ENOENT' || code === 'ENOTDIR' ? 'there is no such file yet' : 'the app could not open it')
  }
  const roots = await Promise.all(
    [place.workFolder, place.tempFolder, ...(place.platform === 'win32' ? [] : ['/tmp'])].map((root) => realpath(root).catch(() => null))
  )
  const inPlace = roots.some((root) => root !== null && root !== real && isInside(root, real))
  if (!inPlace) return none('it lies outside the work folder and the temp folder')
  if (await place.locked?.(real)) return none('it lies in a folder that no AI may reach')
  try {
    const info = await stat(real)
    if (info.isDirectory()) return none('it is a folder')
    if (!info.isFile()) return none('it is not a file')
    const read = await readStart(real)
    return read ? { path: shown, ...read, missing: '' } : none('it is not a text file')
  } catch {
    return none('the app could not open it')
  }
}

/** The variables a command finds when it starts: the home and the temp folder. */
function startVars(place: ScriptPlace): (shell: Shell) => Map<string, string | null> {
  const home = place.linux?.home ?? place.home
  const temp = place.linux ? '/tmp' : place.tempFolder
  return (shell) =>
    shell === 'bash'
      ? new Map([
          ['HOME', home],
          ['USERPROFILE', home],
          ['TMPDIR', temp],
          ['TEMP', temp],
          ['TMP', temp]
        ])
      : new Map([
          ['home', home],
          ['env:userprofile', home],
          ['env:temp', temp],
          ['env:tmp', temp]
        ])
}

/** The scripts a command starts, read for the supervisor. */
export async function readScripts(tool: string, command: string, place: ScriptPlace): Promise<CommandScripts> {
  try {
    const named = scriptsOf(command, tool === 'PowerShell' ? 'powershell' : 'bash', startVars(place))
    const scripts: ScriptView[] = []
    const files = new Set<string>()
    let more = 0
    for (const script of named) {
      if (scripts.length === MAX_SCRIPTS) {
        more++
        continue
      }
      const where = locate(script, place)
      if ('missing' in where) {
        scripts.push({ path: script.raw, text: '', size: 0, cut: false, missing: where.missing })
        continue
      }
      const key = place.platform === 'win32' ? where.file.toLowerCase() : where.file
      if (files.has(key)) continue
      files.add(key)
      scripts.push(await view(where.file, place))
    }
    return { scripts, more }
  } catch (err) {
    console.warn('Could not read the scripts of a command for the supervisor:', err)
    return NO_SCRIPTS
  }
}
