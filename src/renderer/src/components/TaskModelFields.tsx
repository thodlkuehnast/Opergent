import type { AuthMethod, Provider } from '../../../shared/types'
import { ACCESS_LABELS, accessOf } from '../../../shared/agents'
import { DEFAULT_MODEL, defaultEffortFor, effortsFor } from '../../../shared/models'
import { ModelPicker } from './ModelPicker'
import { EFFORT_LABELS } from './PersonaForm'

/** The model of the archivist or the supervisor and how the app reaches it. */
export interface TaskModel {
  provider: Provider
  auth: AuthMethod
  model: string
  effort: string
}

/**
 * Provider, access, model and effort of a helper of the app, such as the
 * archivist or the supervisor. A new provider brings its default model, and a
 * new model keeps the effort when it has it.
 */
export function TaskModelFields<T extends TaskModel>({ id, value, onChange }: { id: string; value: T; onChange(next: T): void }) {
  const efforts = effortsFor(value.provider, value.model)
  const setProvider = (provider: Provider) => {
    const model = DEFAULT_MODEL[provider]
    onChange({ ...value, provider, model, effort: defaultEffortFor(provider, model) })
  }
  const setModel = (model: string) => {
    const next = effortsFor(value.provider, model)
    onChange({ ...value, model, effort: next.includes(value.effort) ? value.effort : defaultEffortFor(value.provider, model) })
  }
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-provider`}>Provider</label>
        <select id={`${id}-provider`} value={value.provider} onChange={(e) => setProvider(e.target.value as Provider)}>
          <option value="anthropic">Anthropic (Claude)</option>
          <option value="openai">OpenAI</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-auth`}>Access</label>
        <select id={`${id}-auth`} value={value.auth} onChange={(e) => onChange({ ...value, auth: e.target.value as AuthMethod })}>
          <option value="subscription">{ACCESS_LABELS[accessOf(value.provider, false)]}</option>
          <option value="api-key">{ACCESS_LABELS[accessOf(value.provider, true)]}</option>
        </select>
        <span className="hint">
          {value.auth === 'api-key'
            ? 'Directly with the API, as in API chat, billed per use. The key is the one saved under Settings.'
            : `Through ${value.provider === 'openai' ? 'Codex' : 'Claude Code'} on this computer, like a persona.`}
        </span>
      </div>
      <div className="field">
        <label htmlFor={`${id}-model`}>Model</label>
        <ModelPicker id={`${id}-model`} provider={value.provider} value={value.model} onChange={setModel} idLabel="Model ID" />
      </div>
      <div className="field">
        <label htmlFor={`${id}-effort`}>Effort</label>
        <select
          id={`${id}-effort`}
          value={efforts.length ? value.effort : ''}
          disabled={!efforts.length}
          onChange={(e) => onChange({ ...value, effort: e.target.value })}
        >
          {efforts.length ? (
            efforts.map((level) => (
              <option key={level} value={level}>
                {EFFORT_LABELS[level] ?? level}
              </option>
            ))
          ) : (
            <option value="">None for this model</option>
          )}
        </select>
      </div>
    </>
  )
}
