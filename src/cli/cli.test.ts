import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { Session } from "../mcp/session.ts";
import { note, plain } from "../save/test-vault.ts";
import { readSettings } from "../settings/settings.ts";
import { setup } from "../setup/setup.ts";
import { CATALOG, catalogProblems, line } from "../text/catalog.ts";
import { gitOut } from "../test-scratch.ts";
import { sandbox, type Sandbox } from "./test-cli.ts";

const MARA = "[[people/mara-lind]]";
let box: Sandbox;
let vault: string;
beforeEach(() => { box = sandbox(); vault = setup({ fullName: "Mara Lind" }).vault; });
afterEach(() => box.done());

const commits = () => Number(gitOut(vault, "rev-list", "--count", "HEAD").trim());
const file = (name: string, text: string) => { const p = join(box.s.root, name); writeFileSync(p, text); return p; };

test("[IG01] scripts save through the CLI, which runs the Save tool's code: the note is checked, filed, committed and found", () => {
  const n = file("boiler.md", plain("Boiler", `The boiler of ${MARA}.`));
  const r = box.cli(["save", "--note", n, "--area", "life", "--message", "The boiler", "--text", "The boiler was serviced on Friday."]);
  expect(r.code).toBe(0);
  const head = gitOut(vault, "rev-parse", "HEAD").trim();
  expect(r.out.split("\n")[0]).toBe(`saved life/boiler. Undo reverts commit ${head}.`);
  expect(gitOut(vault, "log", "-1", "--format=%s").trim()).toBe("The boiler");
  expect(box.cli(["search", "boiler"]).out).toContain("score ");
  const bad = box.cli(["save", "--note", file("x.md", "---\ntype: note\n---\n\n# X\n"), "--area", "life"]);
  expect(bad.code).toBe(1);
  expect(bad.out).toContain("refused, life/x: ");
});

test("[IG38] the CLI takes a source only when it is named: --help and -h write nothing, a hyphen word is never a source, an unknown word is refused with the known ones, and one source at most", () => {
  const n = file("car.md", plain("Car", `The car of ${MARA}.`));
  const before = commits();
  for (const help of ["--help", "-h"]) {
    const r = box.cli(["save", "--note", n, help]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(line("saveUsage") + "\n");
  }
  const help = box.cli(["save", "--note", n, "--area", "life", "--text", "-h"]);
  expect(help).toEqual({ code: 0, out: line("saveUsage") + "\n", err: "" });
  const hyphen = box.cli(["save", "--note", n, "--area", "life", "--text", "-x"]);
  expect(hyphen.code).toBe(2);
  expect(hyphen.err).toBe("--text needs a value after it, and a value never starts with a hyphen. [BAD_ARGUMENTS]\n");
  const word = box.cli(["save", n]);
  expect(word.err).toBe(`${n} is not a word imprnt save knows. It knows: --note, --area, --where, --source, --text, --what, --message, --vault, --help, -h. [BAD_ARGUMENTS]\n`);
  const two = box.cli(["save", "--note", n, "--area", "life", "--text", "a", "--source", n]);
  expect(two.err).toBe("a save takes at most one source: give --source or --text once. [BAD_ARGUMENTS]\n");
  expect(commits()).toBe(before);
  const src = box.cli(["save", "--note", n, "--area", "life", "--source", file("talk.txt", "We talked about the car.")]);
  expect(src.code).toBe(0);
  expect(src.out).toMatch(/kept the source at raw\/texts\//);
  const missing = box.cli(["save", "--note", join(box.s.root, "nope.md")]);
  expect(missing).toEqual({ code: 2, out: "", err: `there is no file at ${join(box.s.root, "nope.md")}. Give the file's full path on this machine. [NOT_FOUND]\n` });
  const folder = box.cli(["save", "--note", n, "--area", "life", "--source", box.s.root]);
  expect(folder.err).toBe(`${box.s.root} is a folder, not a file. Name the file itself. [BAD_SOURCE]\n`);
  expect(commits()).toBe(before + 1);
});

test("[SU20] without the hub a person changes core's settings with the CLI: each change checked and committed, an unknown name refused with the list", () => {
  const list = box.cli(["settings"]);
  expect(list.out).toContain("longestParagraph: 1200\n");
  expect(list.out).toContain("areaFolders: work, health, finances, life\n");
  const r = box.cli(["settings", "longestParagraph", "900"]);
  expect(r.out).toBe("longestParagraph is now 900.\n");
  expect(readSettings(vault).longestParagraph).toBe(900);
  expect(gitOut(vault, "log", "-1", "--format=%s").trim()).toBe("Settings: longestParagraph is now 900");
  expect(box.cli(["settings", "longestParagraph"]).out).toBe("longestParagraph: 900\n");
  const settings = readFileSync(join(vault, ".imprnt", "settings.json"), "utf8");
  const zero = box.cli(["settings", "longestParagraph", "0"]);
  expect(zero.code).toBe(2);
  expect(zero.err).toContain("longestParagraph must be a whole number, 1 or more. [BAD_SETTINGS]");
  expect(readFileSync(join(vault, ".imprnt", "settings.json"), "utf8")).toBe(settings);
  for (const huge of ["1e309", "Infinity"]) expect(box.cli(["settings", "titleWeight", huge]).err).toContain("titleWeight must be a number, 0 or more. [BAD_SETTINGS]");
  expect(box.cli(["settings", "lockWaitSeconds", "1e309"]).err).toContain("[BAD_SETTINGS]");
  expect(readFileSync(join(vault, ".imprnt", "settings.json"), "utf8")).toBe(settings);
  expect(box.cli(["settings", "colour", "red"]).err).toMatch(/^colour is not a setting\. The settings are: person, fingerprintLength, .+ \[UNKNOWN_SETTING\]\n$/);
  expect(box.cli(["settings", "areaFolders", "health, life, pets"]).out).toBe("areaFolders is now health, life, pets.\n");
  expect(box.cli(["settings", "person", "Mara Rossi"]).out).toBe("person is now Mara Rossi.\n");
  expect(readFileSync(join(vault, "wiki", "people", "mara-lind.md"), "utf8")).toContain("\n# Mara Rossi\n");
});

test("[X05][X07] a CLI failure is one line: the real reason and its stable code", () => {
  const cases = [["search", "--hits", "x", "boiler"], ["redo"], ["search", "--open", "people/nobody"]];
  const want = [/^--hits takes a number, not x\. \[BAD_ARGUMENTS\]$/, /^redo is not an imprnt command\. .+ \[BAD_ARGUMENTS\]$/, /^there is no note people\/nobody\. .+ \[NOT_FOUND\]$/];
  cases.forEach((args, i) => {
    const r = box.cli(args);
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err.endsWith("\n")).toBe(true);
    expect(r.err.trimEnd().split("\n").length).toBe(1);
    expect(r.err.trimEnd()).toMatch(want[i]!);
  });
  const noWord = box.cli(["search", "?!"]);
  expect(noWord.code).toBe(2);
  expect(noWord.err).toBe("the question holds no word to search for. Ask with at least one word. [NO_WORD]\n");
});

test("[X02][VC04] imprnt check shows a set number of findings of one kind, 25 unless changed, then counts the rest in one line", () => {
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  for (let i = 1; i <= 27; i++) writeFileSync(join(vault, "wiki", "life", `n${i}.md`), plain(`Note ${i}`, `About ${MARA}.`, { tags: [] }));
  expect(box.cli(["check"]).code).toBe(1);
  const lines = (out: string) => out.split("\n").filter(Boolean);
  const first = lines(box.cli(["check"]).out);
  expect(first.filter((l) => l.endsWith("has no tags, so only its words can find it."))).toHaveLength(25);
  expect(first.at(-1)).toBe("2 more findings of this kind are not shown.");
  expect(box.cli(["settings", "findingLinesPerKind", "30"]).code).toBe(0);
  const all = lines(box.cli(["check"]).out);
  expect(all.filter((l) => l.endsWith("has no tags, so only its words can find it."))).toHaveLength(27);
  expect(all.some((l) => l.includes("not shown"))).toBe(false);
});

test("[SU16][SU11][SU04] --vault points save, search, check and settings at the named vault; setup takes --unsafe-multiple-vaults; mcp refuses a folder inside a vault", () => {
  const other = join(box.s.root, "other");
  const made = box.cli(["setup", "--vault", other, "--unsafe-multiple-vaults"]);
  expect(made.err).toBe("");
  expect(readFileSync(join(box.s.home, ".config", "imprnt", "vault"), "utf8").trim()).toBe(vault);
  // The other vault's person is the account's, whatever its name.
  const owner = `[[people/${readdirSync(join(other, "wiki", "people"))[0]!.replace(/\.md$/, "")}]]`;
  const n = file("kettle.md", plain("Kettle", `The kettle of ${owner}.`));
  expect(box.cli(["save", "--vault", other, "--note", n, "--area", "life"]).code).toBe(0);
  expect(existsSync(join(other, "wiki", "life", "kettle.md")) && !existsSync(join(vault, "wiki", "life", "kettle.md"))).toBe(true);
  expect(box.cli(["search", "--vault", other, "kettle"]).out).toContain("score ");
  expect(box.cli(["search", "kettle"]).out).toBe("no note matches these words.\n");
  writeFileSync(join(other, "wiki", "life", "loose.md"), plain("Loose", `About ${owner}.`, { tags: [] }));
  expect(box.cli(["check", "--vault", other]).out).toContain("Loose has no tags, so only its words can find it.");
  expect(box.cli(["check"]).out).not.toContain("Loose");
  expect(box.cli(["settings", "--vault", other, "rulesLimit", "7000"]).code).toBe(0);
  expect([readSettings(other).rulesLimit, readSettings(vault).rulesLimit]).toEqual([7000, 8000]);
  const inside = box.cli(["mcp", "--vault", join(vault, "wiki")]);
  expect([inside.code, inside.err]).toEqual([2, `refusing: ${join(vault, "wiki")} is inside the vault at ${vault}. [INSIDE_VAULT]\n`]);
});

test("[RC02][RC24][RC08] the CLI's search shows each hit with its paragraphs, says when nothing matches, how many more there are and that hits may be partial, and opens a raw record", () => {
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  for (let i = 1; i <= 3; i++) writeFileSync(join(vault, "wiki", "life", `walnut-${i}.md`), plain(`Walnut ${i}`, `A walnut shelf number ${i}. ${MARA}`));
  const lines = box.cli(["search", "walnut", "--hits", "2"]).out.split("\n").filter(Boolean);
  expect(lines[0]).toMatch(/^score [0-9.]+: life\/walnut-\d$/);
  expect(lines[1]).toMatch(/^    A walnut shelf number \d\. \[\[people\/mara-lind\]\]$/);
  expect(lines.at(-1)).toBe("1 more notes match. The next batch starts at 2: --next 2.");
  expect(box.cli(["search", "quokka"]).out).toBe("no note matches these words.\n");
  mkdirSync(join(vault, "wiki", "household"));
  writeFileSync(join(vault, "wiki", "household", "pets.md"), plain("Pets", `A walnut cat. ${MARA}`));
  gitOut(join(vault, "wiki", "household"), "init", "-q");
  expect(box.cli(["search", "walnut"]).out).toContain("could not read wiki/household, so the hits may be partial.");
  mkdirSync(join(vault, "raw", "texts"), { recursive: true });
  writeFileSync(join(vault, "raw", "texts", "2026-11-01-call-abc123.md"), "A call about walnuts.\n");
  expect(box.cli(["search", "--open", "raw/texts/2026-11-01-call-abc123"]).out).toBe("A call about walnuts.\n");
});

test("[X07] every warning and refusal in the catalog is one line", () => {
  const many = new Set(["usage", "saveUsage", "moveUsage", "opened", "paragraph", "paragraphCut"]);
  for (const [key, text] of Object.entries(CATALOG.en)) if (!many.has(key)) expect([key, text.includes("\n")]).toEqual([key, false]);
});

test("[X22] CLI lines are English whatever the machine's language, and the catalog holds every line in each of its languages", () => {
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "a.md"), plain("Alpha", "Links [[people/nobody]]."));
  // The first check commits the note written around core and names what it breaks; the two compared see the same vault.
  expect(box.cli(["check"]).out).toContain("life/a was written outside the Save tool, in commit");
  const en = box.cli(["check"]);
  const ru = box.cli(["check"], { LANG: "ru_RU.UTF-8", LC_ALL: "ru_RU.UTF-8", LANGUAGE: "ru" });
  expect(ru.out).toBe(en.out);
  expect(ru.out).toContain("Alpha links people/nobody, which has no note.");
  expect(box.cli(["settings", "colour"], { LANG: "de_DE.UTF-8" }).err).toStartWith("colour is not a setting.");
  expect(catalogProblems({ en: CATALOG.en, xx: { brokenLink: "x" } })).toContain("xx has no line unlinked");
});

test("[X18] every line comes from the text catalog: its lines keep its rules, and nothing writes to the screen but the catalog's one way", () => {
  expect(catalogProblems()).toEqual([]);
  expect(catalogProblems({ en: { a: "found 3 file(s)", b: "{n} more…", c: "kept {count}." } })).toEqual([
    'en.a holds the banned "(s)"', 'en.b holds the banned "…"', "en.c: {count} has no word after it that says what it counts",
  ]);
  const src = join(import.meta.dir, "..");
  const writers: string[] = [];
  // A line handed to the catalog's writer as written text, not made by the catalog.
  const literals: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name), name = relative(src, p).split(sep).join("/");
      if (e.isDirectory()) walk(p);
      else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !e.name.startsWith("test-")) {
        const text = readFileSync(p, "utf8");
        if (/process\.(stdout|stderr)\.write|console\.\w+\(/.test(text)) writers.push(name);
        for (const arg of lineArgs(text)) if (/^["'`]/.test(arg)) literals.push(`${name}: ${arg}`);
      }
    }
  };
  walk(src);
  // The text catalog's own writer, and the server's protocol, which is no line for a person.
  expect(writers.sort()).toEqual(["mcp/server.ts", "text/out.ts"]);
  expect(literals).toEqual([]);
  const server = readFileSync(join(src, "mcp", "server.ts"), "utf8");
  expect([...server.matchAll(/process\.(stdout|stderr)\.write\((.*)\)/g)].map((m) => m[2])).toEqual(["`${JSON.stringify(reply)}\\n`"]);
});

/** The line arguments of every call of `show` and `redraw` in a source text: each top-level argument after `show`'s stream. */
function lineArgs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b(show|redraw)\(/g)) {
    if (/function\s+$/.test(text.slice(0, m.index))) continue;
    let depth = 0, arg = "";
    const args: string[] = [];
    for (let i = m.index! + m[0].length; i < text.length; i++) {
      const c = text[i]!;
      if (depth === 0 && (c === ")" || c === ",")) { args.push(arg.trim()); arg = ""; if (c === ")") break; continue; }
      if ("([{".includes(c)) depth++;
      if (")]}".includes(c)) depth--;
      arg += c;
    }
    out.push(...(m[1] === "show" ? args.slice(1) : args.slice(0, 1)).filter(Boolean).map((a) => a.replace(/^\.\.\./, "")));
  }
  return out;
}

test("[X39] the CLI's settings and setup first commit what was written around core and name what it breaks", () => {
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "a.md"), plain("Alpha", "Links [[people/nobody]]."));
  expect(box.cli(["settings", "lockWaitSeconds", "3"]).out).toContain("life/a was written outside the Save tool, in commit");
  writeFileSync(join(vault, "wiki", "life", "b.md"), plain("Beta", "Links [[people/nobody]]."));
  expect(box.cli(["setup"]).out).toContain("life/b was written outside the Save tool, in commit");
});

test("[X39] CLI Save shows file findings when a kept document was edited outside Core", async () => {
  const session = new Session(vault);
  await session.call("rules", {});
  const doc = await session.call("documents", { action: "add", parts: [{ file: file("letter.pdf", "original bytes"), document: "yes", area: "life", card: note({ type: "document", summary: "Booking letter.", tags: ["papers"], owner: MARA, issuer: "City office", issued: "2026-11-01" }, "Booking letter", `For ${MARA}.`) }] }) as { status: string; kept: { file: string }[] };
  expect(doc.status).toBe("saved");
  chmodSync(join(vault, doc.kept[0]!.file), 0o644); // Deliberate tampering bypasses the original's protection.
  writeFileSync(join(vault, doc.kept[0]!.file), "edited bytes");
  const r = box.cli(["save", "--note", file("boat.md", plain("Boat")), "--area", "life"]);
  expect(r.code).toBe(0);
  expect(r.out).toContain("is not the file");
  expect(r.out).toContain("Undo cannot restore");
  expect(r.out).toContain(doc.kept[0]!.file.split("/").pop()!);
});

test("[RC25] a gap cut prints the remaining count without an empty continuation command", () => {
  mkdirSync(join(vault, "wiki/life"), { recursive: true });
  writeFileSync(join(vault, "wiki/life/car-insurance.md"), plain("Car insurance", `Car insurance policy. ${MARA}`));
  writeFileSync(join(vault, "wiki/life/household-binder.md"), plain("Household binder", `The household binder holds car paperwork and recipes. ${MARA}`));
  const r = box.cli(["search", "car", "insurance", "--gap", "0.8", "--vault", vault]);
  expect(r.code).toBe(0);
  expect(r.out).toContain("life/car-insurance");
  expect(r.out).not.toContain("life/household-binder");
  expect(r.out.trim().split("\n").at(-1)).toBe("1 more notes match.");
  expect(r.out).not.toContain("--next");
});

test("[IG38] the CLI reads a relative note file from its folder", () => {
  file("note.md", plain("Boiler"));
  const r = box.cli(["save", "--note", "note.md", "--area", "life", "--vault", vault]);
  expect(r.code).toBe(0);
  expect(readFileSync(join(vault, "wiki/life/boiler.md"), "utf8")).toBe(plain("Boiler"));
});
