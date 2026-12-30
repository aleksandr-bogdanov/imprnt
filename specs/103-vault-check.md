# Vault Check

Draft, checked against commit `89c68f3` · ✅ works (a test proves it) · ⚠️ differs or has no test · 🔲 not built · 📐 a principle, no code test

> [!warning] Coverage not verified
> `VC22` have no tagged automated test.

## In one minute

- **Vault Check** finds notes of the **wrong shape**: a broken link, a note with no tags, a note that links no other note, a shared note that links a private one, and the rest of the list below. It finds no wrong facts ([`X32`](000-everywhere.md)). `VC11` to `VC21`
- It also finds what **does not belong**: an unknown item at the top of the vault or among the notes, a file in `files/` that is **missing, changed or unrecorded**, and a note that **points into the raw records** instead of holding the data. `VC37` `VC39` `VC42`
- It reports every note that breaks a **note shape** the Vault Rules declare. `VC40`
- It **never changes a note**. It rebuilds the vault's **index**, adds new tags to the **tag list**, and rewrites **its own part of the review list**. `VC03` `VC31` `VC32` `VC33`
- **Code alone** runs it, with **no model**, so the same vault always gives the same findings. It **never stops a save**: it reports, and the person or the model fixes. `VC02` `VC04`
- A harvest runs it **before it starts**, and again on its result **joined with the vault** before that becomes the vault. A new problem fails the harvest. `VC09` `VC10`
- It finds **notes with the same title**, and lists notes that **only share another name** for Vault Maintenance. A fix that needs a model, such as a merge, is **Vault Maintenance's** work ([`VU`](109-vault-maintenance.md)). `VC24` `VC26` `VC35`

Words on this page:
- **Vault**: a person's notes, as files in one git repository. The notes sit in `wiki/`, the text sources in `raw/`, every binary file except an evergreen document's in `files/`, and Core's own files in `.imprnt/` ([`SU24`](100-set-up-a-vault.md)). **imprnt Core** (Core) keeps it.
- **Raw records**: the untouched copies of the text that notes were made from, in `raw/`. Every note made from one names it as its source.
- **Record**: the note or card that names a file in `files/`, with its path and fingerprint. A raw record never makes a file missing: it is someone's words kept as they came.
- **Fingerprint**: a short code computed from a file's bytes. The same bytes always give the same fingerprint.
- **Shared folder**: a folder inside the vault that is its own git repository. **Private note**: a note outside every shared folder.
- **Index**: a generated list of every note with its summary. **Tag list**: the vault file of every tag and its synonyms. **Review list**: the vault file that lists what needs a look. All three are control files in `.imprnt/`.
- **Vault Rules**: the file in `.imprnt/` that holds the vault's own rules and Core's ([`RL`](107-rules.md)). A **note shape** is one of those rules, such as "a note tagged transaction needs an amount and a category".
- **Frontmatter**: the fields at the top of a note, such as its tags and summary.
- **Stub**: a note that holds almost nothing besides its title and frontmatter.
- **Clash markers**: the lines git leaves in a file when two changes to the same lines could not be joined.

```mermaid
flowchart TD
  A["`A person or a model asks, or a harvest **starts or merges**`"] --> B["`Code reads the **top of the vault**, every note in **wiki/**, **raw/**, **files/**, the tag list and the **Vault Rules**. **No model**`"]
  B --> C["`It lists every **finding**, each with its kind, its note and its words`"]
  C --> W["`It rewrites the **index**, adds new tags to the **tag list**, and rewrites **its part** of the review list, all in **.imprnt/**. **No note changes**`"]
  W --> VC05{"`Could it **read and write** everything?`"}
  VC05 -- no --> F["`**The check did not finish.** One line says why and which files it already rewrote`"]
  VC05 -- yes --> VC09{"`Did a harvest **start it to compare**?`"}
  VC09 -- no --> R["`The findings go to **whoever asked**`"]
  VC09 -- yes --> VC10{"`Is any finding **new** since the check before?`"}
  VC10 -- no --> D["`The harvest **goes on**`"]
  VC10 -- yes --> HF["`The harvest **fails** and nothing merges`"]
```

> [!warning] Not true yet
> - [`X33`](000-everywhere.md) the vault's rules, which every chat reads, tell the model to run imprnt commands.
> - `VC13` `VC27` `VC28` not built.
> - `VC37` a file next to an archive card of the same name is reported both as not a note and as a file with no card.

## Where does it live, and how do I start it?

- **imprnt Core** owns the check: the findings, the control files and the tool.
- **MCP:** Core's tool `check`. A model has no other way to check the vault ([`X33`](000-everywhere.md)). **The CLI:** `imprnt check`, for scripts. Both give **the same findings in the same words**. ✅ `VC01`
- The check is **code alone**: no model and no network, and the same vault gives the same findings every time. ✅ `VC02`
- It **never changes a note**. It writes only three files, all in `.imprnt/`: the index, the tag list and its own part of the review list. ✅ `VC03`
- It **never stops a save** or anything else. The CLI ends with an error code when it finds something, so scripts can test it. The tool reports the findings as a success, since a finding is no failure of the tool. ✅ `VC04`
- **If** the check cannot finish, such as when a file cannot be written, it says why in **one line** and names the files it had already rewritten. ✅ `VC05`
- **Core has no plugins** and runs no code from outside Core. What a vault wants checked beyond this page, it declares as **note shapes** in its Vault Rules, such as "a note tagged transaction needs an amount and a category" ([`RL28`](107-rules.md)). The check reports every note that breaks one, and the Save tool refuses a new one ([`IG48`](101-save-a-note.md)). A shape is a rule written in the Vault Rules, never a program. ✅ `VC40`

## When does it run?

- **When** a person or a model asks, such as after a save or an edit by hand. It never runs on a timer or by itself in Core. ✅ `VC07`
- **A harvest** runs it before it starts, and again before it merges, on the **joined result**: its branch merged onto the vault as the vault is at that moment, before that result becomes the vault. A finding the first run did not have **counts as the harvest's own** and **fails** the harvest, and nothing merges ([`HV35`](104-harvest.md)). This holds also when a change on the vault's side caused it, such as a merge of two notes that removed the note the harvest links. A check that does not finish fails it too ([`HV21`](104-harvest.md)). Reminders never fail a harvest, the same as a save ([`IG05`](101-save-a-note.md)): one tag written two ways (`VC16`), a note that links no other note (`VC12`), a raw record no note names (`VC17`), a note that points into the raw records (`VC42`) and two notes with the same title (`VC24`). Whether two notes are one, or a note holds enough of its data, is the model's judgement, never a refusal. ✅ `VC09`
- Every finding comes with **its kind, its note and its words**, so code can tell a new finding from an old one by comparing two runs. Each kind has **a plain line** in the text catalog. The CLI keeps its own words ([`X03`](000-everywhere.md)). ✅ `VC10`

## What does it find?

- **A broken link**: a link to a note that does not exist. A link with the wrong upper or lower case is broken on every machine. A link to a raw record or a file is never broken: a record that is gone is `VC36`. A link inside a code block is not a link. ✅ `VC11`
- **A note that links no other note**: any note in `wiki/`, whatever its type ([`IG26`](101-save-a-note.md)). A link to a raw record or a file does not count. The vault's own person note ([`SU15`](100-set-up-a-vault.md)) is never reported, and neither is another household member's in the zone while it keeps the role setup wrote on it: every other note can link it. ✅ `VC12`
- **A note with no tags**: no tag at all, or only tags that hold no letter or digit. Such a note is found only by its words. ✅ `VC15`
- **One tag written two ways**: two tags that notes carry and that are provably the same tag. They are the same once upper and lower case are set aside and a hyphen, an underscore and a space count as one, such as "tax-return" and "Tax return", or one is the other's plain English plural, with -s, or with -es after s, x, z, ch or sh, such as "invoice" and "invoices" or "tax" and "taxes". Code decides this exactly. Whether two different words mean the same thing, such as two tags one letter apart, is a judgement of meaning: Vault Maintenance's model makes it ([`VU17`](109-vault-maintenance.md)), never the check. A pair already joined by a synonym is not reported. The check **never merges** tags: a person picks which one stays. This finding goes to the CLI and the tool, not to the review list. ✅ `VC16`
- **A raw record that no note names as its source**: something was kept, and no note was made from it. A record kept as a folder, such as a transcript with its page photos, is named by the folder: a source that names the folder names every record in it. ✅ `VC17`
- **A note whose source is gone**: its `source` names a raw record, a folder of raw records or a file that does not exist. ✅ `VC36`
- **A shared note that links a private note**: the link opens only in this vault and is broken for everyone else ([`SZ10`](221-shared-zone.md)). One finding per note and link, however often the note repeats it. ✅ `VC18`
- **A shared note made from a private raw record**: its source opens only in this vault ([`SZ12`](221-shared-zone.md)). Both shared-note findings are reported **in the vault of the person who checks**, so a private note's name is never written into a shared folder. ✅ `VC19` `VC20`
- **A note with clash markers** still in it. ✅ `VC21`
- **A note whose frontmatter does not parse**, read with the same parser the Save tool uses, with the reason it gives. The check never repairs it: the person, the model or Vault Maintenance does ([`IG48`](101-save-a-note.md)). ✅ `VC43`
- **A model's own memory with something in it**: an engine kept notes in its own memory folder, outside the vault, where no search finds them. **Each engine that setup connects names where its own memory lives** ([`SU25`](100-set-up-a-vault.md)), and the check reads every one of those folders and changes none. ✅ `VC23`
- **A setting below the least Core takes now**, such as a Vault Brief size set before the brief grew: Core reads it as the least, and the check says so once ([`RL03`](107-rules.md)). It never fails a save or a harvest.
- **An unknown item**: anything at the top of the vault that [`SU24`](100-set-up-a-vault.md) does not list, and anything inside `wiki/` that is not a note, such as a backup copy or a git repository that is not a shared folder. The system's own folder files that setup's ignore file leaves out, such as `.DS_Store`, are no item. A file in `wiki/documents/` next to a card of the same name is no unknown item. ⚠️ `VC37`
- **A file that is missing, changed or unrecorded**: a note or card names a file in `files/` that is not there, a file whose fingerprint no longer matches the one its record keeps, or a file in `files/` whose name no text has ever held. The check reads `files/` on this machine and uses no network ([`DC26`](106-documents.md)). **A raw record never makes a file missing**: it is someone's words kept as they came and never edited, so a path in it, such as an example of how Core names a file, is talk, not a promise that a file is kept. Its text still holds a file's name, so a file a raw record mentions is no file nothing named. A binary file, such as a PDF or a photo, holds no name: only text is read for names, as git tells text from binary. A file that a record named before and no record names now is not reported: it waits for the sweep ([`VU37`](109-vault-maintenance.md)). An evergreen card whose file is not next to it, and a file in `wiki/documents/` with no card of the same name next to it, are findings too. A card in the archive or with the bundles names its file in `files/`. ✅ `VC39`
- **A folder or file the check cannot open**, such as a raw record copied from another machine whose permissions lock Core out: the check says it cannot be read, checks everything else, and reports nothing in it as broken or missing, since it could not look. A harvest and Vault Maintenance stop instead ([`HV21`](104-harvest.md), [`VU30`](109-vault-maintenance.md)). ✅ `VC44`
- **A note that points into the raw records**: its body links a raw record instead of holding the data, against the lookup test ([`IG17`](101-save-a-note.md)). The `source` field and a note's **Archive** section ([`IG50`](101-save-a-note.md)) are no such link: the links in an Archive section are the allowed pointers into the raw records, and the check never reports them. ✅ `VC42`

## What about duplicates?

- **A duplicate** is two notes with the **same title**. Titles match however they are written, in upper or lower case and with or without accents. Namesakes get titles that tell them apart ([`IG09`](101-save-a-note.md)), so the same title is a reminder for the model and Vault Maintenance to judge. The check **compares no numbers**: whether two notes that hold the same policy number are one thing is the model's call when it saves ([`IG11`](101-save-a-note.md)). ✅ `VC24`
- **Notes that only share another name**, such as "Sam Miller (dentist)" and "Sam Miller (neighbour)" that both carry "Sam Miller", are **not a finding**. They never fail a save or a harvest. The check lists them for **Vault Maintenance**, whose model decides whether they are one ([`VU12`](109-vault-maintenance.md)). ✅ `VC35`
- **A merge** of two notes is Vault Maintenance's work, on the person's yes ([`VU12`](109-vault-maintenance.md)), with a commit the Undo tool reverts ([`X37`](000-everywhere.md)). What the merged note keeps is the model's judgement, which the person sees before the yes. ✅ `VC26`

## What does it write?

- **The index**: every note, by folder, with its summary, or its title when it has no summary, and its tags. It is rebuilt whole on every run. ✅ `VC31`
- **The tag list grows by itself**: every tag a note carries that the list does not know is added. The check never removes a tag and never changes a synonym. ✅ `VC32`
- **The review list**: the check rewrites **only its own marked part**, whole, on every run. A fixed finding is removed, the part is removed when nothing is left, and every line outside it stays as it is. A clean vault with no review list gets none. ✅ `VC33`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)). These are the words of each finding, as the tool gives them and as a harvest's failure reason names them ([`HV22`](104-harvest.md)). 🔲

| When | The line | ID |
|---|---|---|
| A broken link | {note} links {name}, which has no note. | `VC11` |
| A note links no other note | {note} is not linked to any other note. | `VC12` |
| No tags | {note} has no tags, so only its words can find it. | `VC15` |
| One tag written two ways | The tags {tag} and {tag} are one tag written two ways. | `VC16` |
| A raw record without a note | {record} was kept, but no note was made from it. | `VC17` |
| A source is gone | {note} was made from {record}, which is gone. | `VC36` |
| A shared note links a private note | {note} is shared, but its link to {name} does not open for the others. | `VC18` |
| A shared note from a private record | {note} is shared, but the record it was made from is in your notes. | `VC19` |
| Clash markers | {note} still holds two versions of the same lines. | `VC21` |
| Frontmatter does not parse | {note}'s frontmatter does not parse: {reason}. | `VC43` |
| A folder or file cannot be read | {path} cannot be read, so the check left it out. | `VC44` |
| A model's own memory | {engine} kept {count} notes in its own memory, outside the vault. | `VC23` |
| A setting below its least | The setting {name} is {value} in the settings file, below the least Core takes now, so {least} is used. Set it to {least} or more. | `RL03` |
| An unknown item at the top | {item} is at the top of the vault, where only the vault's own folders belong. | `VC37` |
| Not a note among the notes | {item} is among the notes, but is not a note. | `VC37` |
| A file is missing | {record} names {file}, which is not there. | `VC39` |
| A file changed | {file} is not the file {record} kept. | `VC39` |
| A file nothing ever named | {file} is kept, but no record has ever named it. | `VC39` |
| An evergreen card without its file | {card} has no file next to it. | `VC39` |
| A file in documents without a card | {file} has no card of the same name next to it. | `VC39` |
| A shape is broken | {note} breaks the rule {shape}: {what is missing}. | `VC40` |
| A note points into the raw records | {note} points to {record} for its data instead of holding it. | `VC42` |
| A duplicate | {note} and {note} have the same title. | `VC24` |
| The check did not finish | Vault Check did not finish: {reason}. | `VC05` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Shared folders ✅ | Which folders inside the vault are shared folders, each its own git repository (`VC18` `VC37`). | none | the vault's settings in `.imprnt/` |
| Lines per finding kind ✅ | How many findings of one kind the CLI shows before it counts the rest. | 25 | Core settings |

## Acceptance tests

The build turns each of these into an automated test.

- Write a note that links a person who has no note: the check reports the broken link, and the note is unchanged byte for byte.
- Write a note with no tags: it is reported. Add a tag and check again: the finding is gone from the review list.
- Write a note that links only a project note: it is not reported as linking nothing. Remove the link: it is reported.
- Give two notes the tags "finance" and "finances": the pair is reported. Add a synonym that joins them: it is no longer reported. Give them "form" and "forum": no finding.
- Write a shared note that links a private note: the finding is in the checking person's review list, and nothing is written into the shared folder.
- Leave clash markers in a note: it is reported.
- Give two notes with different names the same policy number in their text: the check reports no duplicate.
- Give two person notes different titles and the same other name: no finding, and a harvest passes. Give them the same title: a duplicate.
- Save a note from a pasted text, then delete its raw record: the check reports that the note's source is gone.
- Let a harvest save a note that links a company, and merge that company's two notes while it runs, so the linked one is removed: the harvest fails on the broken link, and nothing merges.
- Put a scratch folder at the top of the vault and a backup copy inside `wiki/`: both are reported, and neither is moved or deleted.
- Delete a file in `files/` that a card names, change the bytes of another, and put a third there that nothing names: three findings, one of each kind.
- Delete a document's card, so its file is no longer named: the check reports nothing about the file.
- Keep a chat whose text shows a made-up kept file's path as an example: no missing file, and a save with it as its source goes through.
- Open the vault in Obsidian, so `.obsidian/` appears at the top: the check reports no unknown item.
- Put `CLAUDE.md`, `CLAUDE.local.md`, `.claude/` and `AGENTS.md` at the top of the vault, as a person who runs Claude Code in it does: the check reports no unknown item.
- Declare in the Vault Rules that a note tagged transaction needs an amount, and write one by hand without it: it is reported.
- Write a note whose body says "the table is in" and links a raw record: it is reported. Link the same record from a project note's Archive section: it is not.
- Run the check twice on the same vault: the index, the tag list and the review list are the same bytes both times, all in `.imprnt/`.
- Run the check through the tool and the CLI on copies of the same vault: the same findings in the same words.

<details><summary>Retired rules</summary>

- `VC26` code checks that a merge keeps every number, ID and table row of both notes → what the merged note keeps is the model's judgement, on the person's yes (15 Dec)
- `VC38` a note whose `review_by` date has passed is reported → notes carry no review date, and one left in a note is reported nowhere (15 Dec)
- `VC12` `VC17` `VC24` `VC42` a note that links no other note, a record no note names, two notes with the same title, and a note that points into the raw records refuse a save → reminders, which never refuse a save or fail a harvest, `VC09` (15 Dec)

- A path into `files/` in a raw record's text makes a file missing → only a note or card does; a raw record's text only holds a name, `VC39` (21 Dec)
- The top of the vault knows only Core's, git's and Obsidian's items → also each connected engine's own files, such as `CLAUDE.md` and `.claude/`, `VC37` [`SU24`](100-set-up-a-vault.md) (21 Dec)
- `VC16` tags that look like one tag: one starts the other, or they differ by a letter, with three settings for the numbers → only tags that are provably one tag, by case, word separators or a plain English plural; whether two different words mean the same is Vault Maintenance's judgement, [`VU17`](109-vault-maintenance.md) (21 Dec)
- A finding the first run did not have always fails a harvest → reminders, such as two tags that look alike, never do, the same as a save, `VC09` (12 Nov)
- A stub is a note whose body holds fewer words than a setting → whether a note holds too little to be useful is the model's judgement, `VC41` (11 Nov)
- A duplicate is two notes that share a name or another name, unless marked in `not_same_as` → the same title only, and a shared other name goes to Vault Maintenance, `VC24` `VC35` (8 Nov)
- Every note in a folder the defaults do not know is reported as linking nothing → each vault names its folders, and the zone is exempt, `VC12` `VC13` (21 Aug)
- [`SZ29`](221-shared-zone.md) the duplicate finding, on the Shared zone page → `VC24` (6 Nov)
- [`SZ36`](221-shared-zone.md) a plain name that becomes a link again, on the Shared zone page → `VC27` (6 Nov)
- A harvest checks its own branch before it merges → it checks its branch joined with the vault, `VC09` (7 Nov)
- The check compares numbers that name one thing → names only, and numbers are the model's call ([`IG11`](101-save-a-note.md)), `VC24` (8 Nov)
- The check finds plain names and old links for someone to fix → the move tool fixes them when it shares, and Vault Maintenance fixes what is left, `VC27` `VC28` (7 Nov)
- `VC14` a note in a life-area folder whose `domain` field names another folder → retired with the `domain` field, the folder is the area ([`IG20`](101-save-a-note.md)) (9 Nov)
- A folder list naming the folders of people, companies and things, the life areas and the zone → only the shared folders are declared (9 Nov)
- `VC12` a note that links no person, company or thing → a note that links no other note (9 Nov)
- `VC06` plugins' own checks, with `--all` and in the normal check → Core has no plugins, and a vault declares note shapes in its Vault Rules, `VC40` (9 Nov)
- `VC29` a card without a file, a file without a card, a changed fingerprint → any file in `files/` that is missing, changed or unrecorded, `VC39` (9 Nov)
- `VC30` a write to Documents without the document tool, found after the turn → a write around a tool is checked at the next tool call ([`X39`](000-everywhere.md)), and a file nothing names is `VC39` (9 Nov)
- The index, tag list and review list at the top of the notes → in `.imprnt/`, `VC03` (9 Nov)
- The top of the vault allows git's own files → `.git/`, the git ignore file and `.obsidian/`, as [`SU24`](100-set-up-a-vault.md) lists them, `VC37` (10 Nov)
- A file no record names is reported until the sweep → only a file no record ever named is reported, and a file once named waits for the sweep silently, `VC39` (10 Nov)
- Trimmed to behaviour: the "Not true yet" lines true only before Core was built; `VC40`'s two lines in one, under where the check lives; the top-of-vault list → [`SU24`](100-set-up-a-vault.md); the tag numbers kept in Settings only; `VC19` and `VC20` in one line; repeats of `VC03`, `VC05`, `VC23` and [`IG26`](101-save-a-note.md) (29 Nov)
- A link to a note that left the zone reported as its own finding → an ordinary broken link, `VC34` (19 Dec)

</details>

## With the Hub

The Hub starts Core's own check, never a copy of it ([`X20`](000-everywhere.md)). It adds the checks around a turn and the findings about the shared zone.

- **After every Hub turn** that wrote the vault, the Hub runs the check **before and after** the turn and compares them. Every finding the turn added goes into the turn's **one line** with **Undo** ([`X32`](000-everywhere.md)). Findings the vault already had are not repeated. ✅ `VC08`
- **Inside the zone**, a shared note must link a note **in the zone**. The check **never asks** it to link a private note ([`SZ18`](221-shared-zone.md)). 🔲 `VC13`
- **A duplicate** (`VC24`) is looked for **in the zone and in the person's own notes** together. 🔲 `VC24`
- **A private note that links the shared note** of the same person, company or thing is **not a duplicate**: it is the writer's own note about them ([`SZ27`](221-shared-zone.md)). The Save tool makes the same exception ([`IG44`](101-save-a-note.md)). ✅ `VC25`
- **A share that never finished**: a move into the zone stopped in the middle, so one note may be in two places. The finding says which copy to keep and which to delete, or that the move did finish. A shared note and a private note with the same file name are not this finding. ⚠️ `VC22`
- **When** a private note that a shared note names in plain words is **shared later**, the move command makes those plain names links again, in the same commit as the share. The check finds any plain name left, with the link the private note kept. 🔲 `VC27`
- **When** a shared note is renamed or merged, the move command fixes the links in the same commit. The check finds every link left in this vault to its old name and names the new one, and Vault Maintenance fixes it ([`SZ32`](221-shared-zone.md) [`VU`](109-vault-maintenance.md)). 🔲 `VC28`
- A note's source in the **zone's own raw records** counts like one in the vault's own (`VC11` `VC36`).

| When | The line | ID |
|---|---|---|
| A duplicate | {note} and {note} look like the same {thing}. Button **Merge** | `VC24` |
| A share did not finish | {note} may be in two places, because sharing it did not finish. | `VC22` |
| A name can be a link again | {note} names {name}, which is shared now. | `VC27` |

Acceptance tests with the Hub:

- In a Hub chat, ask the model to save a note that links a person who has no note: the turn's line names the missing person, and Undo removes the note.
- Write a private note and a shared note with the same name, where the private note links the shared one: no duplicate. Remove the link: a duplicate.
- Link a shared note from a private note, then remove the shared note from the zone in another person's vault and sync: the check reports a link to a note that left the zone, not a broken link, and changes no note.
