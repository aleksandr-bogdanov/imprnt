# Vault Maintenance

Draft, checked against commit `89c68f3` · ✅ works (a test proves it) · ⚠️ differs or has no test · 🔲 not built · 📐 a principle, no code test

## In one minute

- **Vault Maintenance tidies a whole vault, a small batch at a time.** It asks about three things: notes that may be **duplicates**, notes that are **too long**, and **summaries** that are too long. `VU12` `VU39` `VU43` `VU50`
- A **person** asks for it, and their agent starts a run through Core's **Maintenance tool**. It is never the way to change one note: the Save tool is. Core has no scheduler. `VU02` `VU06`
- **Code finds** the questions. The agent's **model judges** them from titles and summaries, and opens a note when it needs more. **Code makes** every change and checks it. `VU03` `VU04` `VU05` `VU21`
- A run asks **at most 20 questions**, the worst first, and counts the rest for the next run. `VU49`
- A **new summary** goes in by itself. A **merge, a split, a shorter body or a deletion** waits for a **yes**. Every change is a commit the **Undo** tool reverts, and an answer is **remembered** until the note changes. `VU23` `VU24` `VU26` `VU29` `VU35`
- Code also repairs, with no question, broken links only one note can answer, second titles, and files no record has named for 30 days. `VU13` `VU37` `VU41`
- **With the Hub**, runs can be **scheduled**, and every change shows as a line with **Undo**. See the last section. `VU07` `VU28`

Words on this page:
- **Vault**: a person's notes, as files in a git repository. **imprnt Core** (Core) keeps it.
- **Run**: one Vault Maintenance of one vault, from its start to its end.
- **Question**: something code can only suspect, such as two notes that may be one. A model judges it.
- **Batch**: the questions one run asks.
- **Small fix**: a change that needs no yes, because it removes no text from a note's body.
- **Proposal**: a change that waits for a person's yes, shown as was and now.
- **Legacy pass**: the one run that moves a vault from an older Core's layout and fields into today's.

```mermaid
flowchart TD
  A["`A **person asks**, and their agent starts a run through the **Maintenance tool**`"] --> B["`Code makes the fixes it is **certain** of, and finds the **questions**. **No model**`"]
  B --> VU49["`One **batch** of questions, the worst first. The rest is counted`"]
  VU49 --> VU04["`The **agent's model** judges each`"]
  VU04 -- different, fine or uncertain --> S["`Nothing changes. **Remembered** until a note of it changes`"]
  VU04 -- a change --> VU21{"`Does the change add **no new problem**?`"}
  VU21 -- no --> R["`**Refused** with every problem. The question stays open`"]
  VU21 -- yes --> VU23{"`Is it a **small fix**?`"}
  VU23 -- yes --> C["`**One commit**, in the vault when the run ends`"]
  VU23 -- no --> VU24{"`A **proposal**. Did the person say **yes**?`"}
  VU24 -- no --> K["`Nothing changes. **Remembered** while what it rested on is unchanged`"]
  VU24 -- yes --> VU27{"`Is every note it reads or writes **unchanged** since the proposal?`"}
  VU27 -- yes --> C2["`**One commit**, applied on its own`"]
  VU27 -- no --> K2["`**Refused.** The next run asks again`"]
```

> [!warning] Not true yet
> - `VU36` is built **after** the rest of Core. It never rewrites git history: the new vault starts with a fresh repository.

## Where does it live?

- **imprnt Core** owns Vault Maintenance: the questions, the fixes, the checks on each change, the commits and the record of every settled answer.
- **MCP:** Core's **Maintenance tool** `maintenance`. A model has no other way to start or run Vault Maintenance ([`X33`](000-everywhere.md)). ✅ `VU02`

## Who does what?

- Vault Maintenance **tidies a vault**: it never judges whether a fact is true. Its end names every change, what the model was uncertain about, what was refused and what was not answered, and counts the questions left. ✅ `VU01`
- **Code finds every question**, with no model: from Vault Check's reading of the vault ([`VC`](103-vault-check.md)), its own search, and the size limits. ✅ `VU03`
- **The model judges only what code cannot**: whether two notes are about the same one, what to do with a long note, and what a shorter summary says. The model is the agent that called the Maintenance tool: Core calls no model itself. A question carries each note's **ID, title and summary**, and a long note's word count, **never a note's body**: the agent opens a note with the Search tool when it needs more. ✅ `VU04`
- **Code makes every change.** The model answers with its choice and the texts it writes, and code places the notes and rewrites the links. ✅ `VU05`

## When does it run?

- **When** a person asks their agent to tidy the vault, in any words and any language, the agent starts a run through the Maintenance tool ([`X11`](000-everywhere.md)), and never to change one note. **Core has no scheduler**: a scheduled run is the Hub's (`VU07`). 📐 `VU06`
- **One run per vault at a time.** A run writes **its own git branch**, the way a harvest does ([`HV33`](104-harvest.md)), so saves never wait for it. Core merges the branch only when its check finds no new problem ([`HV35`](104-harvest.md)). A change a person approved is applied on its own (`VU27`). The run **reads the shared notes** too, so a link to one is no broken link, and never changes one ([`IG04`](101-save-a-note.md)). ✅ `VU09`
- A run has a **time limit**, and the legacy pass has its own. **When** a run passes its limit, it stops and fails (`VU30`). ✅ `VU10`
- **One run asks one batch** of questions: the strongest pairs, the longest notes and the longest summaries first, the three kinds in turn, so no kind waits for another. The rest, and what the agent leaves open, is only counted, and the next run asks it. ✅ `VU49`

## What does it ask about?

- **Duplicates**: two notes with the same title ([`VC24`](103-vault-check.md)), two that share another name ([`VC35`](103-vault-check.md)), and the pairs of `VU39`. The model answers **same**, **different** or **uncertain**. **When** they are the same, the proposal is a merge: the kept note gets the body of both, or the merged body the model writes, and the other note's title as another name, and every link to the other note points to the kept one ([`VC26`](103-vault-check.md)). The kept note's fields, type and summary describe the merged note. A document's card is never in a pair ([`DC02`](106-documents.md)). ✅ `VU12`
- **Duplicates under different titles**: the note pairs **of the same type** that **rank each other highest** in search, each note searched by its title and summary. A person and an organisation, such as Dr Rossi and the Rossi dental practice, are never one note, so no pair of two types is asked about. ✅ `VU39`
- **Notes over the size limit**. The model answers with one of four. **Split**: it writes the long note's new body and each new note whole, code places each new note as the Save tool does ([`IG20`](101-save-a-note.md)), and the long note keeps its path and every link to it. **Trim**: it writes the whole shorter body. **Remove**: the note goes, and every link to it becomes plain words, its title. **Fine**: nothing changes. ✅ `VU43`
- **Summaries over the longest summary** ([`IG48`](101-save-a-note.md)): the model writes a shorter one, on one line and within the limit. ✅ `VU50`

## What does code fix by itself?

- **Broken links** ([`VC11`](103-vault-check.md)): **when** a broken link names a file name that **exactly one** note has, such as a relative path, a folder path or the name with its extension, code points it at that note. A link by the bare file name already opens that note, so it is no broken link. Any other broken link stays a finding. ✅ `VU41`
- **A second title** in a note becomes a heading, and the headings under it go one level down. ✅ `VU13`
- **The file sweep** removes a stored file only when a document card listed it in its `file` field, and for the last 30 days no card has listed it and nothing in the vault has mentioned its name: no note, card or raw record, as a link, a path or plain words. Every file Core keeps in `files/` gets a short fingerprint in its name, such as `scan-054ede.pdf`. Any text that holds that fingerprint mentions the file, however the rest of the name is written. A file with no fingerprint in its name is never removed. A file no card ever listed is never removed: Vault Check lists it ([`VC39`](103-vault-check.md)) until a card lists it or the person removes it. The sweep needs no yes: deleting the card was the person's change ([`X31`](000-everywhere.md)). The sweep reads only `files/`: an evergreen file leaves with its card ([`DC22`](106-documents.md)). ✅ `VU37`

## What does the legacy pass do?

- **The legacy pass** runs **once**, on a vault made by an older Core, when a run finds the older layout. It moves the vault into today's ([`SU24`](100-set-up-a-vault.md) [`IG20`](101-save-a-note.md)) and runs the raw pass of [`IG42`](101-save-a-note.md). Code makes every change of it that it can make for certain. A change that moves a note or removes something waits for a yes (`VU23`). 🔲 `VU36`
  - **Notes**: the notes move into `wiki/`, holdings become things, principles become notes in their area, the `domain` field becomes a tag and goes, `kind` goes from plain notes, and an event gets the name its `date` gives it ([`IG48`](101-save-a-note.md)). Every link follows.
  - **Control files**: code makes the index, the tag list and the review list anew in `.imprnt/`. Hand-written text found in an old control file is proposed as a note.
  - **Raw records**: they are regrouped **by kind**, such as transcripts or mail, instead of one folder per source. The same text kept in several places is kept once. Scratch, such as scripts and their output, is removed on a yes. Copies of programs' notes are removed, because the note and git keep them.
  - **Binary files** leave git for `files/`, one file per fingerprint, except evergreen documents, whose files go next to their cards. The same file kept twice is kept once. Every record that named a file names its new path.
  - **Documents** kept as raw records move into Documents, each with its card ([`DC10`](106-documents.md)).
  - **People made from mail header lines**, such as Received or Message-ID ([`IG37`](101-save-a-note.md)), are removed on a yes, and every link to them becomes plain words.

## What does it never do?

- **Vault Maintenance never deletes knowledge without a yes.** It removes a note only as the second note of a merge the person said yes to, or when the person says yes to deleting a long note (`VU43`). ✅ `VU19`
- **If** a change would add a problem Vault Check did not report before, it is **refused**, with every such problem named at once. Reminders, such as a note that links no other note or two notes with the same title, never refuse one ([`IG05`](101-save-a-note.md)). ✅ `VU21`
- It **never changes a note's body without a yes**, but for a second title and a broken link, and **never edits a raw record or a file** in `files/`. It removes a file only by the sweep (`VU37`). ✅ `VU22`

## How does a person approve?

- These need a **yes**: a merge, a split, a shorter body and a deletion. A small fix needs none: the request that started the run is the permission ([`X11`](000-everywhere.md)). The small fixes are those of `VU13`, `VU37`, `VU41` and `VU50`. ✅ `VU23`
- Each proposal says **what changes, was and now** ([`X24`](000-everywhere.md)), and stays small: for each file its title and **only the changed lines**, cut at a set size. A removed note is its title, and a new note its title and size. The agent shows it to the person and passes the person's explicit yes or no to the tool ([`X10`](000-everywhere.md)). ✅ `VU24`
- **An answer is remembered** in the vault's control files. **When** the person says **no**, the same change is not proposed again while the lines it rested on are unchanged: for a merge, the two notes' titles and other names. **When** the model answers **different**, **uncertain** or **fine**, the question is not asked again until one of its notes changes. ✅ `VU26`
- **When** a person undoes a change Vault Maintenance made, a small fix too, it counts as a no (`VU26`): Vault Maintenance **does not make that change again** while the lines it rested on stay as they are. ✅ `VU35`
- **If** any note a change reads or writes changed after its proposal was made, **the yes is refused**, the answer says so, and the next run asks again. ✅ `VU27`

## Commits and Undo

- **Every change** is its own commit ([`X31`](000-everywhere.md)), so each can be undone alone. **Undo** is the Undo tool's ([`X37`](000-everywhere.md)), with its rules. ✅ `VU29`
- **If** a run fails, none of its small fixes merges, the answer says why, and the next run starts fresh. A change a person approved was applied on its own and stays, and the answer **names exactly each one that stayed**. It says nothing changed only when nothing stayed. The reasons: past the time limit, the model refused the work, Vault Check did not finish ([`X05`](000-everywhere.md)), or a file or folder in the vault cannot be read, which the answer names: the run does not start, and at its end it merges nothing. ✅ `VU30`

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Time limit ✅ | How long one run may take before it stops and fails (`VU10`). | 1 hour | Core settings |
| Questions per run ✅ | The most questions one run asks; the rest wait for the next run (`VU49`). | 20 | Core settings |
| Legacy pass time limit 🔲 | How long the legacy pass may take before it stops and fails (`VU10` `VU36`). | 8 hours | Core settings |
| Oversized note ✅ | A note longer than this is asked about (`VU43`). | 8,000 words | Core settings |
| File sweep ✅ | How long a file in `files/` stays after no record names it (`VU37`). | 30 days | Core settings |

## Acceptance tests

The build turns each of these into an automated test.

- Write two notes for one company under two spellings: a merge is proposed. Say yes: the kept note holds the body of both, and every link to the other note opens the kept one.
- Write two notes about two different people with the same name, and answer different: nothing changes, and the next run does not ask. Change one of the notes: the next run asks again.
- Say no to a merge, edit an unrelated paragraph of a note, and run Vault Maintenance again: the same pair does not come.
- Write a note of 10,000 words: the question holds its word count and no body. Say yes to its deletion: the note is gone, and every link to it is its title in plain words.
- Give a note a summary of 400 characters: the run writes a shorter one, the body is unchanged byte for byte, and the Undo tool restores the note. Run Vault Maintenance again: the summary is not written again until it changes.
- Fill a vault with 100 likely pairs and one long note: the run asks 20 questions, the long note among them, and counts the rest.
- Change a note after its proposal was made, then say yes: it is refused, and nothing changes.
- Approve a merge, then let the rest of the run pass its time limit: the answer names the merge as stayed, and does not say nothing changed.
- Link a shared note from a note of your own and run Vault Maintenance: the run ends, the link is as it was, and no shared note changed.
- Delete a document's card and let 30 days pass: the next run removes its file. Name a file from a note's body only: the sweep keeps it.
- Write a link by a relative path, such as `[[../people/sam]]`, to a file name that exactly one note has: the run points the link at that note.
- Run the legacy pass on a vault with holdings, `domain` fields and binary files in its raw records: the holdings are things, the `domain` fields are tags, and the files are in `files/`, named by their records.
- Run Vault Maintenance with a Haiku-class model: it finishes, every change passes its checks, and it answers uncertain where the evidence is thin.

<details><summary>Retired rules</summary>

- `VU11` a stray folder's notes are moved to the folders of the layout, or the folder is kept → a run moves no note and looks at no folder (15 Dec)
- `VU13` a run writes missing types, summaries, tags and fields, and adds links → only a second title becomes a heading, and a summary over the limit is asked about, `VU50` (15 Dec)
- `VU12` two notes about different ones with one title get new titles → nothing changes, and the answer is remembered, `VU26` (15 Dec)
- `VU14` a name written as plain text becomes a link once the model confirms it → the notes keep it as written (15 Dec)
- `VU17` tags that look like one are joined by a synonym on a yes → Vault Check reports them, [`VC16`](103-vault-check.md) (15 Dec)
- `VU18` Vault Rules over their limit get a shorter version from a run → Vault Check reports them, [`RL19`](107-rules.md) (15 Dec)
- `VU25` a scheduled run sends at most a set number of proposals and makes at most a set number of small fixes → every run asks one batch, `VU49` (15 Dec)
- `VU40` the model proposes what each unknown item becomes → Vault Check reports them, [`VC37`](103-vault-check.md) (15 Dec)
- `VU43` `VU44` the model reads notes for mixed subjects, and code moves numbered paragraphs → only a note over the size limit is asked about, and the model writes the texts of a split, `VU43` (15 Dec)
- `VU45` an absolute path into the vault becomes a link, and any other is listed → Vault Check reports a path into the raw records, [`VC42`](103-vault-check.md) (15 Dec)
- `VU46` a note that holds too little is listed → nothing looks for one (15 Dec)
- `VU47` facts due for review and quiet projects are listed → notes carry no review date, and nothing looks for a quiet project (15 Dec)
- `VU48` raw records no note names are listed, and removed on a yes → Vault Check reports them, [`VC17`](103-vault-check.md) (15 Dec)
- `VU49` a running reply shows a page at a time → a run asks one small batch (15 Dec)
- `VU20` code compares each note a change touches with what it became, and refuses one that loses a number, an ID, a date, a row, a link or a paragraph → git keeps every version, and only a new problem refuses a change, `VU21` (15 Dec)
- `VU38` every run keeps each project's Archive section listing its raw records → nothing keeps it; an Archive section a person writes stays valid (15 Dec)
- `VU42` a note that points into a raw record gets the record's data copied in word for word, and the link moved to the Archive section → a pointer into the raw records is a reminder of Vault Check (15 Dec)
- `VU43` an oversized note may be compacted, its history moved word for word into a raw archive record → it is split or deleted (15 Dec)
- `VU13` a repair that writes over a value, removes a field or rewrites a frontmatter that parses is refused, and a status's history moves into the body → it waits for a yes, and git keeps the old status (15 Dec)
- `VU12` a merge writes each field the other note holds differently into the body, and its result keeps every row of both → the kept note's fields stay, and the merged body is the model's (15 Dec)

- Vault Maintenance never touches the raw records or Documents → it may move a note's own originals, unchanged, on a share the person approved, `VU22` (7 Nov)
- Undo refused whenever someone changed the note since → refused only when a later change touches the same lines, `VU29` (7 Nov)
- A failed run said nothing changed → it names each approved change that stayed, with its Undo, `VU30` (7 Nov)
- A stray folder is one the folder list does not name, and Keep this folder adds it as a life area → one the layout does not give, and Keep adds it to the area list, `VU11` (9 Nov)
- The model corrects a wrong `domain` field and links a person, company or thing → no `domain` field, and a link to any other note, `VU13` (9 Nov)
- Vault Maintenance never shortens a note, and a person compacts a note by asking → it proposes compacting an oversized note, with the history moved to the raw archive, `VU43` `VU22` (9 Nov)
- It never changes or deletes the raw records or the files, except a share's originals → it runs the legacy pass and the file sweep, and never edits a record, `VU22` `VU36` `VU37` (9 Nov)
- It removes a note only as the second note of a merge → also on a yes to delete an oversized note, `VU19` (9 Nov)
- Two tags joined by a synonym as a small fix → with a yes, `VU17` (9 Nov)
- A No or an Undo is remembered while the notes stay as they are → while the lines it rested on stay as they are, `VU26` `VU35` (9 Nov)
- Undo's rules on this page → the Undo tool, [`X37`](000-everywhere.md), `VU29` (9 Nov)
- It runs when a person asks and on a schedule → a person or an agent starts it through the Maintenance tool, and a scheduled run is the Hub's, `VU06` `VU07` (9 Nov)
- Code finds every problem → code finds what it can name and lists candidates for what it can only suspect, `VU03` (9 Nov)
- The Vault Maintenance model, set for each person → in Core, the model of the agent that called the tool, and the per-person setting is the Hub's, `VU04` `VU33` (9 Nov)
- A stub filled needs a yes → stubs are only listed, `VU23` `VU46` (10 Nov)
- The model reads every note for stubs, every run → the notes it reads for mixed subjects, `VU46` (12 Nov)
- The link to the raw record stays after its data is copied in → it moves to the project's Archive section, `VU42` (10 Nov)
- A compaction keeps the current state and the note links the history record → only history moves, every current fact and its data stay, and the project's Archive section lists the record, `VU43` (10 Nov)
- The stub check reads every note on the first run → every note in the legacy pass, as `VU44` reads, `VU46` (29 Nov)
- Trimmed to behaviour: the legacy pass's rollout plan; the yes passed to the tool said once in `VU24`; an agent's own idea → [`X11`](000-everywhere.md); a removed file never coming back → [`X31`](000-everywhere.md); why an unreadable file stops a run; the small-fix list said once in `VU13` `VU14` `VU38` `VU41` `VU45`; Hub buttons → [`AP20`](212-approve.md) [`X32`](000-everywhere.md); the "What do people see?" paragraph (29 Nov)

</details>

## With the Hub

The Hub decides **when** a scheduled run starts, shows the lines and the buttons, gives Core each yes and no, and adds the shared zone. It starts Core's own Vault Maintenance, never a copy of it ([`X20`](000-everywhere.md)).

> [!warning] Not true yet, with the Hub
> - Nothing in this section is built.

- **When** the household switches the schedule on, a run starts on the set day and time for every person: by default **every Sunday at 4:00** household time, one hour after the harvest. It is **off by default**. In a scheduled run, the household's choice to schedule it is the permission for small fixes ([`X11`](000-everywhere.md)). 🔲 `VU07`
- **If** the plan is at the **background work threshold** ([`LG15`](208-logins-and-usage.md)), a scheduled run is **skipped** until the next one, and the person's main chat says so. A run a person asks for **runs anyway**. 🔲 `VU08`
- Each proposal follows [`AP20`](212-approve.md), with its **Yes** and **No**. 🔲 `VU24`
- The small fixes of one run share **one line**, with **Undo** for each and **Undo all**. Each change a person approved gets its own line with **Undo** ([`X32`](000-everywhere.md)). The Undo of a share follows [`SZ17`](221-shared-zone.md). 🔲 `VU28`
- A run tidies the person's **own notes**, and the **zone** with only one run on it at a time. A change to a shared note shows to **every person**, with Undo. Notes with the same title in the zone and in the person's own notes are a duplicate too (`VU12`). 🔲 `VU31`
- **Notes to split**: the model finds a note that mixes household and personal facts ([`SZ30`](221-shared-zone.md)). The proposal splits it once: the household part goes to the zone, the personal part stays and links it. The model writes both halves. 🔲 `VU15`
- **A household note in own notes**: the model finds a note the zone's rules send to the zone ([`SZ04`](221-shared-zone.md)). The proposal shares it, through Core's move command ([`SZ14`](221-shared-zone.md)). Its files move with it ([`SZ12`](221-shared-zone.md)). 🔲 `VU16`
- **Links to a note that left the zone** ([`VC34`](103-vault-check.md)): code turns each such link in the person's own notes into **plain words**, the title the note had, read from the zone's history. It is a small fix, with a line and Undo. Only the person's own Vault Maintenance fixes their own notes: another person's tool never does it ([`X36`](000-everywhere.md) [`SZ38`](221-shared-zone.md)). 🔲 `VU34`
- A vault warning's **Fix with an agent** ([`SR21`](215-self-repair.md)) runs Vault Maintenance on that one problem, so a vault has one way to be fixed by a model. **Everything** that run would change, **small fixes included**, is shown first and waits for a **yes**, because the person asked about one warning. 🔲 `VU32`
- The **Vault Maintenance model** is set for each person, and starts as the person's harvest model ([`HV`](104-harvest.md)). Vault Maintenance works on the household's default model ([`X13`](000-everywhere.md)), because code checks every change a model proposes. 🔲 `VU33`

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)), in the reader's language.

| When | The line | ID |
|---|---|---|
| A run ended | Tidied {vault}: {changes}. {n} changes were refused because they would add a problem. Buttons **Undo** for each, **Undo all** | `VU28` |
| Nothing to tidy | {vault} is tidy. Nothing changed. | `VU03` |
| A duplicate | The line of [`VC24`](103-vault-check.md), with Buttons **Merge** **No**. **Merge** is the yes | `VU12` `VU39` |
| A long note | {note} is {words} words long. {Split it, shorten it or delete it}: {preview}. Buttons **Yes** **No** | `VU43` |
| The legacy pass | This vault has an older layout. {change} for {n} notes? Buttons **Yes** **No** | `VU36` |
| A household note to split | {note} holds household and personal facts. Split it into {note} (shared) and {note} (in your notes)? Buttons **Yes** **No** | `VU15` |
| A note to share | {note} is about the household. Share it? Buttons **Yes** **No** | `VU16` |
| A Yes too late | {note} changed after this was proposed. Nothing changed. The next Vault Maintenance run checks it again. | `VU27` |
| An approved change | {change}. Button **Undo** | `VU28` |
| A run failed, nothing stayed | Vault Maintenance of {vault} failed: {reason}. Nothing changed. | `VU30` |
| A run failed, approved changes stayed | Vault Maintenance of {vault} failed: {reason}. These changes you approved stayed: {changes}. Button **Undo** for each | `VU30` |
| Fix with an agent | I can fix {problem}: {changes}, was and now. Buttons **Yes** **No** | `VU32` |
| A run skipped | Vault Maintenance skipped: the plan is at the background work threshold. Next run: {time}. | `VU08` |

| Setting | What it does | Default | Where |
|---|---|---|---|
| Vault Maintenance schedule 🔲 | Whether Vault Maintenance runs by itself (`VU07`). | off | Board |
| Vault Maintenance day and time 🔲 | When a scheduled run starts (`VU07`). | every Sunday at 4:00 household time | Board |
| Vault Maintenance model 🔲 | The model that judges, for each person (`VU33`). | the person's harvest model | each person, Board |

Acceptance tests with the Hub:

- Leave the schedule off for a week: no run starts by itself.
- Switch the schedule on: on Sunday at 4:00 a run starts, and its small fixes share one line with **Undo** for each and **Undo all**.
- Press **Fix with an agent** on a warning for a note with a summary over the limit: a preview shows the new summary, and the note is unchanged until you press **Yes**.
- Link a shared note from your own note, and let another person remove the shared note. Run Vault Maintenance: the link is plain words with the note's old title, and **Undo** brings the link back.
- Write a note in your own notes that the zone's rules send to the zone: a proposal shares it, and its file stays where it was.
- Run Vault Maintenance on a test vault with the household's default model: it finishes, and every change passes its checks.
