# Grafana

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- **Grafana** is the Hub's chart program. It shows **everything over time** on **16 dashboards**: answer times, spending, plans, harvests, setup changes, warnings, self-repair, workers, queueing, sync and backup, each machine's health, delivery, approvals, engines and **each chat's log**. `GF06`
- It is **part of every Hub**: the Hub installs, starts, updates and checks it on the **main machine**, in **Docker**, which onboarding installs after a yes. **Next to another Grafana**, the Hub's own runs on its own port and never touches the other. `GF01` `GF16`
- It reads **every table with household data** and shows **names, never ids**. `GF03` `GF07`
- **Answer times** come from the Hub's **stamps** and count from **when the person sent the message**, so a message that waited overnight never looks fast, and one never answered counts as slow. `GF11` [`MS06`](201-message.md)
- The charts **keep their numbers** when older chat history moves to the backups. `GF18`
- The **Board shows its charts** inside its own pages. `GF09`
- People **curate the dashboards**. The Hub **never overwrites** a dashboard somebody changed. Grafana reads **fixed views** that keep their shape across versions, and after **every update** each dashboard's queries run once. A new version of a dashboard somebody changed is **asked once** on the Board. `GF04` `GF20` `GF21` `GF22`

Words on this page:
- **Dashboard**: one Grafana page of charts and tables. **Panel**: one chart or table on it.
- **Main machine**: the one machine that holds the Hub's database. **Board**: the Hub's web page.
- **Tailscale**: the private network that joins the household's machines, which the Hub needs ([`IH25`](200-install-hub.md)). Nothing outside it reaches Grafana.
- **Stamp**: a time the Hub writes when a message reaches a step, such as received or delivered ([`MS04`](201-message.md)).
- **p95, p99**: the wait that 95 or 99 of 100 answers stay under.
- **Docker**: a program that runs other programs in sealed boxes, called containers. Grafana runs in 2 of them.

```mermaid
flowchart TD
  GF01["`The **hub install** on the main machine`"] --> GF01q{"`Is **Docker** on the main machine?`"}
  GF01q -- no --> GF01b["`Onboarding **offers to install Docker** and waits for a yes`"] --> GF01q
  GF01q -- yes --> GF16{"`Does a **Grafana the hub did not start** run there?`"}
  GF16 -- yes --> GF16b["`The hub's own runs **next to it**, under its own name, on the **next free port**. One line says so`"] --> GF04
  GF16 -- no --> GF04{"`Did somebody **change** this dashboard?`"}
  GF04 -- yes --> GF22q{"`Does an update bring a **new version** of it?`"}
  GF22q -- yes --> GF22["`The Board **asks once**: keep yours as a copy and install the new one, **Yes** or **No**`"] --> GF04b
  GF22q -- no --> GF04b["`**Kept** as it is`"]
  GF04 -- no --> GF04c["`The hub writes **its own version**`"]
  GF04b --> GF02{"`Does the request come over **Tailscale**, under Grafana's own name?`"}
  GF04c --> GF02
  GF02 -- no --> GF02b["`**Refused**`"]
  GF02 -- yes --> GF09["`Dashboards in Grafana and **framed in the Board**`"]
  GF09 --> GF17{"`Does the check find a **difference** from the settings?`"}
  GF17 -- yes --> GF17b["`**1 warning** on the Board. Self-repair runs the install step`"]
  GF17 -- no --> GF17c["`Nothing to do`"]
  GF23q{"`Is **Docker** running on the main machine?`"} -- no --> GF23["`**1 warning**: dashboards are down. No repair runs`"]
```


> [!note] History storage
> Old chat history is opt-in. The mover and moved-message links are implemented; chart facts remain available for Chart history. Remaining retention and transcript defects are listed with [`X25`](000-everywhere.md).

> [!warning] Not true yet
> - `GF01` `GF05` `GF17`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - Table rows or settings marked for `GF02` `GF16` are not yet verified in full.
> - `GF14` an update renews Grafana's database grants in two steps, every table first and the excluded ones taken back after, so for a moment, and for good when the update is cut between them, Grafana can read a sign-in in progress with its link and code. Repair looks only for missing grants, never for extra ones.

## Where does it live?

- **The Hub** installs, starts, updates and checks Grafana on the main machine. Grafana reads the database through **1 read-only login**.
- **People** change dashboards, usually by asking an agent. A change stays as they made it.
- **Self-repair** repairs a broken part ([`SR08`](215-self-repair.md)). After a restore it brings back the saved dashboards ([`SR27`](215-self-repair.md)).

## How is it installed, and who reaches it?

- Grafana is **part of every Hub**. The Hub installs, starts, updates and checks it on the **main machine**. It runs in **Docker**, the one part of the Hub that does ([`IH03`](200-install-hub.md)). **If** Docker is missing, onboarding offers to install it and installs it only after a yes, as for an engine program ([`IH16`](200-install-hub.md)). On Linux its administrator command runs in the foreground on the person’s inherited terminal so sudo can ask for the password. The Board first tries `sudo --non-interactive`; when sudo says a password is required, Status keeps the admin-password warning and gives a separate gap line naming `sudo apt-get install --yes docker.io` to run by hand on that machine. An Update (`install --refresh`) never asks, and never fails on Grafana or Docker ([`IH37`](200-install-hub.md)); a person's install, first or run again, follows [`IH24`](200-install-hub.md). In an install, a no to Docker's install warns, and the install continues and ends well; Grafana not set up for any other cause follows `IH24`'s rule for an optional part: one line saying why, the install goes on, and it ends saying that part was not set up, never that nothing changed. When Docker's system service on Linux needs the password to start, the install shows the command and what it is for, then sudo asks for it on the person's terminal; without one the install names `sudo systemctl enable --now docker.service` to run by hand; the Board names that command, not the install's, when it is the start that needs the password. ⚠️ `GF01`
- **If** a Grafana the Hub did not start runs there, the Hub's own runs **next to it**, in its own container under its own name, on the **next free port**, and the Board links to the port it got. It **never stops, changes or reads** the other one, and never reuses it ([`X42`](000-everywhere.md)). One line at install says so. ✅ `GF16`
- It answers **only over Tailscale**. A request under another site's name is **refused**. ✅ `GF02`
- It reads **every table with household data**, every person's messages included. Nobody is limited ([`X15`](000-everywhere.md)). A table or view its login cannot read, such as one a release added while an Update left Grafana for the Board's check, is a difference self-repair renews with the install step. ✅ `GF03`
- A **login in progress**, a moved chat's **session keys**, the **backup keys**, the database logins' **password verifiers** and the machines' **key hashes** stay out of Grafana. A machine shows in Grafana by its name, through the views. ✅ `GF14`
- Renewing Grafana's grants **never opens an excluded table**, not even for a moment, and repair removes any grant wider than Grafana's own. 🔲 `GF14`
- Grafana uses **768 MB** of memory at most, its front **64 MB**. ✅ `GF15`
- The Hub **never overwrites a dashboard** somebody changed, and never touches a dashboard somebody made. Cancellation finishes any dashboard write already sent, including its bounded readback and ownership record, before stopping; a retry still recognizes that dashboard as the Hub’s own. ✅ `GF04`
- Grafana reads the household's data through **fixed views** that keep their shape across Hub versions. A version that must change a view **keeps the old shape working too**, so a dashboard somebody changed keeps working. ✅ `GF20`
- **After every update**, the Hub runs each dashboard's queries **once**. One that fails is a **warning** with **Fix with agent** ([`SR20`](215-self-repair.md) [`SR21`](215-self-repair.md)). ✅ `GF21`
- **When** an update brings a new version of a dashboard somebody changed, the Board **asks once**: keep theirs as a copy named "{name} (yours)" and install the new one, with **Yes** and **No** ([`AP20`](212-approve.md)). **Nothing is overwritten** without the press. Dashboards an Update could not write wait for the Board's check ([`IH37`](200-install-hub.md)). ✅ `GF22`
- Each difference from the settings is **one warning on the Board**. Self-repair ([`SR08`](215-self-repair.md)) runs the install step. ⚠️ `GF17`
- **When** Docker is not running on the main machine, the Board shows **one warning**: the dashboards are down because Docker is not running there. On macOS, the install registers a login agent that opens Docker Desktop at the installing account’s sign-in; the line says that charts return after sign-in and Docker Desktop starts. On Linux, the install enables Docker’s system service for boot only when Docker is not already answering; an answering daemon, including rootless Docker, keeps its existing startup arrangement ([`IH34`](200-install-hub.md)). **No repair** runs while Docker is stopped. An Update still completes in every state of Docker or Grafana ([`IH37`](200-install-hub.md)); dashboards remain pending and the warning explains how to restore access, with Install when Docker is missing. The warning goes once Docker runs again ([`X06`](000-everywhere.md)). ✅ `GF23`
- The **Board** frames Grafana on **Status**, each **provider's page**, each **chat's page** and a **Dashboards** page. A chat's page frames Answer speed narrowed to that chat; a provider's page frames Spending narrowed to that provider. Without Grafana the Board shows no frame and no link. ✅ `GF09`

## What does it show?

- Grafana uses the **light theme**, on its own pages and in the Board's frames. ⚠️ `GF05`
- **16 dashboards**, listed below. Each says **at its top** what it shows, and each panel has **a description**. A chart over time is drawn as a **chart, not a table**, wherever time is the point. A **day** on every chart starts at midnight in the household's **Time zone** ([`X`](000-everywhere.md)). ✅ `GF06`
- Every drop-down, table and legend shows a person, machine, chat or Hub part **by name, never by id**. A chat shows by its name, which [`CH54`](204-chats.md) keeps unique in the household; a Discord General, which is always called General ([`CH58`](204-chats.md)), shows as **General · {person}**. A preset shows by its description, else its engine and model ([`EN23`](207-engines-and-presets.md)). ✅ `GF07`
- Every dashboard about people has **Person** and **Chat** drop-downs, the Chat list narrowed to the persons chosen; a dashboard about machines has a **Machine** drop-down, and Spending a **Provider** one. A dashboard narrowed **says so at its top**. ✅ `GF08`
- Every chart over time can show **marks**: setup changes, settings saved, warnings raised and Hub updates, each with a line that says what happened. ✅ `GF24`
- **Response speed** works every time out from the Hub's **stamps**: time to ack, to start and to delivered ([`MS06`](201-message.md)). Every time counts from **when the person sent the message**, the time the platform gives. The time before the Hub received it shows **apart**, as time to reach the Hub. A message **never answered** waits until now, so it counts among the slowest, never as missing. ✅ `GF11`
- **A slow answer** opens its message and its chat on the Board with **1 click**, in a **new tab**. ✅ `GF12`
- **Spending** keeps **money spent on keys** apart from **plan use at API prices** ([`LG19`](208-logins-and-usage.md)). A sum over a turn with **no cost recorded** is unknown, never a smaller number, and a count beside it says how many turns have no price. A turn whose engine **never started** used nothing, a measured zero. ✅ `GF27`
- The **chat log** shows a person's message **by its length**, never its text, and a turn's tool calls **by the tools' names**, never their inputs. ✅ `GF38`
- Old numbers are **dropped once**, when the household says so, after the features are final. Until then every number counts. ✅ `GF13`
- **When** older chat history moves out of the live database into the backups ([`X25`](000-everywhere.md)), the **numbers the charts use stay in the database**, such as stamps, tokens, spending and names. The charts show them for the **Chart history** setting, counted from the first move of that history. Each message keeps its first move date. A turn for a message uses that message's move date, so the numbers of a chat's still-live messages stay; a turn with no message of its own, such as a harvest, uses the first recorded move of its chat after that turn. Later batches and reloaded quotations never restart that period. Past it the charts leave those numbers out; message stamps remain written once ([`MS04`](201-message.md)). ✅ `GF18`
- **If** a chart links to a message that moved to the backups, the click **opens nothing** and shows a line that says so, with the date it moved, as the Board's Older does ([`BD57`](218-the-board.md)). ✅ `GF19`

### The dashboards

Chart kinds: **bars** and **lines** over time, **dots** (one per event over time), **heatmap**, **state timeline**, **stat** (one number), **bar gauge**, **pie**, **table**, **logs**.

- **Today**: the household since midnight. ✅ `GF25`

| Panel | Chart | Shows |
|---|---|---|
| Answers today, Typical wait today, Wait p95 today, Waiting now | stat | messages sent today and their waits; messages not yet answered |
| Spent on keys today, Plan use today at API prices, Turns today | stat | today's cost on keys and on plans, and the turns |
| Warnings open, Questions open, Last vault sync | stat | the Board's warnings, unanswered questions, the last good sync |
| Hottest machine, Least free disk | stat | the highest temperature and least free disk of the last two hours |
| Messages per hour today | bars | each chat's messages in each hour |
| Messages today, Tokens today | table | per chat and person: messages and waits; tokens, cached input apart, cost and unpriced turns |

- **Response speed**: how long answers take. ✅ `GF26`

| Panel | Chart | Shows |
|---|---|---|
| Messages per hour | bars | each chat's messages |
| Wait time over time | lines | typical, p95 and p99 wait from sending to delivered |
| Every message | dots | each message's wait, by chat |
| Wait time distribution | heatmap | how waits spread over time |
| Time by stage | bars | per chat: to reach the Hub, to the ack, waiting for a start, working, delivering |
| Slow starts and acknowledgements | lines | the share of messages whose ack or start took longer than that person's limits |
| Messages by hour of the day, Messages by day of the week | bars | when people write |
| Daily messages per person | bars | each person's messages |
| Delivery time by platform | lines | the platform's delay before the Hub had the message |
| Per chat, Per person | table | answers with time to ack, start and delivered, typical, p95 and p99 |
| Slowest answers, Not answered | table | the longest waits, each with when it was acknowledged and started, and the messages never answered, each opening on the Board |

- **Spending**: what turns cost and the tokens they used. ✅ `GF27`

| Panel | Chart | Shows |
|---|---|---|
| Daily cost by provider and billing type | bars | keys and plans at API prices, per provider |
| Money spent on keys, Running total | lines | the household's real spend; the cost so far |
| Daily cost per person | bars | each person's cost |
| Cost per preset, Cost per model | bar gauge, pie | where the cost goes |
| Tokens per hour, Cached share of input | bars, lines | input, cached input and output tokens; the cache's share per engine |
| Cost per answer, Price per million tokens | lines | per preset |
| Replies, background and workers | bars | the cost of answering people, of background work and of workers |
| This month so far, This month if it goes on so, Turns with no price recorded, Turns that never ran | stat | |
| Per day, Per chat, Per engine and model, Most expensive turns, Per engine version | table | |

- **Plans**: how the household uses its plans. ✅ `GF28`

| Panel | Chart | Shows |
|---|---|---|
| Plan windows now, Next reset | table, stat | each window as last read |
| Five-hour subscription usage at API rates; Plan turns per five hours | bars | per plan, in steps of one window's length |
| Refused by a plan window | bars | turns a plan window refused |
| Subscriptions vs API keys | pie | the share of cost on plans and on keys |

- **Harvests and compaction**: the work that keeps chats small and the vault full. ✅ `GF29`

| Panel | Chart | Shows |
|---|---|---|
| Harvests, Harvests per day, Harvests per chat | dots, bars, bar gauge | each harvest and how long it took |
| Background tasks cost | bars | turns no person waited for, per preset |
| Context per chat, Largest context per chat | lines, bar gauge | how full each chat's context was at each turn |
| Compacts per day, Handovers per day | bars | |
| Harvests, compacts and handovers; Compacts asked; Compacts that failed | table | |

- **Settings changes**: how each chat's setup changed and what it is now. ✅ `GF30`

| Panel | Chart | Shows |
|---|---|---|
| Changes per day, Turns per preset per day, Settings saved per day | bars | |
| Changes | table | what each change changed, its preset, state and time |
| Each chat's setup now, Engines on each machine | table | |

- **Warnings and errors**: what went wrong and for how long. ✅ `GF31`

| Panel | Chart | Shows |
|---|---|---|
| Warnings over time | state timeline | each warning, red while raised, green once gone |
| Warnings raised per day, Turns that did not answer | bars | |
| Hourly checks | lines | each check's warnings and time |
| Open now, Raised and gone per warning, Messages not answered, Posts that never arrived | table | |
| Hub log | logs | everything the Hub wrote in its history |

- **Self-repair**: what self-repair fixed and how often. ✅ `GF32`

| Panel | Chart | Shows |
|---|---|---|
| Repairs per day, Self-repair runs, Repairs per part | bars, dots, bar gauge | |
| Repeated repairs | table | parts repaired more than three times in one day |
| Repairs waiting, Repairs that worked | table | |

- **Workers and councils**. ✅ `GF33`

| Panel | Chart | Shows |
|---|---|---|
| Workers per day, Worker cost per day, Worker run time | bars, dots | |
| Fell back, Ran long | stat | |
| Workers, Councils | table | each worker's wait, run, cost and council; each council's rounds, seats, time and cost |
| Council answers | dots | when each seat answered, by round |

- **Capacity and queues**: how busy the machines are. ✅ `GF34`

| Panel | Chart | Shows |
|---|---|---|
| Active agents | lines | chats with an agent running, read every minute |
| Waiting for a start | lines | the time between the ack and the start of the turn, per chat |
| Active agents at each check | lines | |
| Tasks per hour | bars | each kind of work, certificate checks left out |
| Running now, Held work | table | |

- **Vault sync and backups**. ✅ `GF35`

| Panel | Chart | Shows |
|---|---|---|
| Sync runs per hour, Sent, taken and failed, Sync time | bars, dots | each copy by its person's name |
| Copies now, Last good sync, Last backup | table, stat | |
| Backup size, Backup checks | dots, bars | |
| Backup runs, Backup work | table | |

- **Hub health**: each machine over time. ✅ `GF10`

| Panel | Chart | Shows |
|---|---|---|
| CPU, Temperature, Load, Free disk | lines | at each check |
| Memory usage by minute | stacked lines | each chat's agent and the rest of the machine |
| Memory used and swap, Agent memory per chat | lines, bar gauge | |
| Disk used, Days until the disk is full | stat | |
| Active agents and loaded chats | lines | |
| Work per hour, by kind; Engine checks; Hourly check time | bars, dots | |
| Last reading, Machines, Engines | table | each machine's last reading, newest first; temperature not measured says so |

- **Delivery**: how posts reach Discord and Telegram. ✅ `GF36`

| Panel | Chart | Shows |
|---|---|---|
| Delivery time by platform | lines | typical and p95 |
| Posts per hour, Tries again, Files per day | bars | |
| Voice transcription time | dots | |
| Posts that never arrived, Why posts failed, Files | table | |

- **Approvals**: the questions the Hub asks. ✅ `GF37`

| Panel | Chart | Shows |
|---|---|---|
| Open questions by kind, Questions per day, How questions ended | bar gauge, bars, pie | |
| Open questions, Time to decide | table | |

- **Chat log**: each chat's log, with Person, Chat, Level, Source and Words drop-downs. ✅ `GF38`

| Panel | Chart | Shows |
|---|---|---|
| Lines per hour | bars | by level |
| Chat log, Warnings and errors | logs | one line per message, answer, turn, tool calls, post, question, request, job, file and worker, with the Hub's own history |
| Tool calls by tool, Tool calls per turn | bar gauge, dots | |
| Turns | table | each turn's preset, end, context and tool calls |

- **Engine comparison**: the engines side by side. ✅ `GF39`

| Panel | Chart | Shows |
|---|---|---|
| Side by side | table | turns, share that did not answer, tokens, cached share, cost |
| Turns per day, Cost per turn, Turns that did not answer, Context per engine | bars, lines | |
| Tool uses by engine | table | |

### Not recorded yet

These charts need the Hub to keep something it does not keep today.

- **Plan usage percentage** against each window's limit: the window's reading carries no percentage, and each window keeps only its last reading.
- **Queue history**: a wait for a slot is gone once served.
- **Login state over time** and **memory pressure over time**: only the state now is kept.
- **Which chat or machine a warning concerns**: the history keeps the warning's words only.
- **Platform read failures**: they reach only the Hub's log file.
- **Harvest results**: notes saved or changed by each harvest.
- **Vault size** and note count over time.
- **Tool call durations**: a turn's events carry no times.
- **The Hub's process logs** as charts: they stay in their files.

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| Board, a difference from the settings ⚠️ | the repair lines of [`SR11`](215-self-repair.md) and [`SR14`](215-self-repair.md), one for each difference. | `GF17` |
| Install, another Grafana runs ✅ | Another Grafana already runs on {machine}, so the Hub's own runs next to it on port {port}. The other one is left as it is. | `GF16` |
| A dashboard fails after an update ✅ | {dashboard}: {n} charts failed after updating to {version}. Button: **Fix with agent** | `GF21` |
| A new version of a dashboard you changed ✅ | This update includes a new {name} dashboard. Keep yours as "{name} (yours)" and install the new one? Buttons **Yes** **No** | `GF22` |
| Docker not running on Linux | Dashboards are unavailable because Docker is stopped on {machine}. Start Docker on {machine}. | `GF23` |
| Docker Desktop not running on macOS | Charts will return once someone signs in on {machine} and Docker Desktop starts. | `GF23` |
| A Docker Desktop login item the Hub did not make ✅ | {Machine} has an existing Docker Desktop login item. The Hub left it unchanged, so Docker Desktop may not open automatically after a restart. | `GF23` |
| Board, any site's name answered ⚠️ | the repair lines of [`SR11`](215-self-repair.md) and [`SR14`](215-self-repair.md), as for any other difference from the settings ([`GF17`](217-grafana.md)). | `GF02` |
| A chart's link to a message that moved ✅ | This message moved to backups on {date}. | `GF19` |
| Onboarding, no Docker ✅ | Charts require Docker, which is not installed on {machine}. Button: **Install** | `GF01` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Address ⚠️ | The Tailscale address people open Grafana at. | empty: main machine's Tailscale address | Board |
| Port ⚠️ | The port Grafana answers on. Taken by another program, the next free one (`GF16`). | 3000 | Board |
| Chart history ✅ | How long the charts keep their numbers after the chat history they came from moved to the backups (`GF18`). | 2 years | Board |
| Time zone ⚠️ | Where a "day" on a chart starts: the household's Time zone ([`X`](000-everywhere.md)). | the household's Time zone | Board |
| Memory ⚠️ | Maximum memory Grafana can use. | 768 MB | Board |
| Front memory ⚠️ | Maximum memory Grafana's interface can use. | 64 MB | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Open the Board's **Status** page: it shows Grafana's charts.
- Open the **Today** dashboard: every drop-down and table shows names, never ids.
- Open **Response speed** for one chat: time to ack and time to delivered are there per person.
- Leave a message unanswered: Answer speed lists it among the slowest, and its link opens it on the Board in a new tab.
- Open a provider's page: its Spending frame shows that provider only, keys apart from plans at API prices.
- Open the **Chat log** for one chat: each message shows by its length and each tool call by its tool's name, never their words.
- **Change one dashboard**, then update the Hub: your change is still there.
- Install the Hub on a main machine without Docker: onboarding offers to install it, and Grafana runs after the yes.
- Run another Grafana on port 3000, then install the Hub: the Hub's Grafana runs on the next free port, the Board's frames show it, one line says so, and the other Grafana is unchanged.
- Change a dashboard, then update the Hub to a version that changes a view: your dashboard still shows its numbers.
- Make a dashboard's query fail, then update the Hub: one warning names it, with **Fix with agent**.
- Change a dashboard, then update to a version with a new one of it: the Board asks once. Press **Yes**: "{name} (yours)" holds your change, and the new one is installed.
- Stop Docker on the main machine: one warning says the dashboards are down, and the history shows no repair tries. Start Docker: the warning goes.
- Set the household's Time zone to one far from UTC and send a message at 23:30 there: Today counts it on that day.
- Send a message while the main machine is off, and start it 1 hour later: Answer speed shows about 1 hour to reach the Hub, apart from the time to answer.
- Let older chat history move to the backups: the charts of those months still show their numbers, and a slow answer's link from then says the date it moved.

<details><summary>Retired rules</summary>

- The Board draws its own charts → Grafana, framed in the Board (5 Oct)
- A household service the Hub only watches → part of the Hub, installed and managed by it (6 Oct)
- Grafana reads through a narrow role → every table, nobody limited (8 Oct)
- The Hub keeps time figures → only stamps, Grafana works out the times, [`MS06`](201-message.md) (6 Nov)
- Settings for Grafana's machine, its readers and its tables → the main machine, every table and all of Tailscale, `GF01` `GF02` `GF03` (29 Nov)
- The install refuses when another Grafana runs → the Hub's own runs next to it on the next free port, and the other is never touched or reused, `GF16` (29 Nov)
- Every chart number removed after Chart history → message stamps stay, written once, and the charts leave them out, `GF18` [`MS04`](201-message.md) (3 Dec)

</details>
