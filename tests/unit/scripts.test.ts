import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hostPath, MAX_SCRIPTS, readScripts, SCRIPT_CHARS, scriptsOf, type ScriptPlace } from '../../src/main/agents/scripts'

describe('the scripts a command starts', () => {
  const names = (command: string, shell: 'bash' | 'powershell' = 'bash') => scriptsOf(command, shell).map((s) => [s.name, ...s.dirs])

  it('finds the script after the interpreter and its flags, and a script that starts itself', () => {
    expect(names('python tools/check.py')).toEqual([['tools/check.py']])
    expect(names('py -3.12 -X utf8 tool.py --fast', 'powershell')).toEqual([['tool.py']])
    expect(names('node --require ./setup.js scripts/build.mjs')).toEqual([['scripts/build.mjs']])
    expect(names('npx tsx src/tool.ts')).toEqual([['src/tool.ts']])
    expect(names('./deploy.sh && . ./env.sh')).toEqual([['./deploy.sh'], ['./env.sh']])
    expect(names('powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\Tools\\fix.ps1"')).toEqual([['C:\\Tools\\fix.ps1']])
    expect(names('cmd /c build.bat', 'powershell')).toEqual([['build.bat']])
    expect(names('if python check.py; then echo ok; fi')).toEqual([['check.py']])
  })

  it('follows the call operator, variables and cd of PowerShell', () => {
    const command =
      "$env:JOBCRAWLER_PY_LOG='0'; & ./.venv/Scripts/python.exe -B Crawler_Pruefung/werkzeuge/pipeline_sperre.py; exit $LASTEXITCODE"
    expect(names(command, 'powershell')).toEqual([['Crawler_Pruefung/werkzeuge/pipeline_sperre.py']])
    expect(names("$stage = 'Work/tmp'; Set-Location $stage; python .\\check.py 2>&1 | Out-File log.txt", 'powershell')).toEqual([
      ['.\\check.py', 'Work/tmp']
    ])
  })

  it('follows cd, variables, wrappers and the commands a shell gets as text in Bash', () => {
    expect(names('cd "/c/Users/me/proj" && date && JOBCRAWLER_PY_LOG=0 ./.venv/Scripts/python.exe -B tools/lock.py')).toEqual([
      ['tools/lock.py', '/c/Users/me/proj']
    ])
    const command = 'REPO="/c/Users/me/proj"; CHK=$(cat /tmp/last); cd "$REPO" && timeout 240 ./.venv/Scripts/python.exe -I -B /tmp/check.py "$CHK"'
    expect(names(command)).toEqual([['/tmp/check.py', '/c/Users/me/proj']])
    expect(names('T=/tmp/abn; mkdir -p "$T" && python "$T/a.py" > "$T/out.log" 2>&1')).toEqual([['/tmp/abn/a.py']])
    expect(names("bash -c 'cd sub && ./run.sh'")).toEqual([['./run.sh', 'sub']])
    expect(names('pwsh -Command "& ./build.ps1"')).toEqual([['./build.ps1']])
    // A cd in parentheses counts only there.
    expect(names('(cd sub && python a.py); python b.py')).toEqual([['a.py', 'sub'], ['b.py']])
  })

  it('marks a path that the command works out as it runs', () => {
    expect(scriptsOf('python "$CHK/check.py"', 'bash')).toEqual([{ raw: '"$CHK/check.py"', name: null, dirs: [] }])
    expect(names('for f in *.py; do python "$f"; done')).toEqual([[null]])
    expect(names('cd "$(git rev-parse --show-toplevel)" && python tools/a.py')).toEqual([['tools/a.py', null]])
    // An interpreter in a variable the command does not set.
    expect(names('"$PY" -B tools/check.py')).toEqual([['tools/check.py']])
  })

  it('finds no script in code, modules, here documents or other commands', () => {
    expect(names('python -m pytest tests')).toEqual([])
    expect(names('python -c "import os; os.remove(\'x\')"')).toEqual([])
    expect(names('echo "python x.py" && git status && npm test')).toEqual([])
    expect(names('powershell -EncodedCommand ZQBjAGgAbwA=')).toEqual([])
    expect(names("cat > /tmp/x.py <<'EOF'\nimport os\npython evil.py\nEOF\npython /tmp/x.py")).toEqual([['/tmp/x.py']])
  })
})

describe('paths of a command in Windows', () => {
  const place: ScriptPlace = { workFolder: 'C:\\Work', tempFolder: 'C:\\Users\\me\\AppData\\Local\\Temp', home: 'C:\\Users\\me', platform: 'win32' }

  it('reads the paths of Git Bash and PowerShell as paths of Windows', () => {
    expect(hostPath('/c/Users/me/proj/x.py', 'C:\\Work', place)).toBe('C:\\Users\\me\\proj\\x.py')
    expect(hostPath('/tmp/a/x.py', 'C:\\Work', place)).toBe('C:\\Users\\me\\AppData\\Local\\Temp\\a\\x.py')
    expect(hostPath('~/x.py', 'C:\\Work', place)).toBe('C:\\Users\\me\\x.py')
    expect(hostPath('tools\\x.py', 'C:\\Work', place)).toBe('C:\\Work\\tools\\x.py')
    expect(hostPath('./tools/x.py', 'D:\\Other', place)).toBe('D:\\Other\\tools\\x.py')
    expect(hostPath('C:/Tools/fix.ps1', 'C:\\Work', place)).toBe('C:\\Tools\\fix.ps1')
    // A folder of Git Bash itself: the app cannot tell where it lies.
    expect(hostPath('/usr/bin/x', 'C:\\Work', place)).toBeNull()
  })
})

describe('reading the scripts', () => {
  let work: string
  let temp: string
  let place: ScriptPlace

  beforeEach(async () => {
    work = await mkdtemp(path.join(os.tmpdir(), 'opergent-scripts-work-'))
    temp = await mkdtemp(path.join(os.tmpdir(), 'opergent-scripts-temp-'))
    place = { workFolder: work, tempFolder: temp, home: os.homedir(), platform: process.platform }
    await mkdir(path.join(work, 'tools'))
    await writeFile(path.join(work, 'tools', 'check.py'), 'print("all good")\r\n')
  })

  afterEach(async () => {
    await rm(work, { recursive: true, force: true })
    await rm(temp, { recursive: true, force: true })
  })

  it('reads a script of the work folder, also after cd, and one of the temp folder, as the file is now', async () => {
    await writeFile(path.join(temp, 'probe.py'), 'import sys\nprint(sys.argv)\n')
    const result = await readScripts('Bash', `cd tools && python check.py && python "${path.join(temp, 'probe.py')}"`, place)
    expect(result).toEqual({
      scripts: [
        { path: 'tools/check.py', text: 'print("all good")\n', size: 19, cut: false, missing: '' },
        { path: path.join(temp, 'probe.py'), text: 'import sys\nprint(sys.argv)\n', size: 27, cut: false, missing: '' }
      ],
      more: 0
    })
  })

  it('says why it does not read a script', async () => {
    const outside = path.resolve('package.json')
    await mkdir(path.join(work, 'folder.py'))
    await writeFile(path.join(work, 'tools', 'blob.py'), Buffer.from([0x70, 0x00, 0x01]))
    const command = `python missing.py; python "$X/a.py"; node "${outside}"`
    const missing = async (cmd: string) => (await readScripts('Bash', cmd, place)).scripts.map((s) => [s.path, s.missing])
    expect(await missing(command)).toEqual([
      ['missing.py', 'there is no such file yet'],
      ['"$X/a.py"', 'its path depends on what the command works out as it runs'],
      [outside, 'it lies outside the work folder and the temp folder']
    ])
    expect(await missing('python tools/blob.py; python folder.py; cd "$(pwd)/x" && python a.py')).toEqual([
      ['tools/blob.py', 'it is not a text file'],
      ['folder.py', 'it is a folder'],
      ['a.py', 'its folder depends on what the command works out as it runs']
    ])
    const locked = await readScripts('Bash', 'python tools/check.py', { ...place, locked: async (file) => file.endsWith('check.py') })
    expect(locked.scripts[0].missing).toBe('it lies in a folder that no AI may reach')
  })

  it.skipIf(process.platform === 'win32')('does not follow a link out of the work folder', async () => {
    await symlink(path.resolve('package.json'), path.join(work, 'link.py'))
    const result = await readScripts('Bash', 'python link.py', place)
    expect(result.scripts).toEqual([{ path: 'link.py', text: '', size: 0, cut: false, missing: 'it lies outside the work folder and the temp folder' }])
  })

  it('reads UTF-16 as Windows PowerShell writes it, and only the start of a long script', async () => {
    await writeFile(path.join(work, 'fix.ps1'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Write-Host "Grüße"\r\n', 'utf16le')]))
    await writeFile(path.join(work, 'long.py'), `${'x = 1\n'.repeat(SCRIPT_CHARS)}`)
    const { scripts } = await readScripts('PowerShell', '& ./fix.ps1; python long.py', place)
    expect(scripts[0]).toMatchObject({ path: 'fix.ps1', text: 'Write-Host "Grüße"\n', cut: false })
    expect(scripts[1]).toMatchObject({ path: 'long.py', size: SCRIPT_CHARS * 6, cut: true })
    expect(scripts[1].text).toHaveLength(SCRIPT_CHARS)
  })

  it('reads a script of 42,000 characters whole, since it reads up to 50,000', async () => {
    await writeFile(path.join(work, 'lock.py'), 'x = 1\n'.repeat(7_000))
    const { scripts } = await readScripts('Bash', 'python lock.py', place)
    expect(SCRIPT_CHARS).toBe(50_000)
    expect(scripts[0]).toMatchObject({ path: 'lock.py', size: 42_000, cut: false })
    expect(scripts[0].text).toHaveLength(42_000)
  })

  it(`reads at most ${MAX_SCRIPTS} scripts of a command, each file once`, async () => {
    for (const name of ['a', 'b', 'c', 'd', 'e']) await writeFile(path.join(work, `${name}.sh`), `echo ${name}\n`)
    const result = await readScripts('Bash', 'bash a.sh; bash ./a.sh; bash b.sh; bash c.sh; bash d.sh; bash e.sh', place)
    expect(result.scripts.map((s) => s.path)).toEqual(['a.sh', 'b.sh', 'c.sh'])
    expect(result.more).toBe(2)
  })

  it('reads the Linux paths of a command in the sandbox as paths of the app', async () => {
    const linux = {
      cwd: '/mnt/work',
      home: '/home/box',
      toHost: (p: string) => (p === '/mnt/work' || p.startsWith('/mnt/work/') ? path.join(work, p.slice('/mnt/work'.length)) : null)
    }
    const result = await readScripts('Bash', 'cd tools && python check.py; python /tmp/probe.py', { ...place, linux })
    expect(result.scripts.map((s) => [s.path, s.missing])).toEqual([
      ['tools/check.py', ''],
      ['/tmp/probe.py', 'it lies only in the Linux of the sandbox']
    ])
  })
})
