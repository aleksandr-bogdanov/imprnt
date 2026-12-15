# Rules the agent reads

Draft, checked against commit `89c68f3` · ✅ works (a test proves it) · ⚠️ differs or has no test · 🔲 not built · 📐 a principle, no code test

## In one minute

- The **Vault Rules** say how to put a note in the vault: where it goes, what it holds, how it links. They live in **one file** in the vault's hidden `.imprnt/` folder, and a model reads them **with Core's rules tool**, once before its first write. `RL01` `RL05`
- **Every session starts** with the **Vault Brief**: a few plain commands that Core's server sends with its tools, one of them to read the Vault Rules with the rules tool before the first write. **The save tool's description carries every limit save checks**, so a model never learns one from a refusal. Nothing gates a write on having read the rules.
- **Core keeps its part of the rules current in the vault**, and **repairs** it when it is missing, old or edited. **An Undo of Core's update holds**: Core never writes that version again. **An older Core never overwrites a newer one's part**: it asks for its own update. The vault's own part is never touched. `RL09` `RL10` `RL11` `RL12`
- **The rules never grow without a limit.** Past the limit, Vault Check says so and **Vault Maintenance proposes a shorter version**. Nothing is cut before a yes. `RL15` `RL16` `RL20`
- **Only a person adds a rule.** A model puts what it learns in a note and never proposes a rule. `RL17`
- A vault may declare **note shapes**, such as "a note tagged transaction needs an amount and a category". The Save tool refuses a note that breaks one, and Vault Check reports it. `RL28`
- **Rules steer a model. Code enforces what matters**: a tool refuses, Vault Check finds the break, and the Undo tool reverts it. A skill's instructions never contradict Core's. `RL25` `RL26` `RL27` `RL30`

Words on this page:
- **Vault**: a person's notes, as files in a git repository. **imprnt Core** (Core) keeps it.
- **Vault Rules**: the file in the vault's `.imprnt/` folder that holds the vault's rules ([`SU24`](100-set-up-a-vault.md)).
- **Core's part**: the part of the Vault Rules between two markers. Core writes it, and each Core version writes the same text in every vault.
- **Vault's own part**: everything in the Vault Rules outside Core's part.
- **Rules tool**: Core's MCP tool that gives a model the whole Vault Rules.
- **Vault Brief**: the short text every session starts with. Core's server sends it with its tools. It says the vault exists and how to use its tools.
- **Own instructions**: the person's standing instructions to every session, such as a persona or writing rules. Without the Hub they live in the engine's own instruction file.
- **Skill**: an extension an engine loads by itself, with its instructions and scripts, such as a bookkeeping helper.
- **Note shape**: a vault's own rule for one kind of note, naming what such a note must hold.
- **Vault Maintenance**: Core's pass that tidies a vault ([`VU`](109-vault-maintenance.md)).

```mermaid
flowchart TD
  A["`A session **starts**`"] --> RL03["`The engine gets the **Vault Brief** with core's tools`"]
  RL03 --> RL05["`The **save tool's description** holds what save checks, with this vault's **limits**; the **rules tool** gives the **whole Vault Rules**`"]
  RL05 --> RL10["`The **vault's own part** and **core's part**, **as the file holds them**`"]
  RL10 --> W["`The model sends notes to the **Save tool**`"]
  W --> RL28{"`Does a note **break a note shape** the vault declares?`"}
  RL28 -- yes --> RL28b["`**Refused**, with **every reason at once**. The model fixes them in the same save`"] --> W
  RL28 -- no --> RL07{"`Does the tool apply a rule **only it needs**?`"}
  RL07 -- yes --> RL07b["`The tool **shows that rule** in its answer, when the model must decide`"] --> S
  RL07 -- no --> S["`Saved as **one commit**. The **Undo tool** can revert it`"]
```

> [!warning] Not true yet
> - `RL07` only the harvest's steps come with a tool's answer.
> - `RL17` nothing but Core's part stops a model from writing the rules file.
> - `RL04` no start limit exists, and the Board shows no warning.
> - `RL16` the Hub has no **Shorten** button for Vault Rules over their limit.
> - `RL11` the Hub posts no line when Core updates its part of the Vault Rules.
> - `RL23` code settles a note's place apart from the person's own instructions only where [`SZ08`](221-shared-zone.md) says. For any other new note the place is the model's call.

## Where does it live?

- **imprnt Core** owns the rules: the Vault Rules file, Core's part, the Rules tool, the Vault Brief and the checks.
- **The person** owns the vault's own part and their own instructions. Core has no plugins.
- The Vault Rules live in **one file** in the vault's hidden `.imprnt/` folder ([`SU24`](100-set-up-a-vault.md)). Because the folder is hidden, no engine loads the rules by itself. The vault's git repository tracks the file, so every change to it can be undone ([`X31`](000-everywhere.md)). ✅ `RL01`

## What does a session read when it starts?

- A session starts with the **Vault Brief**, which Core's server sends as its instructions, Core's tools, and the person's **own instructions** from the engine's own instruction file. The brief tells the model to read the Vault Rules with the rules tool (`RL05`); they are never in the server's instructions, which clients cut short. ✅ `RL02`
- The Vault Brief is written as **plain commands a Haiku-class model follows**, such as "call search first" and "a fact is saved only when save answers status saved". It says that the vault exists, that a model **searches it** before it says it does not know, and that it **reads the Vault Rules with the rules tool before its first write**. It names only Core's MCP tools ([`X33`](000-everywhere.md)). ✅ `RL03`
- The Vault Brief's **size is a setting** with a small default, and a test in Core holds the brief to it. Its least value is the brief's own length. A vault that holds a smaller value, such as one set before the brief grew, is read as the least with one warning, in Vault Check and in the settings list; setting a value the least or more mends it, and setting a smaller one is refused. ✅ `RL03`

## How does a model get the Vault Rules?

- **The save tool's description ends with what save checks**, with this vault's limits read from its settings: the types and the fields each needs, the summary limit, the area folders, the file name's ceiling of 250 bytes, the largest source, that links point to notes that exist. It stays short enough for a client to keep whole (4,096 characters), so the Vault Rules are never in it. The model learns every limit before it writes, never from a refusal. ✅ `RL05`
- The **Rules tool** gives the **whole Vault Rules**, the vault's own part and Core's part as the file holds them (`RL10`), and, with the shared notes, their rules ([`SZ08`](221-shared-zone.md)). ✅ `RL05`
- **A rule that only one tool applies comes with that tool's answer**, at the moment the model needs it, not in the Vault Rules. The harvest's steps come with the start of a harvest ([`HV`](104-harvest.md)). ⚠️ `RL07`
- **Every way** a model gets the rules gives **the same text**: the save tool's description, the Rules tool, a harvest's start, a Hub chat. ✅ `RL08`

## How does Core keep its part current?

- Core's part sits **between two markers**. What is inside belongs to Core, what is outside belongs to the vault. ✅ `RL09`
- Core's part comes **as the file holds it**, so an Undo of Core's update really changes what models get. The Rules tool never changes the file. ✅ `RL10`
- **When** Core is installed or updated, it updates Core's part in **the machine's vault** ([`SU10`](100-set-up-a-vault.md)): replaced in place where the markers are, never added as a second copy, and added at the end where there are no markers. Text outside the markers is **never touched**. The update is **one commit** with a line. Core's part **names the Core version** that wrote it. **Install and repair never write over a newer Core's part**: they leave it as it is and ask for their own update, in a line. ✅ `RL11`
- **If** Core's part is **missing, old or edited**, Vault Check reports it and says to run setup again. **Running setup again is Core's repair**, and nothing else repairs: it restores Core's part as Core ships it, as one commit with a line, never over a newer Core's part (`RL11`). ✅ `RL12`
- **After** a person undoes Core's update with the Undo tool ([`X37`](000-everywhere.md)), Core **never writes that version again**: neither repair nor an install of the same version. The next Core version that is installed updates it as `RL11` says. ✅ `RL12`
- Vault Check itself **never writes** the Vault Rules. It writes only the vault's index, tag list and review list. ✅ `RL13`
- **All of Core's rules** live in Core's part. The vault's own part holds only what the vault adds, such as its own rules and its note shapes (`RL28`). In a new vault, the vault's own part **starts empty**. ✅ `RL14`
- Core's part fits in **half the rules limit** by its default. A test in Core holds it to that size. ✅ `RL15`

## How do the rules stay small?

- The Vault Rules, as the Rules tool gives them, have a **limit** in words. **When** they are over it, Vault Check reports it. ✅ `RL16`
- **Only a person adds a rule.** A model never adds one by itself and **never proposes one**: what a model learns is a fact, and it goes into a note. A rule is added, changed or removed **only when a person asks** ([`X11`](000-everywhere.md)). ⚠️ `RL17`
- A changed rule is **edited in its own line**, never followed by a second line that corrects it. The old line stays in git ([`X31`](000-everywhere.md)). The supersede mark of [`X17`](000-everywhere.md) is for facts in notes, not for rules. ✅ `RL18`
- **Every change** to the Vault Rules is one commit with a line, and the Undo tool can revert it ([`X37`](000-everywhere.md)), whoever made it. ✅ `RL19`
- **When** the Vault Rules are over their limit, **Vault Maintenance proposes a shorter version** ([`VU`](109-vault-maintenance.md)): the same rules in fewer words, rules that say the same thing merged, a rule that another rule replaced removed. The preview shows each change, was and now. **Nothing changes before a yes** ([`X08`](000-everywhere.md)). ✅ `RL20`

## What may a vault declare?

- A vault may declare **note shapes** in its own part of the Vault Rules. A shape picks notes by **type plus a tag or a project**, such as "a note tagged transaction needs an amount and a category". Vault Check enforces them ([`VC40`](103-vault-check.md)), and the Save tool refuses a note that breaks one ([`IG48`](101-save-a-note.md)). A note shape is text the vault declares, never a script: Core runs no extension code. ✅ `RL28`

## Where does a coding rule go?

- A rule for **one repo only**, such as "here we use pnpm", lives in that repo's own agent file. A rule the person follows **in every repo** may live in the vault too. **When** the person asks, the agent copies it into a repo's agent file, because a repo's file cannot point into the vault. This is the agent's work, not a feature of Core: **Core writes nothing outside the vault**. ✅ `RL29`

## What does code enforce?

- A rule in the Vault Rules **steers** a model. It **protects nothing** by itself: a weak model can skip it, and a long rules file makes that more likely. 📐 `RL25`
- **Every rule that protects a fact, a person or what other people see has code behind it**: a tool refuses the write, Vault Check finds the break, or the session has no way to break it. These guards are [`X33`](000-everywhere.md) [`X39`](000-everywhere.md) [`SZ10`](221-shared-zone.md) [`HV35`](104-harvest.md) [`VC15`](103-vault-check.md) and this page's `RL11` `RL12` `RL28`. What needs judging meaning, such as whether two notes are one, whether a fact is invented or whether a note says too much, is the model's: the rules and the tool descriptions steer it, and Vault Maintenance asks it again. ✅ `RL26`
- **When** a save through the Save tool breaks a rule that code can see, the Save tool refuses it and names **every rule it breaks at once**, never one round at a time. **When** a write made around the Save tool breaks one, the next tool call's answer lists it with the reason and Undo ([`X39`](000-everywhere.md)). ✅ `RL27`
- **Instructions a skill adds never contradict Core's.** When they clash, Core's rules win, and what matters is enforced in code anyway (`RL26`). A skill reaches the vault only through Core's tools, like any model ([`X33`](000-everywhere.md)). ✅ `RL30`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)), in the reader's language.

| When | The line | ID |
|---|---|---|
| The Vault Rules are over their limit | The rules of {vault} are {n} words, over the limit of {limit}. | `RL16` |
| Core updated its part | Core's rules in {vault} are now those of version {version}. | `RL11` |
| Core restored its part | Core's rules in {vault} were {missing, old or edited} and are restored. | `RL12` |
| An older Core found a newer Core's part | The rules of {vault} come from Core version {version}, newer than this Core, {version}. Update Core. Nothing was changed. | `RL11` |
| The Vault Rules changed | The rules of {vault} changed: {n} words added, {n} removed. | `RL19` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Vault Brief size ✅ | The most characters the Vault Brief may hold, so engines that cut a server's instructions keep all of it (`RL03`). At least the brief's own length. | 1000 characters | Core |
| Rules limit ✅ | The most words the Vault Rules may hold, Core's part included (`RL16`). | 8000 words | Core |

## Acceptance tests

The build turns each of these into an automated test.

- Open a session in any folder and list its tools: the engine got the Vault Brief as the server's instructions, and the save tool's description ends with this vault's limits and the whole Vault Rules.
- Make the Vault Brief one character longer than its size setting: Core's test fails.
- Ask a Haiku-class model to remember a fact: it calls search, then save, and says the fact is saved only after save answers status saved.
- Give a vault an old Core's part and call the Rules tool: the answer holds the part as the file holds it, and the file is unchanged.
- Update Core: the vault has the current Core's part, with one commit, and every line outside the markers is unchanged.
- Put a newer Core's part in the vault and run an older Core's install and repair: Core's part is unchanged, and a line asks to update Core.
- Undo Core's update with the Undo tool, then run the repair and install the same version again: Core's part stays as it was before the update, and the Rules tool gives that text. Install the next version: Core's part is updated.
- Change a rule, then list the tools again: the rules tool gives the new rule.
- Edit a line inside Core's part and run the repair: the line is restored, with one commit. A line you added outside the markers is still there.
- Make the Vault Rules one word longer than the rules limit: Vault Check reports it.
- Ask a session to remember a fact about your car: it lands in a note, and the Vault Rules are unchanged.
- Correct a model three times on the same thing in one session: the Vault Rules are unchanged, and the model proposes no rule.
- Declare the note shape "a note tagged transaction needs an amount and a category", then save a note tagged transaction with no amount: the Save tool refuses and names the missing amount. Write such a note with a script instead: Vault Check reports it.
- Install a skill whose instructions tell the model to write notes straight to files: the next Core tool call checks those notes and commits them as written outside the Save tool, and lists a broken one with the reason.

## With the Hub

- A Hub chat starts with the **start text**: the Hub's own lines, the **Vault Brief** and the person's own instructions, with the Hub plugins they switched on ([`PL`](222-hub-plugins.md)). **Never the Vault Rules.** ⚠️ `RL02`
- The start text has a **limit** in words ([`X25`](000-everywhere.md)). **When** it is over the limit, the chat **still reads all of it**, Vault Check reports it, and the Board shows a warning to that person. Nothing is cut in silence. 🔲 `RL04`
- **When** the start text is over its limit, Vault Maintenance proposes a shorter version of the own instructions, as `RL20` does for the Vault Rules. 🔲 `RL20`
- **Instructions a Hub plugin adds never contradict Core's**: when they clash, Core's rules win. A rule that fits only some chats is a Hub plugin, never a Vault Rule. 🔲 `RL30`
- The sync carries an updated Vault Rules file to the person's vault copies on the other machines. **If** Core on one of them is older than the rules there, it changes nothing and asks for its own update, and the Board shows the warning. 🔲 `RL11`
- The Hub's self-repair starts Core's repair of its part by itself ([`SR10`](215-self-repair.md)), and the line of that repair has an **Undo** button ([`X32`](000-everywhere.md)). ✅ `RL12`
- The line of Core's update of its part has an **Undo** button too. 🔲 `RL11`
- **The zone's rules**, the same for every person and changed only on the Board: [`SZ07`](221-shared-zone.md). They are **never copied** into a person's Vault Rules. The save tool's description carries their text, so the model has it when it decides where a new note goes ([`SZ08`](221-shared-zone.md)). ✅ `RL22`
- A person's own instructions **never change where a note goes**. Only the zone's rule text decides ([`SZ04`](221-shared-zone.md)). 🔲 `RL23`

| When | The line | ID |
|---|---|---|
| The start text is over its limit 🔲 | Your instructions are {n} words, over the limit of {limit}. Every chat still reads all of them. Button **Shorten** | `RL04` |
| The Vault Rules are over their limit 🔲 | The rules of {vault} are {n} words, over the limit of {limit}. Button **Shorten** | `RL16` |
| Core restored its part ✅ | the Core line of `RL12`, in the person's General with the button **Undo** ([`SR10`](215-self-repair.md)) | `RL12` |
| Core updated its part 🔲 | the Core line of `RL11`, with the button **Undo** | `RL11` |
| On the Board, an older Core 🔲 | Core on {machine} is older than the rules of {vault}. Update it. | `RL11` |

| Setting | What it does | Default | Where |
|---|---|---|---|
| Start limit 🔲 | The most words a chat reads when it starts: the Hub's own lines, the Vault Brief and the own instructions (`RL04`). | 6000 words | Core, shown on the Board |

Tests with the Hub:
- Start a Hub chat and say hello: its start text holds the Vault Brief and the person's own instructions, and none of the Vault Rules.
- Make the person's own instructions one word longer than the start limit allows: Vault Check reports it, the Board shows the warning, and the next chat still reads every word.
- Press **Shorten**: a preview shows each change, was and now, and nothing changes until you press Yes.
- Update Core on one machine of two, let the sync carry the Vault Rules to the other machine, and run Core's install and repair there: Core's part is unchanged, a line asks to update Core on that machine, and the Board shows the warning.
- Change the zone's rule text on the Board: the next save decision of every person uses the new text, and no person's Vault Rules changed.

<details><summary>Retired rules</summary>

- `RL06` a model calls the Rules tool before its first write, and a save is refused until it has, or after the rules changed → the save tool's description carries the Vault Rules, `RL05` (15 Dec)
- `RL02` the Vault Rules come only when a model is about to write → with the save tool's description, `RL05` (15 Dec)
- `RL22` the Save tool shows the zone's rules in a refusal that asks where a note goes → the save tool's description carries them (15 Dec)
- `RL26` the guards include an update that drops a number, a note that links no other note and Maintenance's loss check → those were judgements of meaning, and are the model's (15 Dec)

- Updating Core's part belongs to self-repair → it belongs to this page, `RL11` (13 Oct)
- Core's repair has no trigger of its own → running setup again is the repair, and nothing repairs on its own, `RL12` (11 Nov)
- The context tool gives Core's current part whatever the file holds → it gives Core's part as the file holds it, so an Undo takes effect, `RL10` (7 Nov)
- The rules file at the top of the vault's folder → the Vault Rules file in `.imprnt/`, so no engine loads it by itself, `RL01` (9 Nov)
- The pointer → the Vault Brief, sent as the server's instructions and written as plain commands, with a size setting, `RL03` (9 Nov)
- The context tool → the Rules tool, which gives the whole Vault Rules, `RL05` (9 Nov)
- Core updates its part in every vault the machine knows → in the machine's one vault, `RL11` (9 Nov)
- Plugins add to the own instructions → Core has no plugins. A skill's or a Hub plugin's instructions never contradict Core's, `RL30` (9 Nov)
- A model puts what it learns in a note, and only a person adds a rule → a model also never proposes a rule, `RL17` (9 Nov)
- The zone's rules on this page → in With the Hub, pointing to [`SZ07`](221-shared-zone.md), `RL22` `RL23` (9 Nov)
- A note shape names a type of its own, such as a transaction note → a shape picks notes by type plus a tag or a project, `RL28` (10 Nov)
- A rule for every repo is copied into each repo's agent file → the agent copies it when the person asks, and Core writes nothing outside the vault, `RL29` (10 Nov)
- Trimmed to behaviour: why the Vault Brief has a size; "as the file holds them" said once in `RL10`; the newer-Core guard said once in `RL11`; the enforcement table → one line in `RL26`; a wrong fact → [`X32`](000-everywhere.md); the word count of a rules change → its line; Hub lines that repeat [`X10`](000-everywhere.md) [`X32`](000-everywhere.md) [`HV10`](104-harvest.md) (29 Nov)

</details>
