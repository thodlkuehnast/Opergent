// The microphone next to Send: a click starts a recording, a second click ends
// it, and the text comes into the message box. Escape drops the recording. The
// first click offers the download of the speech model, once.

import { useCallback, useEffect, useRef, useState } from 'react'
import { trimSilence } from '../../../shared/audio'
import { api } from '../api'
import { useNotice } from '../components/Notices'
import { useSettings } from '../settings'
import { ModelDownload } from './ModelDownload'
import { microphoneError, startRecording, type Recording } from './recorder'
import { useVoiceStatus } from './useVoice'

interface Props {
  /** Puts the heard text into the message box. */
  onText(text: string): void
}

/** A recording ends by itself after five minutes. */
const MAX_SECONDS = 300

type Phase = 'idle' | 'starting' | 'recording' | 'working'

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3" />
    </svg>
  )
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

export function VoiceButton({ onText }: Props) {
  const notice = useNotice()
  const { settings } = useSettings()
  const status = useVoiceStatus()
  const [phase, setPhase] = useState<Phase>('idle')
  const [level, setLevel] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const [offer, setOffer] = useState(false)
  const recording = useRef<Recording | null>(null)
  const startedAt = useRef(0)
  const box = useRef<HTMLSpanElement>(null)

  const choice = settings.voice
  const model = choice === 'off' ? undefined : status?.models.find((m) => m.id === choice)

  const stop = useCallback(async () => {
    const current = recording.current
    recording.current = null
    if (!current) return
    setPhase('working')
    setLevel(0)
    try {
      const samples = trimSilence(await current.stop())
      if (!samples) {
        notice.info('Nothing was heard.')
        return
      }
      const heard = await api.voice.transcribe(samples)
      if (heard.text) onText(heard.text)
      else notice.info('No words were heard.')
    } catch (err) {
      notice.error(err)
    } finally {
      setPhase('idle')
    }
  }, [notice, onText])

  const cancel = useCallback(() => {
    recording.current?.cancel()
    recording.current = null
    setPhase('idle')
    setLevel(0)
  }, [])

  const start = async () => {
    if (!model?.downloaded) {
      setOffer(true)
      return
    }
    setPhase('starting')
    try {
      recording.current = await startRecording(setLevel)
      startedAt.current = Date.now()
      setSeconds(0)
      setPhase('recording')
    } catch (err) {
      setPhase('idle')
      notice.error(microphoneError(err))
    }
  }

  // Leaving the room drops a recording; nothing of it is kept.
  useEffect(() => () => recording.current?.cancel(), [])

  // The newest stop and cancel, so that the clock does not start again when they change.
  const latest = useRef({ stop, cancel })
  useEffect(() => {
    latest.current = { stop, cancel }
  })

  useEffect(() => {
    if (phase !== 'recording') return
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt.current) / 1000)
      setSeconds(elapsed)
      if (elapsed >= MAX_SECONDS) void latest.current.stop()
    }, 250)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') latest.current.cancel()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      clearInterval(timer)
      window.removeEventListener('keydown', onKey)
    }
  }, [phase])

  // The offer closes when the model is there, with a click outside or with Escape.
  useEffect(() => {
    if (offer && model?.downloaded) {
      setOffer(false)
      notice.info('Voice input is ready. Click the microphone and speak.')
    }
  }, [offer, model?.downloaded, notice])
  useEffect(() => {
    if (!offer) return
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOffer(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOffer(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [offer])

  if (choice === 'off' || !status || !model) return null

  return (
    <span className="voice" ref={box}>
      {phase === 'recording' && (
        <span className="voice-live" data-testid="voice-live">
          <span className="voice-level" aria-hidden="true">
            <span style={{ width: `${Math.round(level * 100)}%` }} />
          </span>
          <span className="voice-time">{clock(seconds)}</span>
        </span>
      )}
      {phase === 'working' && <span className="voice-live hint">Writing it down …</span>}
      <button
        type="button"
        className={`btn voice-button ${phase === 'recording' ? 'recording' : ''}`}
        onClick={() => (phase === 'recording' ? void stop() : void start())}
        disabled={phase === 'starting' || phase === 'working'}
        aria-label={phase === 'recording' ? 'Stop the recording' : 'Voice input'}
        title={phase === 'recording' ? 'Click to end; Escape drops the recording.' : 'Voice input: click and speak.'}
      >
        <MicIcon />
      </button>
      {offer && (
        <div className="voice-popover" role="dialog" aria-label="Voice input">
          <p>
            Voice input needs the speech model <strong>{model.label}</strong> ({model.size}) once. It comes from Hugging Face and stays on this
            computer. Your recordings are turned into text here and are never saved.
          </p>
          <ModelDownload model={model} status={status} />
          {status.error && (
            <p className="hint" role="alert" style={{ color: 'var(--danger)' }}>
              {status.error}
            </p>
          )}
        </div>
      )}
    </span>
  )
}
