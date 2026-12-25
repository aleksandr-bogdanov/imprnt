import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { testBoard, type TestBoard } from "../board/test-board.ts";
import { chatHome, type ChatHome } from "../chat/test-chats.ts";
import { machineLogin, personFolder, vaultPath } from "../home.ts";
import { addOnePerson } from "../chat/people.ts";
import { connect } from "../store/postgres.ts";
import { sh } from "../sync/test-sync.ts";
import { runCore } from "../zone/core.ts";
import { readSettings } from "../settings/settings.ts";
import { CLI, doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

const SLOW = 120_000;
const REPO = resolve(import.meta.dir, "..", "..", "..");
const CORE = join(REPO, "src", "cli", "main.ts");

const prompts = (h: ChatHome) => h.t.engines.calls().filter((c) => !c.session).map((c) => c.stdin);
const press = (b: TestBoard, h: ChatHome, path: string, form: Record<string, string>) => b.post(path, { ...form, version: readSettings(h.t.home.settings).version });

async function say(h: ChatHome, place: string, text: string): Promise<string> {
  const before = prompts(h).length;
  h.discord.say(place, "111", text);
  // Real time too: the turn's Vault Check runs Core before its engine starts.
  for (let i = 0; i < 300 && prompts(h).length === before; i++) { await h.run(1); await Bun.sleep(20); }
  await h.run(2);
  return prompts(h).at(-1)!;
}

/**
 * The tools an MCP server started this way offers, by name, as an engine asks it: its answer is waited for no longer
 * than a deadline that ends the read itself, and the server is ended as a group and waited for however the asking ends.
 */
async function toolsOf(command: string[], env: Record<string, string>, cwd: string): Promise<string[]> {
  const child = Bun.spawn(command, { env, cwd, stdin: "pipe", stdout: "pipe", stderr: "ignore", detached: true });
  const reader = child.stdout.getReader();
  const deadline = setTimeout(() => { void reader.cancel(); }, 30_000);
  try {
    const send = (m: unknown) => { child.stdin.write(JSON.stringify(m) + "\n"); child.stdin.flush(); };
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    let text = "";
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      text += new TextDecoder().decode(r.value);
      const answer = text.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((m) => m?.id === 2);
      if (answer) return (answer.result.tools as { name: string }[]).map((t) => t.name);
    }
    throw new Error(`no tool list: ${text}`);
  } finally {
    clearTimeout(deadline);
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone already */ }
    await child.exited;
  }
}

/** A vault Core's own setup made, in a scratch home of its own. */
function coreVault(h: ChatHome): { vault: string; env: Record<string, string> } {
  const home = join(h.t.root, "core-home");
  mkdirSync(home, { recursive: true });
  // Git and Bun its only programs: no engine is there for its setup to connect.
  const bin = join(home, "bin");
  mkdirSync(bin);
  symlinkSync(Bun.which("git", { PATH: h.t.bin })!, join(bin, "git"));
  symlinkSync(process.execPath, join(bin, "bun"));
  const env = { PATH: bin, HOME: home };
  const vault = join(home, "vault");
  const made = Bun.spawnSync([process.execPath, CORE, "setup", "--vault", vault], { env, cwd: home, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  if (!existsSync(join(vault, ".imprnt", "settings.json"))) throw new Error(made.stdout.toString() + made.stderr.toString());
  return { vault, env };
}

test("[PL20][PL26] no tool switches an instruction: neither the Hub's server nor Core's offers one, and a chat that asks for one changes nothing", async () => {
  const h = await chatHome();
  const { id: mara, discord: general } = await h.person("Mara Lind", { discord: "111" });
  // The test machine's own environment, built from nothing: its programs, its fake home and the test lane's database.
  const env = { PATH: h.t.bin, HOME: h.t.fakeHome, IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT ?? "", IMPRNT_HUB_FAKES: process.env.IMPRNT_HUB_FAKES ?? "" };
  const hub = await toolsOf([process.execPath, CLI, "mcp", "--home", h.t.home.root, "--chat", String(general!.id), "--person", String(mara)], env, h.t.root);
  expect(hub.length).toBeGreaterThan(3);
  const { vault, env: coreEnv } = coreVault(h);
  const core = await toolsOf([process.execPath, CORE, "mcp", "--vault", vault], coreEnv, h.t.root);
  expect(core.sort()).toEqual(["check", "documents", "harvest", "maintenance", "rules", "save", "search", "undo"]);
  // A chat asked to switch one on calls for a tool that is not there: the settings stay as they were.
  const b = await testBoard(h.t);
  await press(b, h, "/instructions/save", { person: String(mara), name: "Wren", kind: "persona", text: "You are Wren." });
  const before = readFileSync(h.t.home.settings, "utf8");
  h.script({ steps: [{ call: { server: "hub", tool: "instruction_switch", arguments: { name: "Wren", on: true } } }, { text: "I cannot switch instructions: only you can, on the Board." }] });
  await h.start();
  await say(h, general!.place, "switch Wren on");
  for (let i = 0; i < 400 && (await h.sql`select 1 from jobs where kind = 'turn' and stopped_at is null`).length; i++) { await h.run(1); await Bun.sleep(25); }
  expect(readFileSync(h.t.home.settings, "utf8")).toBe(before);
  for (const name of [...hub, ...core]) expect(name).not.toMatch(/instruction|persona|instruction/i);
  expect((await b.get(`/settings/people/${mara}`)).text).toContain("Wren: off");
  await h.stop();
}, SLOW);

test("[PL26] Core has no instructions: no `imprnt instruction` command, no word of instructions in its help, and no instruction code in its source", async () => {
  const h = await chatHome();
  const env = { PATH: dirname(process.execPath), HOME: join(h.t.root) };
  for (const args of [["instruction", "list"], ["instruction", "add", "persona"]]) {
    const r = Bun.spawnSync([process.execPath, CORE, ...args], { env, cwd: h.t.root, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.toString() + r.stdout.toString()).toContain("instruction");
    expect(r.stdout.toString()).not.toMatch(/persona|switched/i);
  }
  const help = Bun.spawnSync([process.execPath, CORE, "--help"], { env, cwd: h.t.root, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  expect(help.exitCode).toBe(0);
  expect(help.stdout.toString()).not.toMatch(/instruction/i);
  // Nothing in Core's source is named for instructions or reads a instructions folder or switch file.
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]);
  const core = files(join(REPO, "src")).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  expect(core.length).toBeGreaterThan(20);
  for (const f of core) {
    expect(f.slice(REPO.length)).not.toMatch(/instruction/i);
    // The engines' list names Claude Code's own files only so Vault Check knows them at the vault's top; nothing reads them.
    const switchFile = f.endsWith(join("setup", "engines.ts")) ? [] : [/CLAUDE\.local\.md/];
    for (const re of [/instructions\/|instruction\.md|imprnt instruction/i, ...switchFile]) expect(readFileSync(f, "utf8")).not.toMatch(re);
  }
}, SLOW);

test("[PL14] an instruction holds only behaviour: one that names an imprnt command in any form is refused on the Board; one saved, switched on and used leaves the person's vault as it was, its files and its history", async () => {
  const h = await chatHome();
  symlinkSync(CORE, join(h.t.bin, "imprnt"));
  h.discord.person("111", "Mara Lind");
  const one = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  const added = await addOnePerson({ home: h.t.home, programs: h.t.programs, clock: h.t.clock, machine: h.t.machine, hub: { bun: process.execPath } }, one, `discord 111 ${h.discord.guild.id}`).finally(() => one.close());
  if (!("added" in added)) throw new Error(added.refused.join(" "));
  const mara = Number((await h.sql`select id from people where name = 'Mara Lind'`)[0].id);
  const vault = vaultPath(h.t.home, mara);
  expect(existsSync(join(vault, ".git"))).toBe(true);
  // The vault as Vault Check leaves it, its files and both repositories' histories, before the first instruction operation.
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return n === ".git" ? [] : statSync(p).isDirectory() ? files(p) : [p]; });
  const state = () => ({ heads: [vault, join(vault, "wiki", "household")].map((d) => sh(d, "rev-parse", "HEAD")), files: Object.fromEntries(files(vault).map((f) => [f, readFileSync(f, "utf8")])) });
  expect((await runCore({ home: h.t.home, programs: h.t.programs, bun: process.execPath, clock: h.t.clock }, mara, ["check", "--vault", vault])).code).toBeLessThan(2);
  const before = state();
  const b = await testBoard(h.t);
  for (const [text, command] of [["Run imprnt save with the note's file.", "imprnt save"], ["Try imprnt --help first.", "imprnt --help"], ["Or imprnt -h.", "imprnt -h"], ["Use `imprnt tidy` for that.", "imprnt tidy"]]) {
    const refused = await press(b, h, "/instructions/save", { person: String(mara), name: "Shortcut", kind: "instructions", text: text! });
    expect(refused.text).toContain(line("defaultNotSaved", { reason: line("instructionNamesCommand", { name: "Shortcut", command: command! }) }));
  }
  expect(readSettings(h.t.home.settings).agents.people[String(mara)]?.instructions).toBeUndefined();
  // Naming Core's tools, and the product in a sentence, is what an instruction does instead.
  const text = "Search the vault with the search tool before you answer; imprnt keeps the notes.";
  expect((await press(b, h, "/instructions/save", { person: String(mara), name: "Shortcut", kind: "instructions", text })).text).toContain("Saved Shortcut");
  await press(b, h, "/instructions/switch", { person: String(mara), name: "Shortcut", chat: "", to: "on" });
  // The engine is handed the same servers with the instruction on as with it off: an instruction brings no tool.
  h.script({ steps: [{ text: "Fine." }] });
  // A turn of its own, whose prompt the engine reads on its input.
  await h.sql`update chats set kept = false`;
  await h.start();
  const [g] = await h.sql`select place from chats where person = ${mara} and general`;
  expect(await say(h, g.place, "hello")).toContain(text);
  const servers = (args: string[]) => Object.keys(JSON.parse(args[args.indexOf("--mcp-config") + 1]!).mcpServers);
  expect(servers(h.t.engines.calls().filter((c) => !c.session).at(-1)!.args)).toEqual(["hub", "imprnt"]);
  for (let i = 0; i < 400 && (await h.sql`select 1 from jobs where kind = 'turn' and stopped_at is null`).length; i++) await Bun.sleep(25);
  expect(state()).toEqual(before);
  // Nothing of the instruction's text was written anywhere in the person's folder.
  for (const f of files(personFolder(h.t.home, mara))) expect(readFileSync(f, "utf8")).not.toContain("imprnt keeps the notes");
  await h.stop();
}, SLOW);

test("[PL27] the docs' persona templates are copy-paste text: each saves as a persona instruction on the Board and reaches a fresh session word for word", async () => {
  const doc = readFileSync(join(REPO, "hub", "docs", "persona-templates.md"), "utf8");
  const templates = [...doc.matchAll(/^## (.+)\n\n```text\n([\s\S]*?)\n```/gm)].map((m) => ({ name: m[1]!, text: m[2]! }));
  expect(templates.length).toBeGreaterThanOrEqual(3);
  const h = await chatHome();
  const { id: mara, discord: general } = await h.person("Mara Lind", { discord: "111" });
  const garden = await h.chat(mara, "discord", "garden");
  const b = await testBoard(h.t);
  h.script({ steps: [{ text: "Fine." }] });
  await h.start();
  for (const [i, tpl] of templates.entries()) {
    expect((await press(b, h, "/instructions/save", { person: String(mara), name: tpl.name, kind: "persona", text: tpl.text })).text).toContain(`Saved ${tpl.name}`);
    for (const t of templates.slice(0, i)) await press(b, h, "/instructions/switch", { person: String(mara), name: t.name, chat: "", to: "off" });
    await press(b, h, "/instructions/switch", { person: String(mara), name: tpl.name, chat: "", to: "on" });
    await h.sql`update chats set session = null, session_preset = null where person = ${mara}`;
    const got = await say(h, (i % 2 ? garden : general!).place, `hello ${i}`);
    expect(got).toContain(`[persona: ${tpl.name}]\n${tpl.text}`);
  }
  await h.stop();
}, SLOW);
