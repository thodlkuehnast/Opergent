import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import koffi from 'koffi'
import { afterAll, describe, expect, it } from 'vitest'
import { ApiKeys, fakeKeyChecker, windowsVault } from '../../src/main/keys'
import { credentialStruct, credentialsWith, PROTOTYPES, type CredentialApi, type Credentials } from '../../src/main/wincred'

const ANTHROPIC_KEY = `sk-ant-api03-${'a'.repeat(40)}`
const ERROR_NOT_FOUND = 1168

/**
 * A stand-in for advapi32.dll: native functions, backed by a map, that read and
 * write the CREDENTIALW structs in memory the way Windows does, so the test
 * runs the same marshaling as the calls on Windows.
 */
function fakeWindows() {
  const CREDENTIALW = credentialStruct(koffi)
  const saved = new Map<string, { secret: Buffer; persist: number; user: string; type: number }>()
  const handed = new Map<bigint, { credential: unknown; blob: unknown; wiped?: boolean }>()
  let lastError = 0
  const registered: unknown[] = []
  const native = <T>(js: (...args: never[]) => unknown, callback: string, declared: string): T => {
    const pointer = koffi.register(js as (...args: unknown[]) => unknown, koffi.pointer(koffi.proto(callback)))
    registered.push(pointer)
    return koffi.decode(pointer, koffi.proto(declared)) as T
  }
  const api: CredentialApi = {
    CredWriteW: native(
      (pointer: bigint) => {
        const c = koffi.decode(pointer, CREDENTIALW) as Record<string, never>
        const size: number = c.CredentialBlobSize
        const secret = size ? Buffer.from(koffi.decode(c.CredentialBlob, 'uint8_t', size) as Uint8Array) : Buffer.alloc(0)
        saved.set(c.TargetName, { secret: Buffer.from(secret), persist: c.Persist, user: c.UserName, type: c.Type })
        return 1
      },
      'int WriteStandIn(void *Credential, uint32_t Flags)',
      PROTOTYPES.CredWriteW.replace('CredWriteW', 'CredWriteStandIn')
    ),
    CredReadW: native(
      (target: string, _type: number, _flags: number, out: bigint) => {
        const entry = saved.get(target)
        if (!entry) {
          lastError = ERROR_NOT_FOUND
          return 0
        }
        const blob = entry.secret.length ? koffi.alloc('uint8_t', entry.secret.length) : null
        if (blob) koffi.encode(blob, 'uint8_t', [...entry.secret], entry.secret.length)
        const credential = koffi.alloc(CREDENTIALW, 1)
        koffi.encode(credential, CREDENTIALW, {
          Flags: 0,
          Type: entry.type,
          TargetName: null,
          Comment: null,
          LastWritten: { dwLowDateTime: 0, dwHighDateTime: 0 },
          CredentialBlobSize: entry.secret.length,
          CredentialBlob: blob,
          Persist: entry.persist,
          AttributeCount: 0,
          Attributes: null,
          TargetAlias: null,
          UserName: null
        })
        handed.set(koffi.address(credential), { credential, blob })
        koffi.encode(out, 'void *', credential)
        return 1
      },
      'int ReadStandIn(str16 TargetName, uint32_t Type, uint32_t Flags, void *Credential)',
      PROTOTYPES.CredReadW.replace('CredReadW', 'CredReadStandIn')
    ),
    CredDeleteW: native(
      (target: string) => {
        if (saved.delete(target)) return 1
        lastError = ERROR_NOT_FOUND
        return 0
      },
      'int DeleteStandIn(str16 TargetName, uint32_t Type, uint32_t Flags)',
      PROTOTYPES.CredDeleteW.replace('CredDeleteW', 'CredDeleteStandIn')
    ),
    CredFree: native(
      (pointer: bigint) => {
        const memory = handed.get(koffi.address(pointer))
        if (!memory) throw new Error('CredFree of memory Windows did not hand out')
        if (memory.blob) {
          memory.wiped = (koffi.decode(memory.blob, 'uint8_t', 2) as Uint8Array).every((b) => b === 0)
          koffi.free(memory.blob)
        }
        koffi.free(memory.credential)
      },
      'void FreeStandIn(void *Buffer)',
      PROTOTYPES.CredFree.replace('CredFree', 'CredFreeStandIn')
    ),
    GetLastError: () => lastError
  }
  return { api, saved, handed, registered }
}

describe('the Windows Credential Manager', () => {
  const windows = fakeWindows()
  afterAll(() => {
    for (const pointer of windows.registered) koffi.unregister(pointer as bigint)
  })

  it('has the CREDENTIALW struct of 64-bit Windows', () => {
    const CREDENTIALW = credentialStruct(koffi)
    expect(koffi.sizeof(CREDENTIALW)).toBe(80)
    expect(koffi.offsetof(CREDENTIALW, 'LastWritten')).toBe(24)
    expect(koffi.offsetof(CREDENTIALW, 'CredentialBlob')).toBe(40)
    expect(koffi.offsetof(CREDENTIALW, 'UserName')).toBe(72)
  })

  it('writes a generic credential on this computer, reads it back and deletes it', () => {
    const credentials = credentialsWith(koffi, windows.api)
    credentials.write('Opergent: Anthropic API key', 'Anthropic API key', ANTHROPIC_KEY)
    const entry = windows.saved.get('Opergent: Anthropic API key')
    // Generic (1), kept on this computer (2), the key as UTF-16 text like Windows keeps passwords.
    expect(entry).toMatchObject({ type: 1, persist: 2, user: 'Anthropic API key' })
    expect(entry?.secret.equals(Buffer.from(ANTHROPIC_KEY, 'utf16le'))).toBe(true)

    expect(credentials.read('Opergent: Anthropic API key')).toBe(ANTHROPIC_KEY)
    // Reading leaves the credential as it was, and wipes the copy before freeing it.
    expect(windows.saved.get('Opergent: Anthropic API key')?.secret.equals(Buffer.from(ANTHROPIC_KEY, 'utf16le'))).toBe(true)
    expect([...windows.handed.values()].every((memory) => memory.wiped)).toBe(true)

    expect(credentials.read('Opergent: OpenAI API key')).toBeNull()
    expect(credentials.remove('Opergent: Anthropic API key')).toBe(true)
    expect(credentials.remove('Opergent: Anthropic API key')).toBe(false)
    expect(credentials.read('Opergent: Anthropic API key')).toBeNull()
  })

  it('reads an empty credential as an empty key', () => {
    windows.saved.set('Opergent: OpenAI API key', { secret: Buffer.alloc(0), persist: 3, user: '', type: 1 })
    expect(credentialsWith(koffi, windows.api).read('Opergent: OpenAI API key')).toBe('')
    windows.saved.delete('Opergent: OpenAI API key')
  })

  it('reports what Windows refuses', () => {
    const refusing: CredentialApi = { ...windows.api, CredReadW: () => 0, CredWriteW: () => 0, CredDeleteW: () => 0, GetLastError: () => 1312 }
    const credentials = credentialsWith(koffi, refusing)
    expect(() => credentials.read('x')).toThrow('Windows error 1312.')
    expect(() => credentials.write('x', 'y', ANTHROPIC_KEY)).toThrow('Windows did not save the key (error 1312).')
    expect(() => credentials.remove('x')).toThrow('Windows did not delete the key (error 1312).')
  })

  it('keeps the keys of the app under their names in the Credential Manager', async () => {
    const calls: string[] = []
    const kept = new Map<string, string>()
    const credentials: Credentials = {
      read: (target) => (calls.push(`read ${target}`), kept.get(target) ?? null),
      write: (target, user, secret) => (calls.push(`write ${target} as ${user}`), void kept.set(target, secret)),
      remove: (target) => (calls.push(`remove ${target}`), kept.delete(target))
    }
    const keys = new ApiKeys(windowsVault(async () => credentials), fakeKeyChecker)
    expect((await keys.save('anthropic', ANTHROPIC_KEY)).ok).toBe(true)
    await keys.remove('openai')
    expect(calls).toEqual([
      'write Opergent: Anthropic API key as Anthropic API key',
      'read Opergent: Anthropic API key',
      'remove Opergent: OpenAI API key'
    ])
    // After a restart the key is read from Windows again.
    expect(await new ApiKeys(windowsVault(async () => credentials), fakeKeyChecker).get('anthropic')).toBe(ANTHROPIC_KEY)
  })

  // Electron ends the app where Node only throws, e.g. on a view into native memory: the tests above run there once more.
  it.skipIf(Boolean(process.versions.electron))(
    'works inside Electron as well',
    () => {
      const root = fileURLToPath(new URL('../..', import.meta.url))
      const electron = createRequire(import.meta.url)('electron') as string
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('VITEST')))
      const run = spawnSync(electron, [fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url)), 'run', fileURLToPath(import.meta.url)], {
        cwd: root,
        env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
        encoding: 'utf8',
        timeout: 120_000
      })
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
    },
    150_000
  )
})
