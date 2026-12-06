import type { OpergentApi } from '../../shared/api'

declare global {
  interface Window {
    opergent: OpergentApi
  }
}

export {}
