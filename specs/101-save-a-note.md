# Save a note

Draft, checked against commit `89c68f3` · ✅ works (a test proves it) · ⚠️ differs or has no test · 🔲 not built · 📐 a principle, no code test

> [!warning] Coverage not verified
> `IG22` have no tagged automated test.

## In one minute

- The **Save tool** is the **only way a note gets into the vault**, and **one call** writes a note that the next search finds. The model hands it the note, and **code checks it, picks its folder and writes it**. `IG01` `IG02` `IG04` `IG20`
- **Look before you write:** a fact goes into the note that already covers its subject. The **model** judges whether a note is the same person, company or thing: code lists the notes a new note's **title, file name and other names** match, and the model looks for any **number or code** in it that names one thing only, such as a number plate, a policy number or an IBAN. A match never refuses a save. `IG08` `IG09` `IG11`
- **The data is the knowledge:** numbers, IDs, dates, prices, doses, tables and contract text are copied into the note **exactly**, never rounded or retold. The summary is added to the data and never replaces it. `IG16` `IG17`
- **A changed fact replaces its line**, as a plain edit; git keeps the old line, and Undo brings it back. `IG45`
- Every note says **what it is**, has a **one-line summary** and **tags** for its topic, and links the notes it is about. A note that does not parse, carries a field its type does not have or has a name the file system cannot take is **refused**, never cut or guessed. **A refusal names every reason at once.** `IG19` `IG23` `IG26` `IG48` [`RL27`](107-rules.md)
- The **raw records** in `raw/` keep the text a note was made from, such as a transcript or pasted text. Every **binary file** except an evergreen document's, such as voice audio or a photo, sits in `files/`. A **document** gets a card. `IG27` `IG28` `IG29` `IG49`
- **Every save is a commit**, which the **Undo tool** reverts. **A write around the Save tool**, such as a script, is checked and committed at the next tool call. `IG39` `IG02` [`X37`](000-everywhere.md) [`X39`](000-everywhere.md)

Words on this page:
- **Vault**: a person's notes, as files in one git repository. The notes sit in `wiki/`, with `raw/`, `files/` and `.imprnt/` next to it ([`SU24`](100-set-up-a-vault.md)). **imprnt Core** (Core) keeps it.
- **Save tool**: Core's MCP tool `save`, which writes every note.
- **Source**: what a note was made from: a chat, a transcript, a recording, pasted text or a file.
- **Frontmatter**: the block of fields at the top of a note, such as its type and summary.
- **Tag list**: the vault's list of tags in use, with the tags that mean the same thing.
- **Other names**: the names a person, company or thing is also known by, kept in the note's `aliases` field.
- **Link**: a reference from one note to another by its file name, such as `[[people/a-person]]`.
- **Area**: a folder for one part of life, such as health or work. The vault names its own.
- **Raw records**: the folder `raw/` of unchanged text sources. Search never reads it.
- **Files**: the folder `files/` that holds every binary file except an evergreen document's, such as voice audio, photos and archive documents. Git does not keep it, and search never reads it.
- **Fingerprint**: a short code computed from a file's bytes. The same bytes always give the same fingerprint.
- **Document** and **card**: an original file someone issued, and the note that describes it ([`DC`](106-documents.md)).
- **Shared folder**: a folder inside the vault that is its own git repository. A shared note never links a private one ([`SZ`](221-shared-zone.md)).

```mermaid
flowchart TD
  S["`A model or a script hands the **Save tool** one or more notes`"] --> IG04{"`Does every note **parse**, with a **type**, a **summary**, **tags**, a **title** and only the **fields its type has**?`"}
  IG04 -- no --> R["`**Refused** with **every reason at once**. **Nothing is written**`"]
  IG04 -- yes --> NEW{"`Is it a **new note**?`"}
  NEW -- no --> IG05
  NEW -- yes --> IG20["`**Code picks the path** from the type, the area or the project`"]
  IG20 --> IG05{"`Would the save leave a **new problem**, such as a link to a note that does not exist?`"}
  IG05 -- yes --> R
  IG05 -- no --> IG29{"`Was a **document file** given with it?`"}
  IG29 -- yes --> DC["`**Refused**: the file is a **document**. The model adds it with the **documents** tool, then saves the note with a link to its **card**`"]
  IG29 -- no --> IG28{"`Was it made from a **transcript**, a **recording**, **pasted text** or **another file**?`"}
  IG28 -- yes --> K["`Text is kept **once** in **raw/**, a binary **once** in **files/**, and the note **names it**`"]
  IG28 -- no --> C
  K --> C["`**1 commit**. The tool answers **status saved**, with the notes a new note's names **match**, and the **Undo tool** can revert it`"]
```

> [!warning] Not true yet
> - `IG08` the vault's rules ask the model to search first, and nothing checks that it did.
> - `IG42` not built: a vault keeps the raw records it already has as they are ([`VU36`](109-vault-maintenance.md)).
> - `IG33` a note a program saves into a shared folder keeps no record at all. No test covers where a person's records live.
> - `IG49` a kept evergreen document added again as a bundle keeps its card in its area.
> - `IG02` with the Hub, a note written around the Save tool is named in the turn's line like any other save, with Undo. No line says it was written outside the Save tool.

## Where does it live?

- **imprnt Core** owns the Save tool, the raw records, the files and the checks a save runs.
- A **harvest** saves through the same tool, under the same rules ([`HV`](104-harvest.md)).
- **Documents** has its own tool ([`DC09`](106-documents.md)). **Search** is [`RC`](102-find-a-note.md), **Vault Check** is [`VC`](103-vault-check.md), and the **Undo tool** is [`X37`](000-everywhere.md).
- The folders of a vault are [`SU24`](100-set-up-a-vault.md). Every folder on this page sits inside `wiki/`, except `raw/` and `files/`.

## How does a note get in?

- **A model saves only through Core's MCP tool `save`**, the Save tool. It is **the only way** a note gets in. Scripts reach the same code through the CLI. A chat's model has no imprnt command ([`X33`](000-everywhere.md)). ✅ `IG01`
- The model hands the tool **the whole note**, its fields and its body, or for an existing note **the change**. **Code writes the files**, never the model. **One call** writes a note that search finds, with nothing left for the model to do. ✅ `IG02`
- **When** a note is written **around the Save tool**, such as a direct file write or a script, nothing blocks it: the next Core tool call that writes commits and checks it ([`X39`](000-everywhere.md)). ✅ `IG02`
- One save may hold **several notes**, such as a new person and the note that links them, and the source they were made from. **All of it is saved, or none.** ✅ `IG03`
- Before it writes, code checks the note's **shape**: a type from the list, a one-line summary, at least one tag, a title, and the fields its type needs. **If** anything is missing, the save is **refused with the reason** from a fixed list ([`X05`](000-everywhere.md)), and nothing is written. ✅ `IG04`
- **If** the save would leave a **new problem** that Vault Check finds, such as a link to a note that does not exist, it is refused with the list of problems. The model fixes them and saves again, for example with the missing person's note in the same save. Only real breakage refuses: a broken link, a missing type, summary or tags, a field its type does not have, a broken note shape, clash markers. **Reminders**, such as a fact due for review, two tags that look alike, a note that links no other note, two notes with the same title, a pointer into the raw records or a record no note names, **never refuse a save**. ✅ `IG05`
- **A refusal names every reason at once**: the note's own checks, the source, the path and what Vault Check would find all run on the whole save, even when one of them refuses it already, and each problem is named once ([`RL27`](107-rules.md)). ✅ `IG05`
- **The Save tool also refuses** a note whose frontmatter **does not parse**, a **field name its type does not have**, a field that names a note but **holds no link**, a **summary longer than the longest summary**, and a **file name the file system cannot take**: more than 250 bytes with its `.md`. A long name is refused, never cut. ✅ `IG48`
- **Code names an event's file from its `date`**, such as `events/2026-03-04-boiler-service`, and **never adds a date** that the name already starts with. ✅ `IG48`
- **If** the Vault Rules declare a **note shape**, such as "a note tagged transaction needs an amount and a category", a note that breaks it is refused ([`RL28`](107-rules.md) [`VC40`](103-vault-check.md)). ✅ `IG48`
- Saving a note **unchanged** writes nothing and makes no commit. ✅ `IG06`
- **When** a program saves a note under a name a note with **other content** already has, nothing is overwritten: the save is refused, the refusal names both notes, and nothing is written. ✅ `IG07`

## Is the note already there?

- **Look before you write.** The model **searches the vault first** and adds to the note that covers the subject. A new note is made only when nothing covers it. There is no fixed shape and no fixed number of notes. A dated occurrence, such as a car's service, gets a note of its own only when no note covers its subject. ⚠️ `IG08`
- When it saves a new note, the Save tool **lists the notes it matches** by **title, file name and other names**, across the vault's notes and the save's other new notes, each with what matched, in `similar` on its answer. A match **never refuses** a save: whether it is the same person, company or thing is the model's call, and when it is, the model undoes the save and updates that note. This keeps **one note per person, company or thing**. ✅ `IG09`
- Those names are compared without case or accents (in Latin, Cyrillic and Greek letters), with the same folding search uses, and a name in the Cyrillic or Greek alphabet matches its Latin transliteration. **A one-word name** matches a note when it is a word of that note's own name, never of the words in brackets after it: "Sam" finds "Sam Miller", "Weber" finds "Dr Weber (dentist)", and "Dentist" finds neither. **If** a one-word name fits more than one note, every one is listed. ✅ `IG10`
- **Numbers and codes** are the **model's call**: before it makes a new note, the model searches the vault for any number or code in it that names one thing only, such as a number plate, a policy number or an IBAN, and decides whether a note that holds it is about the same thing. Code never compares numbers. ✅ `IG11`
- **Namesakes**, such as two people with the same name, get **titles that tell them apart**, as Wikipedia does, such as "Sam Miller (dentist)" next to "Sam Miller (neighbour)". The Vault Rules tell the model so; two notes with the same title are a reminder of Vault Check ([`VC24`](103-vault-check.md)), never a refusal. 📐 `IG09`

## How is a note updated?

- A changed fact is **updated in the note that holds it**. The model gives the Save tool the whole new text with the fingerprint open gave, or each **changed fact**: the line or table row it replaces and the new one, and the frontmatter field that holds its current value. Code replaces that line in place, keeping its list mark, quote or table row, and never in a code block; a line the note does not hold is refused. git keeps the old line, and Undo brings it back. The frontmatter holds the current state and is rewritten freely ([`X17`](000-everywhere.md)). ✅ `IG45`
- **When** two messages disagree and the model cannot tell which is current, it asks the person. Code never orders facts. 📐 `IG45`
- **When** a person, company or thing is renamed, the old name moves to its **other names** and the **file name stays**, because the file name is the note's permanent ID. ✅ `IG15`

## What must a note hold?

- **The data is the note.** Tables stay tables and lists stay lists. Numbers, IDs, dates, prices, doses, contact details, account and contract numbers, and contract text are copied **exactly**, in full, never rounded or retold. Writing the summary, tags and links **adds** to the note and never removes data. ✅ `IG16`
- **The lookup test:** a question about the data, such as "what is the policy number" or "which plan is this account on", is answered **from the note alone**. Search reads notes, never the raw records, so data left only in a source is lost to every later question. ✅ `IG17`
- **A note states what the source says.** Only the exceptions are marked: `{inferred}` for what the model concluded, `{ambiguous}` for what is unclear and needs a person. A line with no mark comes straight from the source. ✅ `IG18`
- Every note has these **frontmatter fields**: `type` (what it is), `summary` (one line that a reader uses to decide whether to open the note), `tags`. The first `# heading` is its title. A note may have `aliases` (other names), `updated` (when it last changed), `review_by` (when a fact may be out of date), `source` (a link to what it was made from). The frontmatter stays lean ([`X17`](000-everywhere.md)). ✅ `IG19`

## Where is a note put?

- **The model gives** the note's type, and for a `note` its area or the project it names. **Code picks the path** from them, and the model never picks one. A note **keeps its path** when it is updated. ✅ `IG20`

| Type | What it is | Folder | Fields it needs |
|---|---|---|---|
| person | A human | people | role |
| org | A company, an authority, a bank, an insurer or an employer | orgs | kind |
| thing | A thing someone owns and follows over time: a policy, a medicine and its dose, an account and its balance, a paid subscription, a car. Its `status` holds its tracked state, such as a dose, a balance or a renewal date | things | kind, owner, status |
| project | A piece of work with a status. A code repository counts as a project | projects | status, owner, updated |
| note | Reference: a fact, a how-to, a preference, a rating, a collection, a belief | its area folder, or `projects/<slug>/` when it names its project | none |
| mistake | A lesson: what was believed, what proved false, what is true now | mistakes | project |
| event | A dated occurrence | events | date, participants |
| document | The card of a file in Documents | `documents/<area>/` (`IG49`) | file, and the fields [`DC02`](106-documents.md) lists |

- A thing with **no state to follow**, such as a free program or a list of preferences, is a `note`, never a `thing`. ✅ `IG20`
- **Only `org` and `thing` carry `kind`.** A plain note has no `kind` and no `domain`: its folder is its area. ✅ `IG20`
- The vault names its own **area folders**. The defaults are work, health, finances and life. ✅ `IG20`
- **A document card** is a note of type `document`. Cards live in `wiki/documents/`, in a folder per area, such as `wiki/documents/health/`, and the cards of bundles in `wiki/documents/bundles/`. Archive cards are [`DC28`](106-documents.md), and where a card's file sits is [`DC26`](106-documents.md). ⚠️ `IG49`
- **A project note** may carry an **Archive** section: every raw record of that project, one line each, linked, such as its build logs and meeting transcripts, so its raw history can be found. A note that names no project may carry its own Archive section the same way. ✅ `IG50`

## How do tags work?

- The model gives each note the **best-fitting tags** from the tag list, using the tags that mean the same thing. **If** none fits, it makes a new one: lowercase words joined by hyphens, one idea per tag. No one approves a new tag. ✅ `IG23`
- Vault Check **adds every tag in use** to the tag list ([`VC32`](103-vault-check.md)). ✅ `IG24`
- Vault Check reports **tags that look alike** ([`VC16`](103-vault-check.md)), and a person or a model joins them with a synonym. **Code never joins tags by itself.** ✅ `IG25`

## How do links work?

- A note **links the notes it is about**, such as the person or its project. A note that links no other note is saved, and Vault Check reminds ([`VC12`](103-vault-check.md)). A field that names a note, such as `owner` or `participants`, holds a link, never a plain name. A new vault already holds the vault's own person note ([`SU15`](100-set-up-a-vault.md)), so a first note links it. ✅ `IG26`
- A link uses the **file name**, never the display name, so a rename breaks nothing. ✅ `IG26`

## What are the raw records?

- The raw records are the **unchanged proof of what a note was made from**, when the source is not a document: a **transcript**, a **recording**, **pasted or forwarded text**, a **chat export**, or a file that is not a document, such as a screenshot of a chat ([`DC19`](106-documents.md)). Text goes to `raw/` and a binary to `files/` ([`SU24`](100-set-up-a-vault.md)), and the record that names a binary keeps its path and fingerprint in git. ✅ `IG27`
- A raw record is the source **byte for byte**, whatever kind of file it is. ✅ `IG27`
- **Raw record or document?** A file is a document when someone issued it and it would count as proof on its own in front of someone else (an office, a bank, a landlord, a court): it carries a sender, a signature, a stamp, an official number, or it is an ID or certificate. Everything that only records talk or thought is a raw record: voice notes, transcripts, chat exports, pasted or forwarded text, meeting notes, screenshots of chats. Pasted text is never a document. When unsure, it is a document. ✅ `IG29`
- A source is kept **only when a note made from it is saved in the same save**. A source with no note is never kept. ✅ `IG28`
- **A document is never kept in the raw records.** The Save tool never takes a document file: the model adds it with the `documents` tool, where it is stored once ([`DC10`](106-documents.md)), and the note links its card. ✅ `IG29`
- The **same source** saved twice is kept **once**, by its fingerprint. A source that feeds several notes is one record, and every note names it. ✅ `IG30`
- Every note made from a raw record names it in its `source` field, or names the folder that holds the record and its parts. Vault Check reports a record that no note names. ✅ `IG31`
- **What a save from a chat keeps:** a person's own typed messages keep **nothing**, and the note's `source` names the chat and the time. A **voice note** keeps its audio in `files/` and its transcript in `raw/`, one copy each. Text the person gives but did not write in the chat, such as a **forwarded message**, a **letter** or a **meeting transcript**, is kept as it came. The model decides which, by this rule. ✅ `IG41`
- **The raw records a vault already has** get the one-off **legacy pass** of Vault Maintenance ([`VU36`](109-vault-maintenance.md)): text goes into `raw/` by kind, binary files leave git for `files/`, documents move to Documents ([`DC10`](106-documents.md)), and copies of programs' notes are removed because the note and git keep them. Records that no note names are listed for the person, who has a note made from each or removes it with a yes. A whole older vault that was imported stays as one record, because its notes were made from it as a whole. 🔲 `IG42`
- **Search never reads the raw records or the files** ([`RC`](102-find-a-note.md)). A chat opens a record only when a person asks what a note was made from. ✅ `IG32`
- Code names each record: its **date**, **what it is** and a **short fingerprint**. Text sits in `raw/`, in a folder for its kind, such as transcripts or texts. A binary file sits in `files/` by year and month, such as `files/2026/11/voice-note-3fa9c1.ogg`, and is **never moved or renamed**. An evergreen document's file is the one exception: it sits next to its card ([`DC26`](106-documents.md)). ✅ `IG34`
- **Nothing edits a raw record**, and nothing in `raw/` is removed because of age. A record is removed **only when a person asks**, with a yes ([`X10`](000-everywhere.md)). A file in `files/` that a **document card listed**, and that **no record has named for 30 days**, is removed by Vault Maintenance ([`VU37`](109-vault-maintenance.md)). Any other file stays. ✅ `IG35`

## How does code read a source?

- **Code never writes a note's content.** It never decides a note's type, its people or its summary from the shape of a source. The model writes every note, after it searches for the existing one (`IG08`). ✅ `IG36`
- **A mail file is read as mail.** Its header lines, such as the sender, the recipients, the date and the subject, are fields of the mail and never people or speakers. The model links a sender or a recipient only when it knows who they are. ✅ `IG37`
- The CLI takes its source **only when it is named**: a file, or text given as text. A word that starts with a hyphen is **never a source**. `--help` and `-h` show the help and write nothing, and a word the CLI does not know is refused with the list of the ones it does. ✅ `IG38`
- The Save tool takes **at most one** source per save: text, a file, or a voice note's audio with its transcript. It refuses an empty one. ✅ `IG38`

## Commits and Undo

- **Every save is a commit**, in each repository it touched. The tool answers with what it saved, and the **Undo tool** reverts that commit, its notes, its change and its raw record together, except a record another note still names (`IG46`) ([`X37`](000-everywhere.md)). ✅ `IG39`
- **The Save tool makes the commit**, one for each save, so Core alone keeps [`X31`](000-everywhere.md). Whatever is still uncommitted is committed before a save ([`X39`](000-everywhere.md)). ✅ `IG43`
- **Undo keeps a raw record that another note still links**, such as a screenshot that two notes were made from in two saves. Undo removes the undone save's note and change, and the record stays for the other note. Undo removes a record only when the save it undoes is the one that kept it: a record that save only linked stays for the person's yes (`IG35`). A note Undo cannot read refuses the Undo and is named, since Undo cannot see whether it names the record, and an Undo that would change nothing but records that stay is refused with that reason. A file in `files/` always stays until the 30-day sweep ([`VU37`](109-vault-maintenance.md)), so Undo of a delete is a plain git revert. ✅ `IG46`
- **The commit message is the log.** Every save's commit says what was saved, in the model's words, and the vault keeps no log file: git's history is the vault's log. ✅ `IG40`

## What do people see?

The Save tool shows nothing to a person by itself: it answers the model, which tells the person in its own words. The CLI prints the same answer, which [`X03`](000-everywhere.md) exempts. The lines a Hub chat shows are under "With the Hub".

<details><summary>The refusal reasons</summary>

The Save tool tells the model why a save was refused, from this list ([`X05`](000-everywhere.md)). The model fixes the save in the same turn.

- The frontmatter does not parse.
- The note has no type, or a type that is not on the list.
- The note has a field its type does not have: {fields}.
- The note has no summary, or a summary longer than the longest summary.
- The note has no tags, or no title.
- The note lacks the fields its type needs: {fields}.
- A field that names a note holds no link: {fields}.
- A link points to a note that does not exist: {links}.
- The file name the title gives is longer than the file system takes, 250 bytes. It is never cut.
- The note breaks a note shape the Vault Rules declare: {shape} ([`RL28`](107-rules.md)).
- A shared note links a private note ([`SZ10`](221-shared-zone.md)).
- The file is a document, which is added with the `documents` tool ([`DC`](106-documents.md)).
- The source is empty, or larger than the largest source.
- The name is taken by a note with other content: {note} and {note}.
- A note goes in one of the vault's area folders, {areas}, or names its project.
- No note has the ID {id}.
- A changed fact cannot be applied: {why}.
- A source is kept only with a note made from it in the same save.
- A note in a shared folder is not saved by Core: the shared zone comes with the Hub.
- The note changed since it was read: open it again.
- The save would leave a new problem Vault Check finds ([`VC`](103-vault-check.md)): a note that holds clash markers, names a source that is gone, or whose frontmatter does not parse.

</details>

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Area folders ✅ | The folders that notes are put in by subject (`IG20`). | work, health, finances, life | Core settings |
| Longest summary ✅ | The most characters in a note's summary. A longer one is refused (`IG48`). | 300 | Core settings |
| Largest source ✅ | The most characters of text one save takes. | 2000000 | Core settings |

## Acceptance tests

The build turns each of these into an automated test.

- Give a Haiku-class model only Core's tools and the Vault Brief, and tell it a fact: it calls `save`, the tool answers status saved, and a search in a new session finds the fact.
- Tell the agent a car's new insurance policy, naming the car only by its number plate: the car's note is updated, and no new note appears.
- Tell the agent about a person under a spelling of their name in another alphabet: the person's existing note is updated.
- Paste a price list of 12 rows and ask to save it: the note holds all 12 rows as a table, with every price exact.
- Tell the agent a medicine's new dose: the frontmatter shows the new dose, and the dose's line in the body says it.
- Ask to save a note with no tags: the save is refused, and the model saves it again with tags in the same turn.
- Save a note with no tags and a link to no note, beside a note on a path another note holds, with a source over the largest source: one refusal names all four, and nothing is written.
- Ask to save a note that links a person with no note: the person's note is saved with it, in the same commit.
- Save, one by one, a note whose frontmatter does not parse, a plain note with a `kind` field, a thing whose `owner` is a plain name without a link, a note with a summary of 400 characters, and a note whose file name would be 260 bytes: each is refused with its reason, nothing is written, and no shorter name is made.
- Save an event dated 2026-03-04 with the title "2026-03-04 Boiler service": its file is `events/2026-03-04-boiler-service`, with the date once.
- Save a note that names its project: it is in `projects/<slug>/`. Update it: its path stays.
- Declare in the Vault Rules that a note tagged transaction needs an amount, and save one without it: it is refused.
- In a new vault, save a single note that links the vault's own person note: the save passes.
- Save a mail file about a rent increase: no person is named after a header line, no event note appears with header names as people, and the rent note is updated.
- Run the CLI's save with `--help`: the help shows, and nothing is written or committed.
- Send a screenshot of a chat and ask to save what it says: a note is saved, and the screenshot is in `files/`, named by the note's source.
- Send the same screenshot again with nothing new: nothing is written.
- Send a photo of a passport: the card and the photo are side by side in `wiki/documents/identity/`, and nothing is in `raw/`.
- Write a note into `wiki/` with a script, then call any Core tool: the note is committed, marked as written outside the Save tool. Write one with no tags the same way: it is committed too, the tool's answer lists it with the reason and Undo, and Undo reverts that commit.
- Undo a save with the Undo tool: its notes, its change and its raw record are all gone.
- Send a screenshot and save two notes from it in two saves, then undo the first: its note is gone, and the screenshot stays, named by the second note.
- Save a new note with exactly the title of another note: it is saved, its answer lists the other note as similar, by title, and Vault Check reports the two titles as a reminder.
- Tell the agent a fact, a forwarded letter and a voice note, and ask to save them: `raw/` holds the letter and the transcript, `files/` holds the audio, one copy each, and nothing of the typed fact is kept, whose note names the chat and the time.
- Save a note with a new tag, then run Vault Check: the tag is in the tag list.
- Give a project note an Archive section that lists two raw records: Vault Check reports no broken link, and a search for a word only in those records finds nothing.

<details><summary>Retired rules</summary>

- `IG12` `IG47` a new note a name matches is refused unless the model says it is a different one, which then gets words that tell it apart and the shared name in both notes' aliases → the match is listed as similar on a saved answer, and whether it is a duplicate is the model's call, `IG09` (15 Dec)
- `IG13` the old line of a changed fact stays, struck through and marked as replaced → the new line replaces it, and git keeps the old one, `IG45` (15 Dec)
- `IG14` an update that drops a number, an ID or a table row is refused unless the person asked → an update is written as given, and Undo brings back what it dropped, `IG45` (15 Dec)
- `IG45` the fact said later wins, and the person is asked when the order is unclear → a changed fact replaces its line, and the model asks the person when messages disagree (15 Dec)
- `IG46` Undo keeps a record any note names, by its file name or fingerprint in plain words → a record a remaining note links (15 Dec)
- `IG48` a name over the longest note name, 60 characters by default, is refused → only a file name over 250 bytes, the file system's ceiling (15 Dec)
- `IG05` a note that links no other note, or points into the raw records, or a record no note names refuses a save → reminders (15 Dec)
- `IG05` a save with a reason from its own checks is refused before Vault Check runs → every reason is named at once, [`RL27`](107-rules.md) (15 Dec)

- `IG07` the review list names both notes → the refusal names both, and nothing is written (12 Nov)
- `IG05` every new problem refuses a save → reminders, such as a fact due for review or alike tags, never refuse one (12 Nov)
- `IG10` a short name matches when only one note carries it → a one-word name is a word of the note's own name, outside its brackets, that only one note has (12 Nov)
- `IG38` one source, text or a file → text, a file, or a voice note's audio with its transcript (12 Nov)
- Every save adds a line to the vault's log file → the commit message is the log, and no log file is kept, `IG40` (9 Nov)

- Namesakes marked as different in a `not_same_as` field → titles that tell them apart, `IG47` (8 Nov)
- Code compares numbers that name one thing when a note is saved → the model looks for them, `IG11` (8 Nov)
- A model runs `imprnt ingest` → a model saves only through the MCP tool, `IG01` [`X33`](000-everywhere.md) (31 Oct)
- Every source is kept in the raw records before any note exists → the raw records keep only what a note was made from, and documents live in Documents, `IG28` `IG29` [`DC10`](106-documents.md) [`DC19`](106-documents.md) (1 Nov)
- [`SZ28`](221-shared-zone.md) finding the existing note by every name form and by numbers → moved to this page, `IG09` (6 Nov)
- The last save of a changed fact wins → the fact said later wins, and the person is asked when the order is unclear, `IG45` (7 Nov)
- Undo removes the raw record of its save → it keeps a record another note still names, `IG46` (7 Nov)
- The Save tool is the MCP tool `ingest` → the MCP tool `save`, the only way a note gets in, `IG01` (9 Nov)
- A note written without the Save tool is named in the turn's line → every Core tool call checks and commits writes around the Save tool, `IG02` [`X39`](000-everywhere.md) (9 Nov)
- The type `holding` in `holdings` → the type `thing` in `things`, `IG20` (9 Nov)
- The type `principle` in `identity` → a `note` in its area, `IG20` (9 Nov)
- `kind` on plain notes → `kind` only on `org` and `thing`, `IG20` (9 Nov)
- `IG21` a note in an area folder carries `domain` with that folder's name, and the check compares them → no `domain` field, the folder is the area, `IG20` (9 Nov)
- Area folders by default include identity → work, health, finances and life, `IG20` (9 Nov)
- Every note links a person, company or thing → every note links at least one other note, `IG26` (9 Nov)
- Recordings and other binary sources in the raw records → text in `raw/`, binary files in `files/`, outside git, `IG27` `IG34` (9 Nov)
- One pass of Vault Maintenance over the raw records a vault already has → the legacy pass, `IG42` [`VU36`](109-vault-maintenance.md) (9 Nov)
- A raw record is never removed because of age → nothing in `raw/` is, and a file in `files/` that no record names for 30 days is swept, `IG35` [`VU37`](109-vault-maintenance.md) (9 Nov)
- Any file no record names for 30 days is swept → only a file a document card listed, as [`VU37`](109-vault-maintenance.md) says (13 Nov), `IG35` (29 Nov)
- A change still uncommitted at the end of a turn was written without the Save tool → it is committed before a turn or a save, `IG43` [`X39`](000-everywhere.md) (9 Nov)
- A write around the Save tool: the clean changes are committed and the broken ones listed → every change is committed, and the broken ones are listed with an Undo that reverts that commit, `IG02` [`X39`](000-everywhere.md) (10 Nov)
- A first note in a new vault has no note to link → setup writes the vault's own person note, `IG26` [`SU15`](100-set-up-a-vault.md) (10 Nov)
- A save line read Approved after its Undo → Undone, by whom and when, `IG39` [`AP15`](212-approve.md) (4 Dec)
- A save line read Approved while its Undo ran and changed-since when it failed → Undoing..., then Undone or Undo failed with why, `IG39` [`AP15`](212-approve.md) (5 Dec)
- Trimmed to behaviour: the "Not true yet" lines true only before Core was built; how a write around the Save tool is committed → [`X39`](000-everywhere.md); the shared-folder line → [`SZ10`](221-shared-zone.md); the harvest's branch and undone saves → [`HV`](104-harvest.md) [`HV40`](104-harvest.md); a compaction's details → [`VU43`](109-vault-maintenance.md); archive cards and a card's file → [`DC28`](106-documents.md) [`DC26`](106-documents.md); the tag list and alike tags → [`VC32`](103-vault-check.md) [`VC16`](103-vault-check.md); the turn line → [`X32`](000-everywhere.md); `IG12` and `IG47` joined in one line; five refusal tests in one (29 Nov)

</details>

## With the Hub

The Hub adds the shared zone, chat lines with buttons, and machines that keep the vault the same ([`SY`](213-vault-sync.md)). It starts Core's own Save tool, never a copy ([`X20`](000-everywhere.md)).

- Where a new note goes, **shared or own**, is decided by [`SZ04`](221-shared-zone.md) and [`SZ08`](221-shared-zone.md). A new note that does not say shared or own is the person's own ([`SZ08`](221-shared-zone.md)). A harvest decides the same way ([`SZ09`](221-shared-zone.md)).
- The Save tool lists the notes a new note matches (`IG09`) **in the shared zone and in the person's own notes**. This keeps one note per person, company or thing in the household ([`SZ27`](221-shared-zone.md)). ✅ `IG09`
- **A private note that links the shared note it matches is not listed as similar**: it is the writer's own note about that person, company or thing ([`SZ27`](221-shared-zone.md)). The save makes the same exception as Vault Check ([`VC25`](103-vault-check.md)). ✅ `IG44`
- In the zone, the same types are put into the **zone's own folders**. ⚠️ `IG22`
- A shared note's rename is [`SZ32`](221-shared-zone.md). ⚠️ `IG15`
- A record lives **with its note**: a person's own notes keep theirs in the vault's git repository, and a shared note's record is in the zone ([`SZ22`](221-shared-zone.md)). A source that feeds both shared and private notes is [`SZ34`](221-shared-zone.md). ⚠️ `IG33`
- **Every save shows in the chat** in the turn's line with **Undo** ([`X32`](000-everywhere.md) [`SZ17`](221-shared-zone.md)). Once Undo is pressed the line says **Undoing...** by whom and when, then **Undone**, or **Undo failed:** with why and that nothing was changed ([`AP15`](212-approve.md)). ✅ `IG39`
- That line **groups the commits of the turn**, and its Undo reverts all of them. ✅ `IG43`
- A note written around the Save tool (`IG02`) is named in the turn's line, with Undo. ✅ `IG02`

These parts are added to the save line. Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| A save kept its source | {file} is kept with {note}, as what it was made from. | `IG28` |
| A note written around the Save tool 🔲 | {note} was written outside the Save tool. Button **Undo** | `IG02` |

Acceptance tests with the Hub:

- Save a new private note about a person who has a shared note, with a link to it: its answer lists no similar note.
- In a Hub chat, ask to save two notes in one turn: two commits, one turn line. Press its Undo: both are gone.
- Make a model write a note with its own file tool in a Hub chat: the turn's line names the note as written outside the Save tool, with Undo.
