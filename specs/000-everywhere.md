# Everywhere

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- This page holds the rules for **every feature** of imprnt Core and of the Hub, **two products**: Core is the memory, the Hub is the household's chats. Feature pages cite these rules by ID and never repeat them.
- The product is built for **any household**: nothing tied to one setup or one model vendor, the person **chooses which AI to start with**, and the Hub runs **on a Raspberry Pi**, on a **cheap paid model on OpenRouter** too. `X01` `X12` `X13`
- **What a person sees** is short, true and plain: no ids, every line from the text catalog. `X03` `X07` `X18` `X19`
- **Failures are loud** and give the real reason. Nothing waits, falls back or clears itself in silence. `X04` `X05` `X06` `X09`
- The Hub does **only what the household allows** by itself. Anything bigger waits for **a yes on a button**. `X08` `X10`
- **Nothing grows without a limit** where growth would hurt: each such thing is named here, and its page sets the limit. `X25`
- **Every write to the vault is a commit**, Core's **Undo tool** reverts any of them, and writes around Core's tools are committed at the next tool call that writes. With the Hub each write shows as **one line with Undo**, and nobody's tool **edits another person's own notes**. `X31` `X32` `X36` `X37` `X39`
- A person's own **tool logins and keys** act **only on that person's own request**. `X43`

Words on this page:
- **Household**: the people who share one Hub, with their machines and chats.
- **Hub**: the household chat product: the program that runs the household's chats and their assistants, on top of Core. The **Board** is its web page.
- **imprnt Core** (Core): the persistent memory for agents. It keeps the vault, the person's notes as files in a git repository. A model reaches it only through its MCP tools. A person and programs use its typed commands (the CLI) for setup and scripts.
- **Undo tool**: Core's MCP tool that reverts an earlier save by its commit (`X37`).
- **What a person sees**: any text the Hub or Core shows a person on its own behalf: a chat line from the Hub, a Board page, a warning, a preview. A model's own answer in a chat is not part of it.
- **Text catalog**: the one place that holds every line the Hub and Core can show, with its translations.
- **Fold**: the part of a line that stays hidden until a person opens it.
- **Gap**: a step a person would need a command for, because the Hub has no button for it yet.
- **Engine**: the program that runs a model for a chat, such as Claude Code, Codex or OpenCode.
- **Main machine**: the machine that keeps the Hub's database and its settings.

> [!warning] Not true yet
> - `X43` approval without an open turn does not yet consistently retain the approving person at the Core gate.
> - `X13` Raspberry Pi acceptance requires a hardware run.
> - `X25` old chat history is opt-in. Some completed turns and Undo cards still retain unrelated history, and readable archives do not yet preserve every question outcome.
> - `X02` `X04` `X06` `X10` `X14` `X16` `X19` `X20` `X24` `X27` `X29` `X31` `X33` `X35` `X37` `X39` have tagged tests, but complete compliance with every clause remains unverified; the incomplete verification mark is retained.
> - `X03` that no line a person sees holds a command, a flag, a service name, an id or a path has tagged tests, but is not yet verified in full; gap lines and their count are done.
> - `X08` what the Hub posts, schedules and repairs by itself, and what needs a person's yes every time, have tagged tests, but complete compliance with every clause remains unverified; a permission that is off leaving its problem and warning instead is done.
> - `X08` not built: the Moved chats permission, since moving a chat is not built ([`MV`](220-move-a-chat.md)). The Board has no switch for it.

## Where does it live?

- Every page of imprnt Core and of the Hub. A feature page cites a rule here by its ID, for example `X03`.
- **Core's pages** are 100 to 109, and each ends with a section on what changes **with the Hub**: everything above it is Core alone. **The Hub's pages** are 200 to 226.
- This page covers both products. A rule that names the Hub, a chat line or the Board applies only with the Hub. Every other rule applies to Core alone too.
- A feature page owns only its own rules.
- **Pages state first principles.** They are evergreen and readable by anyone: no dates of talks, no quotes, no bugs. A bug is a place where the code breaks a rule, and it lives in its ticket. 📐 `X28`

## Who is it built for?

- **Nothing is hard-coded** to one household: machine names, people, languages and providers come from the setup. ✅ `X01`
- **Every number is a setting**, and its default is good enough to leave alone. ⚠️ `X02`
- **Core runs on macOS, Linux and Windows**, and a vault moves between them. So every name Core gives a file or folder is one all three can hold: no `< > : " / \ | ? *` or control character in it, no dot or space at its end, and none of the names Windows reserves, such as `CON` or `NUL`. A name the person gave a file stays as it is. ✅ `X41`
- **No feature needs one model vendor.** A feature works on every engine the Hub ships a driver for: Claude Code, Codex and OpenCode. ✅ `X12`
- **The person chooses which AI a new household starts with**: a Claude subscription, a ChatGPT subscription, or an OpenRouter key from an account with credit. The install recommends none and has no default for it ([`IH07`](200-install-hub.md)). The choice is the household's default agent setup, and the household changes it on the Board. ✅ `X13`
- Each choice starts on **one model the release names**: Claude Code's opus, Codex's gpt-6.1-sol, or DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash`) on OpenRouter. Each release may name a newer one for new households. Free models are never one of them. ✅ `X13`
- **Every feature works on the OpenRouter choice**, and nothing needs a Claude or ChatGPT subscription. The Hub runs on a Raspberry Pi. ⚠️ `X13`
- **All people are equal.** An agent reads every person's files as its own, and nothing hides them. It writes only its own person's notes and the shared zone ([`SZ`](221-shared-zone.md), `X36`). Each Discord person has their own server, with one household bot invited into each; General, Chats and Archive live there. People in separate servers do not see each other's channels. Sharing a server is allowed. Telegram keeps each person's private chat with the one bot. There are no admin roles: a problem that affects the whole Hub shows to everyone. ✅ `X15`
- **The Hub keeps only its own things**: the vaults, the shared zone, the chats and its own settings. Whatever else is on a machine is not the Hub's: it never syncs, backs up, copies, checks or moves it. Inside a vault, everything is the vault's, whatever a file holds. ✅ `X42`
- The Board has **no sign-in**. Anyone on the household's network can open it and change settings. ✅ `X30`

## What may a person see?

- **No line** a person sees holds a command, a flag, the name of a background service, an id or a file path, the fold included. CLI output is exempt, because its reader is at the CLI already. The Board’s exact certificate-access repair command ([`LG30`](208-logins-and-usage.md)) is also exempt; that line still counts as a gap. ⚠️ `X03`
- **Core's tools show nothing to a person by themselves.** They answer the model, which tells the person in its own words. The CLI prints the same answer, exempt as above.
- **When** a step has no button yet, the line says in plain words what cannot be done from here, and the Hub **records it as a gap**: the line is marked as a gap line in the text catalog, and showing it adds one to the Board's gap count. Showings while the database is down are kept locally and counted when it returns. An empty or unreadable local batch is skipped and reported in the log once per check, never on each page a person opens; failure to save a showing never prevents the page or check from completing. ✅ `X03`
- A warning is **one short line**: what is wrong and the one thing to do. Detail sits in the fold. ✅ `X07`
- **After install, a person controls the Hub only through the Board, the chats and the Mac app.** The Mac app does exactly what the Board does, through the Board's own API ([`BD61`](218-the-board.md)), and on the Mac it runs on it also starts, stops and restarts the Hub's own programs and shows their logs ([`MA20`](223-mac-app.md)). The one exception is the Board's own address, which the Hub needs before the Board can start. A problem that needs a person somewhere else is a gap. ⚠️ `X16`
- **Every line comes from the text catalog**, which has its own rules, kept with the catalog: words that never appear, and a label on every number. A share says how much is used and how much is left. A check fails on a catalog line with a banned word, and on any line shown from outside the catalog, including words assigned to a named variable. ✅ `X18`
- **Every line is English**: the Board, the chats, alerts and the CLI. ✅ `X22`
- The Board shows **only what is true**. A guess, an example or an old state never shows as current fact: every value, including each local warning, shows when it was read, and one older than its page's limit says "as of {time}". ⚠️ `X19`
- A key, token or password **never shows unasked**: not on the Board, in a chat line, in a log or in a backup's listing. A person who asks for it gets it, and what stands in a mail of their own is shown to them as it was sent (`ML56`). A refused setting explains the valid choice without repeating the rejected value or an unknown setting name. ⚠️ `X27`

## What happens when something waits or fails?

- **Every wait says why**, where the person waits. ⚠️ `X04`
- A failure shows its **real reason**, from a fixed list of reasons that each feature page names. A model that is no longer offered fails loudly on the first message that needs it. ✅ `X05`
- **Every error is loud.** A warning goes only when code sees its cause is gone, and its going is written to the Board's history. **No warning goes on a timer, a restart or a dismissal**, except a warning whose cause code can never see go, which a person marks **Seen** ([`BD23`](218-the-board.md)). ⚠️ `X06`
- **Nothing happens implicitly**: no silent fallback to another model, machine or setting, and no silent rerun. ✅ `X09`
- **Everything the Hub does is logged at a standard level**: debug, info, warning or error. The household picks the level for the logs and the Board's history, on the Board. Warnings and alerts always show; their on and off is `X08`'s, never the log level. ⚠️ `X29`

## What does the Hub do by itself?

- The Hub posts by itself **only the alerts and reports a feature page lists**, for example the backup alert or the morning digest. Each has its own on and off on its page. ⚠️ `X08`
- **General gets only what needs the person and cannot wait**, such as the alarm when an unknown account writes to the bot. Every other warning stays on the Board. ✅ `X40`
- The Hub runs by itself **only the scheduled jobs a feature page lists**, such as the daily harvest, the daily backup and the watchers. Each has its own on and off on its page. ⚠️ `X08`
- Besides those, the Hub does by itself **only these repairs and Vault Maintenance**. Each is a **permission** the household switches on or off, at setup and on the Board. ⚠️ `X08`

| Permission | What the Hub does | Default |
|---|---|---|
| Restart the Hub's programs | Start, stop or remove its own programs on a machine when they are in the wrong state | on |
| Stop replies that hang | Restart a stuck chat, reply or voice note. The Hub never sends a message again once it knows the message landed. A post whose landing is unknown may show twice, and the chat line says so | on |
| Tidy status messages | Edit or remove its own status lines, to keep them current | on |
| Download failed files again | Fetch a voice note again when the first fetch failed | on |
| Replace missing parts | Run its own install step again for Grafana, or create a vault copy, zone copy or database that is missing. It never replaces one that exists ([`SR08`](215-self-repair.md)) | on |
| Retry failed backups | Run a failed backup again | on |
| Stop chats over their limit | Stop a chat that is over its memory limit | on |
| Delete finished workers' files | Remove a worker's or a council seat's files when it ends. A failed or stopped worker's own folder is kept 7 days first ([`WK35`](209-workers.md)) | on |
| Moved chats 🔲 | Remove a moved chat's engine files from the old machine after its first answer on the new one ([`MV36`](220-move-a-chat.md)) | on |
| Move old messages to backups | Move finished history older than Live history (90 days by default, [`CH`](204-chats.md)) out of the live database after a successful backup (`X25`) | off |
| Keep notes in sync | Keep the vault the same on every machine | on |
| Compaction | Compact a chat when its compaction setting says so ([`CH49`](204-chats.md)) | on |

- **These need a person's yes on a button, every time:** sending anything to someone outside the household, deleting a person's message, note or chat, changing a setting or a chat's setup, and spending money. With that yes, the Hub may do any of them. ⚠️ `X08`
  - **Sending outside** means anything a person outside the household receives, through any tool. Reading is not sending.
  - **Spending money** means a new charge beyond a plan or key the household already set up: a purchase, a top-up, a subscription, or moving a chat to a paid setup. Turns on a setup the household chose are not it.
  - **Changing a setting** means changing a row of any page's settings table. The Hub's own records are not settings.
- **When** a permission is off, the Hub leaves that problem as it is and warns instead. ✅ `X08`

## What are quiet hours?

- During a person's **quiet hours**, set on the Board, the Hub sends them **only answers** to their own messages and messages of a type they marked **important**. No type is important by default. ✅ `X26`
- The Hub **holds every other message**, and sends the held messages **one by one, unchanged**, when quiet hours end. ✅ `X26`

## How does a person say yes?

- **In Core alone, a yes is the person's explicit answer** in plain words, which the agent reads and passes to the tool. **With the Hub, a yes is always a button**: **Approve** on a question with one choice, next to **Withdraw** ([`AP`](212-approve.md)), and a button for each choice on a question with more than one, never typed words and no typed commands. ⚠️ `X10`
- **A person's request is the permission**, except for a new chat and the things in `X08` that need a yes: those get a preview and a yes even when the person asked in words. In Core alone, a note the person asked to remove goes on that request, and the Undo tool brings it back; a document waits for their yes ([`DC12`](106-documents.md)). An agent's own idea always asks. ✅ `X11`
- **One approval is one message**: the preview, its details behind a fold, and its buttons all sit in it. Two actions are two messages and two approvals. ⚠️ `X24`

## How do messages and knowledge stay safe?

- A message is **on disk before** the Hub reports it as received. An agent hands text or a file to the Hub, and **only Hub code posts it** to a platform, after it is on disk. ⚠️ `X14`
- **A fact a person stated, in a note's body, changes only through a save**: a changed fact replaces its line, git keeps the old one, and the Undo tool brings it back. The Vault Rules tell the model never to change a fact a person stated without telling them. ✅ `X17`
- **Frontmatter holds the note's current state** and what a reader needs to decide whether to open the note, such as its summary or a medicine's current dose. A thing's `status` holds its tracked state, such as a dose, a balance or a renewal date. It stays lean, code and a model may rewrite it, and its history is in the body and in git. ✅ `X17`
- **The vault is a git repository.** Every change to it, a deletion too, is a commit, so any change to what git keeps can be rolled back while the git history holds its commit: after a restore from an older backup, or a rewrite of the history, a later commit is gone. A binary in `files/` is outside git, and one that the 30-day sweep removed cannot come back (`X37`). ⚠️ `X31`
- **Core's Undo tool** undoes any earlier save by its commit while the git history holds that commit, not only the last one, and the undo is itself a commit. The commit that made the vault is no change it undoes, and a harvest or a Vault Maintenance run is undone by its own saves, not by the commit that joined them. Undo still works when the settings file does not parse, so a bad hand edit there can be undone. In Core alone a person asks in words, such as "undo the dentist change from yesterday". In a Hub chat the Undo button on a turn's line uses the same tool. Undo of a delete older than the 30-day sweep ([`VU37`](109-vault-maintenance.md)) brings back the record but not the swept file (`X31`), and Vault Check reports the file as missing ([`VC39`](103-vault-check.md)). ⚠️ `X37`
- **When** a person changes a request mid-way, the agent lists what it already changed and offers Undo. It **never reverts by itself**. ✅ `X38`
- **Writes made around Core's tools**, such as a direct file write or a script, are not blocked. **Every Core tool call that writes first commits** every change made since the last commit, as one commit marked as written outside the Save tool, and runs the Save tool's checks on it ([`IG`](101-save-a-note.md)). The changes that break a check are then listed with the reason and Undo, which reverts that commit, for the agent to fix in the same turn. Search and opening a note write nothing, so they commit nothing either ([`RC15`](102-find-a-note.md)). Git ignores `files/`, so a change there is seen by comparing the files with the fingerprints the records name. ⚠️ `X39`
- **After every turn that wrote the vault**, the Hub commits that turn's changes and runs Vault Check before and after the turn. The chat gets **one message** from code, never from the model: a line for each note, new, saved to or removed, by its readable title, with **shared** marked when it is in the shared zone, and every new problem the check found **in what this turn wrote**, such as a link to a person who has no note, never one another chat brought meanwhile. It has one plain button, **Show changes**. That opens the changes **in the same message**: **only what differs**, in the note's own words, a sentence a line, with what went struck through beside what came, such as "Dose: ~~50 mg~~ **75 mg**". What the message has no room for is counted in its last line. Under it are **Hide**, which folds it back, and **Undo**, which reverts that turn's commits with the Undo tool (`X37`). ✅ `X32`
- **The line with Undo always stays in the chat**, for a turn, a harvest, Vault Maintenance or any other write to the vault. A report or notification setting on any page **only silences the alert**: the line the line is posted without a notification, never left out. A turn's line comes **without a sound** too, since its answer has just made one, unless it names a new problem. ✅ `X32`
- The check finds a note of the wrong shape, not a wrong fact. A wrong fact shows only in that line, to the person who reads it. `X32`
- **No tool ever edits another person's own notes**: no person's chat, agent, harvest, Vault Maintenance or sync. Reading stays open to everyone (`X15`). A person shares a note by putting it in the shared zone ([`SZ`](221-shared-zone.md)). ✅ `X36`
- **A person's own logins and keys act only on that person's own request.** Whatever a person's own tool login or key can do, such as sending mail as them, reading their calendar, or any other tool now or later, happens **only in that person's own turns**. A turn that continues their own request, such as the reply to their errand landing back in their chat ([`AM11`](211-agent-messages.md)), and work they set up for themselves, such as their own harvest or their own watcher, count as theirs. Only a turn **another person** started, through a message from another person's chat or, on a platform that permits shared chats, in their chat ([`AM`](211-agent-messages.md)), runs without the person's own logins and keys. This is about **acting as a person**, never about who pays: the plan or key a chat's model runs on is its agent setup ([`EN`](207-engines-and-presets.md)). There is no list of who may use what. A destructive Core call's yes passes without asking only in the open turn that answers **the chat's own person's own message**, or a carry-on of that message after a cut-off, and only while the chat's session holds no mail text (`ML41`). Every other context asks the chat's person first: another household person's message in the chat, another chat's agent's message, an errand or its reply, a worker report, council news, a starting brief, background work, a **Fix with agent** run (the yes on its plan covers no removal), a handover, a turn whose engine outlived a Hub restart, a kept session between turns, and no open turn. Every call belongs to **the turn of the engine making the call**: a person's own logins and keys, a worker it starts, a council it starts or stops, a message it sends and this pass all follow that turn's asker. Another turn running in the same chat at the same time, such as a **Fix with agent** beside a person's message, lends it nothing and borrows nothing from it. A call whose engine has no open turn acts for no one. ⚠️ `X43`
- **A model reaches the vault only through Core's MCP tools.** A chat's model has no imprnt command on its path, so it cannot reach for it. A person uses the CLI to set up imprnt, and scripts use it too. ⚠️ `X33`
- **One cause, one line.** When one problem touches many chats, such as Discord being unreachable, each person is told **once**, in a line that names every chat it touches. ⚠️ `X35`
- For a vault job, the Hub **starts Core's own machinery**, never a copy of it. A harvest, for example, runs Core's own Harvest and Vault Check, never a Hub version of them. Hub and Core never share a feature. The Hub also **never runs its own model loop**: each engine keeps its own loop of model and tool calls ([`EN`](207-engines-and-presets.md)). ⚠️ `X20`
- **No personal data** goes into the repo or the specs: no names, no quotes, no household data. **The repo** is imprnt's source-code repository, never a vault. ✅ `X21`

## What must not grow without a limit?

- These never grow without a limit, and each one's page sets it: ⚠️ `X25`
  - a chat's conversation ([`CH`](204-chats.md), compaction)
  - the chat history the Hub keeps in its database: **Move messages older than** ([`CH`](204-chats.md)) is **90 days** by default when **Move old messages to backups** is on. That permission is **off by default**; while off, live history keeps growing. When on, finished history moves into the **chats archive** ([`BK03`](214-backup.md)) before its text leaves the live database. Recent context, unfinished work and talk not yet harvested stay live. The Board can read a retained copy; history leaves with the last backup copy that holds it. ⚠️
  - the logs on every machine
  - backup copies ([`BK12`](214-backup.md))
  - the instructions every chat reads when it starts
  - the Board's history
- Notes are not on this list. A person compacts a note by asking.

## Settings

These belong to no one feature page. Every other setting is on its feature page.

| Setting | What it does | Default | Where |
|---|---|---|---|
| Household name 🔲 | What the Board and the Hub's lines call the household. | set at install | Board |
| Time zone | The time every line and the Board show. | the main machine's time zone | Board |
| Default machine ✅ | Where a new chat runs when nobody names a machine. A person's own default wins ([`CH06`](204-chats.md)). | set at install | Board |
| Default agent setup | The agent setup a new chat uses when nobody names one. A person's own default wins ([`CH06`](204-chats.md)). | none: the person chooses it at the install, `X13` | install, Board |
| Hub permissions | What the Hub may do by itself (`X08`). | as in the table above | setup and Board |
| Log detail | How much the logs and the Board's history record (`X29`). | info | Board |
| Quiet hours ✅ | When the Hub holds messages that are not answers and not important (`X26`). | none | each person, Board |

## Acceptance tests

The build turns each of these into an automated test.

- Open any Board page and any warning: is there an id, a command or a file path? There should be none except the specified certificate-access repair command.
- Read three warnings: does each one say what is wrong and what to do, in one line?
- Pick any number on the Board: does it say what it counts?
- Switch off one permission on the Board, then cause that problem: the Hub leaves it and warns instead.
- Set a chat to a model that does not exist and send it a message: it fails with that reason, and no other model answers.
- Install on a fresh Raspberry Pi with an OpenRouter key from an account with credit and no Claude or ChatGPT subscription: the first message in General gets an answer.
- Stop a machine: the Board shows the time of its last reading.
- Show a line that has no button yet: the Board's gap count goes up by one.
- Ask a chat to save something: one line names the notes it wrote, with an Undo button. Press it: the vault is as it was before the turn.
- Without the Hub, save a note one day and another note the next day, then ask the agent to undo the first save: that note is as it was, the second is unchanged, and the git log shows the undo as a new commit.
- Delete a document's card, let the 30-day sweep remove its file, then undo the delete: the card is back, the file is not, and Vault Check reports the file as missing.
- Ask a chat to rename three notes, and change the request after the first rename: the agent lists the renamed note and offers Undo, and the note stays renamed until the person asks for the undo.
- Write a note with a script, around the Save tool, then call any Core tool: the note is committed, marked as written outside the Save tool. Write a note with a broken link the same way: it is committed too, the next tool's answer lists it with the reason and Undo, and Undo reverts that commit.
- Cause a warning that can wait, such as Core on one machine being older than the Vault Rules ([`RL11`](107-rules.md)): it shows on the Board, and General gets nothing. Write to the bot from an account that is not a person's: General gets the alarm.
- Tell a chat a medicine's new dose and press **Show changes** on its line: the same message opens with the dose, the old value struck through beside the new. Press **Hide**: it folds back.
- Switch off the harvest's report alert, then let the 3:00 harvest save a note: its line with Undo is in the chat, posted without a notification.
- Remove a shared note that another person's own note links: nothing in that person's own notes changes until their own Vault Maintenance runs.
- Set quiet hours that start now, and switch off a machine: the alert comes when quiet hours end, not before. A question you ask during quiet hours is answered as usual.
- Sign a test mail tool in for one person. Let a second person write in that person's chat, and have the second person's chat message it, each asking to send a mail: neither turn has the mail tool. The first person asks the same: the mail goes after their yes. The first person asks their chat to get a time from the second person's chat and mail it: the reply's turn in their chat has the mail tool.

<details><summary>Retired rules</summary>

- `X17` a changed fact marks the old line as superseded → it replaces the line, and git keeps the old one (15 Dec)
- `X11` in Core alone, removing a note waits for a yes on its preview → it goes on the person's request, and Undo brings it back (15 Dec)

- [`SR28`](215-self-repair.md) no command, flag, unit or path in a line → `X03` (15 Oct)
- [`HV23`](104-harvest.md) a banned word in a harvest line → `X18` (15 Oct)
- `X08` code fixes what it can by itself → the Hub does only the actions on its permission list (29 Oct)
- `X18` a list of banned words → the text catalog with its own rules (29 Oct)
- `X22` chat lines in the person's language, Board lines in English → every line ready for other languages (29 Oct)
- `X22` every line ready for other languages, a Language and a Region setting → every line English, no language settings (18 Dec)
- `X34` every Discord and Telegram feature tested end to end on throwaway servers and bots → removed (18 Dec)
- `X16` no line sends a person to a settings file → the Board and the chats are the only controls (29 Oct)
- `X16` the Board and the chats are the only controls → the Board, the chats and the Mac app, which does what the Board does (19 Dec)
- `X23` a CLI command and its MCP tool give the same answer → a model uses only MCP, `X33` (31 Oct)
- `X32` a feature's report setting could leave out the save line → the line with Undo always stays, and the setting only silences the alert (7 Nov)
- `X10` a yes on a question with one choice is the approving reaction → an Approve button, next to Withdraw, [`AP01`](212-approve.md) (8 Nov)
- `X25` the timemachine's snapshots → every save is a commit, and whatever is uncommitted is committed before a turn or a save, `X39` (9 Nov)
- `X10` a yes is always a button → in Core alone the person's explicit answer, which the agent passes to the tool, and a button with the Hub (10 Nov)
- `X31` `X37` any change can be rolled back, and Undo undoes any save → any change to what git keeps, and a binary the 30-day sweep removed cannot come back (10 Nov)
- `X39` the clean changes are committed and the broken ones listed → every change is committed, and the broken ones are listed with an Undo that reverts that commit (10 Nov)
- `X39` every Core tool call commits writes made around it → every call that writes, and search and opening a note stay without writes (12 Nov)
- Trimmed to behaviour: the "Not true yet" lines true only before Core was built, and its "no test" lines for rules Core now tests; the list of page numbers and the pointers to [`MV`](220-move-a-chat.md) and [`PL`](222-instructions.md); the swept binary said once, in `X31`; the unwritten page for marking a message type important; `X26`'s four lines in two, and `X32`'s Show changes joined to its first line (29 Nov)
- The Install steps permission runs the install step again for a vault copy or the database → it only creates what is missing and never replaces a copy that exists, [`SR08`](215-self-repair.md) (29 Nov)
- The Finished helpers permission removes every worker's files when it ends → a failed or stopped worker's own folder is kept 7 days first, [`WK35`](209-workers.md) (29 Nov)
- A Network permission that restarts a machine's network → removed: the Hub has no admin rights to do it, `X08` (3 Dec)
- `X32` the save line said changed, in your notes and how many words were taken out, had Undo, Show changes and Withdraw, and Show changes posted the whole old and new values as a new message → the note's title and the shared mark, one Show changes button, and only what differs in the same message, with Hide and Undo (25 Dec)
- `X36` each person's own Vault Maintenance turns dead links to a removed shared note into plain words → they stay broken links, which Vault Check reports (19 Dec)
- `X13` every household starts on DeepSeek V4.1 Flash on OpenRouter → the person chooses a Claude subscription, a ChatGPT subscription or an OpenRouter key (1 Jan)

</details>
