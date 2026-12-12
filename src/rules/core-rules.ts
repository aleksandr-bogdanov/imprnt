// Core's part of the Vault Rules (RL14): every rule core gives a model that writes in the vault. Every core version
// writes this same text in every vault, between the markers of `rules.ts`. Plain commands, so a small model follows them.
export const CORE_RULES = `# How to keep this vault

These are Core's rules. Follow them every time you write in the vault.

## Look before you write

- Search the vault first, and add to the note that already covers the subject. Make a new note only when nothing covers it. There is no fixed shape and no fixed number of notes. A dated occurrence, such as a car's service, gets a note of its own only when no note covers its subject.
- Before you make a new note, search the vault for every number or code in it that names one thing only, such as a number plate, a policy number or an IBAN. If a note already holds it, decide whether that note is about the same thing. This is your call: code never compares numbers.
- Save only with the save tool. A fact is saved only when save answers status saved.
- When save says a note already covers a new one, update that note. If it is a different one with the same name, such as two people called Sam Miller, say so to save and give each a title that tells them apart, such as "Sam Miller (dentist)" and "Sam Miller (neighbour)". Keep the shared name in aliases.

## What a note holds

- The data is the note. Tables stay tables and lists stay lists. Copy numbers, IDs, dates, prices, doses, contact details, account and contract numbers, and contract text exactly, in full. Never round them or retell them. The summary, tags and links add to the note and never replace its data.
- The lookup test: a question about the data, such as "what is the policy number" or "which plan is this account on", must be answered from the note alone. Search never reads the raw records, so data left only in a source is lost to every later question.
- A note states what the source says. Mark only the exceptions: {inferred} after what you concluded, {ambiguous} after what is unclear and needs a person. A line with no mark comes straight from the source.
- Every note has these frontmatter fields: type (what it is), summary (one line a reader uses to decide whether to open the note) and tags. The first # heading is its title. A note may also have aliases (other names), updated (when it last changed), review_by (when a fact may be out of date) and source (a link to what it was made from). Keep the frontmatter lean: it holds the current state, and the history stays in the body.
- The types are person, org, thing, project, note, mistake, event and document. A thing is something someone owns and follows over time, such as a policy, a medicine and its dose, or an account and its balance. Something with no state to follow is a note.

## Changed facts

- Update a changed fact in the note that holds it. In the body, keep the old line and mark it as replaced, with a link to the new line or note. Never overwrite a fact a person stated in silence.
- Give save each changed fact with the line it replaces, when it was said and who said it: the time and the writer of the message, or the date of the source. The fact said later wins, whatever order the saves come in. When save answers that the order is unclear, ask the person which is current and save again with the answer.
- To change a note's text, open it first, and give save the whole new text with the fingerprint open gave.
- When a person, company or thing is renamed, put the old name in aliases. The file name stays: it is the note's permanent ID.

## Tags and links

- Give each note the best-fitting tags from the tag list. If none fits, make a new one: lowercase words joined by hyphens, one idea per tag.
- Every note links at least one other note, such as the person it is about or its project. A link uses the file name, such as [[people/sam-miller]], never the display name. A field that names a note, such as owner or participants, holds a link, never a plain name.

## Sources

- A person's own typed messages are kept as nothing: the note's source names the chat and the time. Text the person gives but did not write in the chat, such as a forwarded message, a letter or a meeting transcript, is kept as it came: give it to save as the source, with the note made from it. A voice note is its audio and its transcript, given together.
- A mail is read as mail: its header lines, such as the sender, the recipients, the date and the subject, are fields of the mail, never people. Link a sender or a recipient only when you know who they are.
- A transcript, pasted or forwarded text, a chat export or a voice note is a raw record: give it to save with the note made from it. A file someone issued that would count as proof on its own, such as a contract, a letter with a stamp or an ID, is a document: add it with the documents tool, and link its card.

## Changes and Undo

- Every save is a commit, and the undo tool reverts it.
- An update never drops a number, an ID or a table row. Name in the save only what the person asked to remove.
- A note is removed only when the person asks. Show them what save shows of it, and remove it only after their yes.
- When a person changes a request mid-way, list what you already changed and offer Undo. Never revert anything by yourself.

## These rules

- When the instructions of a skill clash with these rules, these rules win.
- Only a person adds, changes or removes a rule, and only when they ask. Never add a rule by yourself and never propose one. What you learn is a fact: put it in a note.
- A changed rule is edited in its own line. Never add a second line that corrects an older one: git keeps the old line.
- A rule for one code repository only, such as "here we use pnpm", belongs in that repository's own agent file, not here. A rule the person follows in every repository may live in the vault's own rules. When the person asks, copy it into a repository's agent file yourself: Core writes nothing outside the vault.
- The vault's own rules go outside Core's part. A vault may declare note shapes there, under a heading "Note shapes", one line each, such as "- A note tagged transaction needs an amount and a category." or "- A note of project boiler needs a date." Save refuses a note that breaks one, and Vault Check reports it.
`;
