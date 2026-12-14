# Shared zone

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- The **shared zone** is **part of the Hub**: joining it, syncing it, who is in it and what gets shared are the Hub's. **imprnt Core** keeps only the **shared folder**, a folder inside the vault that is its own git repository, and the **edge rule**, that a shared note never links a private note. `SZ01` `SZ10`
- The **shared zone** is the **main part** of the household's notes. Everything about the household lives there: the home, the household's money, the children, the cars, the family's documents, and the people and companies the household deals with. `SZ01`
- A person's **own notes** keep only what is about **that person alone**: their own health, work, ideas and conversations. A fact about **another household member**, such as their health, plans or job, is **shared**, and records **who said it and when**. `SZ04` `SZ05` `SZ37`
- **The Save tool decides** where a note goes, so a chat and a harvest decide the same way. Code settles most saves. The model decides only for a new note, by **what the note is about, not who said it**. `SZ04` `SZ08` `SZ09`
- **Links point one way:** a private note may link a shared note, and a shared note **never links a private note**. Where it would, it names the note in plain words, and the private note gets the link instead. `SZ10` `SZ11` `SZ13`
- **One note per person, company or thing**, in the zone. A note that mixes household and personal facts is **split once**. `SZ27` `SZ30`
- **Sharing moves a note**, with its raw records, and never copies it. A note's files move with it. Every change shows in the chat with **Undo**. **Removing or taking back** a shared note is never blocked by other people's links: each person's own Vault Maintenance fixes their own. `SZ14` `SZ12` `SZ17` `SZ38`

Words on this page:
- **Vault**: a person's notes, as files in a git repository. **imprnt Core** (Core) keeps it.
- **Hub**: the program that runs the household's chats. The **Board** is its web page.
- **Zone**: the shared zone. It is its own git repository, the **shared folder** inside every person's vault.
- **Own notes**: the rest of a person's vault.
- **Save tool**: Core's tool that writes every note. Chats and harvests reach the vault only through Core's tools ([`X33`](000-everywhere.md)).
- **Raw record**: the text a note was made from, such as a transcript or a pasted email. It lives in `raw/`.
- **File**: a binary, such as a scan, a photo or a voice note. It lives in `files/`, or the zone's `_files/`, outside git, except an evergreen document's, next to its card ([`DC26`](106-documents.md)).
- **Zone's rules**: a file in the zone with the rule text below and the language.

```mermaid
flowchart TD
  S["`The **Save tool** gets a note`"] --> SZ08a{"`Does the note **already exist**?`"}
  SZ08a -- yes --> U["`Updated **where it is**`"]
  SZ08a -- no --> SZ08b{"`Is it a new person, company or thing that a **shared note links**?`"}
  SZ08b -- yes --> Z
  SZ08b -- no --> SZ04{"`Do the **zone's rules** send it to **the writer's own notes**?`"}
  SZ04 -- yes --> O["`Saved in **the writer's own notes**`"]
  SZ04 -- no --> Z["`Saved in the **zone**`"]
  Z --> SZ10{"`Does it link a **private note**?`"}
  SZ10 -- yes --> SZ13["`The shared note names it in **plain words**. The private note **gets the link**`"]
  SZ10 -- no --> SZ37
  SZ13 --> SZ37{"`Does it hold a fact about **another household member**?`"}
  U --> SZ37
  O --> SZ37
  SZ37 -- yes --> P["`The note records **who said it and when**`"] --> C
  SZ37 -- no --> C["`**One commit** in each repository it touched. **One line** in the chat with **Undo**`"]
```


> [!warning] Not true yet
> - `SZ04` `SZ05` `SZ06` `SZ08` `SZ09` `SZ10` `SZ14` `SZ20` `SZ21` `SZ25` `SZ26`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - `SZ32` `SZ36` only the move command's half is built: Vault Check reports no link left to a shared note's old name and no plain name left after a share ([`VC27`](103-vault-check.md) [`VC28`](103-vault-check.md)), Vault Maintenance fixes no link to an old name, and nothing merges two notes in the zone with their links fixed.
> - `SZ38` not built: another person's links to a removed or taken-back shared note are reported as ordinary broken links, and nothing turns them into plain words ([`VC34`](103-vault-check.md) [`VU34`](109-vault-maintenance.md)). They stay until someone edits each one.
> - `SZ17` one commit in each repository a save or a move touched, both marked with the same save, and one line with Undo for each save, have tagged tests, but are not yet verified in full; Undo reverting both commits or neither is done.

## Where does it live?

- **The Hub** owns the zone: it makes the zone at install, joins every person to it, keeps every copy up to date ([`SY`](213-vault-sync.md)), and keeps the zone's rules, changed on the Board.
- **imprnt Core** keeps only the **shared folder** and the **edge rule**: the Save tool refuses a shared note that links a private note, and Vault Check reports one (`SZ10`). Without the Hub, Core's Save tool and Vault Maintenance write nothing in a shared folder.
- The zone is **its own git repository**, at the same folder inside `wiki/` in every person's vault (`wiki/household` by default), declared in the vault's Shared folders setting ([`VC37`](103-vault-check.md)). The vault does not track it, so private history and shared history never mix. ✅ `SZ06`
- **Search** finds shared and own notes together. ⚠️ `SZ06`
- A household **without the Hub** can keep a shared folder too: Core's Search reads any git repository they declare as a shared folder, and Vault Check reports a shared note that links a private one. Core's Save tool writes nothing there, so its notes are written by hand. It has no zone's rules, no sync and no Board. ⚠️ `SZ21`

## Who is in it?

- **One zone per household**, with **every person** in it. There is no zone for a smaller group. ✅ `SZ02`
- A vault has **at most one zone**. The zone is **meant for a household**, not a team at work. Nothing checks this. ⚠️ `SZ25`
- **Everyone reads and writes** the zone. There are no access limits ([`X15`](000-everywhere.md)), so the line between shared and own is about **what a note is about**, never about secrets. ✅ `SZ19`
- A **new person** in the household sees every shared note from their first day. ✅ `SZ03`
- Each vault names **its own person**, so the Save tool knows whose own notes are whose. The person is the machine account's full name unless a command changes it, and the Hub's install names each person ([`SU15`](100-set-up-a-vault.md) [`IH06`](200-install-hub.md)). A rename on the Board changes the person's name in the rules' list of people and in their card in the zone too ([`BD60`](218-the-board.md)). ✅ `SZ20`

## What goes where?

- The **zone's rules** are the Hub's, in the file `_rules.md` at the top of the zone, which Search and Vault Check skip. They hold the rule text and the language, and change **only on the Board**, with a yes and a line to every person. When the model must decide, the Save tool shows the rule text with its answer. ✅ `SZ07`
- The rule text a household starts with. Code puts the list of the household's people above it.

  > You decide where one note from a person's private vault belongs: "household" (the shared zone of the household named above) or "personal" (the writer's own notes). Judge the note by its subject. A lesson, mistake, how-to, purchase or article counts as its subject.
  >
  > Go through these in order and stop at the first that fits:
  > 1. A gift idea or surprise for a member: personal.
  > 2. Any member's person card, the writer's included: household. Anything about a child of the household: household.
  > 3. A fact about another member, not the writer, such as their health, plans or job: household.
  > 4. The writer's job, employer, colleagues and clients; the writer's own earnings, such as royalties; the writer's hobbies, music, writing, gadgets, body and health; their beliefs, opinions and friends; software the writer builds for other people, even about households: personal.
  > 5. Money, savings, pension, taxes, insurance, benefits, bank, official papers or residence of any member; the home, bills, appliances and chores; the cars; family photos; the household's bookkeeping and its tools; the landlord, insurers, advisers, doctors, lawyers and authorities the family uses: household.
  > 6. Anything else: personal.
  >
  > Answer "mixed" only for a note that clearly holds both kinds and should be split.

  ⚠️ `SZ04`
- A person's **own notes** keep what is about them alone. The chat line says **"in your notes"**, never "only you": everyone in the household could read them ([`X15`](000-everywhere.md)). ⚠️ `SZ05`

## How does a save decide?

- **Code settles a save where it can.** An existing note is **updated where it is**. A new person, company or thing that a shared note links is **saved in the zone**. Only for any other new note does the model have to say **shared or own**, and the Save tool refuses a new note without it ([`X09`](000-everywhere.md)). The refusal shows the zone's rule text, which Core passes on without reading its meaning ([`RL22`](107-rules.md)). The Save tool calls no model ([`SU16`](100-set-up-a-vault.md)): the chat's own model reads the rule text and sends the save again, saying shared or own. **When unsure, the note is own**: the rule text ends with "Anything else: personal". ⚠️ `SZ08`
- A **harvest** saves through the same tool, under the same rules. It never moves or deletes a note: a move it would need becomes a button in the chat, for the chat's own person, whose notes it harvests, whoever wrote in the chat last. ⚠️ `SZ09`
- **The model decides** for a new note, by the rule text alone. A wrong call costs one Undo. ⚠️ `SZ26`
- The zone is written in **one language**, English unless the household picks another. The language is part of the rule text, so picking another on the Board changes the rule text. A chat translates when it reads to a person in another language. Data such as numbers, contract text and tables is never translated. ✅ `SZ15`

## People, companies and things

- **Every person in the household** has one note in the zone, the writer included, and so does every person, company and thing the household deals with. ✅ `SZ27`
- A person's note in the zone holds what the household needs: **identity, documents, contacts, role in the household**. For a household member it also holds, or links, what other members tell about them (`SZ37`). For anyone else, what only the writer needs, such as their own view of the person, goes to the writer's own note, which links the shared one. ✅ `SZ27`
- **A fact one member tells about another member**, such as their health, plans or job, goes to the zone, like every household note. The note records **who said it and when**, next to the fact, because what one person says about another may be wrong. The save takes both with the fact ([`IG45`](101-save-a-note.md)). A note split as it is shared names its shared half's told lines, and Core's move command writes who said each and when, the vault's person and its clock, as the save does ([`SZ30`](221-shared-zone.md)); the model never writes that mark. A told line is looked for in the note's body alone, never its frontmatter, first among the lines without that mark, so a fact told again next to an earlier marked copy gets its own. A line that already carries who said it and when keeps that mark, named with it or without it, so the time it was said is never overwritten, but only when the note, or another note of the vault, held that line with that mark before. The model never writes that mark, in any note: any line of a note's text the model gives, shared or own, of either half of a split, or of a body Vault Maintenance puts together, from the model's words, such as a merged body or a new title, from a raw record's data or a status field's history, or from a note's own lines in a new order, such as a merge, a split or a compaction, checked as put together, named as told or not, carrying a mark that no note of the vault held on that same line when the save, split or Maintenance judgement began, one the model typed or a marked line reworded, is refused with that reason; a marked line any note holds, copied word for word with its mark, is kept, so a new note such as a revised document's card keeps where the fact came from; a changed fact still gets its mark from the save. A line carries the mark wherever the vault reads one when it orders facts: at the line's end or in a table row's last cell, before a block mark or a replaced-by mark, struck through or not, read with the strike marks and replaced-by marks taken off first, also inside the mark; a line is the same line whatever its line ending. A line in a code block is never a fact: it carries no mark, so it is never checked, never makes the same line elsewhere a held one, and a told line is never found there; a body put together so that a marked line shown in a code block is read as a fact, such as by a compaction that takes the block's fence away or by a changed fact's new line, is refused: Save checks the body a changed fact puts together, the lines it wrote aside. A changed fact's new line, read as Save writes it, its list mark taken off, is never a code block's fence, and a struck line never opens one. The check reads the text as the model gave it, before the links in it to a shared note the same save removes become words. The stamp check runs where Core writes model text; edits made outside Core's tools and the Hub's sync merge are not checked. A gift idea or a surprise for a member stays in the writer's own notes (step 1). ✅ `SZ37`
- Each person, company and thing keeps **one note**: finding the existing one is [`IG09`](101-save-a-note.md) [`IG11`](101-save-a-note.md) [`IG44`](101-save-a-note.md), and duplicates are [`VC24`](103-vault-check.md) [`VC25`](103-vault-check.md) and [`VU`](109-vault-maintenance.md).
- A note that mixes household and personal facts is **split once**: the household part goes to the zone, the personal part stays in own notes and links it. Code checks only what it can tell without judging meaning. A number or ID is a run that holds a digit or two capitals, such as `4471-A` or `XkQpRt`. Each one in the body stays in the halves **at least as often** as the body holds it. Each one in a frontmatter field but `source` and `updated` stays **at least once** anywhere in the halves, since each half writes its own summary. A value a half holds in a field other than `summary`, such as a policy number moved into `policy`, counts toward the body's count; a summary is in addition to the data, so one that restates a number never stands in for a body line that held it. The halves add **no run with a digit**. A name, a unit or a label the rewording brings, such as `GmbH`, `EUR` or `ID`, may be added. Each table and each block mark lands whole in exactly one half. A value both halves keep is never counted as lost. A new `updated` is never refused; new summaries, new links, rewording and divided lines are refused only when they lose a number or ID, or add a number. What code cannot tell, such as a lowercase ID like `abcd-efgh`, the model keeps: the Vault Brief and the Share action tell it to keep every identifier, number and field value in one of the halves. A refused split says what its halves leave out, hold fewer times than the body with both counts, or add, in Core's answer and in the chat line. A split refused for any other reason, such as one asked as a move back, an excerpt not word for word or a place taken, says that reason. ✅ `SZ30`
- **When** a note in the zone is renamed, Core's move command fixes every link to it in the vault and the zone, in the same commits, with a line and Undo. ✅ `SZ32`
- **When** two notes in the zone are merged, their links are fixed the same way. A link the move command left to the old name, such as one in a copy that synced later, is found by Vault Check, which names the new one, and fixed by Vault Maintenance ([`VC28`](103-vault-check.md)). Vault Check only finds them. 🔲 `SZ32`

## Links

- A **private note may link** a shared note. ✅ `SZ11`
- A **shared note never links** a private note. The Save tool refuses such a save whole, and the model fixes it in the same turn: it names the private note in plain words, or, when the person asked for it, shares the linked person, company or thing too. ⚠️ `SZ10`
- **When** a shared note names a private note in plain words, the Save tool adds **the link to the shared note inside the private note**, in the same commit, so no connection is lost. ✅ `SZ13`
- Vault Check **never asks** a shared note to link a private note. ✅ `SZ18`
- **When** a private note that a shared note names in plain words is **shared later**, the plain name becomes a link again: Core's move command does it, from the link the private note kept. ✅ `SZ36`
- A plain name the move command left is found by Vault Check, with the link the private note kept ([`VC27`](103-vault-check.md)). 🔲 `SZ36`

## Sharing and moving back

- **Sharing moves a note** into the zone. A person asks in a chat, the chat offers a **Share** button, and when the person presses it, Hub code runs Core's move command, a CLI command the Hub's build adds to Core ([`X33`](000-everywhere.md)). Core has no move tool for a model. Every link to it in the vault is updated, and the chat says **who sees it now**. There are no copies. ⚠️ `SZ14`
- A note's **raw records move with it** when no private note uses them. Audio transcripts and chat exports move only after the person says yes. **Its files move with it**: an evergreen file next to its card, any other file into the zone's `_files/` under the same name ([`DC26`](106-documents.md)). Taking it back moves them back, and the sync then removes the file from every other person's `_files/` on every machine; a file written there later with the taken-back file's key as its text is only that text ([`SY21`](213-vault-sync.md)). ✅ `SZ12`
- **When** a raw record also feeds private notes, such as an old diary dump that feeds several notes, a **dated excerpt** of the part the shared note needs goes to the zone, and the whole record stays private. **The model** decides which part that is. ✅ `SZ34`
- A note saved into the zone keeps its raw records **in the zone**. The zone keeps its raw records in `_raw/` and its files in `_files/`, folders Search and Vault Check skip. A document's card and file go there, as Documents decides ([`DC`](106-documents.md)). ✅ `SZ22`
- **When** a person asks, a shared note **moves back** into their own notes, the same way. Shared notes that linked it name it in plain words. The person who moved it gets the line with **Undo**. Every other person gets the same line **without Undo**, in their General ([`X36`](000-everywhere.md)). ✅ `SZ16`
- **Removing a shared note, or taking it back, is never refused because other notes link it.** The person's own links follow the note when it moves back, and become plain words when it is removed, in the same commit. Shared notes that link it name it in plain words. **Other people's own notes are never edited** by this person's tools ([`X36`](000-everywhere.md)): their links to it go dead. Undo of a share works the same way. Only the person who removed or took back the note gets **Undo**. Every other person gets a line without it, in their General. ✅ `SZ38`
- Each other person's own Vault Check finds those dead links and sees in the zone's history that the note left the zone ([`VC34`](103-vault-check.md)), and their own Vault Maintenance turns each into plain words ([`VU34`](109-vault-maintenance.md)). 🔲 `SZ38`

## Commits and Undo

- A save or a move makes **one commit in each repository it touched**, both marked with the same save. The chat gets **one line** with **Undo** for each save, also when one answer saves several notes ([`X32`](000-everywhere.md)). ⚠️ `SZ17`
- **Undo reverts both commits or neither**, through Core's Undo tool ([`X37`](000-everywhere.md)). If someone changed the note since, Undo is refused and the line names who. ✅ `SZ17`
- Two people's changes to the same lines of a shared note: [`SY24`](213-vault-sync.md). The backup of the zone: [`BK37`](214-backup.md).
- The zone holds no index, tag list or review list: each vault builds its own in `.imprnt/`, with the shared notes in them ([`VC03`](103-vault-check.md)). ✅ `SZ35`

## Joining

- **The Hub's install joins the zone** for every person: it fetches the zone into each vault and declares the shared folder. Core's setup asks nothing about a zone ([`SU25`](100-set-up-a-vault.md)). ⚠️ `SZ20`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)), in the reader's language.

| When | The line | ID |
|---|---|---|
| A save | Saved: {note} (shared) · {note} (in your notes). Buttons **Show changes** **Undo** ([`X32`](000-everywhere.md)) | `SZ17` |
| A note was shared | {note} is now shared, with {records}. {people} see it. Button **Undo** | `SZ14` |
| A note moved back | {note} is in {person}'s notes again. Button **Undo** for the person who moved it, none for the others | `SZ16` |
| A shared note removed, to every other person | {note} is no longer shared. Links to it in other people's notes become plain words at their next Vault Maintenance run. | `SZ38` |
| A harvest needs a move | {note} links {name}, which is in your notes. Button **Share {name} too** | `SZ09` |
| A share or move refused | {note} was not moved: {reason}, such as "its halves hold 320 1 of the 2 times the note's body does" or "another note already has that name there" | `SZ30` |
| Undo pressed, while it runs, edited over its line | **Undoing...** by {person}, {time}. ([`AP15`](212-approve.md)) | `SZ17` |
| Undo done, edited over its line | **Undone** by {person}, {time}. ([`AP15`](212-approve.md)) | `SZ17` |
| Undo refused, edited over its line | **Undo failed:** {person} changed {note} since. Nothing was changed. | `SZ17` |
| Undo could not run, edited over its line | **Undo failed:** the change could not be taken back as it is now. Nothing was changed. | `SZ17` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Shared notes folder | The folder the zone has in every vault. | `wiki/household` | the Hub's install |
| Rules ✅ | What goes to the zone and what stays in own notes (`SZ04`). | the text above | Board |
| Zone language ✅ | The language shared notes are written in (`SZ15`). | English | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Tell one person's chat the new rent. Ask another person's chat for the rent: it answers from the same note.
- Tell a chat a household matter, such as a new car insurance, without saying where to save it: it lands in the zone.
- Tell a chat something about your own work: it lands in your notes.
- Save a shared note that mentions your private health note: the shared note names it in plain words, and the health note links the shared one.
- Share a card of an archive document: the card is in the zone, its file in the zone's `_files/`, and another person's chat opens it.
- Press Undo on a save that touched both repositories: both are back as they were.
- Tell your chat another member's new medicine dose: it lands in the zone, and the note names you and the time you said it.
- Ask your chat for a gift idea for another member: it lands in your notes.
- Save your own note about a person who has a shared note, linked to it: the save is not refused, and Vault Check reports no duplicate.
- A second person's own note links a shared note. Take the shared note back into your notes: it is not refused, and nothing in the second person's notes changes. Their next Vault Check reports the link to a note that left the zone, and their Vault Maintenance turns it into plain words.
- Run Core's setup on a new machine: it asks nothing about a zone. Install the Hub for the household: every person's vault has the zone.

<details><summary>Retired rules</summary>

- Name matching, the duplicate finding and relinking described here → owned by [`IG09`](101-save-a-note.md), [`VC24`](103-vault-check.md) and [`VC27`](103-vault-check.md) (6 Nov)
- A shared zone for 2 people only → any number of people, one zone for all, `SZ02` (10 Sep)
- Household facts from a harvest go to the private vault → a harvest saves like the chat, `SZ09` (13 Oct)
- Only what is truly shared goes to the zone → everything about the household goes to the zone, `SZ04` (1 Nov)
- Sharing a note made from a private file is refused → the file moves with it, `SZ12` (1 Nov)
- "Share anyway" with links that do not open for others → a shared note never links a private note, `SZ10` `SZ13` (1 Nov)
- Several zones in one vault → at most one, `SZ25` (1 Nov)
- A team zone with "Save without asking" off → no team zones at all, `SZ25` (1 Nov)
- Summary and tags in every zone language → one zone language, English by default, `SZ15` (1 Nov)
- A fact about another household member goes to the writer's own notes → to the zone, with who said it and when, `SZ04` `SZ27` `SZ37` (7 Nov)
- The shared zone as a Core feature → a Hub feature. Core keeps only the shared folder and the edge rule, `SZ01` `SZ21` (9 Nov)
- Core's setup asks for the zone's address and the vault's person → setup asks nothing, the Hub's install joins the zone and names each person, `SZ20` (9 Nov)
- Sharing through Core's move tool → a Hub button that runs Core's move command, `SZ14` `SZ16` (9 Nov)
- A note's original files move into the zone with it → only its raw records and its card move, a file in `files/` never moves, `SZ12` `SZ22` `SZ34` (9 Nov)
- A file in `files/` never moves on a share → it moves with its note, `SZ12` `SZ22` (17 Nov)
- `SZ23` an agent merges two people's changes to a shared note → [`SY24`](213-vault-sync.md) (29 Nov)
- `SZ24` the backup copies the zone once → [`BK37`](214-backup.md) (29 Nov)
- A zone save's two commits marked with the same turn → with the same save, so each save has its own Undo, `SZ17` (3 Dec)
- Every person gets Undo when a shared note moves back or is removed → only the person who did it; the others get the line without Undo, `SZ16` `SZ38` [`X36`](000-everywhere.md) (3 Dec)
- A line whose Undo was pressed read Approved → Undone, by whom and when, `SZ17` [`AP15`](212-approve.md) (4 Dec)
- A refused Undo was a line of its own, "{person} changed {note} since. Nothing was undone." → its question's line says Undo failed with why, `SZ17` [`AP15`](212-approve.md) (5 Dec)

</details>
