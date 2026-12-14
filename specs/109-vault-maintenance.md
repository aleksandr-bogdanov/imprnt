# Vault Maintenance

Draft, checked against commit `89c68f3` · ✅ works (a test proves it) · ⚠️ differs or has no test · 🔲 not built · 📐 a principle, no code test

## In one minute

- **Vault Maintenance tidies a vault.** Over time, models leave a mess: folders nobody asked for, notes about the same thing, notes that break the vault's rules, names that should be links, notes that grew too big or mix subjects, files in the wrong place. Vault Maintenance finds it and fixes it, and **one run leaves none of it silently**: each is fixed, answered by the person, or listed for them. `VU01` `VU11` to `VU17` `VU39` to `VU49`
- A **person or an agent** starts a run through Core's **Maintenance tool**. Core has no scheduler. `VU02` `VU06`
- **Code finds** what it can name and lists what it can only suspect. A **model judges** only what code cannot, and may answer **uncertain**. **Code makes** every change and checks it. `VU03` `VU04` `VU05`
- Text that moves is moved **word for word**, and code refuses any change that would lose a number, an ID, a date, a table row, a link or a paragraph. `VU19` `VU20` `VU22`
- **Small fixes** go in by themselves, such as a missing summary or a name that becomes a link. A **merge, a split, a move, a compaction or a deletion** waits for a **yes**. Every change is a commit the **Undo** tool reverts, and **an undone fix does not come back**. `VU23` `VU24` `VU29` `VU35`
- **Once**, the **legacy pass** moves a vault made by an older Core into today's layout. **Every run** removes files that no record has named for 30 days and keeps each project's **Archive** section current. `VU36` `VU37` `VU38`
- **With the Hub**, runs can be **scheduled**, every change shows as a line with **Undo**, and the shared zone is tidied too. See the last section. `VU07` `VU28`

Words on this page:
- **Vault**: a person's notes, as files in a git repository. **imprnt Core** (Core) keeps it.
- **Run**: one Vault Maintenance of one vault, from its first check to its answer.
- **Finding**: a problem Vault Check reports ([`VC`](103-vault-check.md)).
- **Candidate**: something code can only suspect is a problem, such as two notes that may be about the same thing. A model judges each one.
- **Stray folder**: a folder inside `wiki/` that the vault's layout does not give, usually made by a model that guessed where a note goes.
- **Duplicate**: notes about the same person, company or thing.
- **Plain name**: the name of a person, company or thing written as text in a note, where a note for it exists.
- **Small fix**: a change to a note's frontmatter, links or headings that moves no note and removes no text from its body.
- **Proposal**: a change that waits for a person's yes, shown as was and now.
- **Raw archive**: raw records that hold history moved out of the notes, such as an old build log. They are kept complete and never searched ([`SU24`](100-set-up-a-vault.md)).
- **Legacy pass**: the one run that moves a vault from an older Core's layout and fields into today's.

```mermaid
flowchart TD
  A["`A **person or an agent** starts a run through the **Maintenance tool**`"] --> B["`Code runs **Vault Check** and its own search, and lists every **problem** it can name and every **candidate**. **No model**`"]
  B --> VU03{"`Is there an item **left on the list**?`"}
  VU03 -- no --> D["`The tool's answer **names every change** of the run`"]
  VU03 -- yes --> VU04{"`Can **code fix** it for certain?`"}
  VU04 -- yes --> F["`Code **prepares** the fix`"] --> VU20
  VU04 -- no --> M["`The **agent's model** judges it`"] --> VU04b{"`Is the model **sure**?`"}
  VU04b -- no --> U["`**Nothing proposed.** Listed as **uncertain**`"] --> VU03
  VU04b -- yes --> F2["`Code **prepares** the fix`"] --> VU20
  VU20{"`Does the change **lose nothing** and add **no new problem**?`"}
  VU20 -- no --> R["`**Refused.** The vault stays as it was`"] --> VU03
  VU20 -- yes --> VU23{"`Is it a **small fix**?`"}
  VU23 -- yes --> C["`**One commit**`"] --> VU03
  VU23 -- no --> P["`A **proposal**, was and now, shown to the person`"]
  P --> VU03
  P --> VU24{"`Did the person say **yes**?`"}
  VU24 -- no --> K["`Nothing changes. **Never proposed again** while what it rested on is unchanged`"]
  VU24 -- yes --> VU27{"`Is every note it reads or writes **unchanged** since the proposal?`"}
  VU27 -- yes --> C2["`**One commit**, applied on its own`"]
  VU27 -- no --> K2["`**Refused.** The next run checks it again`"]
```

> [!warning] Not true yet
> - `VU36` is built **after** the rest of Core. It never rewrites git history: the new vault starts with a fresh repository.

## Where does it live?

- **imprnt Core** owns Vault Maintenance: the search, the fixes, the checks on each change, the commits and the record of every No.
- **MCP:** Core's **Maintenance tool** `maintenance`. A model has no other way to start or run Vault Maintenance ([`X33`](000-everywhere.md)). ✅ `VU02`

## Who does what?

- Vault Maintenance **tidies a vault**: it fixes the problems of shape that models leave, and never judges whether a fact is true. ✅ `VU01`
- **Code finds every problem it can name** from the files: Vault Check's findings ([`VC`](103-vault-check.md)), and its own search for stray folders, plain names, broken links that one note can answer, notes over the size limit and files no record names. **What code can only suspect, it lists as candidates** for the model: note pairs that rank each other highest in search (`VU39`), notes that link a raw record instead of holding its data (`VU42`), and the notes to read for mixed subjects (`VU44`). No model searches the vault for problems by itself. ✅ `VU03`
- **The model judges only what code cannot**: which type, area or project a note has, whether notes are about the same thing, whether a name means that note, where a note splits, what a missing summary says, whether a raw record is a document ([`DC19`](106-documents.md)). The model is the agent that called the Maintenance tool: Core calls no model itself. The tool hands it only the notes the question is about. **When** the evidence is thin, as with namesakes, a possible duplicate or a split, the model answers **uncertain**, and nothing is proposed. ✅ `VU04`
- **Code makes every change.** The model answers with its choice, and code writes the note, moves it and rewrites the links. ✅ `VU05`

## When does it run?

- **When** a person asks their agent to tidy the vault, in any words and any language, the agent starts a run through the Maintenance tool ([`X11`](000-everywhere.md)). **Core has no scheduler**: a scheduled run is the Hub's (`VU07`). 📐 `VU06`
- **One run per vault at a time.** A run writes **its own git branch**, the way a harvest does ([`HV33`](104-harvest.md)), so saves never wait for it. Core merges the branch only when its check finds no new problem ([`HV35`](104-harvest.md)). A change a person approved is applied on its own (`VU27`). ✅ `VU09`
- A run has a **time limit**, and the legacy pass has its own. **When** a run passes its limit, it stops and fails (`VU30`). ✅ `VU10`
- **A reply the agent can read.** Each answer of a running run shows what is open **a page at a time**, no larger than a set size: proposals first, then questions, then what is listed for the person, and it counts what waits for the next answers. A question about a note larger than the page still comes, alone. The agent may end the run with questions still waiting: the next run asks them again, and **a note handed out to read and not judged is read in the next run**, as if it had changed (`VU44`). The end names the first questions not judged and counts the rest. ✅ `VU49`

## What does it tidy?

- **Stray folders**: code finds every folder inside `wiki/` that the layout does not give: the folders of the types, the vault's area folders and a project's own folder, `projects/<slug>/` ([`IG20`](101-save-a-note.md)). The model gives each note in it its type, area or project, and code picks the path. The proposal moves the notes, every link follows, and the empty folder goes. **Keep this folder** adds the folder to the vault's area list instead. ✅ `VU11`
- **Notes with the same title** ([`VC24`](103-vault-check.md)) and notes that **only share another name** ([`VC35`](103-vault-check.md)): the model judges whether they are about the same person, company or thing. **When** they are, the proposal is a merge: the kept note gets **every row** of both and the other note's title as another name, and every link to the other note points to the kept one ([`VC26`](103-vault-check.md)). The kept note's type and summary describe the merged note; the other note's are not carried into it. A merged body, as the model writes it or code puts it together, or a new title keeps who said a fact and when only on a line some note held with it ([`SZ37`](221-shared-zone.md)). **When** they are different ones, the proposal gives them titles that tell them apart ([`IG47`](101-save-a-note.md)). ✅ `VU12`
- **Duplicates under different titles**: code lists the note pairs **of the same type** that **rank each other highest** in search, each note searched by its title and summary. A person and an organisation, such as Dr Rossi and the Rossi dental practice, are never one note, so no pair of two types is listed. The model judges each pair with both notes in front of it: the same, different, or uncertain. **When** they are the same, the proposal is the merge of `VU12`. ✅ `VU39`
- **Notes that break the rules** ([`VC`](103-vault-check.md)): the model writes a missing type, summary or tags from the note's own text, shortens a summary over the longest summary ([`IG48`](101-save-a-note.md)), repairs frontmatter that does not parse when it can read what was meant, renames a field its type does not have to the one it has (such as `sources` to `source`), makes a link of a note named as plain text in a field, writes the current status into a status field that holds dated history and moves that history into the body word for word, unless it carries who said it and when, which no note held in its body ([`SZ37`](221-shared-zone.md)), makes a second title a heading, fills a field a declared note shape needs from the note's own text ([`VC40`](103-vault-check.md) [`RL28`](107-rules.md)), and adds a link to another note it is about ([`VC12`](103-vault-check.md)). These change **frontmatter, links and headings only**, never a fact in the body ([`X17`](000-everywhere.md)). A new type that puts the note in another folder is a move (`VU11`). ✅ `VU13`
- **Broken links** ([`VC11`](103-vault-check.md)): **when** a broken link names a file name that **exactly one** note has, such as a relative path, a folder path or the name with its extension, code points it at that note. A link by the bare file name already opens that note, so it is no broken link. Any other broken link stays a finding. ✅ `VU41`
- **Plain names**: code finds every name and other name of a person, company or thing written as text in another note. The model confirms the name means that note, since people can share a first name. Code makes the first mention in each note a link. **A note in a shared folder never gets a link to a private note** ([`SZ10`](221-shared-zone.md)). ✅ `VU14`
- **Tags that look like one** ([`VC16`](103-vault-check.md)): the model judges whether they are the same tag, since a pair such as contact and contract is not. **When** they are, the proposal adds one as the other's synonym in the tag list, so a search finds both. No note changes. ✅ `VU17`
- **Unknown items** at the top of the vault, and files inside `wiki/` that are not notes ([`VC37`](103-vault-check.md)): the model proposes, for each item, what it becomes. A note-like file goes into the notes through the Save tool, a binary file goes into `files/` with a note that names it, a control file goes into `.imprnt/`, and scratch, such as an old backup or a stray working copy, is removed. ✅ `VU40`
- **Notes that point into the raw records instead of holding the data** ([`VC42`](103-vault-check.md)): the model asks of each such note whether it answers, alone, the questions its raw record answers, such as a policy number or a price table. **If** it does not, the proposal copies that data into the note **word for word**, tables as tables, and moves the link to the record into the Archive section of the note's project, or of the note itself when it names no project (`VU38`), so Vault Check no longer reports the note. Data holding a line that carries who said it and when, which no note held, is refused, since a record is no note ([`SZ37`](221-shared-zone.md)). ✅ `VU42`
- **Oversized notes**: code lists every note over the size limit. The model proposes **one** of three: **compact** it, **split** it (`VU44`), or **delete** it. A compaction moves **only history**, the replaced lines and past states, word for word, into a new record in the raw archive. **Every current fact and its data stay in the note**, so the lookup test still holds ([`IG17`](101-save-a-note.md)): a line or table row carrying who said it and when, read as every reader reads it, that no later fact replaced. A compaction that would take a code block's fence away from such a line is refused ([`SZ37`](221-shared-zone.md)). The Archive section of the note's project, or of the note itself when it names no project, lists the record (`VU38`), and the note's body does not link it ([`VC42`](103-vault-check.md)). Nothing is retold. ✅ `VU43`
- **Notes that mix subjects**: the model reads the notes over the size limit, the notes changed since the last run, and every note in the legacy pass, and proposes splitting one that mixes subjects into notes by subject. Every block of text moves **word for word** into **exactly one** of them, the note with the main subject keeps its path, and every link follows. A note put together so that a line carrying who said it and when, shown as code where it stood, is read as a fact is refused ([`SZ37`](221-shared-zone.md)). ✅ `VU44`
- **Absolute paths of a machine** in a note: code finds them. One that points to a note or to a file in `files/` becomes a link. Any other, such as one that points to a raw record ([`VC42`](103-vault-check.md)), is listed for the person. ✅ `VU45`
- **Notes that hold too little to be useful**: the model reads the same notes as for mixed subjects (`VU44`). It judges with no word count, and the run lists each one for the person, with what links to it. Vault Maintenance never writes into one. ✅ `VU46`
- **Facts due for review** ([`VC38`](103-vault-check.md)), and **projects still marked active** whose note has not changed for a set time: the run lists them for the person, and never rewrites a fact itself. **When** the person says what is current, the agent saves it through the Save tool. ✅ `VU47`
- **Vault Rules over their limit** are [`RL20`](107-rules.md)'s. ✅ `VU18`

## What does it do with raw records and files?

- **The legacy pass** runs **once**, on a vault made by an older Core, when a run finds the older layout. It moves the vault into today's ([`SU24`](100-set-up-a-vault.md) [`IG20`](101-save-a-note.md)) and runs the raw pass of [`IG42`](101-save-a-note.md). Code makes every change of it that it can make for certain. A change that moves a note or removes something waits for a yes (`VU23`). 🔲 `VU36`
  - **Notes**: the notes move into `wiki/`, holdings become things, principles become notes in their area, the `domain` field becomes a tag and goes, `kind` goes from plain notes, and an event gets the name its `date` gives it ([`IG48`](101-save-a-note.md)). Every link follows.
  - **Control files**: code makes the index, the tag list and the review list anew in `.imprnt/`. Hand-written text found in an old control file is proposed as a note.
  - **Raw records**: they are regrouped **by kind**, such as transcripts or mail, instead of one folder per source. The same text kept in several places is kept once. Scratch, such as scripts and their output, is removed on a yes. Copies of programs' notes are removed, because the note and git keep them.
  - **Binary files** leave git for `files/`, one file per fingerprint, except evergreen documents, whose files go next to their cards. The same file kept twice is kept once. Every record that named a file names its new path.
  - **Documents** kept as raw records move into Documents, each with its card ([`DC10`](106-documents.md)).
  - **People made from mail header lines**, such as Received or Message-ID ([`IG37`](101-save-a-note.md)), are removed on a yes, and every link to them becomes plain words.
- **The file sweep** removes a stored file only when a document card listed it in its `file` field, and for the last 30 days no card has listed it and nothing in the vault has mentioned its name: no note, card or raw record, as a link, a path or plain words. Every file Core keeps in `files/` gets a short fingerprint in its name, such as `scan-054ede.pdf`. Any text that holds that fingerprint mentions the file, however the rest of the name is written. A file with no fingerprint in its name is never removed. A file no card ever listed is never removed: Vault Check lists it ([`VC39`](103-vault-check.md)) until a card lists it or the person removes it. The sweep needs no yes: deleting the card was the person's change ([`X31`](000-everywhere.md)). The sweep reads only `files/`: an evergreen file leaves with its card ([`DC22`](106-documents.md)). ✅ `VU37`
- **Archive sections**: every run keeps the Archive section of each project note current ([`IG50`](101-save-a-note.md)). A raw record belongs to a project when a note of that project names it, or when a compaction of that project's notes made it (`VU43`). Code adds one line for each such record the section does not list yet, and removes the line of a record that is gone. This is a small fix. ✅ `VU38`
- **Raw records no note names** ([`VC17`](103-vault-check.md)), by any link, not only `source`, where a link to a folder of raw records names every record in it: the run lists them for the person, who has a note made from each through the Save tool or removes it with a yes. ✅ `VU48`

## What does it never do?

- **Vault Maintenance never deletes knowledge without a yes.** It removes a note only as the second note of a merge, once code checked that every row is in the kept note, or when the person says yes to deleting an oversized note (`VU43`). It removes a stray folder only once every note in it has moved. ✅ `VU19`
- **Before every change**, such as a merge, a split or a repaired field, code compares each note it touches with what that note became. Every number, ID, date, table row, link and paragraph the note held must be in the result **as many times as the note held it**, moved word for word, or in the raw archive: two identical payment rows `| 2026-11-01 | 10 | cash |` in one note stay two rows after a merge, and a row that both merged notes hold once stays once. The only exceptions are what the person said yes to remove and the links to a note deleted on that yes, which become plain words (`VU43`), each excused only where it stood: a yes to drop the title "Bakery 2026" never lets a payment of 2 euros go elsewhere. A merge keeps the other note's title as another name (`VU12`), so it needs no exception. Each piece also keeps the headings it stood under: a checkup on Tuesday under Dentist never ends up under Optician. **If** anything is missing, the change is **refused**, and the vault stays as it was. ✅ `VU20`
- **If** a change would add a problem Vault Check did not report before, it is **refused** too. ✅ `VU21`
- It **never changes a fact**, never retells text, and **never edits a raw record or a file** in `files/`. It may add a record to the raw archive (`VU43`), remove a raw record only with a yes, and remove a file no record has named for 30 days (`VU37`). ✅ `VU22`

## How does a person approve?

- These need a **yes**: a merge, a split, a compaction, a deletion, a move into another folder, new titles for namesakes, two tags joined by a synonym, data copied in from a raw record, any change that removes text from a body, and the removal of an item, a raw record or a note. A small fix needs none: the request that started the run is the permission ([`X11`](000-everywhere.md)). The small fixes are those of `VU13`, `VU14`, `VU38`, `VU41` and `VU45`. ✅ `VU23`
- Each proposal says **what changes, was and now** ([`X24`](000-everywhere.md)). The agent shows it to the person and passes the person's explicit yes or no to the tool ([`X10`](000-everywhere.md)). ✅ `VU24`
- **When** a person says **no**, Core records it in the vault's control files, and Vault Maintenance **never proposes that change again** while what it rested on is unchanged: the same lines of the same notes. An edit elsewhere in the note does not bring it back. ✅ `VU26`
- **When** a person undoes a change Vault Maintenance made, a small fix too, Core records it as refused, the same as a no (`VU26`). Vault Maintenance **never makes that change again** while the lines it rested on stay as they are. The harvest follows the same idea ([`HV40`](104-harvest.md)). ✅ `VU35`
- **If** any note a change reads or writes changed after its proposal was made, **the yes is refused**, the answer says so, and the next run checks the notes again. ✅ `VU27`

## Commits and Undo

- **Every change** is its own commit ([`X31`](000-everywhere.md)), so each can be undone alone. **Undo** is the Undo tool's ([`X37`](000-everywhere.md)), with its rules. ✅ `VU29`
- **If** a run fails, none of its small fixes merges, the answer says why, and the next run starts fresh. A change a person approved was applied on its own and stays, and the answer **names exactly each one that stayed**. It says nothing changed only when nothing stayed. The reasons: past the time limit, the model refused the work, Vault Check did not finish ([`X05`](000-everywhere.md)), or a file or folder in the vault cannot be read, which the answer names: the run does not start, and at its end it merges nothing. ✅ `VU30`

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Time limit ✅ | How long one run may take before it stops and fails (`VU10`). | 1 hour | Core settings |
| Reply size ✅ | The most one answer of a running run shows; the rest waits for the next answers (`VU49`). | 60 KB | Core settings |
| Legacy pass time limit 🔲 | How long the legacy pass may take before it stops and fails (`VU10` `VU36`). | 8 hours | Core settings |
| Oversized note ✅ | A note longer than this is listed for compaction, a split or deletion (`VU43`). | 8,000 words | Core settings |
| Quiet project ✅ | How long a project marked active may go unchanged before the run asks about it (`VU47`). | 90 days | Core settings |
| File sweep ✅ | How long a file in `files/` stays after no record names it (`VU37`). | 30 days | Core settings |

## Acceptance tests

The build turns each of these into an automated test.

- **One run leaves no mess silently.** Copy a vault made by an older Core that holds every mess in the table below, start one run, and answer every proposal: afterwards each mess has ended in one of three ways. It is **fixed**, it was **proposed and answered** by the person, or it is **listed as needing the person**. Nothing is left without one of these, and an uncertain answer counts as listed.

| Mess | What one run does | ID |
|---|---|---|
| Unknown files and folders at the top of the vault, such as prompt files, backups, scratch folders and chat logs | each becomes a note, a file in `files/` or a control file, or is removed on a yes | `VU40` |
| Files inside `wiki/` that are not notes, such as system files, an old manifest or a sync marker | moved to `.imprnt/` or removed on a yes | `VU40` |
| Folders made by hand inside `wiki/` | notes moved to the folder their type, area or project gives | `VU11` |
| Old control files at the top, stale or hand-written | made anew in `.imprnt/`, hand-written text proposed as a note | `VU36` |
| The old schema: holdings, principles, `domain` fields, `kind` on plain notes | moved into today's types and fields | `VU36` |
| Events not named from their date, names cut in the middle of a word, a date written twice | renamed from their `date` | `VU36` |
| Frontmatter that does not parse, notes with no type or summary, summaries that are paragraphs | repaired, written, shortened | `VU13` |
| Fields in several forms, dated history in a status field, a note named as plain text in a field, two titles | renamed, made current, made a link, made a heading | `VU13` |
| Notes that link nothing | given a link | `VU13` |
| Broken links: a relative path, a folder path, a name with its extension | pointed at the one note with that name | `VU41` |
| Names that should be links | linked | `VU14` |
| Notes with the same title | merged, or given titles that tell them apart | `VU12` |
| Notes about the same thing under different titles | merged | `VU39` |
| Tags that look like one | joined by a synonym, or left when they differ | `VU17` |
| Notes that point into raw records instead of holding the data | data copied in | `VU42` |
| Absolute machine paths in notes | made links, or listed | `VU45` |
| Oversized notes and logs | compacted, split or deleted | `VU43` |
| Notes that mix subjects | split | `VU44` |
| Raw folders by source, scratch in the raw records, the same text kept several ways | regrouped by kind, kept once, scratch removed | `VU36` |
| Binary files in git, and the same binary kept twice | moved to `files/`, one per fingerprint, except evergreen documents, whose files go next to their cards | `VU36` |
| Documents kept as raw records | moved into Documents, each with a card | `VU36` |
| Raw records no note names | listed, then a note made or the record removed | `VU48` |
| People made from mail header lines | removed | `VU36` |
| Facts due for review, and projects active but quiet | listed, then the person's answer saved | `VU47` |
| Stub notes | listed for the person | `VU46` |

- Make a folder inside `wiki/` that the layout does not give, with two notes in it, and ask an agent to tidy the vault: a proposal moves both notes to their folders. Say yes: the notes are there, every link to them opens, and the folder is gone.
- Say **Keep this folder** instead: the folder is in the vault's area list, and the next run does not propose it.
- Write two notes for one company under two spellings: a merge is proposed. Say yes: the kept note holds every row of both, and every link to the other note opens the kept one.
- Write two notes about two different people with the same name and little in them: the model answers uncertain or proposes titles that tell them apart, and proposes no merge.
- Say no to a proposal, edit an unrelated paragraph of the note, and run Vault Maintenance again: the same proposal does not come.
- Write a note with no summary: the run writes one, the body is unchanged byte for byte, and the Undo tool restores the note.
- Write a note that names a person in plain text: the name becomes a link. Write a note in a shared folder that names a private note: no link is added.
- Give Vault Maintenance a model that drops a table row from a merge: the merge is refused, and both notes are unchanged.
- Change a note after its proposal was made, then say yes: it is refused, and nothing changes.
- Let a run write a summary into a note, undo it, and run Vault Maintenance again: the summary is not written again. Change the text the summary rests on: the next run may write it.
- Approve a merge, then let the rest of the run pass its time limit: the answer names the merge as stayed, and does not say nothing changed.
- Write a project's note of 10,000 words, most of it a dated log: a compaction is proposed. Say yes: every current fact and its data are in the note, the log is a raw record word for word, the project's Archive section lists it, and Vault Check reports no note that points into the raw records.
- Write a project's note whose body only links a raw record that holds a price table: the proposal copies the table into the note and moves the link to the project's Archive section. Say yes: Vault Check reports no note that points into the raw records.
- Delete a document's card and let 30 days pass: the next run removes its file. Name a file from a note's body only: the sweep keeps it.
- Write a link by a relative path, such as `[[../people/sam]]`, to a file name that exactly one note has: the run points the link at that note.
- Run the legacy pass on a vault with holdings, `domain` fields and binary files in its raw records: the holdings are things, the `domain` fields are tags, and the files are in `files/`, named by their records.
- Run Vault Maintenance with a Haiku-class model: it finishes, every change passes its checks, and it answers uncertain where the evidence is thin.

<details><summary>Retired rules</summary>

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
- A run sends **at most a set number** of proposals, and makes at most a set number of small fixes. The rest wait for the next run. 🔲 `VU25`
- The small fixes of one run share **one line**, with **Undo** for each and **Undo all**. Each change a person approved gets its own line with **Undo** ([`X32`](000-everywhere.md)). The Undo of a share follows [`SZ17`](221-shared-zone.md). 🔲 `VU28`
- A run tidies the person's **own notes**, and the **zone** with only one run on it at a time. A change to a shared note shows to **every person**, with Undo. Notes with the same title in the zone and in the person's own notes are a duplicate too (`VU12`). 🔲 `VU31`
- **Notes to split**: the model finds a note that mixes household and personal facts ([`SZ30`](221-shared-zone.md)). The proposal splits it once: the household part goes to the zone, the personal part stays and links it. Every block of text lands **word for word** in **exactly one half**. 🔲 `VU15`
- **A household note in own notes**: the model finds a note the zone's rules send to the zone ([`SZ04`](221-shared-zone.md)). The proposal shares it, through Core's move command ([`SZ14`](221-shared-zone.md)). Its files move with it ([`SZ12`](221-shared-zone.md)). 🔲 `VU16`
- **Links to a note that left the zone** ([`VC34`](103-vault-check.md)): code turns each such link in the person's own notes into **plain words**, the title the note had, read from the zone's history. It is a small fix, with a line and Undo. Only the person's own Vault Maintenance fixes their own notes: another person's tool never does it ([`X36`](000-everywhere.md) [`SZ38`](221-shared-zone.md)). 🔲 `VU34`
- A vault warning's **Fix with an agent** ([`SR21`](215-self-repair.md)) runs Vault Maintenance on that one problem, so a vault has one way to be fixed by a model. **Everything** that run would change, **small fixes included**, is shown first and waits for a **yes**, because the person asked about one warning. 🔲 `VU32`
- The **Vault Maintenance model** is set for each person, and starts as the person's harvest model ([`HV`](104-harvest.md)). Vault Maintenance works on the household's default model ([`X13`](000-everywhere.md)), because code checks every change a model proposes. 🔲 `VU33`

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)), in the reader's language.

| When | The line | ID |
|---|---|---|
| A run ended | Tidied {vault}: {changes}. {n} changes were refused because they would lose data. Buttons **Undo** for each, **Undo all** | `VU28` |
| Nothing to tidy | {vault} is tidy. Nothing changed. | `VU03` |
| A stray folder | {folder} is not one of the vault's folders. Move its {n} notes to {folders}? Buttons **Yes** **No** **Keep this folder** | `VU11` |
| A duplicate | The line of [`VC24`](103-vault-check.md), with Buttons **Merge** **No**. **Merge** is the yes | `VU12` `VU39` |
| Namesakes | {note} and {note} are about different {things}. Rename them to {title} and {title}? Buttons **Yes** **No** | `VU12` |
| Tags that look like one | {tag} and {tag} mean the same. Join them? Buttons **Yes** **No** | `VU17` |
| An unknown item | {item} is not part of the vault. {what it becomes}? Buttons **Yes** **No** | `VU40` |
| Data left in a raw record | {note} does not hold the data of {record}. Copy {data} into it? Buttons **Yes** **No** | `VU42` |
| An oversized note | {note} is {words} words long. {Compact it, split it or delete it}: {preview}. Buttons **Compact** **Split** **Delete** **No** | `VU43` |
| A note to split | {note} holds {subjects}. Split it into {notes}? Buttons **Yes** **No** | `VU44` |
| A stub | {note} holds almost nothing. {n} notes link it. | `VU46` |
| Due for review | {note} says {fact}, due for review since {date}. Is it still true? | `VU47` |
| A quiet project | {project} is marked active and has not changed since {date}. Is it still active? | `VU47` |
| Raw records with no note | {n} raw records have no note: {records}. Make a note from each, or remove them? | `VU48` |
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
| Proposals per run 🔲 | The most proposals one run sends a person (`VU25`). | 5 | Board |
| Small fixes per run 🔲 | The most small fixes one run makes (`VU25`). | 20 | Board |

Acceptance tests with the Hub:

- Leave the schedule off for a week: no run starts by itself.
- Switch the schedule on: on Sunday at 4:00 a run starts, and its small fixes share one line with **Undo** for each and **Undo all**.
- Press **Fix with an agent** on a warning for a note with no summary: a preview shows the summary, and the note is unchanged until you press **Yes**.
- Link a shared note from your own note, and let another person remove the shared note. Run Vault Maintenance: the link is plain words with the note's old title, and **Undo** brings the link back.
- Write a note in your own notes that the zone's rules send to the zone: a proposal shares it, and its file stays where it was.
- Run Vault Maintenance on a test vault with the household's default model: it finishes, and every change passes its checks.
