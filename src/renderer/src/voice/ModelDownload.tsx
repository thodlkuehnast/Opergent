// Download, progress and removal of a speech model, for the settings and the
// microphone button.

import { useState } from 'react'
import type { VoiceModelState, VoiceStatus } from '../../../shared/types'
import { api } from '../api'
import { useNotice } from '../components/Notices'
import { downloadPercent, downloadProgress } from './useVoice'

interface Props {
  model: VoiceModelState
  status: VoiceStatus
  /** A downloaded model can be deleted here. */
  removable?: boolean
}

export function ModelDownload({ model, status, removable = false }: Props) {
  const notice = useNotice()
  const [busy, setBusy] = useState(false)
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
    }
  }

  const download = status.download?.model === model.id ? status.download : null
  if (download) {
    const percent = downloadPercent(download.received, download.total)
    return (
      <span className="model-download">
        <progress max={100} value={percent} aria-label={`Download of ${model.label}`} />
        <span className="hint">
          {percent} % · {downloadProgress(download.received, download.total)}
        </span>
        <button className="btn small" onClick={() => act(() => api.voice.cancelDownload())} disabled={busy}>
          Cancel download
        </button>
      </span>
    )
  }
  if (model.downloaded) {
    return (
      <span className="model-download">
        <span className="status on">Downloaded</span>
        {removable && (
          <button className="btn small" onClick={() => act(() => api.voice.remove(model.id))} disabled={busy}>
            Delete
          </button>
        )}
      </span>
    )
  }
  return (
    <span className="model-download">
      <button
        className="btn small primary"
        onClick={() => act(() => api.voice.download(model.id))}
        disabled={busy || status.choice === 'off' || status.download !== null}
      >
        Download {model.size}
      </button>
    </span>
  )
}
