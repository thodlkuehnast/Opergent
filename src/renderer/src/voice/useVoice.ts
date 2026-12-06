// The state of voice input in the main process: which models are downloaded
// and how far a download got.

import { useEffect, useState } from 'react'
import type { VoiceStatus } from '../../../shared/types'
import { api } from '../api'

export function useVoiceStatus(): VoiceStatus | null {
  const [status, setStatus] = useState<VoiceStatus | null>(null)
  useEffect(() => {
    let live = true
    api.voice
      .status()
      .then((next) => {
        if (live) setStatus(next)
      })
      .catch(() => undefined)
    const off = api.voice.onChange(setStatus)
    return () => {
      live = false
      off()
    }
  }, [])
  return status
}

/** “600 MB of 1.6 GB” */
export function downloadProgress(received: number, total: number): string {
  const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`)
  return total > 0 ? `${size(received)} of ${size(total)}` : size(received)
}

export function downloadPercent(received: number, total: number): number {
  return total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : 0
}
