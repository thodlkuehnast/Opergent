// How a persona runs in Codex: the sandbox, when Codex asks, which tools it
// gets and which of Codex's own extras stay off. Everything is passed on the
// command line for each turn. Codex's own folder belongs to the app; it keeps
// only what Codex manages itself there: the sign-in, the sessions and the
// Windows sandbox.

import type { Persona } from '../../../shared/types'
import { APP_TOOL_SERVER } from '../apptools'
import { withoutSecrets } from '../env'

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type ApprovalPolicy = 'never' | 'on-request' | 'untrusted'

export interface CodexSetup {
  sandbox: SandboxMode
  /** When Codex asks before it runs something. */
  approvalPolicy: ApprovalPolicy
  /** Codex may run commands. Without, it has no tools that touch the computer. */
  shell: boolean
  /** The web search of the model. */
  web: boolean
  /** Commands run in Codex's sandbox, which Windows must have set up. */
  sandboxed: boolean
  /** Only the name as instructions, nothing about the computer or the room. */
  blackBox: boolean
}

/**
 * The setup for a persona. With the sandbox switch on, commands run in Codex's
 * sandbox: a reading persona can change nothing, the others only the work
 * folder, and Codex asks before anything leaves the sandbox. Without sandbox,
 * Codex asks before every command except the harmless read-only ones it knows
 * (such as ls or cat). A persona that works freely runs without the sandbox
 * and searches the web; Codex still asks, and the app answers for you (see
 * the engine), so that turning the switch off counts at once.
 */
export function codexSetup(persona: Persona, blackBox: boolean): CodexSetup {
  if (blackBox || persona.rights === 'talk') {
    return { sandbox: 'read-only', approvalPolicy: 'never', shell: false, web: false, sandboxed: false, blackBox }
  }
  if (persona.sandbox && !persona.workFreely) {
    const read = persona.rights === 'read'
    return {
      sandbox: read ? 'read-only' : 'workspace-write',
      approvalPolicy: read ? 'never' : 'on-request',
      shell: true,
      web: true,
      sandboxed: true,
      blackBox: false
    }
  }
  return {
    sandbox: 'danger-full-access',
    approvalPolicy: 'untrusted',
    shell: true,
    web: persona.workFreely || !persona.webBlockedWithoutSandbox,
    sandboxed: false,
    blackBox: false
  }
}

/** The name of the sandbox with the lock, in Codex's words a permission profile. */
export const LOCKED_PROFILE = 'persona'

/**
 * The sandbox of the setup with the lock: the same rights, and the paths no
 * command may read (see lock.ts). It replaces the sandbox mode of the setup.
 */
export function lockedSandbox(setup: CodexSetup, denied: string[]): Record<string, unknown> {
  return {
    default_permissions: LOCKED_PROFILE,
    permissions: {
      [LOCKED_PROFILE]: {
        extends: setup.sandbox === 'read-only' ? ':read-only' : ':workspace',
        filesystem: Object.fromEntries(denied.map((p) => [p, 'deny']))
      }
    }
  }
}

/** The tools of Codex a persona has, in words, for what it saw. */
export function codexToolLabels(setup: CodexSetup): string[] {
  const labels: string[] = []
  if (setup.shell) labels.push('Commands')
  if (setup.shell && setup.sandbox !== 'read-only') labels.push('File changes')
  if (setup.web) labels.push('Web search')
  return labels
}

type TomlValue = string | number | boolean | string[]

const toml = (value: TomlValue): string =>
  Array.isArray(value) ? `[${value.map((v) => JSON.stringify(v)).join(', ')}]` : typeof value === 'string' ? JSON.stringify(value) : String(value)

/** Codex's extras that the personas do not use; each would bring tools, instructions or traffic of its own. */
const ALWAYS: Record<string, TomlValue> = {
  // The sign-in: with ChatGPT only, kept where Codex keeps it (the system's key store when it can).
  cli_auth_credentials_store: 'auto',
  forced_login_method: 'chatgpt',
  // No usage data, feedback, history file or update checks.
  'analytics.enabled': false,
  'feedback.enabled': false,
  'history.persistence': 'none',
  check_for_update_on_startup: false,
  // The app gives the instructions: no AGENTS.md files, skills, apps or plugins.
  project_doc_max_bytes: 0,
  'skills.include_instructions': false,
  'skills.bundled.enabled': false,
  include_apps_instructions: false,
  include_collaboration_mode_instructions: false,
  'features.apps': false,
  'features.plugins': false,
  'features.image_generation': false,
  'features.browser_use': false,
  'features.computer_use': false,
  'features.goals': false,
  'features.skill_search': false,
  'features.tool_suggest': false,
  'features.sleep_tool': false,
  // All personas share Codex's folder: its own memories would mix them up.
  'features.memories': false,
  // A persona works alone; the room is the team.
  'agents.enabled': false,
  // The app asks you; Codex must not ask in its own way.
  'tools.experimental_request_user_input.enabled': false,
  // Every approval Codex asks for comes to the app, which shows you a card or asks the supervisor. Since 0.175, Codex
  // otherwise lets a model of its own review some requests in sessions with OpenAI (auto-review).
  approvals_reviewer: 'user',
  'features.guardian_approval': false,
  // The app's tools (in their namespace, see turn.ts) are calls of their own, also for models that otherwise call
  // tools only from scripts, such as GPT-6.2 Sol: without commands, nothing runs such scripts.
  'features.code_mode.direct_only_tool_namespaces': [APP_TOOL_SERVER],
  // On Windows, commands run in the process isolation of Windows itself (MXC) where Windows has it, with no setup; otherwise in the sandbox set up under Settings.
  'features.prefer_mxc': true,
  // Codex still marks MXC as under development; no warning about it.
  suppress_unstable_features_warning: true,
  // Commands get no keys, secrets or tokens, and none of the app's own variables, such as your API key.
  'shell_environment_policy.ignore_default_excludes': false,
  'shell_environment_policy.exclude': ['OPERGENT_*']
}

/** The variable that carries your OpenAI API key to Codex for a turn on the key. */
export const CODEX_KEY_VARIABLE = 'OPERGENT_OPENAI_API_KEY'

/** The OpenAI API as a provider of Codex's own, which takes the key from the variable above instead of the ChatGPT sign-in. */
export const API_PROVIDER = 'opergent_api'

const API_KEY_CONFIG: Record<string, TomlValue> = {
  [`model_providers.${API_PROVIDER}.name`]: 'OpenAI API key',
  [`model_providers.${API_PROVIDER}.base_url`]: 'https://api.openai.com/v1',
  [`model_providers.${API_PROVIDER}.env_key`]: CODEX_KEY_VARIABLE,
  [`model_providers.${API_PROVIDER}.wire_api`]: 'responses',
  model_provider: API_PROVIDER
}

/** The start of the name of the new, empty Codex folder in which the app asks Codex whether it uses MXC (see account.ts). */
export const MXC_CHECK_FOLDER = 'opergent-codex-check-'

/** The command line for `codex app-server`; with `apiKey`, Codex uses your OpenAI API key from the environment. */
export function codexArgs(setup: CodexSetup, apiKey = false): string[] {
  const config: Record<string, TomlValue> = { ...ALWAYS, web_search: setup.web ? 'live' : 'disabled', ...(apiKey ? API_KEY_CONFIG : {}) }
  if (!setup.shell) {
    config['features.shell_tool'] = false
    config['features.code_mode_host'] = false
    config['features.view_image'] = false
  }
  if (setup.blackBox) {
    // Nothing about the computer, the date or the rules of the sandbox.
    config.include_environment_context = false
    config.include_environment_context_time = false
    config.include_permissions_instructions = false
  }
  const args = ['app-server']
  for (const [key, value] of Object.entries(config)) args.push('-c', `${key}=${toml(value)}`)
  return args
}

/** Variables that would make Codex use an API key or another server instead of the subscription. */
const KEY_VARIABLES = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL']

/** The environment for a turn on your OpenAI API key. */
export function withCodexApiKey(env: Record<string, string | undefined>, key: string): Record<string, string | undefined> {
  return { ...env, [CODEX_KEY_VARIABLE]: key }
}

/** The environment for Codex: its folder in the app's data, no API keys and no other secrets. */
export function codexEnv(base: NodeJS.ProcessEnv, codexHome: string): Record<string, string | undefined> {
  const env = withoutSecrets(base)
  for (const key of KEY_VARIABLES) delete env[key]
  for (const key of Object.keys(env)) {
    if (key.startsWith('OPERGENT_')) delete env[key]
  }
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  env.CODEX_HOME = codexHome
  return env
}
