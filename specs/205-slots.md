# Kept-running chats and slots

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A chat is **Kept running** or **Per message**. A kept-running chat's agent stays running on its machine between messages, holding memory there, so it answers a few seconds sooner. A per-message chat's agent starts for each message and ends after the answer, holding nothing in between. `SL01` `SL06` `SL07`
- Each person's **General** is kept running by default. Every other chat follows the **household default**, Per message unless Settings changes it. Each chat's own switch on the Board overrides it, General's too. `SL02` `SL03`
- Each machine has **slots**: how many agents run on it at the same time. It is a **number set on the Board**, **5** by default, and the machine never changes it. Each kept-running chat has **a slot of its own**, and by default there is always **1 more**, and never fewer than **2**. `SL08` `SL09` `SL10`
- The Board **recommends** a number for each machine, **measured** from what its chats and everything else really use, with a **Use {n}** button. `SL27` `SL28`
- **When** every slot is taken and a message comes, it **waits for the first answer on that machine to end**. A kept-running chat is never stopped to make room. A waiting chat says what holds the slots. `SL13` `SL19`
- A **running harvest gives its slot** to a person's message when it holds the only one, and runs again later. `SL17`

Words on this page:
- **Slot**: room for one running agent on one machine. A kept-running chat holds one all the time; a per-message chat, a worker, a council seat or a harvest holds one while it works.
- **Kept running**: the chat's agent stays running between messages. **Per message**: it starts for each message and ends after the answer.
- **General**: each person's entry chat, see [`CH`](204-chats.md).

```mermaid
flowchart TD
  SL06["`A message comes for a **per-message** chat`"] --> SL10{"`Is a **slot free** on its machine?`"}
  SL10 -- yes --> SL07["`Its agent **starts** and answers, in the same conversation as before`"]
  SL10 -- no --> SL17{"`Does a **running harvest**, not one before a compact, hold the slot a **person's message** needs?`"}
  SL17 -- yes --> SL17b["`The harvest **stops** and runs again later. The waiting chat takes its slot`"] --> SL07
  SL17 -- no --> SL13["`The message **waits** for the first answer there to end. The chat says **which chats hold the slots**`"] --> SL10
  SL07 --> SL06b["`The agent **ends** after its answer, and the slot is free`"]
  SL01["`A **kept-running** chat`"] --> SL05["`Its agent **stays running** with a slot of its own, and takes each message`"]
```

> [!warning] Not true yet
> - `SL27` the initial per-engine memory estimate needs measurement on the target Raspberry Pi.
> - `SL10` `SL12` `SL20` `SL21` `SL23` `SL25` `X08`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - Table rows or settings marked for `SL09` `SL11` are not yet verified in full.
> - `SL06` on an added machine whose connection to the main machine's database drops just as a per-message engine ends, the cleanup after it is not tried again: the message stays unsettled and its slot stays taken, Stop cannot free it, and only a restart of that machine's Hub does.
> - `SL26` once a kept-running OpenCode chat runs out of credit, its memory is read from the export process that already ended instead of its session, until the session starts again: its own memory limit no longer stops it, and the recommended number counts its memory as everything else (`SL27` `SL28`).

## Where does it live, and how do I change it?

- **The Hub on each machine** starts and ends its chats' agents and counts its slots. The **main machine** keeps the settings. The engine plays no part, so every engine gets the same rules ([`X12`](000-everywhere.md)).
- **The Board, a chat's page:** the **Kept running / Per message** switch.
- **The Board, Settings:** under **Household settings**, **General chats** and **All other chats**, each **Keep ready** or **Load when needed**, and one card per machine with **Concurrent chats**, its **recommended number** and a **Use {n}** button.
- **The Board, Status:** a warning when a machine is set to more chats than its recommended number, with a **Use {n}** button.
- No CLI and no MCP tool. A person can also ask any chat in plain words to change a setting. It changes after **Approve** ([`AP13`](212-approve.md)), see [`EN15`](207-engines-and-presets.md).

## Which chats stay running?

- Each chat is **Keep ready** or **Load when needed**. The switch is on the chat's own Board page. ✅ `SL01`
- The household has **two defaults**: one for the **General chats**, Keep ready unless changed, and one for **other chats** (`SL03`). A chat follows its kind's default until its own switch is set, and its page shows what that gives it in grey ([`BD75`](218-the-board.md)): Keep ready on a General, Load when needed on any other chat while the household keeps these; **Use household default** makes it follow again. ✅ `SL02`
- Every other chat follows the **household default**, Per message unless Settings changes it. Each chat's own switch overrides it. ✅ `SL03`
- A kept-running chat's agent **starts before its first message**. When something that kept it from starting ends, it starts with no message. ✅ `SL04`
- A kept-running chat's agent is **never stopped** to make room, and never under memory pressure. **If** it ends, it starts again at once and resumes the conversation ([`EN33`](207-engines-and-presets.md)). ✅ `SL05`
- A per-message chat's agent **starts when a message comes and ends after its answer**. ✅ `SL06`
- An ended answer **frees its slot and settles its message** also when the Hub lost its database connection as the engine ended: the cleanup is tried again once the connection is back, with no restart. 🔲 `SL06`
- A chat whose agent is not running **keeps its conversation**. Its next message resumes it. ✅ `SL07`
- A **paused** or **archived** chat holds no slot, and its agent does not run. It takes one again when it comes back. ✅ `SL18`

## How many chats fit on a machine?

- Each kept-running chat has **a slot of its own** on its machine. Other work never takes it. ✅ `SL08`
- A machine always has **spare slots** beyond its kept-running chats (1 by default), and never fewer than the **fewest slots** in all (2 by default). ✅ `SL09`
- The number of slots is **set on the Board**, **5** by default on every machine. The machine never changes it: only a person does, on the Board or in a chat after a yes. ⚠️ `SL10`
- **Every minute**, the Hub on each machine measures what each **running agent** really uses, a kept-running chat's all the time and a per-message chat's while it answers: its agent and its tool servers together, the way the system counts real memory use, and not the Hub's launch gate the agent runs under. It keeps **one chat size per engine** on that machine: the size 9 in 10 samples stayed under, over the **last 7 days**. The model plays no part, since it runs at the provider. Until an engine has run on a machine, the size the release ships for that engine applies, measured on a Raspberry Pi. ⚠️ `SL27`
- The Hub also measures **everything on the machine that is not a chat** and keeps its **highest point over the last 7 days**, so nightly jobs, a waking transcriber and, on a person's own computer, their own apps count. The **recommended number** is the machine's memory, minus that highest point, minus the **margin** (1 GB by default), divided by the largest chat size in use there, rounded down, and never below the fewest slots. The Board shows it next to Max working chats, with what it is made of and a **Use {n}** button. Only a press changes the number. ✅ `SL28`
- A number set **below the minimum** runs as the minimum. The Board and the Hub's check say so. ✅ `SL11`
- A number set **above the recommended number** is saved after a warning that names it. **While** it stays above, Status warns, with a **Use {n}** button. ⚠️ `SL12`
- A chat that uses more than its **own memory limit** is stopped. A kept-running chat starts again immediately, a per-message chat with its next message. ✅ `SL26`
- A short helper process a chat's engine starts, such as a session export, **never takes the place of the chat's own process** in the memory count. 🔲 `SL26`
- **If** the kept-running chats alone use more memory than the machine has left after everything else at its highest point, the Board shows a warning. ✅ `SL24`
- Stopping a chat over its memory limit is a **Hub permission**, **Stop chats over their limit**, on by default. **When** it is off, the Hub leaves the chat running and warns instead ([`X08`](000-everywhere.md)). ⚠️ [`X08`](000-everywhere.md)
- Per-message chats, workers, council seats and harvests **share the slots** that kept-running chats do not hold. See [`WK`](209-workers.md), [`CO`](210-councils.md), [`HV`](104-harvest.md). **When** a person's message needs a slot and a running harvest holds the only slot left, the harvest **stops and runs again later** ([`HV39`](104-harvest.md)). The harvest before a compact by setting **never stops**: its chat is full, so a message waits for it ([`HV32`](104-harvest.md) [`CH49`](204-chats.md)). ✅ `SL17`

## What if every slot is taken?

- **When** a message comes, it **waits for the first answer on that machine to end**, and then takes that slot. A kept-running chat is never stopped to make room. ✅ `SL13`
- A chat **in the middle of an answer** is never stopped to make room. The waiting chat gets the slot after that answer. ✅ `SL14`
- **If** the system reports **memory pressure**, the machine starts **no new per-message answer** until it eases. Kept-running chats still answer. The Board counts these holds for the week, so a number set too high shows. A Linux system that boots with pressure reporting off, as Raspberry Pi OS does, is under pressure when the memory it counts as available is less than a tenth of all its memory. ✅ `SL15`
- **While** a message waits for a slot, its chat **says why**. It names the chats that hold the slots, never by id. ✅ `SL19`
- **While** a chat waits for a slot, the Board says it waits for a slot, or for the Hub's update ([`IH29`](200-install-hub.md)). ⚠️ `SL20`
- **If** chats wait because kept-running chats fill every slot, the person's General **says so once**. ⚠️ `SL21`
- **When** a slot frees, a person's message goes first, then other work, **oldest first**. ⚠️ `SL23`
- An agent starting or ending puts **no line** in any chat. ⚠️ `SL25`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)). The lines of a message that waits for a slot or for its agent to start are [`MS15`](201-message.md): "Machine full" and "Session starting".

| When | The line | ID |
|---|---|---|
| General, kept-running chats fill the slots ⚠️ | A machine is short of memory, so some chats are waiting for memory. | `SL21` |
| Board, chat state | Running · Answering · Starting · Paused | `SL01` `SL18` |
| Board, chat waits for a slot ⚠️ | Waiting for memory | `SL20` |
| Board, chat waits for the Hub's update ✅ | Waiting for the Hub's update | `SL20` |
| Board, kept-running chat over its own limit | Restarting: memory limit reached | `SL26` |
| Board, per-message chat over its own limit | Stopped: memory limit reached | `SL26` |
| Board, chat page, Keep running ✅ | Keep ready: the AI stays in memory between messages, so replies start a few seconds sooner | `SL01` |
| Board, chat page, Start per message ✅ | Load when needed: the AI loads for each message and frees its memory afterwards | `SL06` |
| Board, machine card ✅ | Recommended: {n}. About {size} MB per chat on {engine}, {free} free at the busiest, measured over {days} days · button **Use {n}** | `SL28` |
| Board, machine card, first days ✅ | Recommended: {n}, a first estimate from {days} days · button **Use {n}** | `SL28` |
| Board, holds for memory ✅ | Held answers for memory {k} times this week | `SL15` |
| Board, too many set | Above the recommended {n} · button **Save anyway** | `SL12` |
| Board, Status warning ✅ | {machine} is set to {N} chats; {n} fit by this week's measurements · button **Use {n}** | `SL12` |
| Hub's check, below minimum | {machine} is set to {N} working chat, below the minimum of 2, so it runs at least 2; update Concurrent chats in Settings > Machines | `SL11` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Agent activity ✅ | Whether a chat's agent stays running between messages, for every chat without its own choice (`SL03`). | Load when needed | Board Settings |
| Kept running ✅ | Keeps this chat's agent running between messages, with a slot of its own (`SL01`). | the household's default for its kind: General chats Keep ready, other chats Load when needed | each chat, Board |
| Concurrent chats | How many agents one machine runs at the same time. Must be at least 1 chat per active chat plus spare slots, and never below the minimum. | 5 | each machine, Board Settings |
| Reserved free memory ✅ | Memory the recommended number leaves free (`SL28`). | 1 GB | each machine, Board Settings |
| Spare slots ⚠️ | Places a machine keeps free beyond its kept-running chats (`SL09`). | 1 | each machine, Board Settings |
| Minimum concurrent chats ⚠️ | The fewest chats a machine runs at once (`SL09` `SL11`). | 2 | each machine, Board Settings |
| Memory limit per chat | A chat that uses more memory than this is stopped. | none: no limit | each machine, Board |

## Acceptance tests

The build turns each of these into an automated test.

- On the Board, open General: its switch reads Kept running. Turn it off, and its next answer starts its agent for that message. 🔲
- Write in 3 per-message chats at once on a machine set to 2 working chats. The third answers after the first answer ends, and while it waits it names the chats that hold the slots.
- On a machine with one shared slot, ask for a harvest in one chat, then write in a per-message chat while the harvest runs. The harvest stops, your chat answers, and the harvest runs again later and saves the same talk.
- Install on a fresh machine: Max working chats reads 5, and within minutes the Board shows a recommended number with what it is made of. Press **Use {n}**: the number changes. Set it above the recommendation: Status warns.
- Fill a machine's memory with another program, then write in a per-message chat: it waits until memory eases, a kept-running chat still answers, and the Board counts the hold for the week. 🔲
- Leave a per-message chat quiet for an hour. Its agent is not running, and its next answer still knows the conversation. Kill a kept-running chat's agent: it starts again at once and its next answer still knows the conversation. 🔲

<details><summary>Retired rules</summary>

- 4 working chats at 1 GB each in a 4 GB budget → auto: what fits in free memory (4 and 6 Oct)
- Only General stays loaded, hard-coded → a persistent switch on every chat (8 Oct)
- A household-wide always-on switch → removed, the switch is per chat (8 Oct)
- Unload after 5 idle minutes → 55 minutes, about an hour of quiet (8 Oct)
- The name "always on" → "persistent" (9 Oct)
- A fixed 1-chat limit on one machine → free memory read the way its system reports it (9 Oct)
- Persistent chats never take the last slot → they always have a slot of their own (9 Oct)
- A running harvest keeps its slot until it ends → it gives the slot to a person's message, `SL17` (7 Nov)
- Slots by default what fits in free memory, with Reserved memory kept free → a number on the Board, 5 by default, with a measured recommendation and a Use button, `SL10` `SL27` `SL28` (29 Nov)
- Unload when chats use more than the machine allows → unload on the system's memory pressure, `SL15` (29 Nov)
- A loaded chat's agent running between messages, persistent or on demand → each chat Kept running or Per message, the household default Per message and General kept running, `SL01` to `SL07` (1 Dec)
- General always persistent with a locked switch → kept running by default, its switch can be turned off, `SL02` (1 Dec)
- An on-demand chat unloads after 55 minutes of quiet, and the idle time per chat or setup, `SL22` → a per-message chat's agent ends after each answer, `SL06` (1 Dec)
- The least recently used quiet chat unloads to make room → a message waits for the first answer to end, `SL13` (1 Dec)
- The quietest on-demand chat unloads on memory pressure → no new per-message answer starts until it eases, `SL15` (1 Dec)
- The Loaded chats permission → removed, nothing unloads an idle chat, [`X08`](000-everywhere.md) (1 Dec)

</details>
