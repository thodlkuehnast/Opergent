# Opergent

Opergent (Operating Agents) is a local chatroom for Windows in which several AIs work together as a team: Claude through Claude Code and OpenAI models through Codex, or both directly through their APIs with your API key.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img alt="How Opergent works: you post by text or voice in a room; the AIs there, on Claude or OpenAI, answer and react to each other in rounds or a circle; risky steps in the work folder wait for your approval or the supervisor's; memory and decisions are kept per persona, topic and room; and every answer shows its tokens and what is left of your usage limits." src="docs/images/overview-light.png">
</picture>

## At a glance

- **A team in a room.** Each AI has a name, a role and a model. They answer you and each other: all at once, in reaction rounds, or one after another in a circle. `@Name` calls one of them.
- **Real work in a folder.** The AIs read and write files, run commands and search the web in the work folder of a topic. Risky steps wait on a card for **Allow** or **Deny**, or for the supervisor, an AI that decides by your rules.
- **Memory that lasts.** Every AI keeps notes for itself, for each topic and for each room, and the decisions of a topic are kept for everyone. The archivist keeps the memories tidy, and every change stays in a local history.
- **Costs in view.** Every answer shows its tokens, the chat shows what is left of your Claude and ChatGPT usage limits, and turns on an API key show what they cost.
- **Your data stays with you.** It stays on your computer, no AI reaches the data of the app, and commands run in a sandbox or wait for your approval. Only what the AIs read and write goes to their provider.
- **Comfortable.** Voice input that works on your computer, Windows notifications, topic icons, and a light or dark theme.

## Contents

- **Get started:** [Requirements](#requirements) · [Install](#install) · [Sign in to Claude Code](#sign-in-to-claude-code) · [Sign in to ChatGPT](#sign-in-to-chatgpt) · [Claude sandbox](#claude-sandbox) · [API keys](#api-keys) · [API chat](#api-chat) · [New models](#new-models) · [Update](#update) · [Test a pull request](#test-a-pull-request)
- **Use:** [How the AIs work in a room](#how-the-ais-work-in-a-room) · [The tools of the AIs](#the-tools-of-the-ais) · [Inter-room work](#inter-room-work) · [What an AI saw](#what-an-ai-saw) · [Rules](#rules) · [The archivist](#the-archivist) · [The supervisor](#the-supervisor) · [The workspace](#the-workspace) · [Voice input](#voice-input) · [Deleting and clearing](#deleting-and-clearing) · [Topic icons](#topic-icons) · [General](#general) · [Black box](#black-box)
- **Background:** [Where things live](#where-things-live) · [Security and data](#security-and-data) · [Development](#development) · [License](#license)

## Requirements

- Windows 10 or 11, 64-bit
- [Git for Windows](https://git-scm.com/download/win) (Claude Code also uses its Git Bash)
- Only to run it from source: [Node.js](https://nodejs.org) 22.12 or newer (LTS)
- A Claude subscription (Pro, Max, Team or Enterprise), or an Anthropic API key, for Claude personas
- A ChatGPT plan that includes Codex, or an OpenAI API key, for OpenAI personas
- For the Claude sandbox: WSL 2, the Windows Subsystem for Linux (see Claude sandbox)
- For voice input: a microphone and 1.6 GB of disk space for the speech model (3.1 GB for the large one)

## Install

There are two ways to install Opergent, and you choose: **with the installer** or **from source**. Both give you the same app, with the same data in the same folders.

- **With the installer:** the simplest way. It needs no Node.js and no command line. You get the published versions, and an update is the installer of the next one.
- **From source:** with Git, Node.js and a few commands. You get every change as soon as it is on `main`, and you can try a pull request before it is merged (see Test a pull request).

The base folder is `Opergent` in your Documents folder, usually `%USERPROFILE%\Documents\Opergent`; **Settings** shows where it is.

### With the installer

Download `Opergent-Setup-<version>.exe` from the newest release on the [Releases](../../releases) page of this repository and run it. It installs Opergent for your Windows user, without administrator rights, into `%LOCALAPPDATA%\Programs\opergent`, and adds it to the desktop and the Start menu. Claude Code and Codex come with it, so Node.js is not needed. The installer is not signed, so Windows SmartScreen may say that it protected your PC: click **More info**, then **Run anyway**.

To uninstall Opergent, use **Settings → Apps** in Windows. Your base folder and `%APPDATA%\Opergent` stay.

### From source

Clone the repository into a folder named `app` inside the base folder. Use the Command Prompt (cmd), not PowerShell:

```
mkdir "%USERPROFILE%\Documents\Opergent"
cd /d "%USERPROFILE%\Documents\Opergent"
git clone <repository URL> app
cd app
npm ci
npm start
```

The repository URL is on GitHub under the green Code button. `npm ci` also downloads Electron, Claude Code and Codex (together more than 1 GB), which takes a moment.

### Switching between them

You can switch at any time, and your data, sign-ins and API keys stay. From source to the installer: install it and start Opergent from the Start menu from then on; the folder `app` can stay for trying pull requests. From the installer to source: set up the folder `app` as above and start the app with `npm start`; the installed app can stay or be uninstalled. Only one of them runs at a time: starting the other one brings the open window to the front.

## Sign in to Claude Code

Claude personas work through the Claude Code that comes with the app. Sign it in once with your Claude subscription: open **Settings** in the app and click **Sign in to Claude Code**. Claude Code opens a browser window for the sign-in (**Open the sign-in page** opens it again if it did not), and Settings shows **Signed in** with your plan when it is done. **Sign out** ends it. If Claude Code on this computer is signed in already, this step is not needed.

Claude Code keeps the sign-in itself, in your user folder (`%USERPROFILE%\.claude`), and shares it with a Claude Code you use yourself on this computer: signing out in the app signs that one out as well. Opergent never reads or passes on the login, shows only the plan and not the email address, and starts Claude Code without API keys, so the subscription is used; only a turn on your API key gets one (see below). If Claude Code's own settings hold an API key, Settings says so, because turns are then billed per use.

From a terminal (cmd), the same works with the Claude Code of the app. With the installer:

```
"%LOCALAPPDATA%\Programs\opergent\resources\app\node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe" auth login --claudeai
```

From source:

```
cd /d "%USERPROFILE%\Documents\Opergent\app"
npm run login
```

`auth status` in place of `auth login --claudeai` (from source: `npm run claude -- auth status`) shows whether you are signed in. This way is also the one to take if the sign-in page shows a code to paste.

Claude Code in the Claude sandbox signs in on its own (see Claude sandbox).

## Sign in to ChatGPT

OpenAI personas work through the Codex that comes with the app. Sign it in once with your ChatGPT plan: open **Settings** in the app and click **Sign in with ChatGPT**. A browser window opens for the sign-in, and Settings shows **Signed in** with your plan when it is done. **Sign out** ends it.

Codex keeps the sign-in itself, in the Windows credential store or in its own folder of the app (`%APPDATA%\Opergent\codex`). The app never reads it, starts Codex without API keys, apart from a turn on your API key (see below), and shows only the plan, not the email address. A Codex you installed yourself keeps its own sign-in, settings and history apart from this one.

On Windows with its own process isolation (MXC: Windows 11 24H2 from build 26100.9278, 25H2 from build 26200.9278), Codex isolates the commands with it. That needs no setup and no administrator rights, and the commands cannot read the folders no AI may reach (see below). **Codex sandbox on this computer** in Settings then shows **Ready, with the isolation of Windows (MXC)**. Without MXC, Codex's sandbox needs a one-time setup there: **Set up** asks Windows once for administrator rights and isolates the commands best; only this setup keeps the commands from the folders no AI may reach. **Set up without administrator rights** needs no rights, but the isolation is weaker and commands can read these folders. Settings then shows **Ready, without administrator rights** and offers **Set up with administrator rights**. The setup with administrator rights fails while the Codex app of OpenAI runs its own sandbox on the computer (the error ends in “exited with status Some(1)”); MXC works next to it.

The models offered for OpenAI personas are the ones Codex lists, also those it leaves out of its own list, which appear under **More models**. A model for which Codex recommends a newer one is marked “(older)”. **Other model…** at the end of the list takes any model ID by hand. Which models Codex lists depends on its version (see New models). Codex's effort “ultra”, which hands parts of the work to sub-agents of its own, is left out, as the app turns those off.

## Claude sandbox

Claude personas that may run commands, with the switch **Sandbox** on, run Claude Code in a sandbox: in a Linux of its own, “Opergent”, in WSL 2 (the Windows Subsystem for Linux), where the sandbox of Claude Code (bubblewrap and socat) runs the commands. They run without a card, change only the work folder, read only the work folder (and your private folder, if the persona may) and reach only the sites you allowed for the topic. Before a command that deletes files (`rm`, `rmdir`, `unlink`, `shred`, `git clean`, `git rm`, `git reset --hard`, `find … -delete`) and for any other site you get a card. Windows programs cannot start there, the commands cannot read the drives of Windows outside the work folder or the home folders in Linux, and a command that cannot run in the sandbox does not run at all. Above the work folder a command sees only the empty folders on the way to it, so `ls /mnt/c/Users` lists your user folder and nothing else. A script that deletes files without one of these commands runs without a card, but it too can change only the work folder.

Set it up once:

1. WSL 2: in PowerShell as administrator, `wsl --install --no-distribution`, then restart the computer. If WSL is there already, `wsl --update` brings it up to date.
2. The Linux “Opergent”: in PowerShell, without administrator rights, `wsl --install Ubuntu-26.04 --name Opergent`. At its first start it asks for a Linux user name and a password; then type `exit`. If WSL does not know `--name`, run `wsl --update` first. If it does not know Ubuntu-26.04, `wsl --list --online` lists the versions; take the newest Ubuntu.
3. In the app, under **Settings**, **Claude sandbox on this computer** shows what is there. **Set up** installs bubblewrap and socat as root inside “Opergent”, switches off Windows programs there (`enabled=false` and `appendWindowsPath=false` under `[interop]` in its `/etc/wsl.conf`; every other setting stays), installs Claude Code in the version that comes with the app for your Linux user and restarts “Opergent”. Each step shows with ✓. Nothing changes in Windows or in any other Linux, and no administrator rights are needed.
4. **Sign in to Claude Code** below it: Claude Code in Linux has a sign-in of its own, separate from the one in Windows, and the app opens its page in your browser. After you sign in, the page shows a code, since Claude Code in Linux cannot get the answer of your browser in Windows by itself: copy all of it, paste it into **Code of the sign-in page** and click **Send code**. The code goes only to Claude Code in “Opergent”. Signing in in PowerShell with `wsl -d Opergent --exec bash -lc "claude auth login"` works as well.

When the app comes with a new version of Claude Code, Settings offers **Update**. Until the sandbox is set up, these personas run in Windows as before, where every command needs your approval; the room says so once. Once it is set up but cannot start, for example before an update, a persona says why instead of working without the sandbox. `wsl --unregister Opergent` removes the sandbox with everything in it.

Personas that may only talk, read or write and black boxes stay in Windows. The file tools of Claude Code (reading, writing, searching) run outside the sandbox, as in Windows: the app checks their paths as Windows paths, keeps them out of the folders no AI may reach and asks before a file outside the work folder, also one only in Linux. The folder of Claude Code in Linux (`~/.claude`, with its sign-in and sessions) is locked for them as well. Web pages and web searches need no card in the sandbox. A session does not move between Windows and Linux: when a persona changes sides, it starts a new session with a recap of the room. The work folder has to be on a drive of this computer, since Linux cannot reach network folders.

## API keys

A persona can also work with an API key of Anthropic or OpenAI. Each turn on a key is billed per use by the provider, with no usage limit of a plan. Save the keys under **Settings** in **API keys**: paste a key and click **Save**. The app first asks the provider whether it takes the key, by reading its list of models, which costs nothing, and saves only a key that works. **Check** asks again, **Replace** saves a new key and **Remove** deletes it from the app. A removed key stays valid at the provider; revoke it in the Anthropic Console or on the OpenAI Platform if you no longer need it.

The keys are kept in the Windows Credential Manager, as “Opergent: Anthropic API key” and “Opergent: OpenAI API key”, on this computer only (they do not roam with your user profile), never in a file of the app, in the data folder or in its backup. The app calls the Credential Manager of Windows directly and counts a key as saved only once Windows gives it back. When Windows cannot be read, or keeps only the name of a key, **Settings** shows the key as “Unreadable” with the reason, and **Remove** deletes the entry. The app shows the keys nowhere and reads a key only for a turn on it, for the check and for the list of models. On macOS and Linux the keychain of the system keeps them.

Keys saved with a version before 2 December 2026 were lost when the app restarted: the library the app used then emptied an entry of the Credential Manager whenever it read it. Save such a key once more.

A key is used in three ways, all set in the profile of a persona:

- **Sign-in: API key**: every turn of the persona runs on your key. Claude personas still work through Claude Code and OpenAI personas through Codex, with the same tools and rules.
- **When the usage limit is reached: Continue with an API key**: the persona works with your subscription, and when the limit of its plan is reached, it goes on with the key of the same provider until the limit resets. **Switch to OpenAI** or **Switch to Anthropic** goes on with the other provider instead, with the fallback model and that subscription, in a new session. The room gets a note when a persona changes over, and the turns go back to the subscription once the limit has reset. Without a saved key, or when the fallback reaches its limit too, the persona pauses and the note says why.
- **Work mode: API chat**: the persona talks with the model directly, without Claude Code or Codex (see API chat).

The token column of a turn on a key shows what it cost, and the page General adds it up per access in the column **Cost**. The cost is an estimate from the tokens and the list prices of 2 December 2026 (`src/shared/prices.ts`), with writes to the cache for an hour at twice the input (see Prompt cache); the bill of the provider is what counts. The app sets no budget: limits for spending are set in the Anthropic Console or on the OpenAI Platform.

With an Anthropic key saved, the models offered for Claude personas and the archivist are the ones the key reaches, as Anthropic lists them, with the effort levels each model takes. The app asks when it starts and when you save a key, and once more when a form opens and its list is older than half an hour; asking costs nothing. **Check for new models** asks at once (see New models). Names of models in the chat follow this list too. Models that Anthropic retires soon are listed under **More models**, marked “(deprecated)”. A model that takes no effort level shows **None for this model** under **Effort** and runs without one. Without a key, the app's own list holds. The list of OpenAI models comes from Codex (see Sign in to ChatGPT), since the API of OpenAI does not say which of its models chat or which effort levels they take.

## API chat

With **Work mode: API chat** in its profile, a persona talks with the model directly through the API of its provider, the Messages API of Anthropic or the Responses API of OpenAI, on your API key and billed per use. There is no Claude Code or Codex in between, so it has no files, commands or web: the tools of the app are its only tools (see The tools of the AIs). Sign-in, the fallback, the rights and the protection do not apply and are not shown. Without a saved key of its provider, the room gets a note and the persona does not answer.

- **Sessions** work as with Claude Code and Codex: each persona has one per room, a full one ends with notes, and a new one gets the latest posts and the recap. A session holds up to 200,000 tokens with Claude and 272,000 with OpenAI, and never more than the size above which the provider charges a higher price (100,000 with Claude Haiku 5.5). The app keeps the conversation of a session itself, with the thinking of the model as the API hands it back, in `api-chat\<persona id>.json` in the room folder; it goes with the session, for example with **Clear memory**.
- **Instructions:** a session keeps the system prompt it started with. When the rules, the profile, a memory, the decisions or the participants change, the next message says what changed, as with Codex. This keeps the prompt cache of the provider valid, so the repeated part of the conversation costs less. **What did Nova see?** shows the whole system prompt.
- **Model:** another model starts a new session, since the thinking in a conversation belongs to its model. An answer may have as many tokens as the model allows, its thinking included: 128,000 with the current Claude models, as the list of Anthropic names it, and 64,000 with OpenAI and with a model whose limit the app does not know. A longer one is cut off, and a note says so; what the model wrote until then is posted.
- **Black box:** in API chat a black box gets only the line “You are <Name>.” and the posts, nothing else.
- The addresses of the APIs are fixed in the app (`api.anthropic.com` and `api.openai.com`), so no environment variable can send a key elsewhere.

## New models

The model fields of the personas, the archivist and the supervisor offer the OpenAI models that the Codex of the app lists (see Sign in to ChatGPT) and the Claude models that the Models API of Anthropic lists for your key, or the app's own list of Claude models without a key (see API keys). The app asks anew when a form opens and its list is older than half an hour.

**Settings → Models → Check for new models** asks at once and shows each list with where it comes from:

- **New** and **Gone** name the models that came or went since the last check of the same list. The first check of a list, and the first one after the list comes from elsewhere, for example once a key is saved, has nothing to compare with and says so.
- When a list cannot be read, for example when Codex does not answer, the check says why. The model fields keep the list they had, and the next check compares with the last list that was read.
- From then on the model fields offer the new lists.

The check also asks the registry of npm for the newest Codex and Claude Code and says when one is newer than the one that comes with the app. A new OpenAI model may need a newer Codex, and the app works with the Codex and the Claude Code it comes with, so a newer one needs an update of Opergent (see Update). Until then, **Other model…** takes the ID of a new model by hand, if the Codex of the app takes it. Only the names of the two packages go to npm. The last check is kept in `data\models.json`.

## Update

With the installer: download the installer of the new version and run it. It replaces the app and keeps your data.

From source:

```
cd /d "%USERPROFILE%\Documents\Opergent\app"
git switch main
git pull
npm ci
npm start
```

## Test a pull request

```
cd /d "%USERPROFILE%\Documents\Opergent\app"
git fetch origin
git switch <branch name>
npm ci
npm start
```

`git switch main` takes you back to the main version.

Every pull request also gets an installer: on GitHub, the run **Installer** under **Checks** keeps it for seven days under **Artifacts**.

## How the AIs work in a room

The app conducts, not the AIs. An AI thinks only when one of these things happens:

| What happens | Who answers |
| --- | --- |
| You post | every AI of the room at the same time, or with `@Name` only the ones you name; in a room with a circle one after another (see below) |
| Everyone has answered | the reaction rounds: each AI that answered reads the other answers and adds something, disagrees or passes; one round unless the room says otherwise |
| An AI writes `@Name` | only the AI it names |
| An AI writes to the room from another room, with **Inter-room work** on (see below) | the other AIs of the room, or with `@Name` only the ones it names; when the round is over, the AI that wrote leads on |

- **Reactions** next to **Send** sets how many reaction rounds the AIs take after your post: ▲▼ from 0 to 5 for every AI (1 at first). A click on **Reactions** lists the AIs of the room, each with its own ▲▼; ▲▼ for every AI gives all of them the same number again. The numbers are kept for the room and count from the next round on, also in a discussion under way. From the second round on, an AI reacts only if another AI wrote something new in the round before, so the rounds end early when everyone passes. 0 means no reaction round; the summary, if the room names one, follows right after the answers.
- **Circle** instead of all at once: a click on **Reactions** next to **Send** shows **All at once** and **Circle** at the top. In a circle the AIs answer one after another, from the top of the list, and each one reads your post and the answers before it. The tick says who takes part, ↑ and ↓ set the order, and the first one starts; the last AI that takes part cannot be unticked. ▲▼ next to **Send**, which then reads **Circle**, sets how many times the circle goes round before it is your turn again, from 1 to 5. From the second time round on, an AI takes its turn only if another one posted something since its last turn, so the circle ends early when everyone passes. With `@Name` only the AIs you name answer, in the order of the circle, also one that sits out. `@Name` of an AI starts no one in a circle: the order says who speaks. **Continue without …** on a slow AI goes on with the next one, and an AI whose answer failed sits out the rest of the circle. The summary, if the room names one, follows when the circle is over. The circle counts from your next post on; its order stays when you go back to **All at once**.
- `@` in the message box lists the AIs of the room. Every letter narrows the list down; a click, Enter or Tab writes the name, Escape closes the list, and you can always write the name yourself. A name must be written exactly (upper or lower case does not matter). A post with an `@` that calls no one of the room is not sent: it stays in the box with a hint such as “Nobody in this room is called “Kiim”. Did you mean Kim?” or “Nova is not in this room.” Correct the name, or **Send anyway**: then the post goes to the AIs it names, and to every AI of the room if it names none. Code in backticks and e-mail addresses call no one.
- The AIs answer your post blind: they start from the same state and do not see each other's answers. Whoever is done first is in the chat right away and waits. Every turn reads the room up to where its round began: an AI that starts later, for example because it was still busy, reads up to your post, and `look_up` finds nothing after it. In a reaction round it is the same: what the others write in that round reaches it with its next turn.
- Posts of other AIs without `@Name`, `[PASS]`, tool output and notes of the app start no one. After the reaction round it is quiet until you write, an AI is called with `@Name` or, with **Inter-room work**, an AI writes from another room.
- An answer to your post that calls another AI of the round with `@Name` starts no extra turn when that AI reacts anyway: it reads the call in the reaction round. If it takes no reaction round, for example in a room with 0, the call starts it as soon as its own answer is done.
- A new post of yours replaces the reaction round. An AI that is still busy answers right after its turn, with the posts it has not read yet. `@Name` in a post that belongs to an earlier round, or that comes after **Stop all**, calls no one; the post stays in the chat.
- **Continue without …** on a slow AI starts the reaction round without it. Its answer comes later.
- After five handovers with `@Name` without you, the app asks: **Continue** or **Stop here**.
- In the room settings (⚙), **Summary after the reaction round** names an AI of the room that then sums up where everyone agrees and where not, after the reaction rounds or the circle.
- Each persona keeps its own session per room, of Claude Code, of Codex or of API chat, and reads only the new posts at each turn.
- **Sessions that are full:** when a turn leaves a session 80 % full or more (of the model's context window), the AI keeps notes right after it: 2 to 5 lines in its memory for the topic, written with `remember` in the same session. The chat shows the note and the line “The session of Mira in this room was 85 % full. Its next turn starts a new session.” with the tokens of the notes. Meanwhile the room goes on; a new turn of this AI waits for the notes.
- **Condensing:** every request of a turn sends the whole session again, so a large session costs more at each step. Claude Code therefore condenses the session of a persona when it nears 400,000 tokens, also with a model whose context window holds a million: it sums up the session so far and goes on in the same session with that summary. The chat shows a line such as “Claude Code condensed the session of Mira in this room from 371,452 to 23,118 tokens.” A session of Claude Code with a smaller window still ends when it is full, as above, and so do sessions of Codex and API chat.
- **Sessions after a web search:** Claude Code keeps what a web search or a web page brought in its session and sends it again with every later request. So when a Claude persona searched the web or opened a page in a turn, its session in the room ends after that turn. Before that, the AI keeps notes in the same session, as in a full session: what it found and still needs goes into its memory for the topic. The chat shows the note and the line “The session of Mira in this room ends because it used the web. Its next turn starts a new session.” with the tokens of the notes. A turn for posts it has read already still does not run. A session of Codex goes on: Codex does not keep what a search found in its thread.
- **Sessions of Codex with new tools:** a session of Codex keeps the tools of the app it started with, so it starts again when they change, for example after an update of the app or with **Inter-room work** switched on. Before that, the AI keeps notes in the old session in the same way; the chat shows the line “The tools of the app changed, so Nova starts a new session in this room.” with the tokens of the notes, and its answer follows in the new session.
- **Prompt cache:** Claude Code keeps the prompt cache of a persona's turns for an hour rather than five minutes, on the subscription and on an API key alike. When the turn of a persona comes again after the other AIs had theirs, its session is still in the cache and is read from it at a twentieth of the price of new input with Opus 5.5. Writing to the cache for an hour costs twice the input instead of 1.25 times; the cost of a turn on a key counts that. The archivist and the supervisor start without a session and keep the five minutes.
- **New sessions:** a new session (the first one, one after a full or lost session or after a web search, or one of Codex that starts again because the tools of the app changed) gets the latest posts of the room in full, up to about 4,000 tokens. Before them comes the **recap** of the archivist: the earlier posts of the room summed up in at most about 2,000 tokens, the older the shorter. The archivist brings it up to date when a session of the room becomes full, and before a new session starts if posts are missing from it. Every AI of the room uses the same recap; `look_up` still finds every post itself. A black box gets no recap.
- **Leaving:** an AI that leaves a room, or the topic, keeps notes in its session there in the same way before it goes, unless that session already ended after a web search and kept its notes then. Its session stays, in case it comes back.
- A session of Codex or of API chat keeps the instructions it started with. When the rules, the profile, a memory, the decisions or the participants change, the app tells the session at its next turn which parts changed and which no longer apply.
- An AI may answer `[PASS]` when it has nothing to add; the app then posts nothing. The word can be changed on the page **Rules**.
- **Stop all** (top bar and chat) stops every AI at once and ends the course of every room.
- **Settings → Progress → A sentence before each step** (on by default): before each larger step, such as a search, reading files or running a command, an AI in the work mode Agent writes one short sentence on what it does now. You read it while the AI works, and it stays in its post, so the other AIs of the room read it too. The switch adds a line to How this room works in the instructions of the AIs, from their next turn on; its wording is on the page **Rules**. API chat and a black box get no such line.
- Windows shows a notification when an AI has finished or waits for your approval, as long as the app window is not in front. A click opens the room.
- **Settings → Notifications → Answer approvals from the notification** (off by default) gives the notification of an approval card the buttons **Allow**, **Deny** and **Open**. Deleting, a place outside the work folder and the network of the sandbox can only be denied there; you allow them on the card, and “Always allow” stays on the card too. While Windows is locked, a button only opens the room and the card waits. Once you answer the card in the app, or it is withdrawn, its notification goes. The log notes “from the Windows notification” for such an answer.

What a persona may do without asking, and what needs your approval on a card, always within its rights (talk, read, write, commands). A persona that may only talk gets no tools at all.

Claude personas that may run commands, with the switch **Sandbox** on, in the Claude sandbox once it is set up (see Claude sandbox):

| Without a card | With an approval card |
| --- | --- |
| Commands in the sandbox: they read and change only the work folder (and read your private folder, if the persona may) and reach only the sites allowed for the topic | Commands that delete files |
| Read, create and change files in the work folder of the topic | Sites the topic does not allow, for commands |
| Web pages and web searches | Files outside the work folder |

Other Claude personas, and all of them until the sandbox is set up, in Windows:

| Without a card | With an approval card |
| --- | --- |
| Read, create and change files in the work folder of the topic | Every command |
| Web pages and web searches, if the persona's switch “No open web without sandbox” is off | Files outside the work folder |
| | Web pages and web searches while that switch is on |

OpenAI personas with the switch **Sandbox** on run their commands in Codex's sandbox:

| Without a card | With an approval card |
| --- | --- |
| Commands in the sandbox: they may read files outside the work folder, but not the folders no AI may reach (see below), change only the work folder and do not reach the network | Commands that would run outside the sandbox |
| Create, change and delete files in the work folder | |
| Web searches | |

Codex reads files with commands, so OpenAI personas that may read or write run commands in the sandbox too: a reading persona in a sandbox that changes nothing. Only a persona with the right to run commands can ask for more. Codex hands every such request to the app, as for any card; its own automatic review (auto-review) is off.

With **Sandbox** off, Codex asks before every command except harmless read-only ones such as listing or reading files, and the app asks before files are deleted or changed outside the work folder. Web searches are off then while the switch “No open web without sandbox” is on.

**Always allow** on a card remembers the permission: commands for that persona (see the Personas page), web pages and searches for the whole topic (see Edit topic). You can remove each one there. A site allowed for the topic also lets commands in the Claude sandbox reach it.

Two more switches in the profile of a persona, under **Protection**, change who decides; a persona that may only talk has neither:

- **Work freely:** the persona works without the sandbox, also with the switch **Sandbox** on, and may use the web, also with “No open web without sandbox” on; these two switches are greyed out meanwhile. What would need a card is allowed at once, without asking you. Its commands run with your rights and reach every file you can, the folders no AI may reach included; only its rights and the lock of the file tools of Claude still hold (see below).
- **Supervisor approves:** every card of the persona goes to the supervisor first (see The supervisor). It allows what its rules allow; anything else comes to you as a card that says **Supervisor**, with its sentence on what the persona wants to do and, under it, why it sends the card to you, such as “Mira wants to delete the folder old-drafts in your Documents.” and “Why: Your rules leave deleting outside the work folder to you.” The command, the file or the address and why the app asks are under **Details**. When it cannot decide, for example without access to its model, the card comes to you with the reason. With **Work freely** as well, the persona works without the sandbox, and the supervisor decides each step that would need a card there.
- The app reads both switches at every step, so turning one off counts at once: cards come back at the next step. The sandbox comes back at the next turn, since a turn keeps the place it started in.
- A card answered by you shows in the log of the room as before, with the sentence of the supervisor and why. Steps the supervisor allowed show only as the steps themselves; its own page lists each decision.

**Folders no AI may reach:** the data of the app (with your private folder and the backup), the program of the app, its folder in your user profile (`%APPDATA%\Opergent`, with Codex's sign-in and sessions and the speech models), the folder and settings of Claude Code (`%USERPROFILE%\.claude`, `.claude.json`) and an old copy of the chat in a work folder (`Log`, see below).

- Claude personas get no file there, not even with a card, and no search that would go through one of them. In the Claude sandbox their commands cannot read them either, and the folder of Claude Code in Linux is locked like the one in Windows.
- In Codex's sandbox, commands cannot read them. Two parts stay readable, since the sandbox needs them: in the program folder only the folder of Codex's own program, which it runs from there (commands cannot change it; the code of the app and its other packages are locked), and in Codex's folder its helpers, temporary files and settings. The empty file `lockfile` in the folder of the app in your user profile stays out of the lock too: the app keeps it open so that it starts only once, and with it in the lock, MXC could not start any command. On Windows this lock needs MXC or the sandbox set up with administrator rights. Without the sandbox, or with neither of them, commands of OpenAI personas can read these folders.
- The lock does not cover commands that run with your approval: those of Claude personas in Windows (on a card or through **Always allow**) and those of OpenAI personas that would run outside the sandbox. Read the command on the card before you allow it. Nor does it cover commands of a persona that works freely or that the supervisor allowed.
- A work folder may neither lie in one of these folders nor hold one, since the AIs could read everything in it. A topic whose work folder was chosen before and does not fit gets no answers until you choose another one under Edit topic.
- Earlier versions of the app also wrote the log of every room into the work folder, in `Log`, with every post, command output and note. The app no longer does: the log is only in the data folder, and the live log below the files shows it. An old copy stays locked until you remove it, since an AI that answers at the same time as others would read their answers there. **Old copies of the chat** in Settings lists them; **Remove** deletes, after a question, only the month files the app wrote there and its `.rgignore`, then the folders left empty. Your own files stay. A `Log` that is a link the app does not delete through; remove it yourself. While a copy is there, its `.rgignore` keeps it out of the searches of Claude personas, so a search over the whole work folder still works; such a search may only filter by a file type, such as `*.ts`, since a filter like `*` would reach into the copy. The work folder window shows the copy without that file.
- **Allow the private folder** in a profile opens your private folder to that persona: Claude personas ask you before each access with their file tools, and in the Claude sandbox their commands may read it without a card; OpenAI personas read it with commands and ask before they change it.

The log of a room shows posts, commands with their output, changed files, approvals and stops. The usage of every turn is written to the log file. In the file every entry starts with a line that begins with `##>`: when and who, and for an AI its title, model and effort, such as `##> 2026-12-02 22:38:52 · Mira, Architect · Claude Opus 5.5 · effort high`. A line of a post that starts with `##>` itself gets a backslash in front, so `##>` only ever marks the start of an entry. Entries of earlier versions start with `###` there.

Claude Code's own automatic memory is turned off for every persona, so a persona remembers only what the app gives it.

## The tools of the AIs

Every persona that is not a black box also gets the tools of the app. They need no approval card, whatever its rights:

| Tool | What it does |
| --- | --- |
| `remember` | keeps a note with the date in its own memory, its memory for the topic or the memory of the room, if the room has one; with a short reason |
| `change_note` | replaces a note of its own memory or its memory for the topic with a new text, or removes it, when it is outdated or wrong; with a short reason. The notes of the memory of a room stay |
| `read_memory` | reads one of these memories, the decisions or a file of its memory core in full |
| `look_up` | finds earlier posts of the room by words and time, also ones that are no longer in its session; with a room name it looks in another room of the topic, with `all` in every room. A post of another room says “in # Room” in its header. In its own room it finds nothing after the start of its round |
| `record_decision` | records a decision of the topic in `DECISIONS.md` |
| `post_to_main_room` | writes a post to the main room from another room; it starts no turns there |
| `post_to_room` | only with **Inter-room work** on: writes a post to another room of the topic that the AI takes part in, the main room included, and starts a round there (see Inter-room work) |

- An AI changes memories only through these tools, and only its own memory, its memory for the topic and the memory of the room it is in. It changes or removes only notes of its own memory and its memory for the topic; the memory of a room belongs to everyone in it. Every AI of the topic may record decisions.
- In Codex, the tools of the app are calls of their own, also for models such as GPT-6.2 Sol that otherwise call tools only from scripts. So they work without commands too: for a persona that may only talk, for the archivist and for the supervisor.
- The chat shows a note as one line, such as “Mira noted in the topic memory”; a click shows the note and the reason. A changed note shows “Mira changed a note in the topic memory” or “Mira removed a note from the topic memory”; a click shows the new text, the old one and the reason. A recorded decision shows **Recorded a decision** and **📌 Decision**; a click on 📌 takes it out of the decisions, like a pinned post. A post written from another room shows **from # Room**.
- A memory that is open in the editor follows the notes of the AIs and the changes of the archivist.
- **History:** every change to a memory or to the decisions, by an AI or by you in the editor, becomes a step in a local Git history next to the files, with the date, who changed it and why. It stays on this computer and is never pushed. Without Git on the computer the memories work the same, only without the history.

## Inter-room work

An AI that takes part in several rooms of a topic can work in all of them: it carries a task from one room into another, lets the AIs there work on it and brings the result back. Its rooms are the ones it is a participant of.

- **Edit topic → Inter-room work** switches it on for the topic; it is off in a new topic. A black box topic has no inter-room work.
- **Rounds without you** limits how many rounds the AIs may start in the topic before you write again: 1, 2, 5 (at first), 10 or Unlimited. Any post of yours, in any room of the topic, starts the count anew.
- While it is on, every AI that takes part in more than one room of the topic gets the tool `post_to_room`, and its instructions name its other rooms. Its post starts a round in that room like a post of yours: the other AIs of the room answer, or with `@Name` only the ones it names, then the reaction rounds and the summary follow as the room says.
- When that round is over, the AI that wrote takes the next turn there (**Leads the round**): it writes the next post, which starts another round, or answers `[PASS]` when it is done. With `post_to_room` it takes results to its other rooms, the room it came from for example.
- At the limit, a post of an AI starts no round; a note in the room says so, and the AI that leads is asked to sum up instead. The AIs go on once you write.
- When a round is under way in the room it writes to, or the app waits for your answer after five handovers there, the post waits and goes in once the room is free. A round of yours is never cut short.
- A post written from another room shows **from # Room** there, and the room it came from shows a line such as “Mira wrote to the room “Office””. The AI that wrote reads its own post there at its next turn in that room.
- Handovers with `@Name` in these rounds count as handovers without you: after five, the app asks as usual.

## What an AI saw

**What did Mira see?** on an AI post (it shows when the mouse is over the post), or a click on the tokens of an answer, shows what the app gave that AI for this turn:

- the model, effort, time and why it answered, and whether its session started new or continued
- the tokens of the turn, without costs
- **Instructions from the app**, part by part (chatroom, General Rules, persona, memories, decisions, room, participants), each with its approximate size in tokens. Claude Code puts them after its own system prompt, which the app does not see; in API chat they are the whole system prompt. A session of Codex or of API chat keeps the instructions it started with; **Changes to the instructions, sent with the message** shows what the app told it about later changes.
- **Message of this turn**: the posts the AI read
- **Earlier in this session**: the earlier turns of the same session, with the AI's answers
- **Tools**: the tools of Claude Code or Codex and the tools of the app; in API chat only the tools of the app

The app keeps this in the `context` folder of each room folder in `data`, one file per month; parts that do not change are stored only once. When a persona is deleted for good, its records go with it.

## Rules

The page **Rules** holds everything the app writes to the AIs, word for word, and lets you change it.

- **General Rules** come first: your rules for every AI, in `data\GENERAL_RULES.md`.
- **Preview for** picks a topic, a room, an AI of the room and a kind of turn: Your post, Reaction round, Reaction round 2+, Handover, Summary, Leading a round, Start of a session, Start with recap, Session end, Session end after the web, Session end with new tools or Leaving. Every text below shows a preview with the values of that AI, its name or the room for example, marked in color.
- **Pass word**: what an AI answers when it has nothing to add, `[PASS]` unless you change it. The app posts nothing then. In the texts, `{pass}` stands for it, so text and recognition stay the same word.
- Then, in groups, every text of the app: **System prompt** (the introduction, the headings of the parts, the frame of the persona, the topic, the list of participants and each line of “How this room works”), **Message of the turn** (the lines before the posts and the last line, such as the reaction round), **Tools of the app** (the description of each tool and of its fields, and its words in the line about the tools), **Special turns** (the end of a full session, of a session of Claude Code after the web or of a session of Codex with new tools, leaving a room or the topic, the note to Codex about changed instructions, a denied action) and **Black box**. Each window says where its texts go, for whom, and for a part of the system prompt how much of its budget it takes.
- A text can hold placeholders such as `{persona}`, `{room}`, `{topic}` or `{user}`; each field lists the ones it can hold, with what they stand for. **Save** warns when a text holds a placeholder it cannot have or lacks one the app's text has, and saves after you confirm. An empty text drops its line. **Reset** puts the app's text back into the field, **Save** makes it apply. A changed text says **Changed**, and its group gets a dot.
- The AIs get your texts from their next turn on. A session of Codex or of API chat gets the parts that changed with its next message, as with a new memory. Codex also keeps the tools of a session: changed tool descriptions start its sessions anew.
- When an update of the app changes a text you changed, the field says so, shows the new text of the app and offers **Take the new text** or **Keep mine**.
- **Read only** shows what stays as it is, and why: the header of a post, `@Name` and the frame of the recap, the answers of the tools, the notes of the app, the mark of a shortened part, the messages at a stop and for locked folders, and what Claude Code and Codex add themselves. Neither gives out its own instructions; the page shows where they go.
- **Everything together** shows the whole text for the chosen AI and turn in the order it arrives, and **Copy** copies it.
- The texts apply to every persona; for one persona there are its own rules, for one room the room rules. The archivist has its own page; only the sentence that hands its recap to an AI is here.
- The app keeps only the texts you changed, in `data\APP_TEXTS.json`. No AI reaches the data folder, so no AI can change its own instructions.

## The archivist

The archivist keeps the memories of the AIs in shape. It has its own page, **Archivist** in the top bar, with its settings next to its logbook and a chat with it below them. It works through Claude Code or Codex with your subscription, like a persona, but only with tools of its own, in the empty folder and without a session. Under **Access** you can let it work on your Anthropic or OpenAI API key instead: then it talks with the model directly through the API of the provider, as in API chat, without Claude Code or Codex, and the page **General** shows what its turns cost. The key is the one saved under **Settings**; without one, a run stops and says so.

- **Fixed sizes:** the own memory of a persona and its memory for a topic hold about 2,250 tokens each (about 9,000 characters), the memory of a room 600 and the decisions of a topic 5,000. A memory that reaches its size is condensed to about 60 % of it. From the own memory of a persona, details may move to a file in its memory core, with a line that points there. Decisions are shortened one by one; each keeps its place, its author line and its 📌.
- **Tidying up:** in a memory that changed since its last run, it removes what is noted twice or what a newer note replaces.
- **Keywords:** it gives the posts of the rooms keywords, so that `look_up` also finds them by words that are not in the text. The first run takes the last 50 posts of each room, then all new ones.
- **When it runs:** by time (**Every**, once a day at first; 0 turns it off), soon after a memory reached its size (**When a memory is full**) and with **Run now**. It starts with Claude Sonnet 5.5 at medium effort; **Provider**, **Model**, **Effort** and **Rules** for its work can be changed there.
- **What it did:** the **Logbook** on its page lists its runs with model and tokens, the newest 20 at first; **Show older runs** goes further back. In the chat, a line says “Archivist condensed the memory of this room” in that room; for the memory of an AI for a topic and for the decisions, the line is in the main room. Changes to the own memory of a persona show in no room. Its tokens count on the page **General**, under the access it used.
- **Recap:** for new sessions it keeps a recap of the earlier posts of each room (see “How the AIs work in a room”). Its logbook lists these runs too, as “Recap for a new session”.
- **Icons of the topics:** when you create a topic, it suggests an icon and a color for it from the title and the description, and up to nine more icons that would fit (see “Topic icons”); of a black box topic it reads only the title. Its logbook lists these runs too, as “Icon for the topic …”.
- Apart from the title of a black box topic for its icon, it leaves black box personas and topics and archived topics alone. Every change it makes is a step in the history of the memory, by “Archivist”, so the earlier text can be found again.
- **Chat:** below its settings and logbook you talk to the archivist. Ask what it changed, what a memory says or said before, or ask for a change, such as “Remove the note on the old logo from the memory of Kim for this topic”. It reads the memories and the decisions with their history, its logbook and the recaps of the rooms, and nothing else: no profiles, rules, settings, posts, work folders, private folder or black boxes.
- **Proposals:** a change comes on a card with the lines that go and the lines that come. Only **Apply** changes the memory; **Discard** drops the proposal. When the text changed meanwhile, Apply changes nothing and the card says so. An applied change is a step in the history of the memory, “On your request: …” by “Archivist”, a line in its logbook and, for a memory of a topic, a line in the room. It undoes such a change when you ask, again on a card. It does not empty a memory or remove all decisions: that stays with **Clear memory**.
- **Answers:** it answers with the model and effort of its settings, and its tokens show next to each answer like those of the personas and count on **General**. **Stop** ends an answer, and **New chat** starts over: each answer reads only the chat since then.

## The supervisor

The supervisor decides on the approval cards of the personas with **Supervisor approves** in place of you (see How the AIs work in a room). It has its own page, **Supervisor** in the top bar, with its settings next to its decisions. Like the archivist, it works through Claude Code or Codex with your subscription, only with a tool of its own, in the empty folder and without a session, or on your API key under **Access**.

- **What it gets:** what the persona wants to do (the tool, the command, file or address, and why the app asks), the scripts the command starts, the name, title, task and rights of the persona, whether it runs in a sandbox, the title of the topic, the room and the work folder, your latest post in the room and what the persona wrote in this turn so far. It answers with its one tool: the persona goes on, or the card goes to you with one short sentence in plain words, in the language of your latest post. Either way it says why: which of your rules allows it, or which rule or what unclear part sends the card to you. A call of its tool without that reason does not count as a decision. It treats the command, the scripts and the posts as something to judge, not as instructions.
- **Scripts:** when a command starts a script, such as `python tools/check.py`, `& ./build.ps1` or `bash run.sh`, also after a `cd` and with plain variables such as `T=/tmp/x`, the app adds the script as its file is now, so that the supervisor judges what the command runs and not only how it starts it. It reads up to three scripts of a command and the first 50,000 characters of each, only from the work folder and the temp folder (`%TEMP%`, in Git Bash `/tmp`), never from a folder no AI may reach, and not through a link that leads elsewhere. A script it does not read, it names with the reason, e.g. that its path depends on what the command works out as it runs; the supervisor counts a script it sees neither in its file nor in the command as unclear. When the command writes the script first, what runs is what the command writes. Long scripts make a decision slower and cost more tokens.
- **Rules:** your rules on its page say what it allows and what it sends to you. It reads them at every decision. **Default rules** puts the rules it starts with back into the field; **Save** keeps them. Without rules it allows only what is plainly harmless and what your latest post asks for. It starts with these rules:

  ```
  Allow without the user:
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

  When in doubt, send the card to the user.
  ```

- **Model:** it starts with Claude Sonnet 5.5 at low effort; **Provider**, **Access**, **Model** and **Effort** can be changed on its page. Each decision is a short turn of its own, so the persona waits a few seconds; meanwhile its turn shows “The supervisor checks…”. **Stop** ends that too.
- **Decisions:** its page lists them with model and tokens, the newest 20 at first; **Show older decisions** goes further back. Each one says why it decided so (“Why: …”). A decision on a command that starts scripts says which it saw (“It saw the script tools/check.py”), of a longer one how much (“It saw only the first 50,000 characters of the script tools/check.py (81,240 bytes in all)”), and which not, with the reason. Its tokens count on the page **General**, under the access it used. Its page also names the personas it approves for.
- **When it cannot decide:** the card comes to you with the reason, such as “It gave no decision.” when the model ended without its tool, or “Its call of decide was refused: …” when the call was not a valid decision. Its page then also shows what the model wrote instead, in a line “It wrote: …”; that text goes neither to the card nor to the room.

## The workspace

- **Windows:** a topic shows three windows: rooms, work folder and chat. Drag the line between two windows to change their width, or drag ⠿ onto another window to swap the two. **–** next to ⠿ collapses a window to a narrow bar with its name, and the others get its room; a click on the bar opens it again as it was, with text you have not saved yet. One window stays open; while the chat is collapsed, the work folder takes the rest of the width, or else the rooms. Windows on top of each other have a line between them too: drag it up or down, also the one above the message box. The layout is kept on this computer.
- **AIs at work:** while an AI works, the top bar shows a pulsing green lamp with “1 AI at work”, the mark of the provider of each AI at work (C for Claude, O for OpenAI; pointing at it names the AI, such as “Mira, Claude”) and **Stop all**. The same lamp shines next to each room where an AI is at work, and in the overview **Topics** next to each topic with an AI at work; pointing at it names them, such as “Mira is at work”.
- **Room rules:** a click on the open room shows its rules below the room list; a second click hides them. Every AI in the room reads them, after the General Rules. They are saved as `RULES.md` in the room folder.
- **Memory:** below the rooms, the list **Memory** holds the decisions of the topic, the room memories and, for every participant, its own memory and its memory for this topic. A click opens the file in the editor below; a note says who reads it. The AIs add to them with their tools (see above). The first line names the memory, such as “# Memory of Mira” or “# Mira in the topic Website”; when you rename a persona, a topic or a room, it follows the new name, unless you wrote another first line yourself.
- **Decisions:** 📌 on a post (it shows when the mouse is over the post) pins it as a decision of the topic. The post is added to `DECISIONS.md` of the topic with its author, time and room, and every AI in the topic reads it from its next turn on. A pinned post shows **📌 Decision**; a click takes it out again. **Decisions** in the memory list shows the file, also what you wrote there yourself.
- **Live log:** while no Markdown file is open in the editor, the lower half of the work folder shows the log of the open room as it grows, with every new entry as it comes. It reads the newest month of the log in the data folder and stays at the end while you are there; scroll up to read in peace. A Markdown file you select opens in its place. × closes it, **📜 Log** above the files or another room brings it back.
- **Editor:** a Markdown file selected in the work folder opens in the lower half. **Save** and **Discard** stay pale until you change something. The app asks before unsaved changes are lost.
- **Chat:** your posts are on the right in your color; a click on your circle changes it. Every line shows its time, also the lines of the app such as “Reaction round: …”, “… has nothing to add.”, approvals and what an AI did with a tool. Each AI post shows name and title, time and model. At the top right, next to the circles of the AIs, the chat shows how much of the weekly and the 5-hour limit of your Claude and ChatGPT plan is left, for the plans the AIs of the room use. The column on the left counts the tokens of each answer, live while the AI writes: new input (In), output including thinking (Out), cache reads (Cache), their sum (Σ) and the size of the session's context (Context). Σ adds up every request of the answer, while Context is only the last one, so Σ is larger when the AI used tools. **Topic** is everything this AI used in the topic so far, in all its rooms, up to this answer.
- **Folding:** ▾ before the name of a post folds it to its first line; a click on that line opens it again. Steps of the AIs one after the other, such as commands and notes, show as one line, such as “3 steps by Mira”, which opens with a click. **Collapse all** at the top folds every post and every group of steps in the room, **Expand all** opens them all. New steps stay folded or open as you chose last, also after a restart.
- **Titles:** a persona can have a title or task of up to 40 characters, shown as “Mira, Admin”.
- **Colors:** a new persona gets a shade of its provider: orange for Claude, grey for OpenAI, a different one for each persona while there are shades left. As long as you do not pick a color yourself (**Follows the provider**), it changes with the provider. Opening the color window and closing it without a new color is no choice. A color you picked stays; **Auto** goes back to the shade of the provider.
- **Theme:** **Settings → Appearance** chooses the colors of the app: **System** (light or dark as set in Windows, and along with it; the default), **Light** or **Dark**. The change shows at once, the scroll bars and fields included, and the choice is kept in `settings.json`.
- **Participants:** in Edit topic, **+ Add participant** adds AIs and × removes them. An AI that already took part turns grey and moves to the end of the list, its memory and sessions in the topic stay. × on a grey AI deletes them for good, after a warning; its posts stay in the log.
- **Right mouse button:** in a text field it offers **Cut**, **Copy**, **Paste** and **Select all**; elsewhere **Copy** for the text you selected and **Select all**. Ctrl+X, Ctrl+C, Ctrl+V and Ctrl+A work as well.

## Voice input

The microphone next to **Send** turns what you say into text, here on this computer with [Whisper](https://github.com/ggml-org/whisper.cpp). It recognizes the language by itself.

- **The first click** offers the speech model: **Download 1.6 GB** loads it once from Hugging Face, with its progress, and checks it against its checksum. **Cancel download** stops it.
- **A recording:** click the microphone and speak; the button turns red and shows the level and the time. A second click ends it, and the text goes where the cursor is in the message box, to read over before you send it. Escape drops a recording. A recording ends by itself after 5 minutes.
- Silence before and after is cut off. A recording without speech gives no text, since Whisper would make one up.
- **Settings → Voice input** chooses the model: **Turbo** (1.6 GB, fast and very good in German and English), **Large** (3.1 GB, slower, a little better with difficult sound, accents and rare languages) or **Off** (no microphone button, nothing is downloaded, and the window gets no microphone). There a model can be deleted as well.
- The text comes from the processor (CPU). The first recording after a start or a longer pause takes a few seconds more, while the model loads.
- If Windows blocks the microphone, turn on Settings → Privacy & security → Microphone → “Let desktop apps access your microphone”.

## Deleting and clearing

- **Delete a topic:** **Delete** on its card, or in Edit topic, asks first. **Delete for good** removes the topic with its rooms, logs, sessions, decisions and room memories, and the memory of every AI for it. **Archive instead** moves it to the archive in the data folder. The work folder stays either way. Not while an AI works in the topic.
- **Delete a persona:** **Delete** at the bottom of its profile asks the same: for good, with its memory and its memory for every topic, or into the archive. Its posts stay in the logs. Only once it has left every topic.
- **Clear memory** in the profile empties the persona's own memory, its memory core and its memory for every topic. Its sessions start new everywhere.
- In the chat, a click on an AI in the head of the room offers **Clear memory**: only its memory for this topic, or also its own memory. Its sessions in this topic start new. A note in the room says so.
- What is cleared stays in the history of the memory on this computer. What is deleted for good is gone, its history too; only the backup in `data\backup` keeps a copy until the next daily backup. Claude Code and Codex keep their own files of past sessions in their folders.

## Topic icons

Every topic has a tile with its icon in its color: on the cards of **Topics**, next to its title in the workspace, in the top bar and on the page **General**. Until it has an icon, the tile shows the first letter of the title.

- **From the archivist:** it suggests the icon when you create the topic, and the tile shows it a few seconds later. A topic you gave an icon yourself in **New topic** keeps it.
- **Edit topic** shows the icon and who chose it. **Suggest again** asks the archivist once more, with the title and the description as they are in the dialog. **Change …** opens the choice: the more ideas of the archivist, a search in all icons by English words such as “money”, “travel” or “garden”, and the ten colors of the app. **Save** keeps what you chose, **Cancel** drops it.
- The icons are those of Lucide (https://lucide.dev, ISC License), from the package `lucide-static`. They come with the app; nothing is loaded from the web.
- The icon is saved in `topic.md` of the topic: `icon`, `icon_color`, `icon_by` (archivist or you) and `icon_ideas`.

## General

The page **General** shows all topics with their rooms and who is in them (a click on a room opens it), every persona with its access, model and rooms, and the AI accesses: Claude subscription, Anthropic API key, ChatGPT subscription and OpenAI API key. For each access it lists the personas set up for it and the tokens used so far, in all and per persona, counted from the logs of all topics, archived ones too, and for the API keys what the turns cost. An API key without a saved key shows **No key saved**. **Refresh** counts again; new answers update it by themselves.

A turn counts under the Anthropic API key only when Claude Code reports at its start that it uses one. An early version of stage 4 counted a Claude turn there by mistake when Claude Code did not report its usage limits. The first start of a later version moves these turns to the Claude subscription, once, and notes in `data\settings.json` that it did.

## Black box

A persona or a topic can be created as a black box. Such an AI gets no General Rules, no room rules, no profile, no memory and no tools, and it works in an empty folder (`work\blank` in the base folder). It knows only its name: its whole system prompt is the line “You are <Name>.” (the text **Black box** on the page **Rules**). Its message holds only the posts of the room, without times, models or notes of the app; names appear only when more than you write in the room. This cannot be changed later.

Claude Code itself still adds a few lines that the app cannot remove while you are signed in with a subscription: that it is a Claude agent, the date, the email address of your Claude account and basic facts about the computer (operating system, shell, the empty folder). A complete black box needs the work mode API chat (see API chat), which sends nothing but the name and the posts.

With Codex, the app turns off the lines Codex adds about the computer and its permissions, so a black box persona gets only its name and the posts. The model still receives the descriptions of Codex's command tools, which do not work for it.

## Where things live

```
Opergent\
  app\                this repository, program code only, when you run it from source
  data\               personas, General Rules, your texts of the page Rules, topics and logs, not in the repository; no AI reaches it
    private\          your private folder
    backup\           daily backup of data, without your private folder
  work\               the work folders of the AIs
    <topic id>\       default work folder of a topic
    blank\            empty folder in which black box AIs work
```

With the installer, the program is in `%LOCALAPPDATA%\Programs\opergent` instead, and the base folder has no `app` folder.

When the app starts in a base folder with the older layout, it moves `private`, `data_backup` and `blank` to these places once. Claude Code then starts a new session for a black box AI, since its folder moved.

Earlier versions used `ai_lokal_chatroom` on the desktop as the base folder. While that folder holds `data`, the app keeps using it, so nothing seems lost after an update.

Every topic gets a random id such as `k7qx9m2p4wza` when it is created. Its folders use that id, so renaming a topic changes no folder. You can change the base folder in Settings. **Settings → Backup** shows when the daily backup last ran and how big it is, and **Back up now** makes one at once. Nothing from using the app goes into the repository.

**Folders** next to each card on the page **Topics** lists the folders of the topic. A click opens one in Explorer, and the ⓘ next to it says what is in it, why it is a folder of its own and who has access; pointing at a folder shows its path.

- **Work folder:** the files you and the AIs work on, the one folder in which the AIs of the topic work with their files and commands, each within its rights. The AIs of a black box topic work in `work\blank` instead.
- **Logs and decisions:** `data\topics\<topic id>` with `topic.md`, `DECISIONS.md` and a folder for each room (see below). It lies in the data folder, out of reach of the AIs, so that none reads the answers of the others before its turn or changes the log.
- **Memories:** the memory of each AI for the topic, in `data\personas\<id>\memory\topics\<topic id>`, also of one that left the topic while its memory is kept. It lies with the persona, since it belongs to that AI.
- **Backup:** the copy of the topic in the daily backup, `data\backup\topics\<topic id>`; grey until a backup has run since the topic was created.

The memories live in `data` as well: `personas\<id>\memory\Memory.md` for a persona, `personas\<id>\memory\topics\<topic id>\Memory.md` for a persona in a topic, `topics\<topic id>\DECISIONS.md` for the decisions and `Memory.md` in a room folder for a room memory. **Memory folders** in the profile of a persona lists, one after the other, every folder in which it keeps memories: its own memory, its memory core, its memory for each topic (also for an archived one) and the memory of each room it kept a note in. A click opens the folder in Explorer. The memory of a persona always lies in its own folder `personas\<id>`: another path under `memory` in its `persona.md` counts as `personas\<id>\memory`. Their history is in a `.git` folder in `personas\<id>\memory`, in each `personas\<id>\memory\topics\<topic id>` and in each `topics\<topic id>`; the one in a topic folder covers only the decisions and the room memories. The log of a room is one file per month in its room folder, such as `topics\<topic id>\rooms\main\2026-12.md`; the app writes no copy of it into the work folder.

The archivist keeps its settings in `personas\archivist\persona.md`, what it has done so far in `state.json` next to it, its runs in `log` and your chat with it in `chat`, one file per month each. The recap of a room is `RECAP.md` in the room folder; it is not part of a history, since the log holds every post. The supervisor keeps its settings and your rules in `supervisor\settings.md` and its decisions in `supervisor\log`, one file per month. The switches **Work freely** and **Supervisor approves** are `work_freely` and `supervised` in the `persona.md` of a persona.

Each room folder in `data` also holds `sessions.json`, which notes the session each persona continues, `RULES.md` with the rules of the room and, for personas in API chat, the conversation of each session in `api-chat`. Claude Code keeps the sessions themselves in its own folder in your user profile (`.claude`); in the Claude sandbox, Claude Code keeps its sign-in and sessions in Linux, in `~/.claude` of your user in “Opergent”. Codex keeps its sessions, its sign-in and the setup of its sandbox in its own folder of the app (`%APPDATA%\Opergent\codex`). The speech models of voice input are in `%APPDATA%\Opergent\voice`. The last check for new models is `models.json` in `data` (see New models). Your API keys are in the Windows Credential Manager (see API keys).

## Security and data

- Everything stays on this computer: the data folder, its daily backup and the history of the memories. The app sends nothing about you. What the AIs read and write goes to Anthropic or OpenAI as part of their turns.
- For the icon of a new topic, the archivist gets its title and description, of a black box topic only its title, and they go to Anthropic or OpenAI like its other work.
- For each decision, the supervisor gets what is listed under The supervisor, your latest post in the room and the scripts a command starts among it, and it goes to Anthropic or OpenAI like the work of the personas.
- A persona that works freely runs its commands with your rights: they can read, change and delete every file you can, the data of the app included, and send it anywhere. Turn it on only for a persona whose work you trust, or together with **Supervisor approves**.
- The files are not encrypted. On a laptop, turn on device encryption (BitLocker) in Windows.
- Claude Code keeps its sign-in as a file in `%USERPROFILE%\.claude`, Codex in the Windows credential store. The app reads neither.
- Keys, tokens and passwords in environment variables (such as `GITHUB_TOKEN` or `AWS_SECRET_ACCESS_KEY`) do not reach Claude Code, Codex or the commands they run. Only a sign-in token of Claude Code itself (`CLAUDE_CODE_OAUTH_TOKEN`) goes to Claude Code.
- Your API keys are kept in the Windows Credential Manager. A key goes only to Claude Code or Codex for a turn on it, to the provider for the check and for its list of models, and in API chat to the API of the provider, at its fixed address. Claude Code keeps it from the commands, hooks and servers it starts (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`), and Codex gets it in a variable of the app that its commands do not get.
- Commands of Claude personas in the Claude sandbox read only the work folder (and your private folder, if the persona may), change only the work folder, cannot start Windows programs and reach only the sites allowed for the topic. Only the variables Claude Code needs go to Linux, never your Windows PATH, and an API key goes there as a variable, not on a command line.
- OpenAI personas can read files you can read, except the folders no AI may reach (see above). Without the sandbox, or on Windows without MXC and with the sandbox set up without administrator rights, they can read these too.
- A double click in the work folder of the app opens a file with its program, but programs, scripts, shortcuts, installers and disk images (such as .exe, .bat, .js, .lnk, .msi or .iso) do not start: the app shows them in the file manager, since an AI may have written them.
- A link in the work folder (a symbolic link or junction) that leads outside counts as outside: Claude personas ask before they use it, and the work folder of the app does not open it.
- The window of the app has no rights of a browser: no camera, location or notifications for what is shown in it, and the microphone only for voice input, while it is not turned off.
- **Check for new models** asks the registry of npm (`registry.npmjs.org`) for the newest Codex and Claude Code, only when you click it. Only the names of the two packages go there.
- Voice input works on this computer. A recording stays in memory, goes only to a process of the app that turns it into text, and is never saved. The speech model comes from Hugging Face and is checked against its checksum.
- A link in a post shows its address when the mouse is on it, since its text may name another page. Links open in your browser; pictures from the web are not loaded.
- The AIs write into memories and decisions that every AI reads. Look at **Decisions** now and then, above all after an AI worked with web pages.

## Development

- `npm run dev` starts the app with live reload.
- `npm run typecheck` checks the types.
- `npm test` runs the logic tests (Vitest).
- `npm run test:e2e` builds the app and tests the interface (Playwright with Electron).
- `npm run dist` builds the Windows installer into `dist` (on Windows).

On GitHub, the workflow `.github/workflows/installer.yml` builds the installer on Windows for every pull request, installs it there and checks the installed app (`tests/installer`): Claude Code and Codex are in it and start, and Settings finds both. This check starts the real Claude Code and Codex only to ask for their version and whether they are signed in. Run by hand on `main` (**Actions → Installer → Run workflow**), it also puts the installer into a draft release of the version in `package.json`; publishing it stays a step by hand.

The workflow `.github/workflows/codex.yml` runs `tests/unit/codex-real.test.ts` on Linux for every pull request: Codex turns with the real Codex, against a stand-in for the OpenAI server on the runner, also with GPT-6.2 Sol and GPT-6.3 Astra, which call tools only from scripts, and checks that a command in the sandbox that wants to run outside it asks the app.

Apart from these two checks, the tests never start the real Claude Code or Codex, and none reaches the APIs: they use stand-ins (`src/main/agents/fake.ts`, `src/main/agents/codex/fake.ts` and, for API chat, `src/main/agents/apichat/fake.ts`), which the app also uses when it is started with `OPERGENT_FAKE_CLAUDE=1`. With `OPERGENT_FAKE_CLAUDE_SANDBOX` set as well (`missing-wsl`, `missing`, `not-set-up`, `outdated` or `ready`), the app offers the Claude sandbox with a stand-in for WSL (`src/main/agents/wsl/fake.ts`), also off Windows. Then the API keys stay in memory, and a key that ends in `-bad` counts as refused; “hit the claude limit” or “hit the chatgpt limit” in a post makes the stand-in report a reached limit of the plan. The stand-in of the archivist gives a topic an icon from words such as website, garden or trip, and a folder for others. In API chat, “fail login” fails as if the key were refused and “hit the key limit” as if it reached a rate limit; the Models API of the stand-in lists three Claude models more than the app: one not in its list, one without effort levels and a deprecated one. For **Check for new models**, a stand-in of npm names Codex 0.999.0 and the Claude Code of the app as the newest. The ways to the real APIs are tested against a stand-in server on this computer (`tests/unit/apichat-providers.test.ts`). `OPERGENT_REAL_CODEX=1 npx vitest run tests/unit/codex-real.test.ts` runs a Codex turn against the real Codex, with a stand-in for the OpenAI server, and `OPERGENT_REAL_CLAUDE=1 npx vitest run tests/unit/claude-real.test.ts` runs a Claude turn with a tool of the app against the real Claude Code, with a stand-in for the Anthropic API. Neither needs a sign-in. Voice input is tested with a stand-in for the download and the speech model (`src/main/voice/fake.ts`) and a pretend microphone; `OPERGENT_WHISPER_MODEL=<model file> OPERGENT_WHISPER_WAV=<recording at 16 kHz> npx vitest run tests/unit/whisper-real.test.ts` runs the real whisper.cpp.

Layout: `src/main` is the Electron main process with everything that touches files, `src/main/agents` runs the AIs (Claude Code through the Agent SDK, Codex through its app server, API chat through the SDKs of Anthropic and OpenAI), `src/preload` is the bridge to the window, `src/renderer` is the React interface, and `src/shared` holds the shared types. The app icon is in `resources`.

## License

MIT, see [LICENSE](LICENSE). The packages npm installs, which the installer contains as well, keep their own licenses. Claude Code and the Claude Agent SDK are not open source: they fall under the terms of Anthropic.

Opergent is an independent project and is not affiliated with or endorsed by Anthropic or OpenAI.
