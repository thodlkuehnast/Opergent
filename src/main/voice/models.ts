// The speech models of voice input: Whisper large-v3-turbo and large-v3 in the
// format of whisper.cpp. Each is downloaded once, at the first use, and stays
// on this computer.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { VoiceModel, VoiceModelState } from '../../shared/types'

export interface ModelSource {
  id: VoiceModel
  label: string
  /** The size of the download as the settings show it. */
  size: string
  file: string
  url: string
  /** The SHA-1 checksum whisper.cpp lists for the model. */
  sha1: string
}

const HUB = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'

export const VOICE_MODELS: Record<VoiceModel, ModelSource> = {
  turbo: {
    id: 'turbo',
    label: 'Turbo',
    size: '1.6 GB',
    file: 'ggml-large-v3-turbo.bin',
    url: `${HUB}/ggml-large-v3-turbo.bin`,
    sha1: '4af2b29d7ec73d781377bfd1758ca957a807e941'
  },
  large: {
    id: 'large',
    label: 'Large',
    size: '3.1 GB',
    file: 'ggml-large-v3.bin',
    url: `${HUB}/ggml-large-v3.bin`,
    sha1: 'ad82bf6a9043ceed055076d0fd39f5f186ff8062'
  }
}

export function isVoiceModel(value: unknown): value is VoiceModel {
  return value === 'turbo' || value === 'large'
}

export function modelFile(folder: string, source: ModelSource): string {
  return path.join(folder, source.file)
}

/** Which models are on this computer. A download that did not finish does not count. */
export async function modelStates(folder: string, sources: Record<VoiceModel, ModelSource>): Promise<VoiceModelState[]> {
  const states: VoiceModelState[] = []
  for (const source of Object.values(sources)) {
    let downloaded = false
    try {
      downloaded = (await fs.stat(modelFile(folder, source))).isFile()
    } catch {
      downloaded = false
    }
    states.push({ id: source.id, label: source.label, size: source.size, downloaded })
  }
  return states
}
