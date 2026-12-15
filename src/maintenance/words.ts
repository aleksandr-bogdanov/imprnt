// The words of Vault Maintenance's answers, which the agent reads and tells the person in its own words. A note is
// named by its title or ID and a file by its name.

const list = (items: string[]) => items.join(", ");
const next = (more: number) => (more ? ` ${more} more ${more === 1 ? "question" : "questions"} next time.` : "");

export const MAINTENANCE_WORDS = {
  newProblem: (words: string) => `it would add a problem: ${words.replace(/\.$/, "")}`,
  sharedFolder: (file: string) => `${file} is in a shared folder, which only the shared zone writes`,
  refusedChange: (what: string, why: string[]) => `Refused: ${what}, because ${why.join("; ")}.`,
  changedDuringRun: (files: string[]) => `${list(files)} changed in the vault after this run started; the next run checks it again`,
  waitingFor: (changes: string[]) => `waiting for an answer to ${list(changes)}; answer the proposal before this small fix`,
  tooLate: (files: string[]) => `${list(files)} changed after this was proposed. Nothing changed. The next Vault Maintenance run checks it again.`,
  noCommit: (what: string) => `Vault Maintenance: the person said no to ${what}`,
  settledCommit: (n: number) => `Vault Maintenance: ${n} ${n === 1 ? "answer" : "answers"} that ${n === 1 ? "changes" : "change"} no note`,
  caughtUp: (what: string) => `Vault Maintenance: the run's copy takes in ${what}`,
  runMessage: (n: number) => `Vault Maintenance: ${n} small ${n === 1 ? "fix" : "fixes"}`,
  size: (words: number) => `(${words} words)`,
  cut: (characters: number) => `(${characters} more characters)`,

  // The small fixes.
  linkFixed: (note: string, from: string, to: string) => `${note}: the link to ${from} points at ${to}`,
  headingMade: (note: string) => `${note}: a second title became a heading`,
  swept: (file: string, days: number) => `removed ${file}, which no record has named for ${days} days`,
  summaryWritten: (note: string) => `${note}: a shorter summary`,

  // The questions for the model.
  askPair: (a: string, b: string) => `Are ${a} and ${b} about the same one? Answer same (and which note to keep), different or uncertain.`,
  askLength: (note: string, words: number, limit: number) => `${note} is ${words} words long, over the limit of ${limit}. Answer split, trim, remove or fine.`,
  askSummary: (note: string, limit: number) => `The summary of ${note} is too long. Write one of at most ${limit} characters on one line.`,

  // What a judgement cannot be made into.
  noChoice: (question: string) => `the answer names no choice this question takes, so it stays open: ${question}`,
  noQuestion: (id: string) => `there is no question ${id} in this run`,
  notOfPair: (id: string) => `${id} is not one of the two notes`,
  placeTaken: (path: string) => `${path} is taken by another note`,
  unwritable: (id: string) => `${id}'s frontmatter cannot be written as given`,
  newNote: () => "the new note",

  // What is left for the person.
  uncertain: (question: string) => `Uncertain, so nothing was proposed: ${question}`,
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
  tidied: (vault: string, changes: string[], more: number) =>
    (changes.length ? `Tidied ${vault}: ${list(changes)}.` : more ? `Nothing changed in ${vault}.` : `${vault} is tidy. Nothing changed.`) + next(more),
};
