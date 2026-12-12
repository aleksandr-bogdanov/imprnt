// The text catalog: every line core shows a person, in one place, with a slot for each translation (X18 X22). A line is
// a template whose {slots} are filled when it is shown, by `line`. The CLI's reader sits at the CLI already, so CLI lines may name a command
// (X03), and CLI lines are English (X22).

const EN = {
  // Page 100, Set up a vault.
  checklist: "Connect your vault to these engines. The ones found on this machine are ticked: {checklist}. Space ticks or unticks, Enter connects.",
  checklistRow: "{cursor} [{tick}] {engine}",
  noEngine: "found no engine on this machine. Install one, or name one: npx -y imprnt setup {engine}, where {engine} is one of {engines}.",
  notInstalled: "{engine} is not installed on this machine, so it was not connected.",
  unknownEngine: "{engine} is not an engine setup knows. Name one of {engines}.",
  newVault: "made your vault at {folder}: a git repository, locked to you, with a README that says what goes where.",
  existingVault: "found your vault at {folder}: {n} notes, left untouched.",
  connected: "connected {engine}: its sessions in every folder now reach your vault.",
  connectedGemini: "connected Gemini CLI: its sessions in the folders you trust in Gemini now reach your vault.",
  alreadyConnected: "{engine} already reaches your vault, left as it is.",
  entryGone: "{engine}'s imprnt entry starts {program}, which is gone: remove that entry, then run setup again.",
  notConnected: "could not connect {engine}: {reason}. Fix that, then run setup again.",
  engineFileUnread: "{file} does not parse as JSON, so {engine} was not connected. Fix that file, then run setup again.",
  secondVault: "this machine already has a vault at {folder}, and a machine holds one vault. Nothing was made.",
  insideVault: "refusing: {folder} is inside the vault at {vault}.",
  nameTaken: "cannot create {file}: {what} already has that name. Remove or rename it, then run setup again.",
  locked: "locked {folder} to its owner only (was {mode}).",
  openToOthers: "open to other accounts",
  noFullName: "the account has no full name, so the vault's person is {person}. One command changes it.",
  serverMadeVault: "no vault on this machine, so made one at {folder}.",
  namedVaultMissing: "no vault at {folder}.",
  hubBunAsk: "install: Bun is missing. Run npm i -g bun now? (y/n)",
  hubBunNeeded: "The Hub needs Bun to run. Run imprnt hub install to install it.",
  hubInstallFailed: "The Hub did not install. Check npm is available, then run imprnt hub install again.",
  hubMissing: "imprnt Hub is not installed on this machine. The Hub is a product of its own, installed with imprnt hub install. Run that command to get it.",

  // Page 103, Vault Check: the words of each finding.
  brokenLink: "{note} links {name}, which has no note.",
  unlinked: "{note} is not linked to any other note.",
  untagged: "{note} has no tags, so only its words can find it.",
  alikeTags: "The tags {a} and {b} look like the same tag.",
  unusedRecord: "{record} was kept, but no note was made from it.",
  sourceGone: "{note} was made from {record}, which is gone.",
  sharedLinksPrivate: "{note} is shared, but its link to {name} does not open for the others.",
  sharedPrivateRecord: "{note} is shared, but the record it was made from is in your notes.",
  clash: "{note} still holds two versions of the same lines.",
  unparsed: "{note}'s frontmatter does not parse: {reason}.",
  unreadable: "{path} cannot be read, so the check left it out.",
  modelMemory: "{engine} kept {count} notes in its own memory, outside the vault.",
  settingBelowLeast: "The setting {name} is {was} in the settings file, below the least Core takes now, so {least} is used. Set it to {least} or more.",
  unknownTop: "{item} is at the top of the vault, where only the vault's own folders belong.",
  notANote: "{item} is among the notes, but is not a note.",
  reviewDue: "{note} was due for review on {date}.",
  fileMissing: "{record} names {file}, which is not there.",
  fileChanged: "{file} is not the file {record} kept.",
  fileUnnamed: "{file} is kept, but no record has ever named it.",
  cardNoFile: "{card} does not name its one file in its place: {why}.",
  fileNoCard: "{file} has no card of the same name next to it.",
  shape: "{note} breaks the rule {shape}: {missing}.",
  shapeUnread: "The Vault Rules declare a note shape that cannot be read: \"{line}\".",
  pointsToRaw: "{note} points to {record} for its data instead of holding it.",
  duplicate: "{a} and {b} have the same title.",
  coreRules: "Core's rules in {vault} are {state}. Run setup again to restore them.",
  rulesOver: "The rules of {vault} are {n} words, over the limit of {limit}.",
  didNotFinish: "Vault Check did not finish: {reason}.",
  checkClean: "Vault Check found nothing.",
  findingsNotShown: "{n} more findings of this kind are not shown.",

  // Page 107, Vault Rules.
  rulesNewer: "The rules of {vault} come from Core version {theirs}, newer than this Core, {version}. Update Core. Nothing was changed.",
  rulesUnclosed: "Core's rules in {vault} have an opening marker and no closing one, so Core cannot tell its part from the vault's. Put the line {end} back after Core's part. Nothing was changed.",
  rulesRestored: "Core's rules in {vault} were {state} and are restored.",
  rulesInstalled: "Core's rules in {vault} are now those of version {version}.",

  // Waiting for another session (X04).
  waiting: "waiting: another session (process {holder}) is writing the vault. This call goes on when it ends, for up to {seconds} seconds.",

  // The CLI.
  usage: "imprnt Core: a memory for AI agents, kept as notes in a git repository.\n\n" +
    "  imprnt setup [engine ...]      make the vault and connect engines to it; engines: {engines}\n" +
    "  imprnt mcp                     start the server that engines reach the vault through\n" +
    "  imprnt save --note <file> ...  save notes, for scripts; imprnt save --help says more\n" +
    "  imprnt search <words>          search the notes, for scripts\n" +
    "  imprnt check                   run Vault Check, for scripts\n" +
    "  imprnt settings [name [value]] show the vault's settings, or change one\n" +
    "  imprnt undo <commit> ...       undo saves by their commits, for scripts and the Hub\n" +
    "  imprnt changes <commit> ...    what those commits changed, as JSON, for the Hub\n" +
    "  imprnt move <note> <to>        share a note, take it back or rename it, for the Hub\n" +
    "  imprnt hub                     the Hub, which has its own install\n\n" +
    "Every command takes --vault <folder> to name the vault for that start.",
  saveUsage: "imprnt save: saves notes through the Save tool's code, for scripts.\n\n" +
    "  --note <file>     a file that holds a whole new note; give it once for each note\n" +
    "  --area <name>     the area folder of the note named just before it, such as health\n" +
    "  --where <place>   where the note named just before it goes with the shared zone: shared or own\n" +
    "  --source <file>   the text file the notes were made from, kept in the raw records\n" +
    "  --text <text>     the text the notes were made from, given as text\n" +
    "  --what <words>    what the source is, such as \"meeting transcript\"\n" +
    "  --message <words> what was saved, the commit's message\n" +
    "  --vault <folder>  the vault for this start\n\n" +
    "A save takes at most one source: --source or --text.",
  unknownCommand: "{word} is not an imprnt command. The commands are: {words}.",
  unknownWord: "{word} is not a word imprnt {command} knows. It knows: {words}.",
  needsValue: "{word} needs a value after it, and a value never starts with a hyphen.",
  oneSource: "a save takes at most one source: give --source or --text once.",
  noNotes: "a save needs at least one note: give --note <file>.",
  badNumber: "{word} takes a number, not {value}.",
  failed: "{reason} [{code}]",
  saved: "saved {notes}. Undo reverts commit {commit}.",
  savedNothing: "saved nothing new: every note is as the vault holds it.",
  undone: "undid {commit}: the new commit is {by}.",
  noCommits: "undo needs the commits to undo: give each one.",
  moved: "moved {from} to {to}, with {records}.",
  moveNeeds: "move takes a note's ID and where it goes: shared, own or the note's new ID. imprnt move --help says more.",
  moveUsage: "imprnt move <note> <to>: shares a note (to: shared), takes it back (to: own) or renames it (to: its new ID), for the Hub.\n\n" +
    "  --yes                     the person's yes for the transcripts and chat exports that move with it\n" +
    "  --excerpt <record>=<file> the part of a record that also feeds private notes, word for word\n" +
    "  --shared-half <file>      with --own-half: the note split once, its household half\n" +
    "  --own-half <file>         its own half, which links the shared one\n" +
    "  --told <file>             with the halves: the shared half's lines told about another member, one a line\n" +
    "  --dry-run                 say what would move, and write nothing\n" +
    "  --json                    answer as one JSON object\n" +
    "  --vault <folder>          the vault for this start",
  // An answer for a program, such as the Hub, as one JSON object on one line.
  json: "{json}",
  factUnclear: "the order is unclear, so nothing changed: the note says {old}, and this save says {line}. Ask which is current and save again with the answer.",
  savedNote: "{change}: {note}",
  keptSource: "kept the source at {path}.",
  refused: "refused: {words}",
  refusedNote: "refused, {note}: {words}",
  fileWrittenAround: "{words} Undo cannot restore files in files/; git does not keep them.",
  writtenAround: "{note} was written outside the Save tool, in commit {commit}: {words}",
  hit: "score {score}: {note}",
  paragraph: "    {text}",
  paragraphCut: "    {text} (cut: open the note for the whole paragraph)",
  noMatch: "no note matches these words.",
  moreMatchCount: "{n} more notes match.",
  moreMatch: "{n} more notes match. The next batch starts at {next}: --next {next}.",
  partial: "could not read {files}, so the hits may be partial.",
  opened: "{text}",
  setting: "{name}: {value}",
  settingRaised: "{name}: {value} (the settings file says {was}, below the least Core takes now, so {value} is used; set it to {value} or more)",
  settingChanged: "{name} is now {value}.",
  settingSame: "{name} is {value} already, left as it is.",
  unknownSetting: "{name} is not a setting. The settings are: {names}.",
  version: "{version}",
  fileNotThere: "there is no file at {path}. Give the file's full path on this machine.",
  fileIsFolder: "{path} is a folder, not a file. Name the file itself.",
  fileUnreadable: "{path} cannot be read ({reason}). Fix its permissions, or name another file.",
  twoTexts: "{path} is text, and text was given too, but a save takes one source. Give one of them.",
} as const;

export type LineKey = keyof typeof EN;

/** Every language the catalog holds, each with every line; English is the CLI's (X22). */
export const CATALOG: Record<"en", Record<LineKey, string>> = { en: EN };

export type Lang = keyof typeof CATALOG;

/** A line from the catalog, made by `line`; a test holds every write to the screen to `show`, which takes these (X18). */
export type Line = string;

/** The catalog's line `key` with its slots filled, in one pass, so a slot's value is never read as a slot. */
export function line(key: LineKey, slots: Record<string, string | number> = {}, lang: Lang = "en"): Line {
  return CATALOG[lang][key].replace(/\{(\w+)\}/g, (all, name: string) => (name in slots ? String(slots[name]) : all)) as Line;
}

/** The catalog's own rules (X18): words and marks that never appear in a line. */
export const BANNED = ["(s)", "…", "—", "–", "→", "watermark", "TODO"];

/** Slots that hold a count, each of which needs a word after it that says what it counts (X18). */
const COUNT_SLOTS = new Set(["n", "count", "seconds", "minutes"]);

/** What breaks the catalog's rules: a banned word, a count without its label, or a line missing in a language. */
export function catalogProblems(catalog: Record<string, Record<string, string>> = CATALOG): string[] {
  const out: string[] = [];
  const keys = Object.keys(catalog.en ?? {});
  for (const [lang, lines] of Object.entries(catalog)) {
    for (const key of keys) if (!(key in lines)) out.push(`${lang} has no line ${key}`);
    for (const [key, text] of Object.entries(lines)) {
      for (const word of BANNED) if (text.includes(word)) out.push(`${lang}.${key} holds the banned ${JSON.stringify(word)}`);
      for (const m of text.matchAll(/\{(\w+)\}(.?)(\S*)/g)) {
        if (COUNT_SLOTS.has(m[1]!) && !(m[2] === " " && /^\p{L}/u.test(m[3]!))) out.push(`${lang}.${key}: {${m[1]}} has no word after it that says what it counts`);
      }
    }
  }
  return out;
}
