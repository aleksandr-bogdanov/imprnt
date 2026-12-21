# Set up a vault

Draft, checked against commit `89c68f3` · ✅ works (a test proves it) · ⚠️ differs or has no test · 🔲 not built · 📐 a principle, no code test

## In one minute

- **One line per engine sets up Core**, such as `npx -y imprnt setup claude-code`. With no engine named, setup finds the installed ones and offers a checklist. **It asks no other questions.** Core's install never installs the Hub. `SU01` `SU02` `SU25`
- **One vault per machine**, recorded in the machine file `~/.config/imprnt/vault`; a new one goes to `~/imprnt` by default. Setup makes it when it is missing, and so does Core's server on its first start. Running setup again changes no note. `SU03` `SU05` `SU10` `SU16`
- **The vault is one folder**: the notes in `wiki/`, the text sources in `raw/`, every binary except an evergreen document's in `files/`, Core's own files in `.imprnt/`, and a **README** for people. It is **one git repository** from its first minute, so every change git keeps can be undone ([`X31`](000-everywhere.md)). Setup writes the vault's own **person note**, so a first note has a note to link. `SU08` `SU15` `SU24` `SU26`
- A model reaches the vault through **Core's 8 MCP tools**, registered **for the whole account** in every installed engine, so a session in any folder has them. `SU16` `SU17`
- **Core works fully without the Hub.** `SU19`

Words on this page:
- **Vault**: a person's notes, as files in one git repository. **imprnt Core** (Core) keeps it.
- **Setup**: `imprnt setup`, the one command that makes the vault and connects engines to it.
- **Engine**: the program that runs a model, such as Claude Code, Codex or OpenCode.
- **MCP tools**: the tools a model calls to read and write the vault. Core's **MCP server** is the program that offers them.
- **For the whole account**: registered for the person's account on the machine, so the engine's sessions in every folder find the tools. Engines call it user scope.
- **Raw records**: the text sources the notes were made from, such as transcripts. No search reads them.
- **Vault Rules**: the file of rules a model reads before it writes a note ([`RL`](107-rules.md)).
- **Vault Brief**: the short set of plain commands Core's server sends with its tools ([`RL03`](107-rules.md)).

```mermaid
flowchart TD
  A["`A person runs **npx -y imprnt setup**`"] --> SU03{"`Does the **machine file** name a vault, or **~/imprnt** hold one?`"}
  SU03 -- yes --> SU05["`Keeps it. **No note is touched**`"] --> SU25a
  SU03 -- no --> SU08["`Makes the vault: **README**, **.imprnt**, the **person note**, a **git repository** with a first commit, locked to its **owner**`"] --> SU25a
  SU25a{"`Did the person **name an engine**?`"}
  SU25a -- yes --> E["`**Each chosen engine**`"]
  SU25a -- no --> SU25b["`Finds the **installed engines** and shows a **checklist**, the found ones ticked`"] --> E
  E --> SU17a{"`Is the engine **installed**?`"}
  SU17a -- no --> N["`**Not connected.** The line says it is not installed`"]
  SU17a -- yes --> SU17b{"`Does the engine already have **core's server**?`"}
  SU17b -- yes --> K["`Its entry **stays as it is**`"] --> T
  SU17b -- no --> SU17c["`Registers core's server **for the whole account**, with the engine's own **mcp add** or its settings file`"] --> T
  S["`Core's **server starts**`"] --> SU16{"`Does the machine **have a vault**?`"}
  SU16 -- no --> SU16b["`Makes **~/imprnt** the way setup does`"] --> T
  SU16 -- yes --> T
  T["`A session **in any folder** gets the **8 tools** and the **Vault Brief**`"]
```

> [!warning] Not true yet
> - `SU18` the Hub's install only fetches vaults that are already repositories ([`IH06`](200-install-hub.md)).

## Where does it live?

- **imprnt Core** owns setup: the npm package, `imprnt setup`, the vault's layout and the MCP server.
- The Vault Rules belong to [`RL`](107-rules.md). The 8 tools belong to their own pages: search ([`RC`](102-find-a-note.md)), save ([`IG`](101-save-a-note.md)), check ([`VC`](103-vault-check.md)), harvest ([`HV`](104-harvest.md)), rules ([`RL`](107-rules.md)), documents ([`DC`](106-documents.md)), undo ([`X37`](000-everywhere.md)) and maintenance ([`VU`](109-vault-maintenance.md)).

## How do I set up Core?

- Core is one npm package, `imprnt`, for any machine with Node 18 or newer. ✅ `SU01`
- **One line per engine** sets it up, such as `npx -y imprnt setup claude-code`. **When** no engine is named, setup finds the installed ones among Claude Code, Claude Desktop, Codex, Cursor, Gemini CLI and OpenCode, and offers a **checklist** with the found ones ticked. Enter connects the ticked ones. **If** nobody is at the keyboard, such as in a script, it connects every engine it found. ✅ `SU25`
- **Setup asks no questions** besides that checklist: no folder, no shared zone, no person. ChatGPT's app is not on the list, because it takes only public servers, and Core's server runs on the machine. ✅ `SU25`
- **Core's install never installs the Hub.** The Hub has its own install ([`IH24`](200-install-hub.md)). With only Core installed, `imprnt hub install` fetches the Hub and runs its install ([`IH24`](200-install-hub.md)), and any other `imprnt hub` command says the Hub is not installed and that `imprnt hub install` gets it. ✅ `SU02`

## How is the vault made?

- **Setup makes the vault in `~/imprnt` when it is missing.** ✅ `SU03`
- **If** `--vault` names a folder inside another vault, setup and the server refuse and name that vault. A folder reached through a link counts by where it really is. ✅ `SU04`
- Setup makes **only what is missing** and **never touches a note**. Run again, it says how many notes it found, connects engines installed since, and leaves every existing engine entry as it is. ✅ `SU05`
- **If** something that is not a plain file holds the name of a control file, such as a folder or a broken link, setup refuses and names it. ✅ `SU05`
- Setup **locks the vault folder** so only its owner can open it. ✅ `SU07`
- The vault folder is **a git repository** from its first minute, with an ignore file that leaves out `files/` and the system's own folder files such as `.DS_Store`, and a first commit. ✅ `SU08`
- A model **cannot make a vault**. There is no tool for it. The server making `~/imprnt` on its first start (`SU16`) is the server starting, not a tool a model calls. ✅ `SU09`
- The vault's person is **the machine account's full name**. One CLI command changes it: the person note's heading becomes the new name, the old name moves to its `aliases`, the summary setup wrote follows the name while it still reads as setup wrote it, and its file name stays, because a file name is a note's permanent ID. The person note is found in `wiki/people/`, or in the shared zone's `people/` once it moved there ([`SZ27`](221-shared-zone.md)), where the change is written as any shared note's is. Core needs it to know whose own notes a vault holds ([`X36`](000-everywhere.md)). **Setup writes the vault's own person note** from that name, in `wiki/people/`, so a first note can link it ([`IG26`](101-save-a-note.md)). ✅ `SU15`

## What is in a vault?

- **The vault is one folder**, one git repository, and the folder a person opens as an Obsidian vault. Its top holds only these: ✅ `SU24`
  - `wiki/`: the notes, the part that search reads. In git.
  - `raw/`: the raw records, text sources such as transcripts and chat exports. In git, and no search reads them.
  - `files/`: every binary, such as voice audio, photos and archive documents. Git ignores it, and no search reads it. An evergreen document's file sits next to its card in `wiki/` ([`DC26`](106-documents.md)).
  - `.imprnt/`: the control files Core keeps, such as the index and the tag list ([`VC`](103-vault-check.md)), and the Vault Rules ([`RL`](107-rules.md)). The folder is hidden, so engines never load the rules by themselves.
  - `README.md`: what the folder is, for people (`SU26`).
  - What git and Obsidian keep there count as known too: `.git/`, the ignore file, the attributes file, and `.obsidian/` once a person opens the folder in Obsidian.
  - What an engine reads from the top of the folder it works in counts as known too, so a person can run their engine in the vault: each engine setup knows (`SU25`) names its own, as its documentation does, such as Claude Code's `CLAUDE.md`, `CLAUDE.local.md` and `.claude/`, the `AGENTS.md` several engines read, and Gemini CLI's `GEMINI.md`. Core never writes them: a model writes no instruction file through Core's tools.
- **Folders are made on first use**, because git keeps no empty folder. A new vault holds only the README, `.imprnt/`, the vault's own person note in `wiki/people/` (`SU15`) and its git repository. The other folders inside `wiki/` come from each note's type and area ([`IG`](101-save-a-note.md)). ✅ `SU24`
- Anything else is a Vault Check finding ([`VC37`](103-vault-check.md)). ✅ `SU24`
- **A new vault holds a `README.md` written for people**, next to the person note (`SU15`): what the folder is and what goes where, so anyone who finds `~/imprnt` understands it. Its last line is for agents: "Agents: this is the person's memory. Read and change it only through the imprnt tools. Never edit these files directly." ✅ `SU26`

## How many vaults does a machine hold?

- **One vault per machine**, wherever it lives: the machine file `~/.config/imprnt/vault` names it on one line, and a new one goes to `~/imprnt` by default. There is no vault list: every command and the server use that vault. A folder is a vault when it holds `.imprnt/settings.json`, the file that also holds the vault's settings, the ones every page calls Core settings. ✅ `SU10`
- **If** the machine already has a vault (the one its machine file names), setup never makes a second one. A second vault is made only with the flag `--unsafe-multiple-vaults`, and only the docs name it. ✅ `SU11`
- `--vault` points a command or the server at one named folder for that start. Programs use it, such as the Hub for each person's copy. ✅ `SU16`
- There is **no command that deletes, packs or restores a vault**. To move it or keep a copy, copy its folder. On a new machine, setup with `--vault` naming the copy records it as the machine's vault and changes no note. ✅ `SU13`

## How does a model reach the vault?

- **Only through Core's MCP tools** ([`X33`](000-everywhere.md)). `imprnt mcp` starts the server for one vault, chosen once when it starts: `--vault`, else the machine's vault (`SU10`). ✅ `SU16`
- **When** the machine has no vault and no `--vault` is given, the server **makes `~/imprnt`** on its first start, the way setup does, and then starts. **If** `--vault` names a folder with no vault, the server writes one line and exits. ✅ `SU16`
- The server offers **exactly 8 tools**: `save`, `search`, `rules`, `check`, `harvest`, `documents`, `undo` and `maintenance`. It sends the **Vault Brief** as its instructions ([`RL03`](107-rules.md)), and needs no key ([`RC15`](102-find-a-note.md)). ✅ `SU16`
- Setup registers Core's server **for the whole account**, in each installed engine it connects: through the engine's own `mcp add` command, or, for a desktop app, its settings file with full paths. A session in **any folder** then has the tools. Setup connects only engines that are installed. Setup **installs Core once for the account**, in the person's own folder with no admin rights, and registers the **full path** to it, so a session starts fast, without a download, and every engine runs the same version. The full path names Node **as the person's PATH finds it**, such as `/opt/homebrew/bin/node`, never the versioned folder that path points to, so updating Node keeps every engine working. Gemini CLI gives its tools only to sessions in **folders the person trusts in Gemini**, so its line says so. An engine entry for Core's server whose program is **gone**, such as a Node folder an update removed, is left as it is (`SU05`) and named, with how to fix it. ✅ `SU17`

## Does Core work without the Hub?

- **Yes.** A person sets up Core and uses the vault from any engine that reads MCP tools: saving, searching, Vault Check and a harvest on request all work. ✅ `SU19`
- Without the Hub there is no Board, no daily harvest, no copy on other machines and no daily backup. A person changes Core's settings with the CLI. ✅ `SU20`
- Core ships **no launcher** and is tied to no engine ([`X12`](000-everywhere.md)). A person opens their own engine, in any folder, and Core's tools are there (`SU17`). ✅ `SU21`

## What do people see?

Every line is English, in the CLI ([`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| Setup with no engine named ✅ | Connect your vault to these engines. The ones found on this machine are ticked: {checklist}. Space ticks or unticks, Enter connects. | `SU25` |
| No engine found ✅ | found no engine on this machine. Install one, or name one: npx -y imprnt setup {engine}, where {engine} is one of {engines}. | `SU25` |
| A named engine is not installed ✅ | {engine} is not installed on this machine, so it was not connected. | `SU25` |
| A new vault ✅ | made your vault at {folder}: a git repository, locked to you, with a README that says what goes where. | `SU03` |
| An existing vault | found your vault at {folder}: {n} notes, left untouched. | `SU05` |
| An engine connected ✅ | connected {engine}: its sessions in every folder now reach your vault. | `SU17` |
| Gemini CLI connected ✅ | connected Gemini CLI: its sessions in the folders you trust in Gemini now reach your vault. | `SU17` |
| An entry that cannot start ✅ | {engine}'s imprnt entry starts {program}, which is gone: remove that entry, then run setup again. | `SU17` |
| An engine already connected ✅ | {engine} already reaches your vault, left as it is. | `SU05` |
| A second vault ✅ | this machine already has a vault at {folder}, and a machine holds one vault. Nothing was made. | `SU11` |
| Inside another vault | refusing: {folder} is inside the vault at {vault}. | `SU04` |
| A name is taken | cannot create {file}: {a folder, a broken link} already has that name. Remove or rename it, then run setup again. | `SU05` |
| Locked | locked {folder} to its owner only (was {mode}). | `SU07` |
| The server made the vault ✅ | no vault on this machine, so made one at {folder}. | `SU16` |
| The named vault is missing | no vault at {folder}. | `SU16` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Vault folder | Where setup and the server find or make the vault (`SU03` `SU16`). | the machine file's vault, else `~/imprnt` for a new one | `--vault`, for one start |
| Vault's person ✅ | Whose own notes the vault holds (`SU15`). | the machine account's full name | the CLI |

## Acceptance tests

The build turns each of these into an automated test.

- On a clean machine with Node and Claude Code, run `npx -y imprnt setup claude-code`: it asks nothing, `~/imprnt` holds a README and a person note named from the account's full name, only its owner can open it, `git log` there shows one commit, and Claude Code lists Core's server for the whole account.
- On a machine with Claude Code and Codex, run `npx -y imprnt setup` and press Enter: the checklist shows both ticked and the other engines unticked, and both engines now list Core's server.
- Install Gemini CLI, then run setup again: Gemini CLI gets Core's server, the Claude Code entry is unchanged byte for byte, and every note is unchanged byte for byte.
- Open the new vault's README: it says what each folder holds, and its last line is the line for agents.
- Open Claude Code in a folder outside the vault and ask it to remember a fact. Close it, open a new session in another folder, and ask about the fact: the agent finds it with the Search tool.
- Run the same test with a Haiku-class model: it saves the fact and finds it the same way.
- Without the Hub, on a machine with no vault, open an engine in any folder: `~/imprnt` is made as setup makes it, the server lists 8 tools (save, search, rules, check, harvest, documents, undo and maintenance), a search answers, and asking to undo the last save reverts it.
- In a new vault, save a single note that links the person note: the save passes. `wiki/` now holds it next to the person note, `files/` does not exist yet, and the top of the vault holds nothing outside the list of `SU24`.
- Run setup with another vault folder while `~/imprnt` holds a vault: it refuses, names `~/imprnt`, and makes nothing.
- Run setup with `--vault` naming the vault's own `wiki/` folder: it refuses and names the vault.
- Copy a vault's folder to another machine and run setup with `--vault` naming it: it becomes that machine's vault, and no note changes.
## With the Hub

- **Core is already installed** when its `imprnt hub install` command fetches and installs the Hub ([`IH24`](200-install-hub.md)). The Hub puts a copy of every person's vault on each machine ([`IH06`](200-install-hub.md)). Those copies are the Hub's own case of more than one vault on a machine, outside `SU10`. The vault Core keeps on the machine, when a person names it as theirs, is their copy there, used where it is ([`IH26`](200-install-hub.md) [`IH22`](200-install-hub.md)). ⚠️ `SU18`
- The Hub starts Core's server for every chat, with `--vault` naming that person's copy ([`X33`](000-everywhere.md)). ⚠️ `SU18`
- **The Hub's install joins each person's vault to the household's shared zone** and sets each vault's person ([`SZ20`](221-shared-zone.md) [`IH06`](200-install-hub.md)). Core's setup never asks for a zone. ✅ `SU14`
- The Hub requires git-annex on every machine and uses it to copy binaries between machines, its repositories and their stores in the Hub's home, never in the vault ([`DC26`](106-documents.md) [`SY21`](213-vault-sync.md)). The vault's `files/` holds only its files. The Yandex Disk copy is [`DC05`](106-documents.md). 🔲 `SU24`
- Test: install the Hub with a zone for two people: each person's vault holds the zone, and Vault Check reports no zone problem.

<details><summary>Retired rules</summary>

- No MCP over the vault → Core's MCP server is how a model reaches the vault, `SU16` [`X33`](000-everywhere.md) (5 Oct)
- The Hub as a plugin of Core → 2 products with 2 installs, `SU02` [`IH24`](200-install-hub.md) (5 Nov)
- A person's own MCP file is never changed → init asks to add Core, and changes it only with a yes, `SU22` (7 Nov)
- The zone is set only when a vault is made → init asks again for a vault with no zone, `SU23` (7 Nov)
- `npm i -g imprnt` and `imprnt init` make a vault where the person says, asking at the keyboard → one setup line per engine makes `~/imprnt` and asks nothing, `SU03` `SU25` (9 Nov)
- The vault list, the default vault and `imprnt init --register` → one vault per machine, a second one only with `--unsafe-multiple-vaults`, `SU10` `SU11` (9 Nov)
- With no vault the server does not start → it makes `~/imprnt` on its first start, `SU16` (9 Nov)
- The server offers 6 tools: find, rules, save a source, check, harvest and documents → exactly 8 tools named by plain verbs, `SU16` (9 Nov)
- An MCP file in the vault folder, found by an engine opened there → Core's server registered for the whole account in every installed engine, `SU17` (9 Nov)
- Init asks to add Core to a tools file the person already has → setup uses the engine's own add command and leaves an existing entry as it is, `SU22` → `SU17` (9 Nov)
- Init asks for the zone's address, when the vault is made and again later → joining a zone is the Hub install's job, `SU14` `SU23` → [`SZ20`](221-shared-zone.md) (9 Nov)
- Init asks whose vault it is → the machine account's full name, changed with a command, `SU15` (9 Nov)
- A new vault holds only the README, `.imprnt/` and its git repository → setup also writes the vault's own person note, so a first note can link it, `SU15` `SU24` (10 Nov)
- Empty starting folders in three roles, declared in a folder roles file → folders made on first use, in the layout of `SU24`, `SU06` (9 Nov)
- The vault always in `~/imprnt` → the machine file names the one vault, wherever it is, and `~/imprnt` is only where a new one goes, `SU10` `SU11` (11 Nov)
- `--vault` and an environment variable name the vault, and two that differ are refused → only `--vault`, for one start, `SU12` (11 Nov)
- `imprnt vault archive` makes a verified copy and `imprnt vault restore` puts one back → no such commands: copy the folder, `SU13` (11 Nov)
- Trimmed to behaviour: the "Not true yet" lines about `imprnt init` and the `imp` launcher, true only before Core was built; the pointer to "With the Hub" and the daily-copies pointer; the server's search-state line → [`RC15`](102-find-a-note.md); the list of what Vault Check reports → [`VC37`](103-vault-check.md); two tests of the 8 tools joined into one (29 Nov)
- `imprnt hub` with only Core points to the Hub's install page → `imprnt hub install` fetches the Hub, `SU02` [`IH24`](200-install-hub.md) (3 Dec)

</details>
