import type { OpergentApi } from '../../shared/api'

export const api: OpergentApi = window.opergent

/** Turns errors from the main process into their plain message. */
export function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '')
}
