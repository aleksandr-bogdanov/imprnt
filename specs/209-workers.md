# Workers

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A **worker** is a throwaway helper agent. A chat starts one for **one job**, and the worker ends with it. `WK01` `WK04`
- Any chat on **any engine** can start a worker, and a worker runs on **any agent setup**. `WK02` `WK06`
- The worker's **result comes back to the chat** that started it. The chat tells the person what matters. `WK09` `WK10`
- **One line in the chat** shows each worker while it runs and how it ended. The person is **alerted at the end, always**: by the chat's answer, or by the Hub where the chat gives none. `WK37` `WK38`
- **Files the worker made for you are handed to its chat** before its own folder is removed, and the report says where they are now. A **failed or stopped** worker's files are handed over the same way, and its own folder is **kept 7 days**. `WK31` `WK32` `WK35`
- A person's request is the **permission**. A worker the chat **proposes by itself** starts only after a press of **Approve** ([`AP`](212-approve.md)). A worker that needs the person's answer or yes **asks with buttons** in its chat. `WK07` `WK34`
- On a **used-up plan**, a worker runs on its person's **fallback setup**, if they set one. `WK36`
- A person can **stop any worker on the Board**, also when its chat is asleep or busy. A worker that goes silent gets **a line in the chat** that points there. `WK33` `WK12`
- The **Board's Background tasks page** shows each live worker: its chat, task, setup, machine, cost and every command it ran. Finished workers sit in a **folded list**. `WK15` `WK16`

Words on this page:
- **Chat**: a person's conversation with their assistant. The worker's chat is the one that started it.
- **Worker**: a helper agent with no chat of its own. It gets one task and answers once.
- **Agent setup**: an engine, a model, its effort and who pays. Also called a preset (see [`EN`](207-engines-and-presets.md)).
- **Report**: the worker's final answer. It reaches the chat as a message of its own.
- **Own folder**: the folder on its machine where an agent works and where its engine keeps its files. A chat has one, and so does each worker.
- **Output file**: a file the worker names in its report as made for the job, for example a PDF.
- **Board**: the Hub's web page.

```mermaid
flowchart TD
  WK07{"`Did the person **ask for the work**?`"} -- no --> WK07b{"`The chat **proposes it** with **Approve** and **Withdraw**. Did the person press **Approve**?`"}
  WK07b -- no --> WK07c["`**Nothing starts**`"]
  WK07b -- yes --> WK05
  WK07 -- yes --> WK05{"`Can the **setup and machine** run now?`"}
  WK05 -- no --> WK05b["`**Refused**, naming what can run. Nothing starts`"]
  WK05 -- yes --> WK01["`A **fresh worker** starts in **its own folder**, named after its chat`"]
  WK01 --> WK11{"`Did the worker **finish**?`"}
  WK11 -- yes --> WK09["`Its **report reaches the chat**`"]
  WK11 -- no --> WK12["`It failed, or was **stopped** by its chat or **on the Board**. Ends with **one report that says why**. Never rerun by itself`"]
  WK12 --> WK35["`Its **files are copied** to the chat's own folder. The report says where`"]
  WK35 --> WK10
  WK35 --> WK14b["`Its own folder is **kept 7 days**, then removed`"]
  WK09 --> WK10["`The chat tells the person **what matters**`"]
  WK09 --> WK32["`Its **output files are copied** to the chat's own folder. The report says where`"]
  WK32 --> WK14["`**Files removed**. Name, report and commands kept`"]
```


> [!warning] Not true yet
> - `WK10` `WK14` `WK31`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - `WK32` a new run of a worker or a council seat while an earlier run's file is still waiting to be handed over replaces the folder that file came from: the earlier file never reaches the chat, and a later file of the same name can be handed over in its place.

## Where does it live, and how do I start it?

- **The Hub** owns workers: it starts them on a machine, removes their files, and shows them on the Board. No engine's own helpers run (see [`EN`](207-engines-and-presets.md)).
- **In a chat:** the person asks for work in plain words. The chat's model decides to hand it to a worker.
- **MCP:** the Hub's tool `hub_worker`, with `start`, `list` and `stop`. Only a chat's model uses it.
- **Board:** the Background tasks page and each worker's own page. They show, and the only control is **Stop** on a worker (`WK33`) or a council ([`CO38`](210-councils.md)).
- **CLI:** none.
- Council seats are workers too. Their rules are in [`CO`](210-councils.md).

## How does a worker start?

- A chat starts a worker with `hub_worker` **for one job**. The tool answers immediately, and the chat does not wait. ✅ `WK01`
- Chats on **Claude Code, Codex and OpenCode** start workers the same way. ✅ `WK02`
- Every worker is **fresh**: a new agent and a new conversation, never one an earlier job used. ✅ `WK03`
- A worker's name is **its chat's name**, a hyphen and a short word, for example "recipes-fern". It is **never used again**, also after its files are removed. ✅ `WK04`
- With **no setup named**, a worker runs on **its chat's own** preset and machine. ✅ `WK18`
- **If** the setup, model or machine named cannot run now, the start is **refused in plain words** that name what can run. ✅ `WK05`
- The chat may name **any agent setup**, model and machine the Hub has. ✅ `WK06`
- **If** the person asked for the work, that is the permission ([`X11`](000-everywhere.md)). A worker the chat **proposes by itself** is a question with **Approve** and **Withdraw** ([`AP`](212-approve.md)): it shows the task, the setup and the machine, and **only a press of Approve** starts it. The Hub checks the press, never the chat's instructions. ✅ `WK07`
- A chat **cannot start a job** in another chat's agent. To use that agent, the person goes to its chat. ✅ `WK08`
- A worker started from a report counts as **one hop** of the chain that started it (see [`AM`](211-agent-messages.md)). ✅ `WK29`

## How does the result come back?

- **When** the worker finishes, its **report reaches the chat** as a message of its own, and the chat answers it. ✅ `WK09`
- The chat tells the person **what matters, in its own words**. It never pastes the report. ⚠️ `WK10`
- **If** the worker fails or is stopped, the chat gets **one report that says why**. What the worker did stays. ✅ `WK12`
- **When** a worker fails or is stopped, its **files are copied** to its chat's own folder, on the chat's machine, as a finished worker's are (`WK32`), and its report names **where each file is now**. Its **own folder is kept** for the **Failed helper files kept** time (7 days by default), then removed (`WK14`). ✅ `WK35`
- **If** a worker shows **no output for 5 minutes**, or runs **30 minutes** on one attempt, the chat gets one line, the same as a council seat ([`CO17`](210-councils.md)). **Nothing stops.** The line points to **Stop** on the Board (`WK33`). ✅ `WK12`
- **If** a worker is cut off, it **ends as failed**. It never carries on by itself, unlike a chat (see [`CT`](206-cut-off-turn.md)). ✅ `WK20`
- The chat can **stop** its own worker. A worker that has not started ends immediately. ✅ `WK22`
- A person can stop any worker with its **Stop** button on the Board ([`BD52`](218-the-board.md)). It needs no agent, so it works while the chat's machine is asleep or the chat is busy. The worker stops as if its chat stopped it (`WK22`), and its report says it was stopped on the Board. Stop on an older job still stops that worker if it returned to Waiting or started another attempt; an already ended worker is never reported as newly stopped. ✅ `WK33`
- The chat's model is told the report is **not the person's words** and allows no action by itself. ✅ `WK13`

## How does the person see it run and end?

- **One line** in its chat shows each worker, on every platform: its name, its **state**, how long it runs, its setup and its task cut short. It is posted **without a sound**, also during quiet hours, and **edited in place**, a change of state at once and its time at the Edit pace ([`PC05`](202-progress.md)). It ends as **finished**, **failed** with the reason, or **stopped**, also after a restart of the Hub. ✅ `WK37`
- The line says what a worker **waits for**: its plan or login, the person's answer, or a machine that is off or offline. After the end it says that the chat is reading the report, until the answer is there. ✅ `WK37`
- **When** a worker ends, however it ends, the person is **alerted once**. The chat's **answer to the report** is that alert, and so is the line or question that takes a failed answer's place. ✅ `WK38`
- **If** no answer comes, the **Hub alerts with one line** of its own: when the chat's turn on the report ends with nothing, and immediately when something holds the chat that does not pass by itself, such as a used-up plan, a refused login, a pause or a machine that is off. A chat that is only busy answers when it is free. An answer that comes after the Hub's line is posted like any answer. ✅ `WK38`
- **If** the machine a worker runs on is off or offline for as long as **Report a silent worker after**, the chat gets one line that says so, in place of the silence line (`WK12`). How the worker ended follows once the machine is back. ✅ `WK38`
- The alerts wait for the end of **quiet hours** ([`X26`](000-everywhere.md)), make no sound in a mail chat, and in an archived chat wait for a reopen (`WK30`). A council's seats show in its status message instead ([`CO23`](210-councils.md)). With **Tidy status messages** off ([`X08`](000-everywhere.md)), the Hub posts no line it could not keep true, and the alerts stay. ✅ `WK37` `WK38`

## What does a worker have?

- A worker has the **same tools and connections** as its chat, and **no extra rights**. ✅ `WK11`
- A worker has **no chat and no channel**, and posts nothing itself: what its chat shows of it is the Hub's (`WK37`). ✅ `WK25`
- The person never talks to it, except to **press a button** on a question it asks (`WK34`). ✅ `WK25`
- **When** a worker needs the person's answer or yes, it asks with the Hub's **Ask tool** ([`AP21`](212-approve.md)): the question shows in **its chat's channel** with a button for each choice, and the press **comes back to the worker**. An action that needs a yes ([`X08`](000-everywhere.md)) runs only after that press, which **Hub code checks**, never the worker's word. Waiting for the press is **never a stall** ([`SR05`](215-self-repair.md)): it counts like a running tool, and the question waits as [`AP05`](212-approve.md) says. ✅ `WK34`
- A worker **cannot start** workers, councils or messages. ✅ `WK19`
- While a worker runs, its machine **keeps a slot** for its chat, so the chat still answers (see [`SL`](205-slots.md)). ✅ `WK23`
- A worker works in **its own folder** on the machine it runs on, never in its chat's folder. What it changes elsewhere, such as a vault note through Core's tool, stays when it ends. ⚠️ `WK31`
- **Before** a worker's files are removed, every **output file** its report names is **copied to its chat's own folder**, on the chat's machine, also when the worker ran on another machine. Transfers stream to disk without a Hub size ceiling. The report names **where each file is now**, so the chat can hand it on. Between machines, the receiver asks for the next bounded piece only after writing the previous piece; the sender reads no further until then. Both ends allow 60 seconds without progress, and no total file-size ceiling applies. ✅ `WK32`
- Each output file keeps **the run that made it**, so a new run of a worker or a council seat never takes over an earlier run's files that still wait to be handed over. 🔲 `WK32`
- **When** a worker ends, the Hub **removes its files**, as the **Delete finished workers' files** permission of [`X08`](000-everywhere.md) says. Its report, its commands, its cost and its chat's history stay. A failed or stopped worker's own folder goes after the Failed helper files kept time (`WK35`). ⚠️ `WK14`
- **If** a worker's engine, setup or machine fails, the Hub **never swaps** it for another. The report says why, so the chat can ask the person. An effort refusal ends the worker with the engine's refusal, the efforts the engine takes when it listed them, and the setting to change where the effort was chosen: the setup's effort, which for a worker that names no setup is its chat's preset's; the worker never waits for a setup change. The one exception is the fallback setup on a used-up plan (`WK36`). ✅ `WK26`
- **While** the plan a worker runs on is used up ([`LG14`](208-logins-and-usage.md)), the worker runs on **its chat's person's fallback setup** ([`EN32`](207-engines-and-presets.md)), if they set one, and the chat gets **one line** that says so. Without a fallback, it waits for the plan ([`LG16`](208-logins-and-usage.md)). ✅ `WK36`
- **When** its chat is deleted, the worker ends, and its records go with the chat (see [`CH`](204-chats.md)). ✅ `WK27`
- **When** its chat is archived, the worker **stops**, as if the chat stopped it (`WK22`): the Background tasks page shows it **Stopped**, and its report is the "Worker stopped" line, never a failure. The agent reads it after a reopen ([`CH17`](204-chats.md)). ✅ `WK30`

## What does the Board show?

- The **Background tasks page** is its own page, apart from Chats. It shows each worker with its **chat, task, setup, machine, state and cost**. ✅ `WK15`
- **Finished** workers are listed **apart from live ones**, each with its usage and its commands. ✅ `WK16`
- A **council seat** shows only inside its council ([`BD53`](218-the-board.md)), never as a worker of its own. ✅ `WK15`
- A worker's own page shows its **result**, every **command** it ran with input and output, and why it failed. ✅ `WK17`
- A provider's page counts each worker's usage: [`LG20`](208-logins-and-usage.md).

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)). The Hub writes no chat line of its own about a worker, except its one line (`WK37`), the alert where the chat gives none (`WK38`), the two silence lines (`WK12`), the fallback line (`WK36`) and a question the worker asks (`WK34`).

| When | The line | ID |
|---|---|---|
| Background tasks page, states | Waiting to start · Working · Done · Failed · Stopped | `WK15` |
| Database cannot be read | Could not load workers from the Hub database right now. | `WK15` |
| The chat proposes a worker ✅ | A worker is proposed: {task}, on {setup}, on {machine}. Buttons **✅ Approve** **❌ Withdraw** | `WK07` |
| Waiting to start ✅ | worker {name} waiting to start · {time} · {setup} · {task}[ · {why}] | `WK37` |
| Running ✅ | worker {name} running · {time} · {setup} · {task}[ · waiting for your answer, or: {machine} is off or offline] | `WK37` |
| Finished ✅ | worker {name} finished · {time} · {setup} · {task}[ · this chat is reading its report] | `WK37` |
| Failed ✅ | **Worker {name} failed.** {time} · {setup} · {task} · {reason}[ · this chat is reading its report] | `WK37` |
| Stopped ✅ | worker {name} stopped · {time} · {setup} · {task}[ · this chat is reading its report] | `WK37` |
| Ended, the chat's turn failed or said nothing ✅ | Worker {name} has ended, but this chat gave no answer about it: {reason}. Its result is on the Board, under Background tasks. | `WK38` |
| Ended, the chat is held ✅ | Worker {name} finished. *or* failed: {reason}. *or* was stopped. This chat cannot answer about it yet: {why}. | `WK38` |
| Ended, nothing came of the report ✅ | Worker {name} finished. *or* failed: {reason}. *or* was stopped. This chat gave no answer about it. Its result is on the Board, under Background tasks. | `WK38` |
| Its machine is off or offline ✅ | Worker {name}: its machine {machine} has been off or offline for {minutes} min, so it may have stopped. What became of it shows here once {machine} is back. | `WK38` |
| Worker stopped (result) | Worker {name} was stopped before it finished, so it has no result. What it had already done was not undone. Start a new worker if the job is still needed. | `WK12` |
| Worker stopped on the Board (result) ✅ | Worker {name} was stopped on the Board before it finished, so it has no result. What it had already done was not undone. Start a new worker if the job is still needed. | `WK33` |
| Worker failed (result) | Worker {name} failed before it finished, so it has no result: {reason}. What it had already done was not undone. Start a new worker if the job is still needed. | `WK12` |
| Output files handed over (in the report) ✅ | Files from worker {name}, now in this chat's folder: {files} | `WK32` |
| Files handed over, failed or stopped (in the report) ✅ | Files from worker {name}, now in this chat's folder: {files}. Its own folder on {machine} is kept until {date}. | `WK35` |
| A worker asks ✅ | Worker {name} asks: {question} Buttons: one per choice, or **✅ Approve** **❌ Withdraw** | `WK34` [`AP21`](212-approve.md) |
| On the fallback ✅ | Worker {name} runs on {fallback}, because the plan for {provider} is used up. | `WK36` |
| 5 silent minutes ✅ | Worker {name}: no output observed for {minutes} min. It is still running and nothing was stopped. Press **Stop** on the Board if you want it ended. | `WK12` |
| 30 minutes on one attempt ✅ | Worker {name} has been on its current attempt for {minutes} min. It is still running and nothing was stopped or rerun. Press **Stop** on the Board if you want it ended. | `WK12` |

<details><summary>Why a worker failed (the fixed list)</summary>

the job was refused before it started · its engine does not take the effort {effort} for model {model}[. It takes {efforts}]. Change how hard the setup thinks, under Settings, Agents · its session was interrupted and there is nobody to ask whether it should go on · its engine could not be started with this configuration on its machine · the chat that started it was deleted

A stop is no failure: a worker the chat or the Board stopped gets its own result line, "Worker stopped" or "Worker stopped on the Board".

</details>

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Agent setup | Which engine, model and effort the worker runs on, and who pays. | the chat's own setup | the chat names it when it starts the worker |
| Machine | Where the worker runs. | the chat's own machine | the chat names it when it starts the worker |
| Delete finished workers' files | Whether the Hub removes a worker's files when it ends ([`X08`](000-everywhere.md)). | on | setup and Board |
| Keep failed workers' files for ✅ | How long a failed or stopped worker's own folder is kept before it is removed (`WK35`). | 7 days | Board |
| Report a silent worker after ✅ | A worker with no output this long gets one line in its chat. Nothing stops (`WK12`). The same setting as a council seat's ([`CO17`](210-councils.md)). | 5 minutes | Board |
| Report a long attempt after ✅ | Posts a status note in chat if one attempt takes this long (`WK12`). The same setting as a council seat's ([`CO17`](210-councils.md)). | 30 minutes | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Ask a chat to "hand this to a worker". A new row shows on the Background tasks page with your chat's name at the front.
- Open the worker's page when it is done: the commands it ran are there.
- Let a chat propose a worker by itself and press **Withdraw**: nothing starts. Let it propose another and press **Approve**: the worker starts.
- Ask for a worker on a setup that does not exist: the chat says which setups exist, and nothing starts.
- Start a long worker, then archive its chat. The Background tasks page shows it stopped, and after a reopen the chat has its report.
- Ask a chat to have a worker on another machine make a PDF. When the worker ends, the PDF is in the chat's own folder on the chat's machine, the report names where, and the worker's own folder is gone.
- Start a long worker, put its chat's machine to sleep, and press **Stop** on the worker on the Board. The worker shows stopped, and once the machine wakes the chat has a report that says it was stopped on the Board.
- Start a worker that runs a few minutes. One line in the chat shows it running, with its time, and makes no sound. When it ends, the same line says finished, and the chat's answer makes the one sound.
- Restart the Hub while a worker runs: its line says failed and why, and you hear of it once.
- Pause the chat while its worker runs: at the end one line says the worker finished and that the chat is paused.
- Start a worker that waits 5 minutes with no output. The chat gets one line that points to **Stop** on the Board, and the worker keeps running.
- Let a worker finish and run a council. The worker shows among the finished workers with its usage and commands. The council's seats show only inside the council.
- Start a worker on another machine that writes a file, and press **Stop** on it on the Board before it finishes: the file is in the chat's own folder, the report names where, and the worker's own folder is still there. After 7 days it is gone.
- Ask a chat to have a worker tidy test notes, where one step deletes a note: the question shows in the chat with **Approve** and **Withdraw**. Press **Withdraw**: the note stays. Press **Approve** on the next one: the note is deleted, and the worker goes on.
- Set a fallback setup, use up the plan, and start a worker on that plan: it runs on the fallback, and the chat gets one line that says so.

<details><summary>Retired rules</summary>

- A worker starts only after the owner's approval reaction → the person's request is the permission, else one line asks (6 Oct)
- `/dispatch <agent> <task>` typed by a person → removed: a chat starts no job in another chat's agent (6 Oct)
- Workers are the engine's own helpers → Hub workers on every engine (6 Oct)
- A worker keeps running when its chat is archived → it stops, [`CH17`](204-chats.md) `WK30` (7 Nov)
- Worker lines on the Board in English → every line from the text catalog, in the household's language, [`X22`](000-everywhere.md) (29 Oct)
- Every worker, finished ones and council seats included, in one list, newest first → finished workers in a folded list, seats inside their council, `WK15` `WK16` (7 Nov)
- The Board only shows workers → it has a Stop button on each worker's card, `WK33` (7 Nov)
- The chat asks in one line before a worker it proposes → a press of Approve, checked by the Hub, `WK07` [`AP`](212-approve.md) (29 Nov)
- A worker whose engine fails to start 3 times ends as failed, `WK21` → removed: a failed start is a failure with its reason, `WK12` (29 Nov)
- A worker's name is never used again, `WK24` → part of `WK04` (29 Nov)
- A provider's page counts each worker's usage, `WK28` → [`LG20`](208-logins-and-usage.md) (29 Nov)
- The Workers page's columns, a folded Finished list, newest first, filters and a list of 100 → left to the design, not rules, `WK15` `WK16` (29 Nov)
- A failed or stopped worker's folder is removed when it ends → its files are copied to the chat as a finished worker's are, and its own folder is kept 7 days, `WK14` `WK35` (29 Nov)
- The person never talks to a worker → a worker asks with buttons in its chat's channel, and the press comes back to it, `WK25` `WK34` [`AP21`](212-approve.md) (29 Nov)
- The Hub never swaps a worker's setup → except to its person's fallback on a used-up plan, `WK26` `WK36` (29 Nov)
- A worker stopped by an archive reported as failed, because the chat was archived → reported as stopped, `WK30` (3 Dec)
- A worker whose effort the engine refused was always sent to the setup's effort → to the chat's own effort when it ran on it, with the efforts the engine takes, `WK26` (6 Dec)
- A worker refused on its chat's own effort was sent to that effort → chats have no effort of their own, so to the setup's, `WK26` [`EN03`](207-engines-and-presets.md) (22 Dec)
- A worker shows nothing in its chat while it runs → one line, edited in place, and an alert at its end, `WK25` `WK37` `WK38` (24 Dec)

</details>
