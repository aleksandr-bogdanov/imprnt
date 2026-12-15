// The words of Vault Maintenance's answers, which the agent reads and tells the person in its own words. A note is
// named by its title or ID and a file by its name.

const list = (items: string[]) => items.join(", ");

export const MAINTENANCE_WORDS = {
  newProblem: (words: string) => `it would add a problem: ${words.replace(/\.$/, "")}`,
  sharedFolder: (file: string) => `${file} is in a shared folder, which only the shared zone writes`,
  refusedChange: (what: string, why: string[]) => `Refused: ${what}, because ${why.join("; ")}.`,
  changedDuringRun: (files: string[]) => `${list(files)} changed in the vault after this run started; the next run checks it again`,
  waitingFor: (changes: string[]) => `waiting for an answer to ${list(changes)}; answer the proposal before this small fix`,
  tooLate: (files: string[]) => `${list(files)} changed after this was proposed. Nothing changed. The next Vault Maintenance run checks it again.`,
  binary: (path: string) => `(the file ${path})`,
  keptFolder: (folder: string) => `keep ${folder} as an area folder`,
  noTitle: (id: string) => `${id} has no title, and only its own words can give it one.`,
  statusHistory: () => `its status field holds dated history`,
  notKept: (words: string) => `${words.replace(/\.$/, "")}. Git does not keep it, so the run leaves it as it is.`,
  noCommit: (what: string) => `Vault Maintenance: the person said no to ${what}`,
  caughtUp: (what: string) => `Vault Maintenance: the run's copy takes in ${what}`,
  runMessage: (n: number) => `Vault Maintenance: ${n} small ${n === 1 ? "fix" : "fixes"}`,

  // What code fixed by itself.
  linkFixed: (note: string, from: string, to: string) => `${note}: the link to ${from} points at ${to}`,
  pathLinked: (note: string, path: string) => `${note}: the path ${path} became a link`,
  headingMade: (note: string) => `${note}: a second title became a heading`,
  swept: (file: string, days: number) => `removed ${file}, which no record has named for ${days} days`,

  // The questions for the model.
  askFolder: (folder: string) => `${folder} is not one of the vault's folders. Give each note in it its type, its area or its project; code picks the path.`,
  askPair: (a: string, b: string) => `Are ${a} and ${b} about the same person, company or thing? Answer same (which stays), different (with titles that tell them apart) or uncertain.`,
  askRanked: (a: string, b: string) => `${a} and ${b} rank each other highest in search. Are they about the same one? Answer same, different or uncertain.`,
  askRules: (note: string, reasons: string[]) => `${note} breaks the rules: ${list(reasons)}. Give what is missing from the note's own text; the body stays as it is.`,
  askName: (note: string, name: string, target: string) => `${note} names ${name} in plain text. Does it mean ${target}?`,
  askTags: (a: string, b: string) => `The tags ${a} and ${b} look like one tag. Are they the same tag (which stays), or different?`,
  askItem: (item: string) => `${item} is not part of the vault. What does it become: a note, a file with a note, a control file, or scratch to remove?`,
  askBig: (note: string, words: number) => `${note} is ${words} words long. Split it, or delete it?`,
  askRead: (note: string) => `Read ${note}: does it mix subjects (split it), hold too little to be useful (a stub), or neither?`,
  askShorter: (words: number, limit: number) => `The Vault Rules are ${words} words, over the limit of ${limit}. Write a shorter version of the vault's own part: the same rules in fewer words. Core's part stays.`,

  // What a judgement cannot be made into.
  noChoice: (question: string) => `the answer names no choice this question takes, so it stays open: ${question}`,
  notAFix: (field: string) => `${field} is not a field this note's type or shape has, or a field it has already`,
  noQuestion: (id: string) => `there is no question ${id} in this run`,
  notOfPair: (id: string) => `${id} is not one of the two notes`,
  needsPlace: (id: string) => `${id} needs its type, area or project`,
  placeTaken: (path: string) => `${path} is taken by another note`,
  titlesApart: () => `two different notes need titles that tell them apart`,
  unwritable: (id: string) => `${id}'s frontmatter cannot be written as given`,
  notALink: (target: string) => `${target} is not a note to link`,
  badBlocks: () => `each paragraph moves into exactly one note, and the title stays`,
  notShorter: () => `the shorter version must hold fewer words and keep Core's part as it is`,

  // What is left for the person.
  twoCards: (a: string, b: string) => `${a} and ${b} are two documents' cards that share a name. Each card keeps its own document, so they are never merged.`,
  uncertain: (question: string) => `Uncertain, so nothing was proposed: ${question}`,
  stub: (note: string, links: string[]) => `${note} holds almost nothing. ${links.length} notes link it${links.length ? `: ${list(links)}` : ""}.`,
  quiet: (project: string, date: string) => `${project} is marked active and has not changed since ${date}. Is it still active?`,
  rawPath: (note: string, path: string) => `${note} names the raw record ${path} by its path on one machine.`,
  outsidePath: (note: string, path: string) => `${note} names ${path}, a path on one machine outside the vault.`,
  unusedRecord: (record: string) => `${record} has no note. Make a note from it with the Save tool, or remove it with a yes.`,
  removeRecord: (record: string) => `remove the raw record ${record}`,
  notJudged: (question: string) => `Not judged in this run: ${question}`,
  moreNotJudged: (n: number) => `${n} more ${n === 1 ? "question" : "questions"} not judged in this run. The next run asks ${n === 1 ? "it" : "them"} again.`,
  notAnswered: (what: string) => `Proposed, and not answered: ${what}`,

  // The run's own answer.
  failed: (vault: string, reason: string, stayed: string[]) => stayed.length
    ? `Vault Maintenance of ${vault} failed: ${reason.replace(/\.$/, "")}. These changes you approved stayed: ${list(stayed)}.`
    : `Vault Maintenance of ${vault} failed: ${reason.replace(/\.$/, "")}. Nothing changed.`,
  pastLimit: (minutes: number) => `it went past its time limit of ${minutes} minutes`,
  modelRefused: (why: string) => `the model refused the work (${why})`,
  checkUnfinished: (why: string) => `Vault Check did not finish (${why})`,
  clash: (paths: string[]) => `the vault changed the same lines meanwhile: ${list(paths)}`,
  problems: (words: string[]) => `its changes would add problems: ${words.map((w) => w.replace(/\.$/, "")).join("; ")}`,
  tidied: (vault: string, changes: string[]) => (changes.length ? `Tidied ${vault}: ${list(changes)}.` : `${vault} is tidy. Nothing changed.`),
};
