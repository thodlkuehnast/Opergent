// The Windows Credential Manager, called directly: CredWriteW, CredReadW and
// CredDeleteW of advapi32.dll, for generic credentials. The app does not use
// @napi-rs/keyring on Windows: its version 2.1.2 empties a credential there
// whenever it reads one.

import type { TypeObject } from 'koffi'

type Koffi = typeof import('koffi').default

const CRED_TYPE_GENERIC = 1
/** The credential stays on this computer and does not roam with the user profile. */
const CRED_PERSIST_LOCAL_MACHINE = 2
const ERROR_NOT_FOUND = 1168

/** Generic credentials: a secret under a target name. */
export interface Credentials {
  /** The secret saved under a target; null when there is none, '' when it is empty. */
  read(target: string): string | null
  write(target: string, user: string, secret: string): void
  /** Deletes the credential of a target; false when there was none. */
  remove(target: string): boolean
}

/** The functions of advapi32.dll and kernel32.dll the app calls, as koffi declares them. */
export interface CredentialApi {
  CredWriteW(credential: Record<string, unknown>, flags: number): number
  CredReadW(target: string, type: number, flags: number, credential: [unknown]): number
  CredDeleteW(target: string, type: number, flags: number): number
  CredFree(buffer: unknown): void
  GetLastError(): number
}

/** What the functions are declared as; the tests declare their stand-ins the same way. */
export const PROTOTYPES = {
  CredWriteW: 'int __stdcall CredWriteW(const CREDENTIALW *Credential, uint32_t Flags)',
  CredReadW: 'int __stdcall CredReadW(str16 TargetName, uint32_t Type, uint32_t Flags, _Out_ void **Credential)',
  CredDeleteW: 'int __stdcall CredDeleteW(str16 TargetName, uint32_t Type, uint32_t Flags)',
  CredFree: 'void __stdcall CredFree(void *Buffer)'
} as const

let credentialType: TypeObject | null = null

/** The CREDENTIALW struct of wincred.h; koffi takes each name once. */
export function credentialStruct(koffi: Koffi): TypeObject {
  if (credentialType) return credentialType
  const FILETIME = koffi.struct('FILETIME', { dwLowDateTime: 'uint32_t', dwHighDateTime: 'uint32_t' })
  credentialType = koffi.struct('CREDENTIALW', {
    Flags: 'uint32_t',
    Type: 'uint32_t',
    TargetName: 'str16',
    Comment: 'str16',
    LastWritten: FILETIME,
    CredentialBlobSize: 'uint32_t',
    CredentialBlob: 'void *',
    Persist: 'uint32_t',
    AttributeCount: 'uint32_t',
    Attributes: 'void *',
    TargetAlias: 'str16',
    UserName: 'str16'
  })
  return credentialType
}

/** Generic credentials through the given functions. */
export function credentialsWith(koffi: Koffi, api: CredentialApi): Credentials {
  const CREDENTIALW = credentialStruct(koffi)
  return {
    read(target) {
      const credential: [unknown] = [null]
      if (!api.CredReadW(target, CRED_TYPE_GENERIC, 0, credential)) {
        const error = api.GetLastError()
        if (error === ERROR_NOT_FOUND) return null
        throw new Error(`Windows error ${error}.`)
      }
      const pointer = credential[0]
      try {
        const { CredentialBlob, CredentialBlobSize } = koffi.decode(pointer, CREDENTIALW) as { CredentialBlob: unknown; CredentialBlobSize: number }
        if (!CredentialBlobSize) return ''
        // The bytes are copied: Electron allows no view into memory outside of its own, and ends the app on one.
        const bytes = koffi.decode(CredentialBlob, 'uint8_t', CredentialBlobSize) as Uint8Array
        const secret = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf16le')
        bytes.fill(0)
        // The copy Windows made for the app is wiped before it is freed.
        koffi.encode(CredentialBlob, 'uint8_t', new Uint8Array(CredentialBlobSize), CredentialBlobSize)
        return secret
      } finally {
        api.CredFree(pointer)
      }
    },
    write(target, user, secret) {
      // Like Windows itself, the credential holds the secret as UTF-16 text.
      const blob = Buffer.from(secret, 'utf16le')
      try {
        const saved = api.CredWriteW(
          {
            Flags: 0,
            Type: CRED_TYPE_GENERIC,
            TargetName: target,
            Comment: null,
            LastWritten: { dwLowDateTime: 0, dwHighDateTime: 0 },
            CredentialBlobSize: blob.length,
            CredentialBlob: blob,
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            AttributeCount: 0,
            Attributes: null,
            TargetAlias: null,
            UserName: user
          },
          0
        )
        if (!saved) throw new Error(`Windows did not save the key (error ${api.GetLastError()}).`)
      } finally {
        blob.fill(0)
      }
    },
    remove(target) {
      if (api.CredDeleteW(target, CRED_TYPE_GENERIC, 0)) return true
      const error = api.GetLastError()
      if (error === ERROR_NOT_FOUND) return false
      throw new Error(`Windows did not delete the key (error ${error}).`)
    }
  }
}

/** The Windows Credential Manager. */
export async function windowsCredentials(): Promise<Credentials> {
  const loaded = await import('koffi')
  const koffi = ((loaded as { default?: Koffi }).default ?? loaded) as Koffi
  credentialStruct(koffi)
  const advapi32 = koffi.load('advapi32.dll')
  const kernel32 = koffi.load('kernel32.dll')
  return credentialsWith(koffi, {
    CredWriteW: advapi32.func(PROTOTYPES.CredWriteW),
    CredReadW: advapi32.func(PROTOTYPES.CredReadW),
    CredDeleteW: advapi32.func(PROTOTYPES.CredDeleteW),
    CredFree: advapi32.func(PROTOTYPES.CredFree),
    GetLastError: kernel32.func('uint32_t __stdcall GetLastError()')
  })
}
