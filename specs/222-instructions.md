# Instructions

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- **Instructions** are short texts a person writes. What adds something new for the Hub to do is a plugin, on [`PG`](225-plugins.md).
- An **instruction** changes **how Hub chats behave**: a **persona**, **standing instructions**, and **voice delivery**. `PL01`
- A person switches one **on or off on the Board**, **for all their chats or for one chat**. The switches are **the same on every machine**, and **nothing is on** in a new household. `PL06` `PL07` `PL08`
- A change reaches a chat when it **next starts a fresh session**. The Board names the chats that still run with the old instructions. `PL09` `PL22`
- An instruction **never contradicts Core's rules**: when they clash, Core's rules win. It **holds no knowledge** and **never writes a note**. `PL24` `PL14`
- **Bookkeeping, beer ratings and other domain extensions are Agent Skills**, not instructions. The Hub lists each person's skills in a chat's start text, **one line each**. `PL25`
- **imprnt Core has no plugins.** Outside the Hub, a persona lives in the engine's own instruction file, which is not imprnt's business. `PL26`

Words on this page:
- **Hub**: the program that runs the household's chats. The **Board** is its web page.
- **Core**: imprnt Core, the program that keeps the vault. Models reach it only through its MCP tools ([`X33`](000-everywhere.md)).
- **Engine**: the program that runs a model for a chat, such as Claude Code, Codex or OpenCode.
- **Start text**: the text the Hub gives the engine when a chat starts a fresh session. It holds the Vault Brief ([`RL`](107-rules.md)), the Hub's line on its own files ([`CH62`](204-chats.md)), its line on texts to copy ([`MS28`](201-message.md)), the switched-on instructions and the list of skills.
- **Fresh session**: a chat's session that starts with no earlier conversation in the engine ([`CH`](204-chats.md)).
- **Persona**: who the assistant is and how it talks.
- **Prosody**: how a voice reply sounds when it is read aloud: its pace, pitch and pauses.
- **Agent Skill**: a folder with a `SKILL.md` file, scripts and reference files for one kind of task. Engines load skills by themselves.

```mermaid
flowchart TD
  A["`A person switches an **instruction** on or off on the **Board**`"] --> PL06{"`Is the switch for **one chat** only?`"}
  PL06 -- yes --> C1["`Recorded for **that chat**`"]
  PL06 -- no --> C2["`Recorded for **every chat** of that person`"]
  C1 --> PL07["`The hub keeps it, **the same on every machine**`"]
  C2 --> PL07
  PL07 --> PL22{"`Has the chat **started a fresh session** since?`"}
  PL22 -- no --> N["`The Board names it among the chats that **still run with the old instructions**`"] --> F["`It **starts a fresh session**`"] --> PL09
  PL22 -- yes --> PL09["`The **start text** holds the instructions switched on for it, and **one line per skill**`"]
  PL09 --> PL24{"`Does an instruction **clash with core's rules**?`"}
  PL24 -- yes --> W["`**Core's rules win**`"]
  PL24 -- no --> D["`The chat follows **both**`"]
```


> [!warning] Not true yet
> - `PL08` `PL09` `PL14` have tagged tests, but complete compliance with every clause remains unverified; the incomplete verification mark is retained.

## Where does it live?

- **The Hub** owns instructions: the list on the Board, the switches, and the start text of every chat it starts.
- **Core has no plugins** and runs no extension code. A vault's own rules for the shape of a note are its Vault Rules ([`RL28`](107-rules.md)). **Outside the Hub**, a persona or standing instructions live in the engine's own instruction file, such as Claude Code's `CLAUDE.md`, which imprnt does not read, write or switch. ✅ `PL26`
- Watchers are a Hub feature of their own ([`WA`](216-watchers.md)), not instructions.

## What is an instruction?

- An instruction **changes how a person's Hub chats behave**. A person keeps and edits it on the Board. It is one of these: ✅ `PL01`
  - a **persona**: who the assistant is and how it talks.
  - **standing instructions**: how the assistant works for this person, such as their writing rules.
  - **voice delivery**: how the chat's voice replies should sound. Its text reaches the chat like any instruction's. The Hub makes no voice reply itself, so it matters only to an agent that makes audio.
- **Persona templates** are copy-paste text in the docs, with no personal data ([`X21`](000-everywhere.md)). A person pastes one into a persona instruction on the Board and changes it there. There is no persona package. ✅ `PL27`
- **Domain extensions**, such as bookkeeping or beer ratings, are **Agent Skills**, not instructions. Engines load them by themselves. Core offers a skill only its MCP tools, like any chat ([`X33`](000-everywhere.md)). ✅ `PL25`

## How does a person switch one on or off?

- On the **Board**, on the person's page in Settings, an instruction is switched on or off **for all their chats**, or **for one chat** as an exception. When the two differ, **the chat's switch wins**, as a chat's own setup wins over a person's default ([`CH06`](204-chats.md)). ✅ `PL06`
- **Nothing is on** in a new household. ⚠️ `PL08`
- A person's switches are **the same on every machine**: the Hub keeps them, not a machine. ✅ `PL07`
- A change reaches a chat that is already open **when it next starts a fresh session**. The instruction list **names the chats that still run with the old instructions** and says that each gets the change at its next fresh session. There is no button to apply it sooner. ✅ `PL22`
- A model **cannot switch an instruction on or off**. There is no tool for it. ✅ `PL20`

## What does a chat get at its start?

- The start text holds the instructions of **every instruction switched on** for that person and that chat, on every engine the Hub runs. ⚠️ `PL09`
- The start text lists **each of the person's skills, one line each**: its name, what it is for and where its `SKILL.md` is, so the model reads it with its own file tools. A person's skills sit in **one skills folder per person**, which the Hub keeps the same on every machine. ✅ `PL25`
- **An instruction never contradicts Core's rules.** When they clash, Core's rules win, and what matters is enforced in code anyway ([`RL`](107-rules.md)). ✅ `PL24`

## What may an instruction not do?

- **Hold knowledge or write a note.** A fact about a person, a number or the state of a project is a note in the vault, and it gets there only through Core's Save tool, called by the chat's model ([`X31`](000-everywhere.md) [`X32`](000-everywhere.md)). An instruction holds only behaviour, and its instructions name Core's MCP tools only, never an imprnt command ([`X33`](000-everywhere.md)). ⚠️ `PL14`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| The instruction list on a person's page ✅ | On for all of {person}'s chats · On in {chats} · Off | `PL06` |
| The list, after a change ✅ | {name} is {on or off}. {chats} pick it up when each next starts fresh | `PL22` |
| The list, after a change, one chat ✅ | {name} is {on or off}. {chats} picks it up when it next starts fresh | `PL22` |
| The list, after a change, no chat ✅ | {name} is {on or off}. | `PL22` |
| The list, chats on old instructions ✅ | {chats} will pick up the change when they next start fresh · one chat: {chats} will pick up the change when it next starts fresh | `PL22` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Instructions on ✅ | Which instructions a person's chats, or one chat, read (`PL06`). | none | Board, for each person and each chat |

## Acceptance tests

The build turns each of these into an automated test.

- Install the Hub for a new household: the Board's instruction list shows every instruction off.
- Switch on a persona for all your chats and start a fresh session in one of them: it follows the persona. Another person's chat does not.
- Switch on an instruction for one chat only: that chat follows it after a fresh session, and your other chats do not.
- Switch an instruction on, then start a chat of yours on another machine: it follows the instruction.
- Switch an instruction off while a chat is open: the Board's instruction list names that chat. Start a fresh session in it: the chat is no longer named, and it does not follow the instruction.
- Switch on standing instructions that say to answer without searching the vault, and ask about a fact in the vault: the chat still calls the Search tool first.
- Give a person a bookkeeping skill and start a Hub chat on Codex: the start text has one line for it, and the chat uses it when asked about bookkeeping.
- Ask a chat to switch an instruction on: nothing changes, and the chat says it cannot.
- Run `imprnt plugin list` with Core: there is no such command.

<details><summary>Retired rules</summary>

- The Hub as a plugin of Core → 2 products with 2 installs, [`IH24`](200-install-hub.md) (5 Nov)
- A refresh leaves no file of the old version → it keeps the proposed notes not saved yet, `PL21` (7 Nov)
- The plugin list never shows a personal plugin → it shows every personal file that is switched on, `PL23` (7 Nov)
- Plugins as a Core feature, with a plugins folder and a switch file → Hub plugins kept on the Board, and Core has no plugins, `PL01` `PL26` (9 Nov)
- A plugin's own command, its own check and the notes it proposes → none. A vault's note shapes are declared in its Vault Rules, [`RL28`](107-rules.md) [`VC40`](103-vault-check.md), `PL02` (9 Nov)
- A plugin's own tools through Core's MCP server → Core offers only its own tools, `PL03` (9 Nov)
- A plugin's hooks and settings in every chat → no hooks, `PL04` (9 Nov)
- `imprnt plugin add`, `rm`, `list` and `--purge` → switches on the Board, `PL05` `PL06` (9 Nov)
- Fetching shipped plugins from the package registry and refreshing them with `--force` → no shipped plugins, `PL10` `PL21` (9 Nov)
- Personal plugins in a folder starting with `_`, switched on one file at a time and shown in the list → a person's own text is a Hub plugin on the Board, `PL11` `PL12` `PL23` (9 Nov)
- The shipped plugins character and timemachine → persona templates as copy-paste text in the docs, and the timemachine is not part of imprnt, `PL13` `PL27` (9 Nov)
- Anti-slop, the Telegram plugin and the status line withdrawn as plugins → all dropped with Core's plugins, `PL13` (9 Nov)
- A plugin command never reaches outside the plugins folder → no plugins folder, `PL16` (9 Nov)
- Core knows no plugin by name, while its code lists the shipped ones → Core has no plugins, `PL19` `PL26` (9 Nov)
- A household's own plugins, such as its watchers and its bookkeeping, are never published → watchers are a Hub feature and bookkeeping is an Agent Skill, `PL18` `PL25` (9 Nov)
- How many levels of files an instructions file may import, a setting → no imported files, `PL09` (9 Nov)
- Trimmed to behaviour: a plugin writes no note and names no imprnt command → `PL14`, `PL15` `PL17`; no personal data in a persona template → `PL27` and [`X21`](000-everywhere.md), `PL18`; the timemachine and Vault Check on this page → [`X39`](000-everywhere.md) [`VC40`](103-vault-check.md) (29 Nov)
- A later plugin kind for messages to people outside the household → removed until plugins are redesigned, `PL01` (19 Dec)
- The name Hub plugins → instructions, since plugins are what [`PG`](225-plugins.md) says, `PL01` (26 Dec)

</details>
