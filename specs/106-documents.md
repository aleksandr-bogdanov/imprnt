# Documents

Draft, checked against commit `89c68f3` · ✅ works (a test proves it) · ⚠️ differs or has no test · 🔲 not built · 📐 a principle, no code test

## In one minute

- **Documents** keeps the person's **original files**: passports, contracts, tax assessments, insurance policies, scans and photos of paper. They are a proper part of the vault, not a folder somewhere else. `DC01`
- Every document has a **card**: a `document` note with what the document is, whose it is, and the data on it, copied **exactly**. A search finds the card, and the card links the file. `DC02` `DC03`
- An **evergreen** document, a current paper a person may have to show, keeps its file **next to its card, in git**. Every other document's file goes into `files/`, outside git, and never moves. Its card in git names it with its **fingerprint**. `DC26`
- **No document is thrown away by age.** A deleted document's archive file goes 30 days after no record names it ([`VU37`](109-vault-maintenance.md)). A **bundle**, a set of documents put together for one sending, is kept as proof of what was sent, and its card says **to whom, when and through which chat**. `DC12` `DC14` `DC24`
- **Deleting** a document removes its card, and **Undo** brings it back. After the 30-day sweep, Undo brings back the card only. `DC22`
- An agent can **find, open and send** a document through the **Documents** tool. **Core builds no bundle**: when the person asks for one, the model makes it with its own tools and keeps it as a document. `DC09` `DC13`
- **With the Hub**, every machine has every original, a household document goes to the **shared zone**, and a copy in **Yandex Disk** is a choice. See the last section.

Words on this page:
- **Vault**: a person's notes, as files in a git repository. **imprnt Core** (Core) keeps it.
- **Document**: one original file, such as a PDF or a photo, with one card.
- **Card**: the note of type `document` that describes a document and holds its data.
- **Bundle**: a document made from other documents for one sending, such as an application with its attachments.
- **Fingerprint**: a short code computed from a file's bytes. Two files with the same bytes have the same fingerprint, and a changed file has a new one.
- **Evergreen**: a current paper a person may have to show someone. It **proves who they are or what they own**, or it is a **contract, policy or official decision that is valid today**. **Archive**: every other document.
- **`files/`**: the vault's folder for every binary file except an evergreen document's, such as photos, scans and audio. Git does not keep it, and search never reads it ([`SU24`](100-set-up-a-vault.md)).

```mermaid
flowchart TD
  A["`A person **gives an agent a file**, or an agent **finds one** in an email`"] --> DC08{"`Does one file hold **several documents**, such as a scan of three letters?`"}
  DC08 -- yes --> DC08b["`Split into **one file per part**`"] --> DC19
  DC08 -- no --> DC19{"`For each part: is it a **document**, or did the person say **keep this**?`"}
  DC19 -- no --> N["`**Not kept as a document.** What matters goes into a note. The file stays only while a note names it`"]
  DC19 -- yes --> DC07{"`Is the same document **already** kept, by its fingerprint?`"}
  DC07 -- yes --> DC07b["`The existing card is **updated**. No second copy`"]
  DC07 -- no --> DC26["`An **evergreen** file sits **next to its card**, in git. An **archive** file is written **once** into **files/**, its name ending in its **fingerprint**`"]
  DC26 --> DC02["`The **card** is written in its **area**: what it is, whose, the data on it, copied exactly`"]
  DC02 --> L["`**One commit**, which the **Undo** tool can revert`"]
```

> [!warning] Not true yet
> - `DC25` not built.
> - `DC07` `DC19` `DC08` `DC13` `DC24` not built: no chat line of its own says a file was kept, not kept or already kept, split, bundled or sent.
> - `DC12` a note that links the old card by its bare name, such as `[[passport]]`, makes the replacement refuse with a broken link.
> - `DC10` a document whose bytes are already a raw record in `files/` keeps that copy too when it is made evergreen.

## Where does it live?

- **imprnt Core** owns Documents: the cards, the files, the Documents tool and the check.
- Each vault keeps its person's documents: the **files next to their cards or in `files/`** (`DC26`) and the **cards in the notes**, in the folder [`IG49`](101-save-a-note.md) gives a card. ✅ `DC01`
- **Search** reads the cards, never the files. ✅ `DC03`
- A model reaches Documents only through Core's **Documents** tool: add, find, open, remove and record a sending ([`X33`](000-everywhere.md)). ✅ `DC09`

## What is a card?

- Every document has **exactly one card**, and every card has **exactly one document**. A card is a note of type `document` ([`IG49`](101-save-a-note.md)). ✅ `DC02`
- A card holds **what the document is**, **whose** it is (`owner`), **who issued it** (`issuer`), its **dates** (`issued`, and `valid_until` when it has one), its `file` with the fingerprint, and **the data on it**: numbers, names, amounts, tables and clause text, **copied exactly**, never rounded or retold. It may also have `bundle`, `parts` and `replaced_by`. **Code records** `file`, `bundle`, `parts` and `replaced_by`, never the model: a bundle's `parts` are the cards the model names when it adds the bundle, and code refuses one that is no card. ✅ `DC02`
- **A card states only what the document shows**, with the marks of [`IG18`](101-save-a-note.md). ✅ `DC02`
- A card links the people, companies and things the document is about, such as the car a registration belongs to. ✅ `DC02`

## How does a document get in?

- **When** one file holds several parts, such as a phone scan of three letters, or a scan next to an advert, it is **split first**. Then the model decides **for each part** whether it is a document, by this rule: "A file is a document when someone issued it and it would count as proof on its own in front of someone else (an office, a bank, a landlord, a court): it carries a sender, a signature, a stamp, an official number, or it is an ID or certificate. Everything that only records talk or thought is a raw record: voice notes, transcripts, chat exports, pasted or forwarded text, meeting notes, screenshots of chats. Pasted text is never a document. When unsure, it is a document." ✅ `DC19`
- A file that is **not a document** is not kept in Documents. What matters in it goes into a note as usual. Its file stays in `files/`: the sweep never removes a file that no card ever listed ([`VU37`](109-vault-maintenance.md)). ✅ `DC19`
- **"Keep this"** from the person always makes a file a document. ✅ `DC19`
- **When** the same file is already in Documents, by its fingerprint, nothing is copied: the existing card is updated. Files are stored **as received**: a scan is not shrunk or retyped. ✅ `DC07`
- Each part that is a document becomes **one file with its own card**. The original scan is not kept twice. ✅ `DC08`
- A document is stored **once**, next to its card or in `files/`, never also in the raw records. Its card names it. ⚠️ `DC10`
- Documents uses the **vault's own area list** ([`IG20`](101-save-a-note.md)): a card sits in its document's area, such as health or work, and the card of a bundle with the bundles ([`IG49`](101-save-a-note.md)). There is no list of kinds of its own. ✅ `DC11`
- **Archive cards** sit in `wiki/documents/archive/<year>/`, the year the document was issued. ✅ `DC28`
- An **evergreen** document's file sits **next to its card, under the card's name**, in git, such as `wiki/documents/identity/passport-sam.pdf` next to `passport-sam.md`. It moves and is renamed with its card. Every **other** document's file is written once into `files/`, outside git, and never moved or renamed, such as `files/2026/11/payslip-3fa9c1.pdf`. Either way the card keeps the path and the fingerprint in git, and Core keeps the file **read-only**, so a program that opens it by mistake cannot change it. ✅ `DC26`
- **Evergreen or archive is the model's call**, by this rule: a document is evergreen when it is a **current** paper the person may have to show someone. It proves who they are or what they own, such as an ID, a licence, a birth certificate, a diploma or a car's title, or it is a contract, a policy or an official decision that is **valid today**. Everything else is archive, **also when someone might ask for it one day**: bills, receipts, guarantees, letters, statements, test results, papers of a company that is over, and any document that was **replaced**. Code never judges it. When unsure, it is archive. The model tells the Documents tool which when it adds a document, and code places it. After that, **the place is the truth**: there is no evergreen field. Switching a document between evergreen and archive is a move of its card and file, in one commit with Undo. ✅ `DC27`

## How do people use them?

- An agent **finds** a document by its card, **opens** the file, and can **send** it where the person asks, after a yes for that exact message ([`X11`](000-everywhere.md)). ✅ `DC09`
- **Core builds no bundle.** **When** the person asks for one, such as one PDF of an application with its attachments in order, the model opens the documents, makes the file with its own tools, and adds it with the Documents tool, naming the documents in it in their order. Its card lists them. Nothing makes a bundle unasked. ✅ `DC13`
- A document is a **bundle** when it was put together from other documents for one sending: one the model made, or a received one. The model says so when it adds it. A person can say either way. ✅ `DC20`
- A **sent bundle stays**, so the person can show later what was sent and when. ✅ `DC14`
- **When** a bundle is sent, its card gets **one line**: to whom, when, and through which chat. This line is the proof of what was sent, and it stays when the chat or its history is gone. Each new sending adds its own line. ✅ `DC24`

## What is kept, and for how long?

- **Every document is kept.** No document is deleted because it is old, unopened or replaced. **A replaced document leaves the evergreen place.** The new passport's card and file take the evergreen name, so its path never changes. The old card moves to the archive and says it was replaced, and its file leaves git for `files/`, unchanged. One commit, and Undo reverts it. A document that only expired, with no new one, stays where it is: nothing changes by age. ⚠️ `DC12`
- A document is deleted **only when a person asks** for that document, with a yes ([`X08`](000-everywhere.md)). A harvest never deletes one. ✅ `DC12`
- **Deleting a document removes its card** in one commit. An **evergreen** file goes with it, in the same commit, and **Undo** ([`X37`](000-everywhere.md)) brings both back. An **archive** file stays in `files/` until the sweep ([`VU37`](109-vault-maintenance.md)), so **Undo within 30 days** brings back the card with the same file. ✅ `DC22`
- **Vault Check** finds a card and a file that are out of step ([`VC39`](103-vault-check.md)). ✅ `DC16`
- **A write to Documents made around the Documents tool**, such as a model saving a file directly, is handled as [`X39`](000-everywhere.md) says. Nothing locks the folder. ✅ `DC21`

## Acceptance tests

The build turns each of these into an automated test.

- Give an agent a photo of a passport: a card with the number, the dates and the issuer appears, and the card and the photo sit side by side in `wiki/documents/identity/` under the same name, both in git.
- Give a payslip: its card is in `wiki/documents/archive/2026/`, its file in `files/`.
- Give a new passport: it takes the old one's name, the old card is in the archive, its file in `files/`. Undo: all back as before.
- Give the same photo again: no second file, and the agent says it is already kept.
- Give a screenshot of a chat: no document, and the agent says so. Give it again and say "keep this": it is a document with a card.
- Give a scan of three letters in one file: three documents, three cards.
- Paste the text of a letter: it is never a document.
- Ask an agent to make an application from four documents: the model makes one PDF, and the card it adds lists the four. Core's Documents tool has no way to build one.
- Delete an archive document, then undo it with the Undo tool: the card is back and opens the same file. Delete an evergreen document, then Undo: card and file are back.
- Delete a document and let 30 days pass with no record naming the file: the next Vault Maintenance run removes the file.
- Change the bytes of a file in `files/`: Vault Check reports that its fingerprint changed.
- Make a model copy a file into `files/` with its own file tools: the next Core tool call names it, with Undo.

<details><summary>Retired rules</summary>

- Original documents in a cloud folder outside the vault → a proper part of the vault, `DC01` (1 Nov)
- Documents online only, always → on the machines by default, the cloud a choice, `DC05` `DC06` (1 Nov)
- At least 2 copies at different companies, enforced → a note on the Board, no rule, `DC18` (1 Nov)
- "One-time" documents that may go away → every document is kept, `DC12` (1 Nov)
- A document unopened for a year changes state → nothing changes by age, `DC12` (1 Nov)
- An encrypted cloud folder → plain, until someone asks, `DC06` (1 Nov)
- Originals on the machines kept in git → originals in `files/`, outside git, written once, `DC26` `DC05` (9 Nov)
- A deleted cloud-only file waits 30 days in the cloud's Deleted folder, and Undo moves it back → deleting removes only the card, the file stays until the 30-day sweep, and Undo is a plain revert, `DC22` [`VU37`](109-vault-maintenance.md) (9 Nov)
- `DC23` Empty the Deleted folder now, from the Board or a chat → no Deleted folder, `DC22` (9 Nov)
- A file kept only in a cloud → every original is in `files/` on the machines, and Yandex Disk keeps a copy, `DC05` (9 Nov)
- Any cloud rclone knows, such as Google Drive or an SFTP server → Yandex Disk only, a choice, `DC05` (9 Nov)
- Documents has its own folder per kind, set on the Board → the vault's own area list, plus bundles, `DC11` (9 Nov)
- The model decides a document by issuer, names, numbers, dates or a signature and whether it is needed again → the rule of `DC19`: issued, and proof on its own (9 Nov)
- A write without the document tool is found by the check after the turn → at the next Core tool call, `DC21` [`X39`](000-everywhere.md) (9 Nov)
- The document tool → the Documents tool, `DC09` (9 Nov)
- Found at the next call of any Core tool → at the next Core call that writes, as [`X39`](000-everywhere.md) says, `DC21` (12 Nov)
- The Documents tool adds, finds, opens and bundles → it also removes a document and records a sending, `DC09` `DC12` `DC24` (12 Nov)
- The Documents tool builds a bundle, one PDF of chosen documents → Core builds none; the model makes one with its own tools when the person asks and adds it naming its documents, `DC13` `DC09` `DC20` (12 Nov)
- Vault Check reports a file without a card → only a file no card ever named, so a deleted card's file waits for the sweep with no finding, `DC16` `DC22` [`VC39`](103-vault-check.md) (10 Nov)
- Every original outside git, in `files/` → evergreen documents next to their cards, in git, `DC26` `DC27` (17 Nov)
- Originals and bundles copied to Yandex Disk by git-annex, under `files/` names → one plain copy of every vault and the zone, `DC05` `DC06` (17 Nov)
- Changing a Yandex Disk setting copies every affected file once → one setting, no per-kind copies, `DC06` (17 Nov)
- A file that is not a document leaves after 30 days with no note naming it → the sweep never removes a file no card ever listed, `DC19` [`VU37`](109-vault-maintenance.md) (29 Nov)
- Trimmed to behaviour: the delete detail in the summary; the provenance marks → [`IG18`](101-save-a-note.md); placement said twice → `DC11` `DC26`; the sweep retold → [`VU37`](109-vault-maintenance.md); the list of findings → [`VC39`](103-vault-check.md); writes around the tool → [`X39`](000-everywhere.md) [`X32`](000-everywhere.md); the empty Settings section and the "What do people see?" paragraph (29 Nov)

</details>

## With the Hub

The Hub keeps Documents on every machine and in the shared zone, and backs it up. It uses Core's own Documents tool, never a copy ([`X20`](000-everywhere.md)).

- A household document goes to the **zone's** Documents, a document about one person alone to **that person's own** Documents, by the rule of [`SZ04`](221-shared-zone.md). 🔲 `DC04`
- The zone keeps its own cards, the same way a vault does. Sharing a document **moves its card and its file** into the zone: an evergreen file next to the card, an archive file into the zone's `_files/` under the same name ([`SZ12`](221-shared-zone.md)). 🔲 `DC01`
- **git-annex**, a tool that keeps large files in step between machines, keeps each vault's `files/` and the zone's `_files/` the same on every machine, so every machine has every archive file as a plain file ([`SY21`](213-vault-sync.md)). Evergreen files travel with git, like notes. The Hub requires it on every machine, so a chat on any machine opens any document. ✅ `DC09`
- **A copy in Yandex Disk** is a choice, off by default: after each sync, the main machine copies **every vault and the zone**, without their git history, one way into **one household Yandex Disk folder**. Nothing is ever written back. Yandex Disk is the only cloud. 🔲 `DC05`
- The Yandex Disk folder has the **same folders and names as the vaults**, so a person finds a document on the phone without an agent, such as Household, documents, identity, the passport. The cards always stay in git. 🔲 `DC06`
- The Yandex Disk folder is **not encrypted**: whoever runs the cloud can read the files. 🔲 `DC06`
- Under this setting the **Board** shows a hint: a cloud is convenient but not enough for important originals, since clouds lose data too, so keep a copy on your own computer or a spare drive. 🔲 `DC18`
- A copy that fails is a **warning on the Board** until one works. 🔲 `DC25`
- **The backup** copies every document: the cards and the evergreen files with the vault, and the files in `files/` and the zone's `_files/` ([`BK`](214-backup.md)). 🔲 `DC17`
- **Every write to Documents shows in the chat** as the line of [`X32`](000-everywhere.md). A write made around the Documents tool is named in the turn's line. 🔲 `DC21`

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| A document was added 🔲 | Kept: {document} ({shared or yours}). Button **Undo** | `DC07` |
| A file was not kept 🔲 | Not kept as a document: {file}. Say "keep this" to keep it. | `DC19` |
| A file was already kept 🔲 | Already kept: {document}. Its card is updated. | `DC07` |
| A scan was split 🔲 | Split into {n} documents: {documents}. Button **Undo** | `DC08` |
| A bundle was added 🔲 | Kept: {bundle}, made from {n} documents. Button **Undo** | `DC13` |
| A document was deleted ✅ | the turn's line of [`X32`](000-everywhere.md): {card} (removed). Button **Undo** | `DC22` |
| Check: a card has no file ✅ | among the new problems of the turn's line ([`X32`](000-everywhere.md)): the document card {card} does not name its one file | `DC16` |
| The copy to Yandex Disk failed 🔲 | The copy to Yandex Disk failed: {reason}. The last copy that worked is from {time}. | `DC25` |
| On a sent bundle's card 🔲 | Sent to {recipient} on {date} at {time}, through {chat}. | `DC24` |

| Setting | What it does | Default | Where |
|---|---|---|---|
| Copy to Yandex Disk 🔲 | Whether the main machine copies every vault and the zone into Yandex Disk after each sync (`DC05`). | off | Board |
| Yandex Disk folder 🔲 | Which Yandex Disk account and folder hold the copies. | none | Board |

Acceptance tests with the Hub:

- On a machine where the document was never added, ask a chat for that document: it opens it.
- Send a household document to a chat: its card is in the zone's Documents.
- Switch the copy on, add a passport: after the next sync it opens from the Yandex Disk app at Household, documents, identity.
- Ask a chat to send a bundle, then delete that chat: the bundle's card still says to whom, when and through which chat it was sent.
