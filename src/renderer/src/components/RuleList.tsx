import { describeRule } from '../../../shared/rules'

interface Props {
  rules: string[]
  /** Shown when the list is empty. */
  empty: string
  onChange(rules: string[]): void
}

/** Rules from “Always allow”, each with a button to take it back. Saved with the form. */
export function RuleList({ rules, empty, onChange }: Props) {
  if (rules.length === 0) return <span className="hint">{empty}</span>
  return (
    <ul className="rule-list">
      {rules.map((rule) => (
        <li key={rule}>
          <span className="rule-text">
            {describeRule(rule)}
            <code>{rule}</code>
          </span>
          <button className="btn small" type="button" onClick={() => onChange(rules.filter((r) => r !== rule))}>
            Remove
          </button>
        </li>
      ))}
    </ul>
  )
}
