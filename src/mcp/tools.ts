// Core's 8 MCP tools as `tools/list` gives them (SU16): each one's description, which is what a model is told about
// it, and the arguments it takes. The descriptions name only these tools, never a command (X33), and no engine or model
// vendor (X12).

import { readRules } from "../rules/rules.ts";
import { saveChecks } from "../save/shape.ts";
import { settingsOrDefaults } from "../settings/settings.ts";

export type Schema = {
  type?: "object" | "array" | "string" | "number" | "integer" | "boolean";
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Schema;
  enum?: string[];
  minItems?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
};

export interface Tool { name: string; description: string; inputSchema: Schema }

const text = (description: string): Schema => ({ type: "string", description });
const texts = (description: string): Schema => ({ type: "array", items: { type: "string" }, description });
const obj = (properties: Record<string, Schema>, required: string[] = [], description?: string): Schema =>
  ({ type: "object", properties, required, additionalProperties: false, ...(description ? { description } : {}) });

/**
 * The rule the model judges evergreen or archive by, which code never judges: an evergreen file sits next to its card
 * in its area, every other in the archive (DC27).
 */
export const EVERGREEN_RULE =
  "Say for each document whether it is evergreen: a current paper someone may ask the person to show, such as an ID, a passport, " +
  "a residence permit, a registration certificate, a birth or marriage certificate, a diploma, a current contract or insurance policy, " +
  "or a car's registration. Everything else is archive: payslips, bills, statements, letters, and any document that was replaced. " +
  "When unsure, it is archive. An evergreen document needs its area; an archive one goes in the archive by the year it was issued.";

const FACT = obj({
  replaces: text("The line or table row of the note this fact changes, as the note holds it."),
  line: text("The new line or table row."),
  said: text("When it was said, such as 2026-11-12 15:30."),
  by: text("Who said it: the writer of the message, or the source."),
  told: { type: "boolean", description: "A fact the writer tells about another household member: save writes who said it and when." },
  field: text("The frontmatter field that holds this fact's current value."),
  value: { description: "That field's new value." },
  current: { type: "string", enum: ["new", "old"], description: "The person's answer when the order cannot be told." },
}, ["replaces", "line", "said", "by"]);

const UPDATE = obj({
  id: text("The note's ID, such as people/a-person."),
  text: text("Its whole new text."),
  read: text("The fingerprint search's open gave for the text this one was made from."),
  facts: { type: "array", items: FACT, description: "Its changed facts, instead of a whole new text." },
  removes: texts("The numbers, IDs and table rows the person asked to remove."),
}, ["id"]);

const NOTE = obj({
  text: text("A new note, whole: its frontmatter and body."),
  area: text("The area folder of a new note of type note, such as health."),
  different: texts("The notes this new one is not, though a name matched."),
  where: { type: "string", enum: ["shared", "own"], description: "With the household's shared notes: where a new note goes, by the zone's rules save gives you." },
  names: texts("A shared note: the IDs of the person's own notes it names in plain words; each gets the link to it."),
  told: texts("The lines of the text that are facts the writer tells about another household member: save writes who said each and when."),
  id: text("For a note that exists: its ID."),
  read: UPDATE.properties!.read!,
  facts: UPDATE.properties!.facts!,
  removes: UPDATE.properties!.removes!,
  remove: { type: "boolean", description: "Remove the note with this ID. Only when the person asked." },
  yes: { type: "boolean", description: "The person's explicit yes on the removal." },
});

const HARVEST = text("The harvest this call belongs to, as harvest start named it.");

const flag = (description: string): Schema => ({ type: "boolean", description });
const named = (description: string): Schema => ({ type: "object", description });

/** The model's answer to one question of a Vault Maintenance run: only the fields its question asks for (VU04). */
const JUDGEMENT = obj({
  candidate: text("The question's ID, as the run gave it."),
  uncertain: flag("The evidence is thin: nothing is proposed, and the question goes to the person."),
  same: flag("Two notes or tags are about the same one."),
  keep: text("With same: the note or tag that stays."),
  body: text("With same: the merged body, when you write it."),
  different: flag("Two notes or tags are about different ones."),
  titles: named("With different: each note's ID and its new title."),
  place: named("A stray folder's notes: each note's ID and its type, area or project."),
  fields: named("A note that breaks the rules: the fields to set, null to remove one."),
  rename: named("A note that breaks the rules: each field to rename and its new name."),
  frontmatter: text("A note that breaks the rules: its repaired frontmatter."),
  status: text("A note that breaks the rules: its current status."),
  link: text("A note that breaks the rules: a link to add."),
  means: flag("A plain name: whether it means that note."),
  becomes: { type: "string", enum: ["note", "file", "control", "scratch"], description: "An unknown item: what it becomes." },
  note: obj({ text: text("The note's whole text."), area: text("Its area.") }, ["text"], "An unknown item made a note: its text and area."),
  holds: flag("A note that points into a raw record already holds its data."),
  copy: text("A note that points into a raw record: the data to copy in, word for word."),
  compact: texts("An oversized note: the history lines to move into the raw archive."),
  split: {
    type: "array", description: "A note to split: each new note's title, fields, area and the paragraphs that move into it.",
    items: obj({ title: text("Its title."), fields: named("Its fields."), area: text("Its area."), blocks: { type: "array", items: { type: "integer" }, description: "The paragraphs, by their numbers." } }, ["title", "fields", "blocks"]),
  },
  remove: flag("An oversized note: delete it."),
  stub: flag("A note read for its use holds almost nothing."),
  fine: flag("A note read for its use needs no change."),
  rules: text("The Vault Rules over their limit: the whole shorter file."),
}, ["candidate"]);

export const TOOLS: Tool[] = [
  {
    name: "save",
    description:
      "Save notes into the person's vault. This is the only way a note gets in: never write the vault's files any other way. " +
      "Follow the Vault Rules at the end of this description. Give each new note whole, its frontmatter " +
      "and body, or for a note that exists its ID with its new text and the fingerprint open gave, or with its changed facts. One save " +
      "may hold several notes and at most one source: text, a file on this machine, or a voice note's audio with its transcript. " +
      "Code checks every note and writes all of them as one commit, or none. A fact is saved only when save answers status saved. " +
      "When it refuses, fix each reason it names and save again. The answer's commit is what undo takes. In a harvest, name the harvest. " +
      "With the household's shared notes, a new note says where it goes, shared or own, by the zone's rules that save gives you when it asks. " +
      "A shared note never links the person's own notes: name such a note in plain words and list it in names. A fact the writer tells about " +
      "another household member records who said it and when, next to the fact: mark it with told.",
    inputSchema: obj({
      notes: { type: "array", items: NOTE, minItems: 1, description: "The notes of this save." },
      source: obj({
        what: text("What it is, in a few words, such as voice note or forwarded letter."),
        text: text("The text the notes were made from."),
        folder: text("The raw records' folder for the text's kind, such as transcripts."),
        file: text("A file on this machine the notes were made from, by its full path: a text file is kept as text; a binary, such as a voice note's audio, with text as its transcript."),
        document: { type: "boolean", description: "True when the file is a document: then use the documents tool instead." },
      }, ["what"], "At most one source: what the notes were made from."),
      message: text("What was saved, in your words: the commit's message."),
      harvest: HARVEST,
      said: text("In a harvest: the time of the newest message this save comes from."),
    }, ["notes"]),
  },
  {
    name: "search",
    description:
      "Search every note in the person's vault by its words. Search before you say you do not know something about the person. " +
      "The answer holds the best notes, each with its ID, score and best paragraphs, and how many more match; give next for the next batch. " +
      "When nothing is found, or the hits do not answer the question, search once more before you say the vault has nothing: with the " +
      "subject's other names, such as a short name, a synonym or a tag, and with the subject's words in the vault's other languages, such as " +
      "the English words for a question asked in Russian. To read a whole note, give open with its ID; open also takes a raw record's path " +
      "that a note names. Answer a number, a table row or a clause from the whole note, never from a cut paragraph. In a harvest, name " +
      "the harvest to see what it saved.",
    inputSchema: obj({
      question: text("The question, as words."),
      hits: { type: "integer", minimum: 1, maximum: 50, description: "How many notes to return: 15 unless asked." },
      paragraphs: { type: "integer", minimum: 1, maximum: 5, description: "How many best paragraphs each hit carries: 2 unless asked." },
      gapCut: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1, description: "Stop at the first note scoring under this share of the note above it." },
      next: { type: "integer", minimum: 0, description: "Where the next batch starts, as the last answer's next gave it." },
      open: text("Open one whole note by its ID, such as people/a-person, or a raw record by its path, such as raw/texts/a-record."),
      harvest: text("In a harvest: search and open its own working copy, which holds what the harvest saved."),
    }),
  },
  {
    name: "rules",
    description:
      "Give the whole Vault Rules: how to write in this vault, as the vault holds them now. The save tool's description holds them too.",
    inputSchema: obj({}),
  },
  {
    name: "check",
    description:
      "Run Vault Check: it lists the notes of the wrong shape, such as a broken link, a note with no tags or a note that links no other " +
      "note, and what does not belong in the vault. A finding is no failure of the tool: fix what you wrote, or tell the person. " +
      "It never changes a note, and it runs only when asked.",
    inputSchema: obj({}),
  },
  {
    name: "harvest",
    description:
      "Save what this conversation learned into the vault. Call it with action start, and from when the person named a start point; " +
      "it answers with the harvest, the steps to follow, the Vault Rules and the Undo commits since the start point, with when and what each removed. " +
      "Skip those facts in any wording unless the person said them again after the Undo. Save with the save tool, naming the harvest. Then call it " +
      "with action finish and the harvest, listing in unsaved everything worth keeping that you could not save. Code decides whether " +
      "it worked: tell the person what finish answers.",
    inputSchema: obj({
      action: { type: "string", enum: ["start", "finish"] },
      harvest: HARVEST,
      conversation: text("Which conversation this is, so its next harvest starts where this one ends."),
      from: text("With start: the start point the person named, such as a date or a message."),
      model: text("With start: the model this harvest runs on."),
      unsaved: texts("With finish: each piece of information worth keeping that could not be saved."),
    }, ["action"]),
  },
  {
    name: "documents",
    description:
      "Keep and find the person's documents, such as a scanned contract, a passport or an invoice. add keeps each file, by its path on " +
      "this machine, with its card: a note of type document that holds the document's data. find searches the cards. open gives a card " +
      "and where its original is. sent records on a card that it was sent. remove deletes a document, only with the person's yes. " +
      "A document never goes into save. Core builds no bundle: when the person asks for one, make the file with your own tools and " +
      "add it, naming in madeFrom the cards of the documents in it, in their order. " +
      EVERGREEN_RULE,
    inputSchema: obj({
      action: { type: "string", enum: ["add", "find", "open", "sent", "remove"] },
      parts: {
        type: "array", description: "With add: one part per document.", items: obj({
          file: text("The file, by its full path on this machine."),
          text: text("Text the person pasted, which is never a document."),
          document: { type: "string", enum: ["yes", "no", "unsure"], description: "Your answer to whether this part is a document." },
          keep: { type: "boolean", description: "The person said keep this." },
          card: text("The card: a whole note of type document, its data copied exactly."),
          area: text("The area an evergreen document's card goes in, such as finances."),
          evergreen: { type: "boolean", description: "True when the document is evergreen by the rule above; false or left out keeps it in the archive. For a document kept already, true or false moves it there." },
          bundle: { type: "boolean", description: "The file was put together from other documents for one sending." },
          madeFrom: texts("A bundle: the cards of the documents in it, in their order."),
          replaces: text("The card of the document this one replaces."),
          read: text("The fingerprint open gave for the card of this same file, to update it."),
          different: texts("The notes this card is not, though a name matched."),
          where: { type: "string", enum: ["shared", "own"], description: "With the household's shared notes: where a new card and its file go, by the zone's rules, as for any new note." },
        }, ["document"]),
      },
      said: text("In a harvest: the time of the newest message these documents and updates come from."),
      updates: { type: "array", items: UPDATE, description: "Changes to other notes in the same commit." },
      message: text("What was kept, in your words: the commit's message."),
      question: text("With find: the question, as words."),
      hits: { type: "integer", minimum: 1, maximum: 50 },
      id: text("With open, sent and remove: the card's ID."),
      to: text("With sent: to whom it was sent."),
      chat: text("With sent: through which chat."),
      yes: { type: "boolean", description: "With remove: the person's explicit yes." },
      harvest: HARVEST,
    }, ["action"]),
  },
  {
    name: "undo",
    description:
      "Undo an earlier change to the vault by its commit, such as the commit a save answered with: any earlier one, not only the last. " +
      "The undo is itself a new commit. Without a commit it lists the recent changes, newest first, each with its time, its words and the " +
      "notes it touched; give note to see only one note's changes, such as when the person asks to undo the dentist change from yesterday. " +
      "When the person changes a request part way, list what you changed and offer undo; never undo by yourself.",
    inputSchema: obj({
      commit: text("The commit to undo."),
      note: text("Without a commit: list only the changes of this note, by its ID."),
      limit: { type: "integer", minimum: 1, maximum: 200, description: "Without a commit: how many changes to list, 20 unless asked." },
    }),
  },
  {
    name: "maintenance",
    description:
      "Tidy the vault with Vault Maintenance, when the person asks. start begins a run and answers with what code fixed, the questions " +
      "for you to judge and the proposals waiting for the person. answer takes your judgements and the person's answers. Show each " +
      "proposal to the person, with what it changes, and pass their explicit yes or no; never answer for them. end ends the run, and " +
      "only then do its fixes reach the vault. Each reply shows a page of what is open, and waiting counts what comes in the " +
      "next replies, as you answer. A run has a time limit: call end before it, once you have judged what you can, even with " +
      "questions or proposals still waiting, since the next run asks them again.",
    inputSchema: obj({
      action: { type: "string", enum: ["start", "answer", "end"] },
      run: text("With answer and end: the run, as start named it."),
      judgements: { type: "array", items: JUDGEMENT, description: "With answer: your judgement of each question, by its candidate." },
      answers: {
        type: "array", description: "With answer: the person's explicit answer to each proposal.",
        items: obj({ proposal: text("The proposal's ID."), answer: { type: "string", enum: ["yes", "no"] } }, ["proposal", "answer"]),
      },
      modelRefused: text("With end: why you refused the work, when you did."),
    }, ["action"]),
  },
];

/**
 * The tools as one vault's session lists them: the save tool's description ends with what save checks, its limits
 * from the vault's settings, and the whole Vault Rules as the file holds them, so a model has them before its first
 * write with no call of its own (RL02 RL05 IG04).
 */
export function toolsFor(vault: string): Tool[] {
  const settings = settingsOrDefaults(vault);
  return TOOLS.map((t) => t.name !== "save" ? t : { ...t, description: `${t.description}\n\n${saveChecks(settings)}\n\n# The Vault Rules\n\n${readRules(vault)}` });
}
