// Stable ids for folders. Display names live in the files themselves.

const WINDOWS_RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9'
])

export const MAX_ID_LENGTH = 40
export const ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

export function slugify(text: string): string {
  const replaced = text
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
  let slug = replaced
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_ID_LENGTH)
    .replace(/-+$/g, '')
  if (!slug) slug = 'x'
  if (WINDOWS_RESERVED.has(slug)) slug = `${slug}-1`
  return slug
}

/** Returns base, or base-2, base-3, ... whichever is not taken yet. */
export function uniqueId(base: string, taken: Iterable<string>, reserved: Iterable<string> = []): string {
  const used = new Set<string>([...taken, ...reserved])
  if (!used.has(base)) return base
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`
    if (!used.has(candidate)) return candidate
  }
}

const RANDOM_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
export const RANDOM_ID_LENGTH = 12

/**
 * A random id such as "k7qx9m2p4wza" that nobody types by accident. Lowercase
 * letters and digits only, because Windows does not tell upper and lower case
 * apart in folder names.
 */
export function randomId(taken: Iterable<string> = [], length = RANDOM_ID_LENGTH): string {
  const used = new Set(taken)
  for (;;) {
    let id = ''
    while (id.length < length) {
      const bytes = new Uint8Array(length * 2)
      globalThis.crypto.getRandomValues(bytes)
      for (const byte of bytes) {
        // 252 = 7 * 36: skipping the top values keeps every character equally likely.
        if (byte < 252 && id.length < length) id += RANDOM_ALPHABET[byte % RANDOM_ALPHABET.length]
      }
    }
    if (!used.has(id)) return id
  }
}

export function isValidId(id: unknown): id is string {
  return typeof id === 'string' && ID_PATTERN.test(id)
}
