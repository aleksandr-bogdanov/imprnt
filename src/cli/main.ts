import { spawnSync } from "node:child_process";
import { runInstaller } from "./install-package.ts";
import { readFileSync, readSync, realpathSync } from "node:fs";
import { check, checkAnswer } from "../check/check.ts";
import type { Finding } from "../check/findings.ts";
import { ChangedSince, CoreError } from "../errors.ts";
import { undoAll } from "../undo/undo.ts";
import { changedBy } from "../undo/changed.ts";
import { moveCommand } from "./move.ts";
import { serve, vaultToServe } from "../mcp/server.ts";
import { readRules, rulesStamp } from "../rules/rules.ts";
import type { Around } from "../save/around.ts";
import type { FactOutcome } from "../save/facts.ts";
import { save, type NewNote, type SaveSource } from "../save/save.ts";
import { fileSource, readNamedFile } from "../save/source-file.ts";
import { openNamed } from "../search/open.ts";
import { search } from "../search/search.ts";
import { changeSetting, listSettings, SETTING_NAMES, shown } from "../settings/change.ts";
import { readSettings } from "../settings/settings.ts";
import { enginesToConnect } from "../setup/checklist.ts";
import { commandFor, connectEngines, engineIds, installCore, namedEngines, nodeCommand, onPath, type EngineEnv } from "../setup/engines.ts";
import { setup } from "../setup/setup.ts";
import { line, type Line } from "../text/catalog.ts";
import { show } from "../text/out.ts";
import { CORE_VERSION } from "../version.ts";
import { home, locateVault } from "../vault/locate.ts";
import { numberOf, parseArgs, valueOf, type Parsed } from "./args.ts";

// The `imprnt` command: setup, the server, and for scripts the same code the tools call, with the same answers
// (IG01 RC02 VC01). Every line it shows comes from the text catalog, in English (X18 X22). A refusal is one line with
// its reason and its stable code (X05 X07).

/** Exit statuses: a refusal, and a check or a save that found something, so scripts can tell (VC04). */
const REFUSED = 2;
const FOUND = 1;

const COMMANDS = ["setup", "mcp", "save", "search", "check", "settings", "undo", "changes", "move", "hub", "help", "--help", "-h", "--version"];

const vaultOf = (p: Parsed) => locateVault({ vault: valueOf(p, "--vault") });

async function run(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case undefined: case "help": case "--help": case "-h":
      show("out", line("usage", { engines: engineIds() }));
      return 0;
    case "--version":
      show("out", line("version", { version: CORE_VERSION }));
      return 0;
    case "setup": return setupCommand(rest);
    case "mcp": {
      const p = parseArgs("mcp", rest, { valued: ["--vault", "--receipts"] });
      if (p.help) { show("out", line("usage", { engines: engineIds() })); return 0; }
      await serve(vaultToServe(valueOf(p, "--vault")), valueOf(p, "--receipts"));
      return 0;
    }
    case "save": return saveCommand(rest);
    case "search": return searchCommand(rest);
    case "check": {
      const p = parseArgs("check", rest, { valued: ["--vault"], bare: ["--json"] });
      if (p.help) { show("out", line("usage", { engines: engineIds() })); return 0; }
      const vault = vaultOf(p);
      const r = check(vault);
      // For the Hub before and after a turn: the findings and the commits of what was written around Core's tools (X32 X39).
      if (p.flags.some(([f]) => f === "--json")) {
        show("out", line("json", { json: JSON.stringify(checkAnswer(r)) }));
        return r.findings.length ? FOUND : 0;
      }
      show("out", ...aroundLines(r.around), ...(r.findings.length ? shownFindings(r.findings, readSettings(vault).findingLinesPerKind) : [line("checkClean")]));
      return r.findings.length ? FOUND : 0;
    }
    case "settings": return settingsCommand(rest);
    case "undo": return undoCommand(rest);
    case "changes": {
      // What commits changed, for the Hub's line after a turn and its Show changes (X32): JSON only, as undo's answer.
      const p = parseArgs("changes", rest, { valued: ["--vault"], bare: ["--json"], words: true });
      if (p.help) { show("out", line("usage", { engines: engineIds() })); return 0; }
      if (!p.words.length) throw new CoreError("BAD_ARGUMENTS", line("noCommits"));
      show("out", line("json", { json: JSON.stringify(changedBy(vaultOf(p), p.words)) }));
      return 0;
    }
    case "move": return moveCommand(rest);
    case "hub": return hubCommand(rest);
  }
  throw new CoreError("BAD_ARGUMENTS", line("unknownCommand", { word: command, words: COMMANDS.join(", ") }));
}

/**
 * Hands everything after `hub` to the Hub's own program, which its own install puts on the PATH, and passes its exit
 * status through (IH24). Core's install never installs the Hub, so without it this says how to get it (SU02).
 */
async function hubCommand(argv: string[]): Promise<number> {
  const env: EngineEnv = { home: home(), path: process.env.PATH ?? "", platform: process.platform, vars: process.env };
  // The fake is explicit: a test with no fake package manager never reaches the real registry.
  const installPackage = async (name: string): Promise<boolean> => {
    const npm = process.env.IMPRNT_HUB_FAKES === "1" ? process.env.IMPRNT_HUB_FAKE_NPM : onPath("npm", env);
    if (!npm) return false;
    const command = commandFor(npm, ["i", "-g", name], env);
    return await runInstaller(command.file, command.args, { windowsVerbatimArguments: command.verbatim,
      env: { PATH: env.path, HOME: env.home, LANG: "C.UTF-8" } });
  };
  let program = onPath("imprnt-hub", env);
  if (!program && argv[0] === "install" && !argv.includes("--dry")) {
    if (!(await installPackage(`imprnt-hub@${CORE_VERSION}`))) { show("err", line("hubInstallFailed")); return FOUND; }
    program = onPath("imprnt-hub", env);
  }
  if (!program) {
    show("err", line("hubMissing"));
    return FOUND;
  }
  // The fetched Hub needs Bun before its TypeScript installer can start. Bootstrap only its runtime here;
  // the Hub itself checks the remaining prerequisites (IH01 IH24). A dry run installs nothing.
  if (/^#![^\n]*\bbun\b/.test(readFileSync(program, "utf8")) && !onPath("bun", env)) {
    if (argv[0] !== "install" || argv.includes("--dry")) { show("err", line("hubBunNeeded")); return FOUND; }
    show("out", line("hubBunAsk"));
    // Read exactly one answer: leave every later piped answer for the Hub's install.
    const byte = Buffer.alloc(1);
    let answer = "";
    while (readSync(0, byte, 0, 1, null) && byte[0] !== 10) answer += byte.toString();
    if (!/^(y|yes)$/i.test(answer.trim()) || !(await installPackage("bun")) || !onPath("bun", env)) {
      show("err", line("hubBunNeeded")); return FOUND;
    }
  }
  const c = commandFor(program, argv, env);
  const r = spawnSync(c.file, c.args, { stdio: "inherit", windowsVerbatimArguments: c.verbatim });
  return r.status ?? FOUND;
}

/**
 * Makes or finds the vault, installs core once for the account, and connects the engines: the ones named, else the
 * ones the person ticks at the keyboard, else, with nobody there, every one installed. It asks nothing else (SU25).
 */
async function setupCommand(argv: string[]): Promise<number> {
  const p = parseArgs("setup", argv, { valued: ["--vault"], bare: ["--unsafe-multiple-vaults"], words: true });
  if (p.help) { show("out", line("usage", { engines: engineIds() })); return 0; }
  const named = namedEngines(p.words);
  const env: EngineEnv = { home: home(), path: process.env.PATH ?? "", platform: process.platform, vars: process.env };
  const made = setup({ vault: valueOf(p, "--vault"), unsafeMultipleVaults: p.flags.some(([f]) => f === "--unsafe-multiple-vaults") });
  show("out", ...aroundLines(made.around), ...made.lines);
  const server = installCore(env.home, realpathSync(process.argv[1]!), nodeCommand(env, process.execPath));
  const chosen = await enginesToConnect(named, env, process.stdin.isTTY && process.stdout.isTTY ? process.stdin : undefined);
  if (chosen === null) return REFUSED;
  if (chosen === "none") {
    show("out", line("noEngine", { engine: "{engine}", engines: engineIds() }));
    return 0;
  }
  const c = connectEngines(chosen, env, server);
  show("out", ...c.lines);
  return c.failed ? REFUSED : 0;
}

/**
 * Saves through the Save tool's code, for scripts (IG01). A note comes from a file; the source only when it is named,
 * as a file or as text, and at most one (IG38). A script is no model's session, so it saves under the Vault Rules as
 * the vault holds them now (RL06).
 */
function saveCommand(argv: string[]): number {
  const p = parseArgs("save", argv, { valued: ["--note", "--area", "--where", "--source", "--text", "--what", "--message", "--vault"] });
  if (p.help) { show("out", line("saveUsage")); return 0; }
  const notes: NewNote[] = [];
  for (const [flag, value] of p.flags) {
    if (flag === "--note") notes.push({ text: readNamedFile(value as string).toString("utf8") });
    if (flag === "--area" && notes.length) notes[notes.length - 1]!.area = value as string;
    if (flag === "--where" && notes.length) notes[notes.length - 1]!.where = value as NewNote["where"];
  }
  if (!notes.length) throw new CoreError("BAD_ARGUMENTS", line("noNotes"));
  const given = p.flags.filter(([f]) => f === "--source" || f === "--text");
  if (given.length > 1) throw new CoreError("BAD_ARGUMENTS", line("oneSource"));
  let source: SaveSource | undefined;
  if (given.length) {
    const [flag, value] = given[0]! as [string, string];
    const what = valueOf(p, "--what") ?? (flag === "--text" ? "text" : "text file");
    source = flag === "--text" ? { what, text: value } : fileSource(value, { what });
  }
  const vault = vaultOf(p);
  const a = save(vault, { notes, source, message: valueOf(p, "--message"), rulesRead: rulesStamp(readRules(vault)) });
  const out: Line[] = aroundLines(a.around);
  const unclear = (u: FactOutcome[]) => u.map((f) => line("factUnclear", { old: f.is === "unclear" ? f.old : "", line: f.fact.line }));
  if (a.status === "saved") {
    if (a.commit === null) out.push(line("savedNothing"));
    else out.push(line("saved", { notes: a.notes.map((n) => n.id).join(", "), commit: a.commit }), ...a.notes.map((n) => line("savedNote", { change: n.change, note: n.id })));
    out.push(...a.kept.map((path) => line("keptSource", { path })), ...unclear(a.unclear));
    show("out", ...out);
    return 0;
  }
  if (a.status === "unclear") out.push(...unclear(a.unclear));
  if (a.status === "refused") out.push(...a.reasons.map((r) => (r.note ? line("refusedNote", { note: r.note, words: r.words }) : line("refused", { words: r.words }))));
  if (a.status === "refused" && a.zoneRules) out.push(a.zoneRules.trimEnd());
  show("out", ...out);
  return FOUND;
}

/**
 * Undoes saves by their commits, each with its pair in the shared zone, newest first, for scripts and the Hub's Undo
 * button (SZ17 X37), `--mark` the mark the Hub gives its commits. With --json the answer is one JSON object, for the Hub to read: what was undone, or the refusal
 * with its code and, when someone changed a shared note since, who and which note.
 */
function undoCommand(argv: string[]): number {
  const p = parseArgs("undo", argv, { valued: ["--vault", "--mark"], bare: ["--json"], words: true });
  if (p.help) { show("out", line("usage", { engines: engineIds() })); return 0; }
  const json = p.flags.some(([f]) => f === "--json");
  if (!p.words.length) throw new CoreError("BAD_ARGUMENTS", line("noCommits"));
  const vault = vaultOf(p);
  try {
    const done = undoAll(vault, p.words, new Date(), valueOf(p, "--mark"));
    if (json) show("out", line("json", { json: JSON.stringify({ status: "undone", undone: done }) }));
    else show("out", ...done.map((d) => line("undone", { commit: d.undone, by: [d.commit, d.zone].filter(Boolean).join(", ") })));
    return 0;
  } catch (e) {
    if (!json || !(e instanceof CoreError)) throw e;
    show("out", line("json", { json: JSON.stringify({ status: "refused", code: e.code, words: e.message, ...(e instanceof ChangedSince ? { person: e.person, note: e.note } : {}) }) }));
    return REFUSED;
  }
}

/** Searches with the Search tool's code, so the same hits come in the same order with the same scores (RC02). */
function searchCommand(argv: string[]): number {
  const p = parseArgs("search", argv, { valued: ["--hits", "--paragraphs", "--gap", "--next", "--open", "--vault"], words: true });
  if (p.help) { show("out", line("usage", { engines: engineIds() })); return 0; }
  const vault = vaultOf(p);
  const open = valueOf(p, "--open");
  if (open !== undefined) {
    show("out", line("opened", { text: openNamed(vault, open).text.replace(/\n$/, "") }));
    return 0;
  }
  const r = search(vault, p.words.join(" "), { hits: numberOf(p, "--hits"), paragraphs: numberOf(p, "--paragraphs"), gapCut: numberOf(p, "--gap"), offset: numberOf(p, "--next") });
  const out: Line[] = [];
  if (!r.total) out.push(line("noMatch"));
  for (const h of r.hits) {
    out.push(line("hit", { score: h.score, note: h.id }));
    for (const g of h.paragraphs) out.push(line(g.cut ? "paragraphCut" : "paragraph", { text: g.text }));
  }
  if (r.more) out.push(line(r.next === null ? "moreMatchCount" : "moreMatch", { n: r.more, next: r.next ?? "" }));
  if (r.partial) out.push(line("partial", { files: r.unread.join(", ") }));
  show("out", ...out);
  return 0;
}

/** Shows the vault's settings, one of them, or changes one; without the hub this is how a person changes them (SU20). */
function settingsCommand(argv: string[]): number {
  const p = parseArgs("settings", argv, { valued: ["--vault"], words: true });
  if (p.help) { show("out", line("usage", { engines: engineIds() })); return 0; }
  const vault = vaultOf(p);
  const [name, ...value] = p.words;
  if (name === undefined) { show("out", ...listSettings(vault)); return 0; }
  if (!value.length) {
    if (!(SETTING_NAMES as string[]).includes(name)) return settingLine(changeSetting(vault, name, ""));
    show("out", line("setting", { name, value: shown(readSettings(vault)[name as (typeof SETTING_NAMES)[number]]) }));
    return 0;
  }
  return settingLine(changeSetting(vault, name, value.join(" ")));
}

const settingLine = (c: { line: Line; around: Around }) => { show("out", ...aroundLines(c.around), c.line); return 0; };

/** What was written around core's tools and breaks a check, one line each, with the commit Undo reverts (X39). */
const aroundLines = (a: Around | undefined): Line[] =>
  a ? [
    ...a.broken.flatMap((b) => b.reasons.map((r) => line("writtenAround", { note: b.note, commit: a.commit ?? "", words: r.words }))),
    ...a.files.map((r) => line("fileWrittenAround", { words: r.words })),
  ] : [];

run(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => {
    if (!(e instanceof CoreError)) throw e;
    show("err", line("failed", { reason: e.message, code: e.code }));
    process.exitCode = REFUSED;
  },
);

/** The findings a person reads at the CLI: the set number of each kind, then one line that counts the rest (X02). */
function shownFindings(findings: Finding[], most: number): Line[] {
  const out: Line[] = [];
  const kinds = [...new Set(findings.map((f) => f.kind))];
  for (const kind of kinds) {
    const all = findings.filter((f) => f.kind === kind);
    out.push(...all.slice(0, most).map((f) => f.words));
    if (all.length > most) out.push(line("findingsNotShown", { n: all.length - most }));
  }
  return out;
}
