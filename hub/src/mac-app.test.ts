import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hubServices } from "./mac-app.ts";
import { writeJoined } from "./machines/joined.ts";
import { macHelperPath, managerServices } from "./service-manager.ts";
import type { Part } from "./services.ts";
import { doneAll, testHome } from "./test-home.ts";
import { line } from "./text/catalog.ts";
import { LINES_FILE, linesSwift } from "../mac/scripts/lines.ts";
import { PROGRESS_FILE, progressSwift } from "../mac/scripts/progress.ts";

afterEach(doneAll, 60_000);

const hub = { bun: process.execPath, cli: join(import.meta.dir, "cli.ts") };
const MAC = join(import.meta.dir, "..", "mac");

test("[MA20] an added machine's Hub lists its two parts and their logs, and a Mac without the Hub says so", async () => {
  const t = testHome();
  writeJoined(t.home, { machine: "mini", main: "100.64.0.9", board: 1337 });
  mkdirSync(t.home.logs, { recursive: true });
  writeFileSync(join(t.home.logs, "chats.log"), "ready\n");
  const added = await hubServices({ home: t.home, services: () => t.services, helper: () => true }, ["--json"]);
  expect(added.hub).toBe(true);
  expect(added.kind).toBe("added");
  expect(added.machine).toBe("mini");
  expect(added.parts.map((p) => p.part)).toEqual(["chats", "repair"]);
  expect(added.parts[0]!.line).toBe(line("macProgramStopped", { program: line("macPartChats") }));
  expect(added.logs).toEqual([{ part: "chats", path: join(t.home.logs, "chats.log") }]);

  const none = testHome();
  const bare = { ...none.home, settings: join(none.root, "nothing", "settings.json") };
  let made = false;
  const nothing = await hubServices({ home: bare, services: () => { made = true; return none.services; }, helper: () => true }, ["--json"]);
  expect(nothing).toEqual({ hub: false, said: line("macNoHub"), parts: [], logs: [] });
  expect(made).toBe(false);
});

test("[MA20] Restart is for a running program: a stopped one is refused and nothing starts", async () => {
  const t = testHome();
  writeJoined(t.home, { machine: "mini", main: "100.64.0.9", board: 1337 });
  const started: string[] = [];
  const services = { ...t.services, start: async (p: Part) => { started.push(p); return "started" as const; } };
  const r = await hubServices({ home: t.home, services: () => services, helper: () => true }, ["restart", "repair", "--json"]);
  expect(r.ok).toBe(false);
  expect(r.said).toBe(line("macNotRunning", { program: line("macPartRepair") }));
  expect(started).toEqual([]);
});

test("[MA20] a change the helper would need a password for is refused whole: no sudo runs and nothing changes", async () => {
  const t = testHome();
  mkdirSync(t.home.root, { recursive: true });
  if (!existsSync(t.home.settings)) writeFileSync(t.home.settings, "{}\n");
  // A sudo that leaves a mark, so any run of it shows.
  const mark = join(t.root, "sudo-ran");
  writeFileSync(join(t.bin, "sudo"), `#!/bin/sh\ntouch '${mark}'\nexit 1\n`, { mode: 0o755 });
  const calls: string[][] = [];
  const dirs = { daemonDirectory: join(t.root, "daemons"), sudoersDirectory: join(t.root, "sudoers"), helperDirectory: join(t.root, "helpers") };
  mkdirSync(dirs.daemonDirectory); mkdirSync(dirs.sudoersDirectory); mkdirSync(dirs.helperDirectory);
  const services = managerServices({
    platform: "darwin", home: t.home, hub, programs: t.programs, clock: t.clock, uid: 501, interactive: false, ...dirs,
    run: async (args) => { calls.push(args); return { code: 113, out: "", err: "" }; },
  });
  const helper = () => existsSync(macHelperPath({ home: t.home, uid: 501, ...dirs }));
  expect(helper()).toBe(false);
  for (const change of [["start"], ["stop"]]) {
    const r = await hubServices({ home: t.home, services: () => services, helper }, [...change, "--json"]);
    expect(r.ok).toBe(false);
    expect(r.said).toBe(line("macHelperNeedsAdmin"));
  }
  // Asked directly, the manager with no person at a terminal refuses instead of asking for the password.
  await expect(services.register!("chats")).rejects.toThrow();
  expect(existsSync(mark)).toBe(false);
  expect(calls.some((c) => ["bootstrap", "kickstart", "bootout", "enable"].includes(c[0]!))).toBe(false);
});

test("[MA10][PC17] the pictures of Progress in chat say what the status card says: ProgressSaid.swift is current", () => {
  expect(readFileSync(PROGRESS_FILE, "utf8")).toBe(progressSwift());
});

/** Swift sources' words that are no catalog line: a literal with a letter handed to a view that shows it, or any literal of two words. */
function swiftWords(file: string, text: string): string[] {
  const out: string[] = [];
  const shows = /\b(Text|Button|Label|Toggle|Section|Menu|Picker|TextField|\.help|\.navigationTitle|\.confirmationDialog)\(\s*"([^"]*)"/g;
  for (const m of text.matchAll(shows)) if (/\p{L}/u.test(m[2]!)) out.push(`${file}: ${m[1]}("${m[2]}")`);
  for (const m of text.replace(/^\s*\/\/.*$/gm, "").matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) {
    if (/\p{L}+ +\p{L}/u.test(m[1]!.replace(/\\\([^)]*\)/g, ""))) out.push(`${file}: "${m[1]}"`);
  }
  return out;
}

function swiftSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? swiftSources(join(dir, e.name)) : e.name.endsWith(".swift") ? [join(dir, e.name)] : []);
}

test("[MA10] the app's words are the catalog's: Lines.swift is current, and no Swift source writes a word of its own", () => {
  expect(readFileSync(LINES_FILE, "utf8")).toBe(linesSwift());
  const files = swiftSources(join(MAC, "Sources")).filter((f) => f !== LINES_FILE && f !== PROGRESS_FILE);
  expect(files.length).toBeGreaterThan(5);
  expect(files.flatMap((f) => swiftWords(f.slice(MAC.length + 1), readFileSync(f, "utf8")))).toEqual([]);
  // The guard bites on each way words get past the catalog.
  for (const bad of ['Text("Unsaved changes")', 'Button("Quit") {}', '.help("Opens it")', 'let a = "two words"']) expect(swiftWords("x.swift", bad).length).toBeGreaterThan(0);
  for (const good of ["Text(verbatim: Lines.macQuit)", 'Image(systemName: "circle.hexagongrid")', 'Text(verbatim: "\\(a) \\(b)")']) expect(swiftWords("x.swift", good)).toEqual([]);
});

// The app's own tests, in Swift: each suite run by its name, where this machine has Swift (MA03).
const swift = Bun.which("swift");
const suite = (name: string) => {
  const r = Bun.spawnSync(["swift", "test", "--filter", name], { cwd: MAC, stdout: "pipe", stderr: "pipe", env: process.env });
  const out = r.stdout.toString() + r.stderr.toString();
  if (r.exitCode !== 0) throw new Error(out.slice(-4000));
  expect(out).toContain("passed");
};

test.skipIf(!swift)("[MA16][MA17][MA18][MA19] the notifier: once for each new thing that waits, silent at the first look, nothing forgotten from a partial summary, gone and back once", () => suite("Notifier"), 600_000);
test.skipIf(!swift)("[MA05] finding the Board: this Mac first, then the online Tailscale machines that answer the API", () => suite("Discovery"), 600_000);
test.skipIf(!swift)("[MA06][MA07] the client: reads and presses only through the API, a press sent once and only to a Board that answered, and why a Board does not answer", () => suite("Client"), 600_000);
test.skipIf(!swift)("[MA12][MA26] drafts and place: what was typed survives a read again with its form's version, a read begun before a press is dropped, the reader keeps their place", () => suite("Drafts"), 600_000);
test.skipIf(!swift)("[MA12] a setting's row: a save under a press in its field lets the press end, saves go one after another, a value moved and moved back sends nothing", () => suite("ApplyRow"), 600_000);
test.skipIf(!swift)("[MA12] a sign-in that ends while the mouse is held in its code field lets the press end", () => suite("LoginSheet"), 600_000);
test.skipIf(!swift)("[MA24] Status as values: what needs a person counted as the menu counts it, each plan's windows and key's spend, each machine's facts", () => suite("StatusRows"), 600_000);
test.skipIf(!swift)("[MA27][MA30] the conversation: older pages add to it, a read again changes only what differs, attachments decode, copy by their names and are kept in their own folder", () => suite("Transcript"), 600_000);
test.skipIf(!swift)("[BD61][MA24] the app decodes the API's real answers, and an unknown kind opens in the browser", () => suite("Decoding"), 600_000);
test.skipIf(!swift)("[PC10][PC12][PC17] the pictures of Progress in chat: each choice's own look, and the choices that look the same", () => suite("Progress"), 600_000);
test.skipIf(!swift)("[MA20][MA21] this Mac's programs as the Hub's command says them, and a log followed as it grows", () => suite("Services"), 600_000);
