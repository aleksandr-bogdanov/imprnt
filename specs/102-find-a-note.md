# Find a note

Draft, checked against commit `89c68f3` · ✅ works (a test proves it) · ⚠️ differs or has no test · 🔲 not built · 📐 a principle, no code test

## In one minute

- **Search** finds the notes that answer a question, in every note of the vault, and returns the **15 best** with their best paragraphs. `RC03` `RC16` `RC18`
- It ranks by **words alone**: a rare word counts more than a common one, a word in the title counts more than one in the text, and the tag list adds **synonyms**. `RC09` `RC10` `RC12`
- **No model** runs inside a search, and nothing is kept between searches. The model only turns the question into words at the start and reads the hits at the end. `RC15`
- **Raw records** and **files** are never searched, and nothing switches them on. A document is found by its **card**. `RC05` `RC06`
- A model searches only through Core's **Search tool**, and **opens a whole note** through it too. Scripts use the CLI, which gives **the same hits in the same order**. `RC01` `RC02` `RC24`
- **When** no note uses the words, the answer says so plainly. **When** nothing is found, or the hits do not answer the question, the model tries the subject's **other names** and its words in the vault's **other languages**, once. `RC20` `RC21`
- **When** more notes match than it returns, the answer says **how many more**, and the model can fetch the **next batch**. `RC25`

Words on this page:
- **Vault**: a person's notes, as files in one git repository. The notes sit in `wiki/` ([`SU24`](100-set-up-a-vault.md)). **imprnt Core** (Core) keeps it.
- **Search tool**: Core's MCP tool `search`.
- **Raw records**: the untouched copies of the text that notes were made from, such as a pasted text or a transcript, in `raw/`. **Files**: every binary file except an evergreen document's, such as audio, photos and document originals, in `files/`. Both sit next to `wiki/`, not inside it.
- **Frontmatter**: the fields at the top of a note, such as its tags, summary and other names.
- **Card**: the note that describes a document and holds its data ([`DC02`](106-documents.md)).
- **Tag list**: the vault file that holds every tag and the synonyms of each.
- **Glue word**: a word that carries no subject, such as "the", "what", "about" or "my".
- **BM25**: a standard formula that scores a note by how often the question's words appear in it, weighed by how rare each word is in the whole vault.
- **Control files**: the vault's index, tag list and review list. Code writes them into the hidden folder `.imprnt/`, and they are not notes.

```mermaid
flowchart TD
  A["`A model calls the **Search tool**, or a script runs the **CLI**`"] --> RC20{"`Does the question hold **any word**?`"}
  RC20 -- no --> E["`Refused: **no word to search for**`"]
  RC20 -- yes --> RC11{"`Is **every** word a **glue word**?`"}
  RC11 -- yes --> K["`**All the words** are searched`"]
  RC11 -- no --> D["`Glue words are **dropped**`"]
  K --> RC12["`Each word also matches its **synonyms** from the tag list`"]
  D --> RC12
  RC12 --> RC03["`**Every note** in **wiki/** is **scored**. Raw records, files and control files are **not read**`"]
  RC03 --> F{"`Does **any note** score?`"}
  F -- no --> N["`**No note matches** these words`"]
  F -- yes --> T["`The **15 best notes**, each with its **2 best paragraphs**`"]
  T --> RC08{"`Was there a file the search **could not read**?`"}
  RC08 -- yes --> P["`The answer **names it** and says it **may be partial**`"]
  RC08 -- no --> R["`The model **reads the hits**`"]
  P --> R
  R --> Q{"`Do the hits **answer the question**?`"}
  Q -- yes --> Y["`The model **answers** from them`"]
  Q -- no --> RC21
  N --> RC21{"`Has the model **already tried** other names and other languages?`"}
  RC21 -- no --> A
  RC21 -- yes --> G["`The model says **the vault has nothing** on it`"]
```

> [!warning] Not true yet
> - [`X33`](000-everywhere.md) the vault's rules, which every chat reads, tell the model to run imprnt commands.
> - `RC04` no test proves that a search finds a note in the zone.
> - `RC22` not built.
> - `RC23` not built: a search says nothing about when the shared copy last synced.

## Where does it live, and how do I start it?

- **imprnt Core** owns search: the ranking, the tool and the CLI.
- **MCP:** Core's tool `search`, the Search tool. A model has no other way to search the vault ([`X33`](000-everywhere.md)). **The CLI** runs the same search, for scripts. ✅ `RC01`
- The tool and the CLI call **the same code**, so they give **the same hits in the same order, with the same scores**. ✅ `RC02`

## What does it search?

- **Every note** in the vault: each markdown file under `wiki/`, read again on every search. ✅ `RC03`
- **A document is found by its card** ([`DC03`](106-documents.md)). ✅ `RC05`
- **Only the notes in `wiki/` are searched.** Never searched: `raw/`, `files/`, `.imprnt/`, any file or folder whose name starts with a dot or an underscore, a link to another file (a symlink), and a document's own file, such as a PDF or a photo, even inside `wiki/`. **No switch** makes a search read the raw records. ✅ `RC06`
- **Folder names are never searched**, because folders are for browsing. A note's **file name** is searched, with its title. ✅ `RC07`
- **If** a file or folder cannot be read, the search continues without it, and the answer **names it** and says it may be partial. ✅ `RC08`

## How is a note ranked?

- Each note gets a **BM25 score** for the question's words: a word rare in the vault counts more than a common one, and a word many times in a short note counts more than once in a long one. The best score comes first, and equal scores sort by the note's path. ✅ `RC09`
- **Where a word sits** changes its weight: a word in the **title, file name or other names** (`aliases`) counts **3 times**, in the **tags 2 times**, in the **summary** or the text **once**. The weights are applied the BM25F way: each field's count is weighed and held back by that field's own length, then the note's words saturate once. The title, file name, other names and tags are **never held back by length**; the summary and the text are. Other frontmatter fields are not searched. ✅ `RC10`
- **Glue words are dropped** from the question, from a fixed list of English glue words. A word that could name a subject, such as "status" or "plan", is never on it. **If** every word is a glue word, all of them are searched. ✅ `RC11`
- **Synonyms** come from the tag list: a word also matches the tag it is a synonym of, and a synonym of two words, such as "net worth", is found in the question too. A note is never counted twice for one word and its synonym. A synonym line **only adds**: the question's own words stay terms, each matching its synonyms too, and a phrase that names a synonym, found in the question as it was typed, is one more term. With `insurance = coverage`:
  - "car insurance" has the terms car and insurance, and insurance also matches coverage: a note "Coverage for the car" matches both.
  - "car insurance coverage" counts insurance and coverage once: they are one group, so no note scores twice for them.
  - Adding `car-insurance = motor-cover` adds the term car insurance for that question, which matches the phrase car insurance and motor cover. "Coverage for the car" keeps its score; a note "Motor cover renewal" is now found too.
  - Adding `net-worth = assets` never hides "a fishing net and its worth" from "net worth": that note still matches net and worth, and a note that holds net worth or assets is found too. ✅ `RC12`
- **Word forms** are folded together in English by the first steps and the final step of the standard English stemmer (Porter2): plurals, -ed, -ing, a final y, a final e and a double l, with that stemmer's exception words. "policies" finds "policy", "meetings" finds "meeting", "moved" finds "move" and "replaced" finds "replace", while "news" never finds "new" and "care" never finds "car". Numbers and words in other alphabets are left as they are. Letters in any alphabet count. **Accents are ignored** in Latin, Cyrillic and Greek letters (é is e, ё is е, й is и), letters with a stroke and joined letters fold too (ł is l, ø is o, đ is d, ħ is h, æ is ae, œ is oe), and ß matches ss; letters of other scripts are left as they are. An apostrophe joins a word ("don't" is "dont"). ✅ `RC13`
- **A note that matches more of the question** usually ranks above one that repeats a single word, by the partial-match share, and question words that sit **close together** in a note lift it a little: by at most the nearness weight times its score. ✅ `RC14`
- A search uses **no model, no index, no stored vectors and no network**, and keeps nothing between searches. A note written a moment ago is found by the next search. ✅ `RC15`

## What does a search return?

- The **15 best notes** unless the search asks for another number, at most 50. ✅ `RC16`
- A search may ask for a **gap cut**: the list stops at the first note that scores under a set share of the note above it. The best note is always kept. It is off unless asked. ✅ `RC17`
- Each hit carries its **2 best paragraphs** by the same scoring, in the note's own order. A table or a list is **one paragraph** and stays whole. The CLI gives the same. ✅ `RC18`
- **A paragraph over 1200 characters is cut**, and the hit says it was cut. A model answers a number, a table row or a clause **from the whole note**, which it opens with the Search tool (`RC24`), never from cut text. ✅ `RC19`
- **The Search tool opens a note by its ID**, such as `people/a-person`, and returns **the whole note**, its frontmatter and its body. A model reads a cut table, a long list or a contract clause this way, in full. It also opens a **raw record by its path**, such as one listed in a project's Archive section ([`IG50`](101-save-a-note.md)), and returns it whole. ✅ `RC24`
- **When** no note matches, the answer says so, and that is no failure. A question with no word in it is refused with that reason. ✅ `RC20`
- **When** a search finds nothing, **or its hits do not answer the question**, the model tries once more before it says the vault has nothing: with the subject's **other names**, such as a short name, a synonym or a tag, and with the subject's words in the **vault's other languages**, such as the English words for a question asked in Russian. The tool's own description says so. ✅ `RC21`
- **When** more notes match than the search returns, the answer says **how many more** match. The model can then ask for the **next batch**, which starts where the last one ended, in the same ranking. ✅ `RC25`

## What do people see?

Search shows nothing to a person by itself: the model reads the hits and answers in its own words. The CLI prints each hit with its score, which [`X03`](000-everywhere.md) exempts.

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Hits | How many notes a search returns (`RC16`). | 15, at most 50 | each search |
| Paragraphs | How many best paragraphs each hit carries (`RC18`). | 2, at most 5 | each search |
| Gap cut | Stops the list at a drop in the scores (`RC17`). | off | each search |
| Longest paragraph ✅ | A paragraph longer than this is cut (`RC19`). | 1200 characters | Core settings |
| Longest question ✅ | A longer question is refused (`RC20`). | 2000 characters | Core settings |
| Title weight ✅ | How much a word in the title, file name or other names counts (`RC10`). A file name that is the title's own name counts as well, so a title word in it counts twice this. | 3 | Core settings |
| Tag weight ✅ | How much a word in the tags counts (`RC10`). | 2 | Core settings |
| Text weight ✅ | How much a word in the summary or the text counts (`RC10`). | 1 | Core settings |
| Repeat limit ✅ | How fast a word's repeats in one note stop adding score (BM25 k1). | 1.5 | Core settings |
| Length factor (text) ✅ | How much a long summary or text is held back against a short one (BM25 b, `RC10`). | 0.5 | Core settings |
| Least share for a partial match ✅ | What share of its score a note that matches one word of many keeps (`RC14`). | 0.5 | Core settings |
| Nearness window ✅ | How close, in words, question words must sit to lift a note (`RC14`). | 25 words | Core settings |
| Nearness weight ✅ | How much close question words lift a note: at most this share of its score (`RC14`). | 0.35 | Core settings |
| Word forms ✅ | Whether English word forms are folded together (`RC13`). | on | Core settings |

## Acceptance tests

The build turns each of these into an automated test.

- Write a note titled "Car insurance" and another that names car insurance once in its last paragraph. Search "car insurance": the titled note comes first.
- Put a passport number only in a raw record. Search the number: no hit, and no option of the tool makes it a hit.
- Put a word only in a file in `files/` and in `.imprnt/`. Search the word: no hit.
- Add the synonym "money" for the tag "finances" and give a note the tag "finances". Search "money": the note is a hit.
- Search "what is the status of the move": glue words are dropped, and the note whose text gives the status of the move comes first.
- Search a word no note holds: the answer says no note matches.
- Run the same search through the tool and the CLI: the same notes return in the same order with the same scores.
- Write a note and search for it immediately: the note is found.
- Write a note with a short table of 30 rows and search a value in row 20: the paragraph returned is the whole table. Make the rows 100 characters each and search a value in row 25: the hit says it was cut. Open the note by its ID with the Search tool: the whole table returns.
- Write 60 notes that each name "receipt", and search "receipt": 15 notes return, and the answer says 45 more match. Ask for the next batch: the next 15 return, none repeated.
- Write a note titled "Heating maintenance" that holds a boiler repair, and a note about bike repairs. Ask the agent what the boiler repairs cost: the model searches again with other words and answers from the heating note.
- Write a note in English about a boiler repair, and ask the agent about it in another language: the model searches again with the English words and answers from the note.

<details><summary>Retired rules</summary>

- `RC10` one length for the whole note → each field held back by its own length, the title, file name, other names and tags never (12 Nov)
- `RC13` the first steps of Porter2 → the first steps and the final step of Porter2, and letters with a stroke and joined letters fold too (12 Nov)
- `RC13` hand-written English endings, words of 3 letters or fewer left alone, accents ignored in every alphabet → the first steps of Porter2 with its exception words, accents ignored in Latin, Cyrillic and Greek letters (12 Nov)
- `RC14` close question words lift a note without a limit → by at most the nearness weight times its score (12 Nov)
- Length factor 0.75 for the whole note → length factor (text) 0.5, `RC10` (12 Nov)
- `RC13` accents match however they were typed → accents are ignored in every alphabet, and ß matches ss (12 Nov)
- `RC14` a note matching more of the question ranks above → usually ranks above, by the partial-match share (12 Nov)
- The summary is not searched → it is searched, weighed like the text, `RC10` (15 Jun)
- Word forms, partial matches and nearness off unless asked → on by default, `RC13` `RC14` (7 Sep)
- No MCP over the vault → Core's recall tool, which keeps no state, `RC01` `RC15` (13 Oct)
- Another try only when nothing is found → also when the hits do not answer, `RC21` (7 Nov)
- Core's tool `recall`, and a find tool that opens a note → the Search tool `search`, which also opens a note, `RC01` `RC24` (9 Nov)
- Another try with the subject's other names → also with its words in the vault's other languages, `RC21` (9 Nov)
- The generated files at the top of the vault are skipped by name → control files sit in `.imprnt/`, and only `wiki/` is searched, `RC06` (9 Nov)
- Own note and shared fact disagree: the chat shows both → both are kept, the zone's fact is current for its writer, and anyone else sees both, `RC22` (9 Nov)
- Trimmed to behaviour: the "Not true yet" lines true only before Core was built; `RC06`'s two lines and the zone's raw records in one; `RC24`'s repeat of `RC06` and its reason; the two 30-row table tests in one (29 Nov)

</details>

## With the Hub

The Hub adds nothing to the ranking. It starts Core's own Search tool, never a copy ([`X20`](000-everywhere.md)).

- **The zone's notes** are searched with the person's own notes, in one ranking, as [`SZ06`](221-shared-zone.md) promises. ⚠️ `RC04`
- **If** the person's own notes and the zone say different things about the same fact (an older dose in the person's note, a newer one in the zone), **both are kept**. For the person who wrote the zone's fact, it is the current one. For anyone else, the chat **shows both**, each with where it is and when it was said. No rule picks a winner across two notes. 🔲 `RC22`
- **With shared hits**, the Search tool returns **when the shared copy on this machine last synced**, so the chat can say it when the shared copy is out of date ([`SY20`](213-vault-sync.md)). 🔲 `RC23`

Acceptance tests with the Hub:

- Put a note in the zone and search a word from it in another person's vault: it is a hit, ranked with their own notes.
- Put an older dose in a person's own note and a newer one, written by someone else, in a zone note, then ask that person's chat for the dose. The answer gives both, with where each is and when it was said.
- Search a word from a shared note: the answer carries the time the shared copy last synced.
