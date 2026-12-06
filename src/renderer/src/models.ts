// The live model lists for the window: Codex's list of OpenAI models and the
// Anthropic models your API key reaches. Once a list is there, the shared
// model list uses it, and the component that asked renders again.

import { useEffect, useState } from 'react'
import { setLiveModels } from '../../shared/models'
import { api } from './api'

export function useLiveModels(): void {
  const [, setVersion] = useState(0)
  useEffect(() => {
    let alive = true
    api.codex
      .models()
      .then((models) => {
        if (!alive || !models?.length) return
        setLiveModels('openai', models)
        setVersion((v) => v + 1)
      })
      .catch(() => undefined)
    // Without a saved key the list is null: the app's own list holds again.
    api.models
      .anthropic()
      .then((models) => {
        if (!alive) return
        setLiveModels('anthropic', models)
        setVersion((v) => v + 1)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
}
