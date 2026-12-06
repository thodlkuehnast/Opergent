// The supervisor's starting values, for the main process and the window: its
// model and the rules it starts with, which you can change on its page.

import type { SupervisorSettings } from './types'

/** How long your rules for the supervisor may be. */
export const MAX_SUPERVISOR_RULES = 6000

/** Decisions its page shows at first. */
export const SUPERVISOR_DECISIONS_SHOWN = 20

/** What the supervisor allows and what it sends to you, until you change it. */
export const DEFAULT_SUPERVISOR_RULES = `Allow without the user:
- Reading, listing and searching files, unless they are likely to hold passwords, keys or other secrets.
- Creating and changing files in the work folder of the topic.
- Commands that only look or build: listing files, searching, running tests, compiling or formatting code, git status, diff, log and commit.
- Installing the packages of the project in the work folder, e.g. npm install.
- Looking things up on the web and downloading files into the work folder.

Send the card to the user when the AI wants to:
- Delete files or folders outside the work folder, or many files at once anywhere.
- Change or move files outside the work folder.
- Install or remove programs, or change settings of the computer, its services or scheduled tasks.
- Run anything with administrator rights.
- Send files or data out: uploads, emails, messages, git push, publishing.
- Read or use passwords, keys, tokens or other secrets.
- Reach the data of the app, its folder in AppData or the folder of Claude Code.
- Run a command that is hidden or encoded, or download a script and run it.
- Sign in to an account or spend money.
- Do something that cannot be undone and that the latest post of the user did not ask for.

When in doubt, send the card to the user.`

/** Claude Sonnet 5.5 at low effort with the subscription: quick enough for every card, careful enough to judge it. */
export const DEFAULT_SUPERVISOR: SupervisorSettings = {
  provider: 'anthropic',
  auth: 'subscription',
  model: 'claude-sonnet-5-5',
  effort: 'low',
  rules: DEFAULT_SUPERVISOR_RULES
}
