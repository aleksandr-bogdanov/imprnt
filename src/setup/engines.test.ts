import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { check } from "../check/check.ts";
import { start } from "../harvest/start.ts";
import { finish } from "../harvest/finish.ts";
import { VAULT_BRIEF } from "../rules/brief.ts";
import { TOOLS } from "../mcp/tools.ts";
import { NOW, plain } from "../save/test-vault.ts";
import { harvestSave } from "../harvest/calls.ts";
import { CORE_VERSION } from "../version.ts";
import { bundle, sandbox, type Sandbox } from "../cli/test-cli.ts";
import { enginesToConnect } from "./checklist.ts";
import { homedir } from "node:os";
import { PassThrough } from "node:stream";
import { home } from "../vault/locate.ts";
import { commandFor, connectEngines, ENGINE_PROGRAMS, ENGINES, onPath } from "./engines.ts";
import { setup } from "./setup.ts";

let box: Sandbox;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.done());

// The sandbox's PATH holds a link named node to the Node running the tests, as /opt/homebrew/bin/node points into its
// versioned folder: setup registers the link (SU17).
const NODE = () => join(box.bin, process.platform === "win32" ? "node.EXE" : "node");
const installed = () => join(box.s.home, ".local", "share", "imprnt", "imprnt.mjs");
const desktopDir = () => process.platform === "win32" ? join(box.env.APPDATA!, "Claude") : process.platform === "darwin" ? join(box.s.home, "Library", "Application Support", "Claude") : join(box.s.home, ".config", "Claude");
const lines = (out: string) => out.trim().split("\n");
const CONNECTED = (name: string) => `connected ${name}: its sessions in every folder now reach your vault.`;
const GEMINI = "connected Gemini CLI: its sessions in the folders you trust in Gemini now reach your vault.";

test("[SU25] the engine programs are every program setup looks for on the PATH", () => {
  const home = join(box.s.root, "bare-home");
  const bin = join(box.s.root, "engine-bin");
  mkdirSync(home);
  mkdirSync(bin);
  const env = { home, path: bin, vars: { APPDATA: join(home, "AppData", "Roaming"), PATHEXT: ".EXE;.CMD" } };
  const found = () => ENGINES.filter((e) => e.installed(env)).map((e) => e.id);
  expect(found()).toEqual([]);
  for (const program of ENGINE_PROGRAMS) writeFileSync(join(bin, program + (process.platform === "win32" ? ".cmd" : "")), "", { mode: 0o755 });
  // Claude Desktop alone is found by its settings folder, not by a program.
  expect(found()).toEqual(ENGINES.map((e) => e.id).filter((id) => id !== "claude-desktop"));
});

test("[SU25][SU17][X33] one line per engine sets core up: it asks nothing, makes the vault, installs core once and registers it for the whole account by full path, never on the PATH", () => {
  box.stub("claude");
  const path = readdirSync(box.bin).sort();
  const r = box.cli(["setup", "claude-code"]);
  expect(r.code).toBe(0);
  const vault = join(box.s.home, "imprnt");
  expect(lines(r.out)[0]).toBe(`made your vault at ${vault}: a git repository, locked to you, with a README that says what goes where.`);
  expect(lines(r.out).at(-1)).toBe(CONNECTED("Claude Code"));
  expect(box.calls("claude")).toEqual([["mcp", "add", "--scope", "user", "imprnt", "--", NODE(), installed(), "mcp"]]);
  expect(readFileSync(installed()).equals(readFileSync(bundle()))).toBe(true);
  // The installed copy is the program the engines start, and it runs on Node by itself.
  const ran = Bun.spawnSync([NODE(), installed(), "--version"], { env: box.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  expect(ran.stdout.toString()).toBe(`${CORE_VERSION}\n`);
  expect(existsSync(join(vault, "README.md"))).toBe(true);
  // A model gets no imprnt command: nothing goes on the PATH, and nothing a model reads names a command.
  expect(readdirSync(box.bin).sort()).toEqual(path);
  for (const text of [VAULT_BRIEF, ...TOOLS.map((t) => JSON.stringify(t))]) expect(text).not.toMatch(/imprnt [a-z]|npx|`|\s--?[a-z]/);
});

test("[SU17] with no Node on the PATH, setup registers the Node that runs it", () => {
  box.stub("codex");
  rmSync(join(box.bin, process.platform === "win32" ? "node.exe" : "node"));
  box.cli(["setup", "codex"]);
  expect(box.calls("codex")[0]!.at(-3)).toBe(realpathSync(Bun.which("node")!));
});

test("[SU25] with no engine named and nobody at the keyboard, setup connects every engine it found and no other", () => {
  box.stub("claude");
  box.stub("codex");
  box.stub("cursor");
  expect(existsSync(join(box.s.home, ".cursor"))).toBe(false);
  const r = box.cli(["setup"]);
  expect(r.code).toBe(0);
  expect(lines(r.out).slice(-3)).toEqual([CONNECTED("Claude Code"), CONNECTED("Codex"), CONNECTED("Cursor")]);
  expect(box.calls("codex")).toEqual([["mcp", "add", "imprnt", "--", NODE(), installed(), "mcp"]]);
  expect(existsSync(join(box.s.home, ".cursor/mcp.json"))).toBe(true);
  expect(existsSync(desktopDir())).toBe(false);
});

test("[SU25] with no engine found setup says so and how to name one; a named engine that is not installed is named and left; an unknown one is refused with the list, before anything is made", () => {
  const none = box.cli(["setup"]);
  expect(none.code).toBe(0);
  expect(lines(none.out).at(-1)).toBe("found no engine on this machine. Install one, or name one: npx -y imprnt setup {engine}, where {engine} is one of claude-code, claude-desktop, codex, cursor, gemini, opencode.");
  const missing = box.cli(["setup", "gemini"]);
  expect(lines(missing.out).at(-1)).toBe("Gemini CLI is not installed on this machine, so it was not connected.");
  box.s.done();
  box = sandbox();
  const bad = box.cli(["setup", "chatgpt"]);
  expect(bad.code).toBe(2);
  expect(bad.err).toBe("chatgpt is not an engine setup knows. Name one of claude-code, claude-desktop, codex, cursor, gemini, opencode. [UNKNOWN_ENGINE]\n");
  expect(existsSync(join(box.s.home, "imprnt"))).toBe(false);
});

test("[SU25] with a person at the keyboard setup asks with the checklist: each key of what they type counts, and Enter connects the ticked ones", async () => {
  box.stub("claude");
  box.stub("codex");
  const env = { home: box.s.home, path: box.bin, vars: box.env };
  const keys = new PassThrough();
  const drawn: string[] = [];
  const asked = enginesToConnect([], env, keys, (l: string) => { drawn.push(l); });
  // Down twice to Codex, Space unticks it, Enter: one chunk, as a fast typist or a paste sends it.
  keys.write("\u001b[B\u001b[B \r");
  const chosen = await asked;
  expect(drawn[0]).toBe("Connect your vault to these engines. The ones found on this machine are ticked: > [x] Claude Code, [ ] Claude Desktop, [x] Codex, [ ] Cursor, [ ] Gemini CLI, [ ] OpenCode. Space ticks or unticks, Enter connects.");
  if (!Array.isArray(chosen)) throw new Error(String(chosen));
  expect(chosen.map((e) => e.id)).toEqual(["claude-code"]);
  const c = connectEngines(chosen, env, { command: NODE(), args: [installed(), "mcp"] });
  expect(c.lines).toEqual([CONNECTED("Claude Code")]);
  expect(box.calls("claude").length).toBe(1);
  expect(box.calls("codex")).toEqual([]);
});

test("[SU05] setup run again says how many notes it found, connects engines installed since, and leaves every engine entry and note byte for byte", () => {
  box.stub("claude");
  box.cli(["setup"]);
  const vault = join(box.s.home, "imprnt");
  const claudeFile = join(box.s.home, ".claude.json");
  const entry = readFileSync(claudeFile);
  const notes = readFileSync(join(vault, "wiki", "people", readdirSync(join(vault, "wiki", "people"))[0]!));
  box.stub("gemini");
  const r = box.cli(["setup"]);
  expect(r.code).toBe(0);
  expect(lines(r.out)).toContain(`found your vault at ${vault}: 1 notes, left untouched.`);
  expect(lines(r.out).slice(-2)).toEqual(["Claude Code already reaches your vault, left as it is.", GEMINI]);
  expect(box.calls("claude").length).toBe(1);
  expect(box.calls("gemini")).toEqual([["mcp", "add", "--scope", "user", "imprnt", NODE(), installed(), "mcp"]]);
  expect(readFileSync(claudeFile).equals(entry)).toBe(true);
  expect(readFileSync(join(vault, "wiki", "people", readdirSync(join(vault, "wiki", "people"))[0]!)).equals(notes)).toBe(true);
});

test("[SU17][SU05] a desktop app gets core's server in its settings file with full paths, every other entry kept; a file that does not parse is refused and left as it is", () => {
  mkdirSync(desktopDir(), { recursive: true });
  const file = join(desktopDir(), "claude_desktop_config.json");
  writeFileSync(file, JSON.stringify({ theme: "dark", mcpServers: { other: { command: "/x/other" } } }));
  mkdirSync(join(box.s.home, ".cursor"));
  writeFileSync(join(box.s.home, ".cursor", "mcp.json"), "{ not json");
  const r = box.cli(["setup", "claude-desktop", "cursor"]);
  expect(r.code).toBe(2);
  const j = JSON.parse(readFileSync(file, "utf8"));
  expect(j).toEqual({ theme: "dark", mcpServers: { other: { command: "/x/other" }, imprnt: { command: NODE(), args: [installed(), "mcp"] } } });
  expect(lines(r.out).slice(-2)).toEqual([CONNECTED("Claude Desktop"), `${join(box.s.home, ".cursor", "mcp.json")} does not parse as JSON, so Cursor was not connected. Fix that file, then run setup again. [ENGINE_FILE]`]);
  expect(readFileSync(join(box.s.home, ".cursor", "mcp.json"), "utf8")).toBe("{ not json");
  const again = box.cli(["setup", "claude-desktop"]);
  expect(lines(again.out).at(-1)).toBe("Claude Desktop already reaches your vault, left as it is.");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(j);
});

test("[SU05] a desktop app's settings file holding comments is refused and left as it is, never rewritten without them", () => {
  mkdirSync(join(box.s.home, ".cursor"));
  const file = join(box.s.home, ".cursor", "mcp.json");
  const mine = '{\n  // my servers\n  "mcpServers": {}\n}\n';
  writeFileSync(file, mine);
  const r = box.cli(["setup", "cursor"]);
  expect(r.code).toBe(2);
  expect(lines(r.out).at(-1)).toBe(`${file} does not parse as JSON, so Cursor was not connected. Fix that file, then run setup again. [ENGINE_FILE]`);
  expect(readFileSync(file, "utf8")).toBe(mine);
});

test("[SU25] in the checklist the arrows move and wrap round, and Ctrl-C connects nothing", async () => {
  box.stub("claude");
  const env = { home: box.s.home, path: box.bin, vars: box.env };
  const keys = new PassThrough();
  const drawn: string[] = [];
  const asked = enginesToConnect([], env, keys, (l: string) => { drawn.push(l); });
  keys.write("\u001b[A \u0003");
  expect(await asked).toBeNull();
  expect(drawn.some((l) => l.includes("[x] Claude Code, [ ] Claude Desktop, [ ] Codex, [ ] Cursor, [ ] Gemini CLI, > [x] OpenCode."))).toBe(true);
  expect(box.calls("claude")).toEqual([]);
});

test("[X12][SU17] no feature needs one vendor: setup connects each of the six engines, Gemini CLI's line names the folders the person trusts in Gemini, and nothing a model reads names an engine or a vendor", () => {
  for (const p of ["claude", "codex", "gemini", "opencode"]) box.stub(p);
  mkdirSync(desktopDir(), { recursive: true });
  mkdirSync(join(box.s.home, ".cursor"));
  const r = box.cli(["setup"]);
  expect(r.code).toBe(0);
  expect(lines(r.out).slice(-6)).toEqual(["Claude Code", "Claude Desktop", "Codex", "Cursor", "Gemini CLI", "OpenCode"].map((e) => e === "Gemini CLI" ? GEMINI : CONNECTED(e)));
  const server = [NODE(), installed(), "mcp"];
  expect(["claude", "codex", "gemini", "opencode"].map((p) => box.calls(p))).toEqual([
    [["mcp", "add", "--scope", "user", "imprnt", "--", ...server]],
    [["mcp", "add", "imprnt", "--", ...server]],
    [["mcp", "add", "--scope", "user", "imprnt", ...server]],
    [["mcp", "add", "--global", "imprnt", "--", ...server]],
  ]);
  for (const text of [VAULT_BRIEF, ...TOOLS.map((t) => JSON.stringify(t))]) expect(text).not.toMatch(/claude|anthropic|codex|openai|gpt|cursor|gemini|google|opencode/i);
});

test("[SU01] core is one npm package for Node 18 or newer, and its build runs on Node with no other runtime", () => {
  expect(pkg.name).toBe("imprnt");
  expect(pkg.engines.node).toBe(">=18");
  expect(pkg.bin).toEqual({ imprnt: "dist/cli.js" });
  expect(pkg.scripts.build).toContain("--target=node");
  const text = readFileSync(bundle(), "utf8");
  expect(text.startsWith("#!/usr/bin/env node\n")).toBe(true);
  expect(text).not.toMatch(/\bBun\.|from "bun:/);
  const r = box.cli(["--version"]);
  expect(r).toEqual({ code: 0, out: `${CORE_VERSION}\n`, err: "" });
});

test("[SU21] core ships no launcher: one program, no command that opens an engine, and setup installs only core itself", () => {
  box.stub("claude");
  const usage = box.cli(["--help"]).out;
  expect([...usage.matchAll(/^ {2}imprnt (\w+)/gm)].map((m) => m[1])).toEqual(["setup", "mcp", "save", "search", "check", "settings", "undo", "changes", "move", "hub"]);
  for (const engine of ["claude", "codex", "gemini", "agent", "model", "yolo"]) expect(box.cli([engine]).err).toContain("is not an imprnt command");
  box.cli(["setup"]);
  expect(readdirSync(join(box.s.home, ".local", "share", "imprnt"))).toEqual(["imprnt.mjs"]);
  expect(readdirSync(join(box.s.home, ".local", "share"))).toEqual(["imprnt"]);
});

test("[SU02] core's install never installs the hub: other hub commands say how to get it, and hub install with no npm installs nothing", () => {
  box.stub("claude");
  const s = box.cli(["setup"]);
  expect(s.out).not.toMatch(/hub/i);
  const status = box.cli(["hub", "status"]);
  expect(status.code).toBe(1);
  expect(status.err).toBe("imprnt Hub is not installed on this machine. The Hub is a product of its own, installed with imprnt hub install. Run that command to get it.\n");
  const r = box.cli(["hub", "install"]);
  expect(r.code).toBe(1);
  expect(r.err).toBe("The Hub did not install. Check npm is available, then run imprnt hub install again.\n");
  expect(readdirSync(join(box.s.home, ".local", "share"))).toEqual(["imprnt"]);
});

test("[VC23] Vault Check reports what each engine kept in its own memory, outside the vault, counts no empty file, and changes none of it", () => {
  const vault = setup({ fullName: "Mara Lind" }).vault;
  const codexHome = join(box.s.home, "elsewhere", "codex");
  process.env.CODEX_HOME = codexHome;
  const files: Record<string, string> = {
    [join(box.s.home, ".claude", "projects", "-work-site", "memory", "MEMORY.md")]: "# Memory index\n\n",
    [join(box.s.home, ".claude", "projects", "-work-site", "memory", "dentist.md")]: "The dentist is on Friday.\n",
    [join(box.s.home, ".claude", "projects", "-work-site", "memory", "car.md")]: "The car is blue.\n",
    [join(box.s.home, ".claude", "projects", "-work-site", "memory", "blank.md")]: "  \n\n",
    [join(codexHome, "memories", "MEMORY.md")]: "- prefers tea\n",
    [join(codexHome, "memories", "empty.md")]: "",
    [join(box.s.home, ".codex", "memories", "old.md")]: "- not read: CODEX_HOME is elsewhere\n",
    [join(box.s.home, ".codex", "memories", "older.md")]: "- not read either\n",
    [join(box.s.home, ".gemini", "GEMINI.md")]: "# Notes\n\n- not a memory\n\n## Gemini Added Memories\n- likes boats\n- has a cat\n",
  };
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); }
  const words = check(vault, { now: NOW }).findings.filter((f) => f.kind === "model-memory").map((f) => f.words);
  expect(words).toEqual([
    "Claude Code kept 2 notes in its own memory, outside the vault.",
    "Codex kept 1 notes in its own memory, outside the vault.",
    "Gemini CLI kept 2 notes in its own memory, outside the vault.",
  ]);
  for (const [f, text] of Object.entries(files)) expect([f, readFileSync(f, "utf8")]).toEqual([f, text]);
  expect(readdirSync(join(box.s.home, ".claude", "projects", "-work-site", "memory")).sort()).toEqual(["MEMORY.md", "blank.md", "car.md", "dentist.md"]);
});

test("[VC23] an engine's memory is a reminder: it never fails a harvest", () => {
  const vault = setup({ fullName: "Mara Lind" }).vault;
  const h = start(vault, { now: NOW });
  if (h.status !== "started") throw new Error(JSON.stringify(h));
  expect(harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, notes: [{ text: plain("Boat", "The boat of [[people/mara-lind]]."), area: "life" }] }).status).toBe("saved");
  mkdirSync(join(box.s.home, ".codex", "memories"), { recursive: true });
  writeFileSync(join(box.s.home, ".codex", "memories", "a.md"), "- a fact\n");
  const f = finish(h.harvest, { now: new Date(NOW.getTime() + 60_000) });
  expect(f.status, JSON.stringify(f)).toBe("saved");
  expect(existsSync(join(vault, "wiki", "life", "boat.md"))).toBe(true);
});

test("[SU05] an existing entry is read in the engine's own format: a Codex table with a comment after it, and OpenCode's settings with their comments", () => {
  box.stub("codex");
  box.stub("opencode");
  mkdirSync(join(box.s.home, ".codex"));
  writeFileSync(join(box.s.home, ".codex", "config.toml"), `[mcp_servers.imprnt] # core\ncommand = ${JSON.stringify(NODE())}\n`);
  mkdirSync(join(box.s.home, ".config", "opencode"), { recursive: true });
  const jsonc = join(box.s.home, ".config", "opencode", "opencode.jsonc");
  writeFileSync(jsonc, '{\n  // "imprnt": { "type": "local" },\n  "mcp": { "other": { "type": "local", "command": ["/x/other"] } },\n}\n');
  const r = box.cli(["setup", "codex", "opencode"]);
  expect(lines(r.out).slice(-2)).toEqual(["Codex already reaches your vault, left as it is.", CONNECTED("OpenCode")]);
  expect(box.calls("codex")).toEqual([]);
  expect(box.calls("opencode").length).toBe(1);
  writeFileSync(jsonc, `{\n  /* core */ "mcp": { "imprnt": { "type": "local", "command": [${JSON.stringify(NODE())}] } }, // ours\n}\n`);
  rmSync(join(box.s.home, ".config", "opencode", "opencode.json"), { force: true });
  expect(lines(box.cli(["setup", "opencode"]).out).at(-1)).toBe("OpenCode already reaches your vault, left as it is.");
  expect(box.calls("opencode").length).toBe(1);
});

test("[SU17][SU05] an entry whose program is gone is left as it is and named with how to fix it, in every engine's format, and setup says it failed", () => {
  for (const p of ["claude", "codex", "gemini", "opencode"]) box.stub(p);
  const goneNode = join(box.s.root, "old-node", "bin", "node");
  const entry = { command: goneNode, args: ["imprnt.mjs", "mcp"] };
  const files: Record<string, string> = {
    [join(box.s.home, ".claude.json")]: JSON.stringify({ mcpServers: { imprnt: { type: "stdio", ...entry } } }),
    [join(desktopDir(), "claude_desktop_config.json")]: JSON.stringify({ mcpServers: { imprnt: entry } }),
    [join(box.s.home, ".codex", "config.toml")]: `[mcp_servers.imprnt]\ncommand = ${JSON.stringify(goneNode)}\nargs = ["imprnt.mjs", "mcp"]\n`,
    [join(box.s.home, ".cursor", "mcp.json")]: JSON.stringify({ mcpServers: { imprnt: entry } }),
    // A bare name is looked for on the PATH.
    [join(box.s.home, ".gemini", "settings.json")]: JSON.stringify({ mcpServers: { imprnt: { command: "nodejs", args: ["imprnt.mjs", "mcp"] } } }),
    [join(box.s.home, ".config", "opencode", "opencode.json")]: JSON.stringify({ mcp: { imprnt: { type: "local", command: [goneNode, "imprnt.mjs", "mcp"] } } }),
  };
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); }
  const r = box.cli(["setup"]);
  expect(r.code).toBe(2);
  const said = (engine: string, program = goneNode) => `${engine}'s imprnt entry starts ${program}, which is gone: remove that entry, then run setup again. [ENTRY_GONE]`;
  expect(lines(r.out).slice(-6)).toEqual([said("Claude Code"), said("Claude Desktop"), said("Codex"), said("Cursor"), said("Gemini CLI", "nodejs"), said("OpenCode")]);
  for (const p of ["claude", "codex", "gemini", "opencode"]) expect(box.calls(p)).toEqual([]);
  for (const [f, text] of Object.entries(files)) expect([f, readFileSync(f, "utf8")]).toEqual([f, text]);
  // OpenCode's newer settings, with comments, under mcp.servers; a program that is there reaches the vault.
  const opencode = join(box.s.home, ".config", "opencode");
  rmSync(join(opencode, "opencode.json"));
  writeFileSync(join(opencode, "opencode.jsonc"), `{\n  // ours\n  "mcp": { "servers": { "imprnt": { "type": "local", "command": [${JSON.stringify(goneNode)}] } } },\n}\n`);
  expect(lines(box.cli(["setup", "opencode"]).out).at(-1)).toBe(said("OpenCode"));
  writeFileSync(join(opencode, "opencode.jsonc"), `{\n  // ours\n  "mcp": { "servers": { "imprnt": { "type": "local", "command": [${JSON.stringify(NODE())}] } } },\n}\n`);
  writeFileSync(join(box.s.home, ".gemini", "settings.json"), JSON.stringify({ mcpServers: { imprnt: { command: "node" } } }));
  const fine = box.cli(["setup", "opencode", "gemini"]);
  expect([fine.code, ...lines(fine.out).slice(-2)]).toEqual([0, "OpenCode already reaches your vault, left as it is.", "Gemini CLI already reaches your vault, left as it is."]);
  expect(box.calls("opencode")).toEqual([]);
  // A Codex command in a TOML form setup does not read, such as a triple-quoted string, is taken as reaching the vault.
  writeFileSync(join(box.s.home, ".codex", "config.toml"), `[mcp_servers.imprnt]\ncommand = """${goneNode}"""\n`);
  expect(lines(box.cli(["setup", "codex"]).out).at(-1)).toBe("Codex already reaches your vault, left as it is.");
});

test("[SU17][SU01] on Windows a program is found through PATHEXT, a .cmd one runs through cmd.exe with its arguments quoted, and Claude Desktop's settings sit in APPDATA", () => {
  const dir = join(box.s.root, "win");
  mkdirSync(dir);
  writeFileSync(join(dir, "claude.CMD"), "");
  const env = { home: box.s.home, path: `${join(box.s.root, "none")};${dir}`, platform: "win32" as const, vars: { PATHEXT: ".COM;.EXE;.BAT;.CMD", ComSpec: "C:\\Windows\\system32\\cmd.exe", APPDATA: join(box.s.root, "AppData", "Roaming") } };
  expect(onPath("claude", env)).toBe(join(dir, "claude.CMD"));
  expect(onPath("claude.CMD", env)).toBe(join(dir, "claude.CMD"));
  expect(onPath("claude", { ...env, platform: "darwin" })).toBeNull();
  expect(commandFor(join(dir, "claude.CMD"), ["mcp", "add", "C:\\Users\\Mara Lind\\imprnt.mjs", 'say "hi"'], env)).toEqual({
    file: "C:\\Windows\\system32\\cmd.exe",
    args: ["/d", "/s", "/c", `""${join(dir, "claude.CMD")}" "mcp" "add" "C:\\Users\\Mara Lind\\imprnt.mjs" "say ""hi""""`],
    verbatim: true,
  });
  expect(commandFor("/usr/bin/claude", ["mcp"], { ...env, platform: "linux" })).toEqual({ file: "/usr/bin/claude", args: ["mcp"], verbatim: false });
  const desktop = ENGINES.find((e) => e.id === "claude-desktop")!;
  mkdirSync(join(env.vars.APPDATA, "Claude"), { recursive: true });
  expect(desktop.installed(env)).toBe(true);
  desktop.connect(env, { command: "C:\\node.exe", args: ["C:\\imprnt.mjs", "mcp"] });
  expect(JSON.parse(readFileSync(join(env.vars.APPDATA, "Claude", "claude_desktop_config.json"), "utf8")).mcpServers.imprnt).toEqual({ command: "C:\\node.exe", args: ["C:\\imprnt.mjs", "mcp"] });
});

test("[SU01] the home folder is HOME where it is set, and else the system's own, as Node finds it on Windows", () => {
  expect(home()).toBe(box.s.home);
  const fake = process.env.HOME;
  delete process.env.HOME;
  try {
    // Only the folder's name is read here; nothing in it is touched.
    expect(home()).toBe(homedir());
  } finally {
    process.env.HOME = fake;
  }
});
