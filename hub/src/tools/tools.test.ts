import { X509Certificate } from "node:crypto";
import { connect as tlsConnect } from "node:tls";
import { returnAddress } from "./return-address.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { mcpFor, type McpEntry } from "../engines/driver.ts";
import { agentsProblem, type McpServer } from "../engines/presets.ts";
import { readSettings } from "../settings/settings.ts";
import { CLI, doneAll, onDone } from "../test-home.ts";
import { BUN_SEALED } from "../bun-run.ts";
import { chatHome, OPUS, runUntil, setting, type ChatHome } from "../chat/test-chats.ts";
import { eraseChat } from "../chat/lifecycle.ts";
import { presetId, type Preset } from "../engines/presets.ts";
import { testBoard, type TestBoard } from "../board/test-board.ts";
import { cancelSignIns, keyFile, readTokens, renewTools, saveKey, signedIn, startSignIn, toolOf, type ToolSpec } from "./logins.ts";
import { wellKnown } from "./oauth.ts";
import { Proxy as ToolProxy } from "./proxy.ts";
import { ProxySession } from "./test-proxy.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import { FakeAuth, FakeTool } from "./test-tool.ts";
import { sessionServers, sessionTurns } from "../engines/test-engine.ts";

// Page 208's tool logins (LG29 to LG42) and X43, driven through the Hub's real code: the chat's MCP list, the proxy an
// engine starts from it, the sign-in with the fake tool's own authorization server, the renewer and the lines.

afterEach(doneAll, 60_000);

const SLOW = 120_000;

interface ToolHome { h: ChatHome; b: TestBoard; auth: FakeAuth; tool: FakeTool; mara: number; sam: number; desk: number }

/**
 * A household of two, Mara with one tool that signs in or takes a key, its fake tool and authorization server, and a chat
 * of hers. A Discord chat takes only its own person's messages (CH02), so a test where Sam writes in Mara's chat runs on
 * Telegram, whose group is shared.
 */
async function toolHome(login: "sign-in" | "key", platform: "discord" | "telegram" = "discord"): Promise<ToolHome> {
  const h = await chatHome();
  const auth = new FakeAuth();
  const tool = new FakeTool(login === "sign-in" ? auth : null);
  onDone(async () => { tool.stop(); auth.stop(); });
  const { id: mara } = await h.person("Mara Lind", platform === "discord" ? { discord: "111" } : { telegram: 501 });
  const { id: sam } = await h.person("Sam Okafor", platform === "discord" ? { discord: "222" } : { telegram: 502 });
  // An ordinary Board alias; OAuth uses the machine's Tailscale HTTPS name (LG30).
  setting(h, { otherNames: ["hub.tail.test"], people: { [String(mara)]: { mcp: { tasks: { url: tool.url, login } } } } });
  const desk = await h.chat(mara, platform, "desk");
  const b = await testBoard(h.t);
  return { h, b, auth, tool, mara: Number(mara), sam: Number(sam), desk: Number(desk.id) };
}

const returnOrigin = (x: ToolHome): string => {
  const address = returnAddress(x.h.t.home);
  if (!("origin" in address)) throw new Error("missing return address");
  return address.origin;
};

const specOf = (x: ToolHome, person = x.mara): ToolSpec => toolOf(readSettings(x.h.t.home.settings).agents, person, "tasks")!;

/** A chat's MCP list for a turn of `person`'s chat, as the driver makes it, for an engine running in `folder` when one is given. */
function listFor(x: ToolHome, input: { chat?: number; readsFor?: number; person?: number; asker?: number; message?: number } = {}, folder?: string): McpEntry[] {
  const list = mcpFor({ home: x.h.t.home, programs: x.h.t.programs, hub: { bun: process.execPath, cli: CLI } }, { vault: "/nowhere/vault", ...input, person: String(input.person ?? x.mara) }, folder);
  if ("refused" in list) throw new Error(list.refused);
  return list;
}

/**
 * The folder of a session kept running for a chat through many turns, which each turn's record carries while it runs:
 * the one engine a test's proxy serves.
 */
const keptIn = (chat: number): string => `${chat}-kept`;

/**
 * The proxy for a person's tool in a chat, started from the list as the engine starts it, for the chat's kept session's
 * engine (or `folder`'s); null is work with no chat.
 */
function proxyFor(x: ToolHome, chat: number | null = x.desk, person = x.mara, folder?: string): ProxySession {
  const entry = listFor(x, { ...(chat === null ? {} : { chat }), person }, chat === null ? undefined : join(x.h.t.work, folder ?? keptIn(chat))).find((e) => e.name === "tasks")!;
  const s = new ProxySession(x.h.t, entry);
  onDone(() => s.close());
  return s;
}

/**
 * A turn of a chat asked by `asker`, as the turn loop has it while it runs in the chat's kept session: its message and
 * its open record, which carries the session's folder. The turn before is decided, as a turn's end decides it. The
 * message is settled, so a running Hub takes no turn of it.
 */
async function turnBy(x: ToolHome, asker: number, chat = x.desk): Promise<number> {
  await x.h.sql`update turn_records set decided = 'answered' where chat = ${chat} and decided is null`;
  const at = x.h.t.clock.now();
  const [m] = await x.h.sql`insert into messages (chat, platform_id, kind, person, text, received_at, outcome) values (${chat}, ${`t-${Math.random()}`}, 'person', ${asker}, 'tasks?', ${at}, 'stopped') returning id`;
  await x.h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder) values ('message', ${m.id}, ${chat}, 'elsewhere', ${at}, ${{ engine: "claude-code" }}, 'test', 'test', ${keptIn(chat)})`;
  return Number(m.id);
}

/** A person signs the tool in as a person does: the link from the Hub, the tool's own site, the redirect back to the Hub. */
async function signIn(x: ToolHome, person = x.mara): Promise<string> {
  const read = readSettings(x.h.t.home.settings);
  const { link } = await startSignIn(x.h.sql, x.h.t.home, read, x.h.t.machine, x.h.t.clock, toolOf(read.agents, person, "tasks")!);
  const back = await x.auth.signIn(link);
  return await signedIn(x.h.sql, x.h.t.home, read, x.h.t.clock, back.searchParams.get("state")!, back.searchParams.get("code"));
}

/** The Board's link to the tool's own sign-in, from the page a press answered with. */
const linkIn = (html: string): string => html.match(/href="(http:\/\/127\.0\.0\.1:\d+\/authorize\?[^"]+)"/)![1]!.replace(/&amp;/g, "&");

/**
 * The browser back from the tool's own site at the Board: the callback is handled and sends it on to a clean result
 * page, whose words are given (LG30).
 */
async function land(b: TestBoard, back: URL): Promise<string> {
  const r = await fetch(`http://127.0.0.1:${b.port}${back.pathname}${back.search}`, { redirect: "manual", headers: { host: back.host, "sec-fetch-site": "none" } });
  expect(r.status).toBe(303);
  const to = r.headers.get("location")!;
  expect(to).toMatch(/^\/settings\/people(\/\d+)?\?done=[A-Za-z0-9_-]+(#tools)?$/);
  return (await b.get(to)).text;
}

test("[LG29][LG33] a chat's MCP list names the Hub's proxy for a tool that signs in or takes a key, told only the person and the chat, never the tool's address, login or key", async () => {
  const x = await toolHome("key");
  saveKey(x.h.t.home, specOf(x), "tk-secret-0123");
  const entry = listFor(x, { chat: x.desk, asker: x.mara, message: 7 }).find((e) => e.name === "tasks")!;
  expect(entry.url).toBeUndefined();
  expect(entry.command).toBe(process.execPath);
  expect(entry.args).toEqual([...BUN_SEALED, CLI, "tool", "--home", x.h.t.home.root, "--name", "tasks", "--person", String(x.mara), "--chat", String(x.desk)]);
  const all = JSON.stringify(listFor(x, { chat: x.desk }));
  expect(all).not.toContain(x.tool.url);
  expect(all.includes("tk-secret-0123")).toBe(false);
  // The key is one file only the Hub's account reads (LG33).
  expect(statSync(keyFile(x.h.t.home, x.mara, "tasks")).mode & 0o777).toBe(0o600);
}, SLOW);

test("[X43] the image reader, which no person's message of its own started, gets none of the person's own tools", async () => {
  const x = await toolHome("sign-in");
  setting(x.h, { otherNames: ["hub.tail.test"], people: { [String(x.mara)]: { mcp: { tasks: { url: x.tool.url, login: "sign-in" }, notes: { command: "notes-server" } } } } });
  expect(listFor(x, { chat: x.desk }).map((e) => e.name)).toEqual(["hub", "imprnt", "tasks", "notes"]);
  expect(listFor(x, { readsFor: x.desk }).map((e) => e.name)).toEqual(["hub", "imprnt"]);
}, SLOW);

test("[LG33][X43] a person's MCP settings that put a key or token in the server itself are refused when the settings are read, so a key reaches a tool only through the Hub's proxy", async () => {
  const x = await toolHome("sign-in");
  const base = readSettings(x.h.t.home.settings).agents;
  const with_ = (server: McpServer) => agentsProblem({ ...base, people: { [String(x.mara)]: { mcp: { notes: server } } } });
  const refused = `the MCP server notes of ${x.mara} carries a key or token in its settings; add it as a tool on the Board, which keeps its key or sign-in`;
  for (const server of [
    { command: "notes", env: { NOTES_API_KEY: "k-1" } }, { command: "notes", env: { GITHUB_TOKEN: "t" } }, { command: "notes", args: ["--api-key", "k-1"] },
    { command: "notes", args: ["--token=t"] }, { command: "notes", args: ["--header", "Authorization: Bearer t"] }, { command: "notes", args: ["Bearer t"] },
    { url: "https://notes.example.test/mcp?api_key=k-1" }, { url: "https://mara:pw@notes.example.test/mcp" },
    // Any spelling of the name: camel case, snake case and kebab case.
    { command: "notes", args: ["--accessToken", "t"] }, { command: "notes", env: { accessToken: "t" } }, { command: "notes", env: { APIKey: "k-1" } },
    { command: "notes", env: { "client-secret": "s" } }, { command: "notes", args: ["--client_secret=s"] }, { url: "https://notes.example.test/mcp?accessToken=t" },
    // An address in an argument, with a query named for a key.
    { command: "notes", args: ["--url", "https://notes.example.test/mcp?api_key=k-1"] }, { command: "notes", args: ["--url=https://notes.example.test/mcp?apiKey=k-1"] },
    // A key inside a flag's value or an environment value.
    { command: "notes", args: ["--header=Authorization: Bearer t"] }, { command: "notes", env: { SERVICE_URL: "https://notes.example.test/mcp?api_key=k-1" } },
    { command: "notes", env: { NOTES_HEADER: "Authorization: Bearer t" } },
  ] as McpServer[]) expect(String(with_(server))).toBe(refused);
  // A setting named for something else is no key.
  expect(with_({ command: "notes", env: { LOG_LEVEL: "debug", monkeyBusiness: "x" }, args: ["--author", "Mara", "--keep", "--keyword", "https://notes.example.test/mcp?page=2"] })).toBeNull();
  // Refused as the settings are read: no chat of the person starts with it.
  setting(x.h, { people: { [String(x.mara)]: { mcp: { notes: { command: "notes", env: { NOTES_API_KEY: "k-1" } } } } } });
  expect(String(readSettings(x.h.t.home.settings).problem)).toContain(refused);
  expect(mcpFor({ home: x.h.t.home, programs: x.h.t.programs, hub: { bun: process.execPath, cli: CLI } }, { person: String(x.mara), vault: "/nowhere/vault", chat: x.desk })).toHaveProperty("refused");
}, SLOW);

test("[LG33][X43] a fixed key acts only in its person's own turns: the proxy adds it to the person's call; a turn another person asked lists no tool and its call is refused, and the tool hears nothing", async () => {
  const x = await toolHome("key");
  saveKey(x.h.t.home, specOf(x), "tk-secret-0123");
  x.tool.keys.add("tk-secret-0123");
  await turnBy(x, x.mara);
  const own = proxyFor(x);
  expect(await own.call()).toEqual({ text: "tasks of key: water the plants", error: false });
  expect(same(x.tool.tokens(), ["tk-secret-0123"])).toBe(true);
  // Work the person set up for themselves, with no chat, is theirs.
  const harvest = proxyFor(x, null);
  expect((await harvest.call()).error).toBe(false);
  const calls = x.tool.calls.length;
  await turnBy(x, x.sam);
  expect((await own.request("tools/list")).result.tools).toEqual([]);
  expect(await own.call()).toEqual({ text: "tasks acts only for the person whose chat this is, and this turn was started by someone else, so it is not used here.", error: true });
  expect(x.tool.calls.length).toBe(calls);
}, SLOW);

test("[X43][AM08] a turn on another chat's message is no request of the chat's person, whoever's chat sent it: the person's tool is not listed and its call refused; the person's own next turn has it", async () => {
  const x = await toolHome("key");
  saveKey(x.h.t.home, specOf(x), "tk-secret-0123");
  x.tool.keys.add("tk-secret-0123");
  const p = proxyFor(x);
  const lab = Number((await x.h.chat(x.sam, "discord", "lab")).id);
  const den = Number((await x.h.chat(x.mara, "discord", "den")).id);
  const other = "tasks acts only for the person whose chat this is, and this turn was started by someone else, so it is not used here.";
  // An errand from Sam's chat, and a background message from another chat of Mara's own, each taken by a turn of her desk.
  for (const [from, kind] of [[lab, "errand"], [den, "agent"]] as const) {
    await x.h.sql`update turn_records set decided = 'answered' where chat = ${x.desk} and decided is null`;
    const at = x.h.t.clock.now();
    const [m] = await x.h.sql`insert into messages (chat, platform_id, kind, text, received_at, taken, from_chat) values (${x.desk}, ${`a-${Math.random()}`}, ${kind}, 'tasks?', ${at}, true, ${from}) returning id`;
    await x.h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder) values ('message', ${m.id}, ${x.desk}, 'elsewhere', ${at}, ${{ engine: "claude-code" }}, 'test', 'test', ${keptIn(x.desk)})`;
    expect((await p.request("tools/list")).result.tools).toEqual([]);
    expect(await p.call()).toEqual({ text: other, error: true });
  }
  expect(x.tool.calls.length).toBe(0);
  await turnBy(x, x.mara);
  expect(await p.call()).toEqual({ text: "tasks of key: water the plants", error: false });
}, SLOW);

test("[X43] the reply to a person's own errand, landing back in their chat, is theirs, carried on too: their tool acts in it; a first errand, a background message and a reply to someone else's request in that chat run without it", async () => {
  const x = await toolHome("key");
  saveKey(x.h.t.home, specOf(x), "tk-secret-0123");
  x.tool.keys.add("tk-secret-0123");
  const p = proxyFor(x);
  const lab = Number((await x.h.chat(x.sam, "discord", "lab")).id);
  const other = "tasks acts only for the person whose chat this is, and this turn was started by someone else, so it is not used here.";
  const at = () => x.h.t.clock.now();
  const said = async (chat: number, person: number) =>
    Number((await x.h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, taken, answer) values (${chat}, ${`p-${Math.random()}`}, ${person}, 'person', 'ask Sam', ${at()}, true, 'asked') returning id`)[0].id);
  /** A turn of Mara's desk on `kind` from Sam's lab in chain `chain`, or on a carry-on of it. */
  const turnOn = async (kind: string, chain: number, carried = false) => {
    await x.h.sql`update turn_records set decided = 'answered' where chat = ${x.desk} and decided is null`;
    const [m] = await x.h.sql`insert into messages (chat, platform_id, kind, text, received_at, taken, from_chat, chain, hop) values (${x.desk}, ${`a-${Math.random()}`}, ${kind}, 'tasks?', ${at()}, true, ${lab}, ${chain}, 2) returning id`;
    const [c] = carried ? await x.h.sql`insert into messages (chat, platform_id, kind, text, received_at, taken, carry_of) values (${x.desk}, ${`c-${Math.random()}`}, 'carry-on', 'go on', ${at()}, true, ${m.id}) returning id` : [m];
    await x.h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder) values ('message', ${c.id}, ${x.desk}, 'elsewhere', ${at()}, ${{ engine: "claude-code" }}, 'test', 'test', ${keptIn(x.desk)})`;
  };
  // Mara asked in her desk; Sam's chat replies there, and the turn on that reply carries her request on.
  const mine = await said(x.desk, x.mara);
  for (const carried of [false, true]) {
    await turnOn("errand", mine, carried);
    expect(await p.call()).toEqual({ text: "tasks of key: water the plants", error: false });
  }
  const calls = x.tool.calls.length;
  // An errand Sam's own message started in his chat, a background message, and a reply to what Sam asked in her desk.
  for (const [kind, chain] of [["errand", await said(lab, x.sam)], ["agent", mine], ["errand", await said(x.desk, x.sam)]] as const) {
    await turnOn(kind, chain);
    expect((await p.request("tools/list")).result.tools).toEqual([]);
    expect(await p.call()).toEqual({ text: other, error: true });
  }
  expect(x.tool.calls.length).toBe(calls);
}, SLOW);

test("[X43][LG29] one proxy kept for a chat reads each call's turn from the store: the person's turn has the tool, another person's next turn does not, and a call keeps the turn it started in", async () => {
  const x = await toolHome("sign-in");
  await signIn(x);
  const p = proxyFor(x);
  await turnBy(x, x.mara);
  expect(await p.call()).toEqual({ text: "tasks of mara@example.test: water the plants", error: false });
  // A call starts in Mara's turn; Sam's turn opens while it runs: it ends as it started.
  x.tool.callDelay = 1500;
  const slow = p.start("tools/call", { name: "list_tasks", arguments: {} });
  for (let i = 0; i < 100 && x.tool.tokens().length < 2; i++) await Bun.sleep(20);
  await turnBy(x, x.sam);
  expect((await p.reply(slow)).result.isError).toBeFalsy();
  x.tool.callDelay = 0;
  const heard = x.tool.calls.length;
  expect((await p.call()).text).toBe("tasks acts only for the person whose chat this is, and this turn was started by someone else, so it is not used here.");
  expect((await p.request("tools/list")).result.tools).toEqual([]);
  expect(x.tool.calls.length).toBe(heard);
  await turnBy(x, x.mara);
  expect((await p.call()).error).toBe(false);
  // A chat with no turn open has no turn the proxy can name as the person's: nothing is.
  await x.h.sql`update turn_records set decided = 'answered' where chat = ${x.desk}`;
  expect((await p.call()).error).toBe(true);
}, SLOW);

/** An approved fix of `approver`'s running in a chat, its engine in `folder`, as `runApproved` opens it: its open record and its `fixes` row. */
async function fixBy(x: ToolHome, approver: number, folder: string, chat = x.desk): Promise<void> {
  const [r] = await x.h.sql`insert into turn_records (owner, chat, machine, started_at, preset, preset_id, model, folder) values ('fix', ${chat}, 'elsewhere', ${x.h.t.clock.now()}, ${{ engine: "claude-code" }}, 'test', 'test', ${folder}) returning id`;
  await x.h.sql`insert into fixes (warning, problem, owner, pressed_at, plan, state, approver, chat, record) values (${`here/vault-${r.id}`}, ${{ key: "x" }}, ${approver}, ${x.h.t.clock.now()}, 'Merge two notes', 'fixing', ${approver}, ${chat}, ${r.id})`;
}

test("[X43][LG29][SR21] a fix running in Mara's chat beside another turn lends that turn nothing, nor borrows from it: an errand's and Sam's turn have no use of her tool, the fix's own engine has it, whichever is newer", async () => {
  const x = await toolHome("key");
  saveKey(x.h.t.home, specOf(x), "tk-secret-0123");
  x.tool.keys.add("tk-secret-0123");
  const chat = proxyFor(x);
  const fixing = proxyFor(x, x.desk, x.mara, `${x.desk}-fix`);
  const lab = Number((await x.h.chat(x.sam, "discord", "lab")).id);
  const other = "tasks acts only for the person whose chat this is, and this turn was started by someone else, so it is not used here.";
  const mine = "tasks of key: water the plants";
  /** The chat's engine calls the tool: refused, and the tool hears nothing of it. */
  const refused = async () => {
    const heard = x.tool.calls.length;
    expect(await chat.call()).toEqual({ text: other, error: true });
    expect(x.tool.calls.length).toBe(heard);
  };
  /** A turn of the chat's kept session on an errand from Sam's lab, opened beside whatever else runs. */
  const errand = async () => {
    const at = x.h.t.clock.now();
    const [m] = await x.h.sql`insert into messages (chat, platform_id, kind, text, received_at, taken, from_chat) values (${x.desk}, ${`a-${Math.random()}`}, 'errand', 'tasks?', ${at}, true, ${lab}) returning id`;
    await x.h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder) values ('message', ${m.id}, ${x.desk}, 'elsewhere', ${at}, ${{ engine: "claude-code" }}, 'test', 'test', ${keptIn(x.desk)})`;
  };
  // An errand, then Mara's fix beside it, newer.
  await errand();
  await fixBy(x, x.mara, `${x.desk}-fix`);
  await refused();
  expect(await fixing.call()).toEqual({ text: mine, error: false });
  // Sam's own message, then another fix of hers beside it, newer.
  await turnBy(x, x.sam);
  await fixBy(x, x.mara, `${x.desk}-fix`);
  await refused();
  // Her fix, then an errand beside it, newer: the fix still acts with her tool.
  await x.h.sql`update turn_records set decided = 'answered' where chat = ${x.desk} and decided is null`;
  await fixBy(x, x.mara, `${x.desk}-fix`);
  await errand();
  expect(await fixing.call()).toEqual({ text: mine, error: false });
  await refused();
}, SLOW);

test("[X43][LG29][EN33][SR21] every chat launch tells the Hub's server and each tool proxy its engine's own folder, once: a turn per message, a session kept running, and an approved fix, which answers no message", async () => {
  const x = await toolHome("key");
  const folder = join(x.h.t.work, `${x.desk}-engine`);
  const launches = [{ chat: x.desk, asker: x.mara, message: 7 }, { chat: x.desk }, { chat: x.desk, asker: x.mara }];
  for (const [input, kept] of [[launches[0], false], [launches[1], true], [launches[2], false]] as const) {
    const list = mcpFor({ home: x.h.t.home, programs: x.h.t.programs, hub: { bun: process.execPath, cli: CLI } }, { vault: "/nowhere/vault", person: String(x.mara), ...input }, folder, kept);
    if ("refused" in list) throw new Error(list.refused);
    for (const name of ["hub", "tasks"]) {
      const args = list.find((e) => e.name === name)!.args!;
      expect(args.filter((a) => a === "--folder")).toHaveLength(1);
      expect(args[args.indexOf("--folder") + 1]).toBe(folder);
    }
  }
}, SLOW);

/** A tool login as the store holds it now: its row's state and account, its tokens from the main machine's store (SE04). */
async function loginNow(x: ToolHome, person = x.mara): Promise<Record<string, any>> {
  const row = (await x.h.sql`select state, account from tool_logins where person = ${person} and tool = 'tasks'`)[0];
  const t = readTokens(x.h.t.home, person, "tasks");
  return { state: row?.state, account: row?.account ?? null, access: t?.access ?? null, refresh: t?.refresh ?? null };
}

/** A login as a test may assert it: whether its tokens are there, never the tokens (SE04). */
const shape = (l: Record<string, any>) => ({ state: l.state, account: l.account, access: l.access !== null, refresh: l.refresh !== null });

/** Whether two lists of tokens are the same, as a yes or no, so a failing test never prints a token. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

test("[LG29] the same tool for two people with two accounts: each person's own turn carries their own token", async () => {
  const x = await toolHome("sign-in");
  setting(x.h, { otherNames: ["hub.tail.test"], people: { [String(x.mara)]: { mcp: { tasks: { url: x.tool.url, login: "sign-in" } } }, [String(x.sam)]: { mcp: { tasks: { url: x.tool.url, login: "sign-in" } } } } });
  await signIn(x, x.mara);
  x.auth.account = "sam@example.test";
  await signIn(x, x.sam);
  const lab = Number((await x.h.chat(x.sam, "discord", "lab")).id);
  const [maras, sams] = [(await loginNow(x, x.mara)).access, (await loginNow(x, x.sam)).access];
  expect(maras === sams).toBe(false);
  await turnBy(x, x.sam, lab);
  expect(await proxyFor(x, lab, x.sam).call()).toEqual({ text: "tasks of sam@example.test: water the plants", error: false });
  await turnBy(x, x.mara);
  expect(await proxyFor(x).call()).toEqual({ text: "tasks of mara@example.test: water the plants", error: false });
  expect(same(x.tool.tokens(), [sams, maras])).toBe(true);
}, SLOW);

test("[LG29][X43] a tool login acts only in its person's own turns: Mara's turn carries her token, a turn Sam asked in her chat runs without it", async () => {
  const x = await toolHome("sign-in");
  expect(await signIn(x)).toBe("tasks is signed in. You can close this page.");
  const token = (await loginNow(x)).access;
  await turnBy(x, x.mara);
  const own = proxyFor(x);
  expect((await own.request("tools/list")).result.tools.map((t: { name: string }) => t.name)).toEqual(["list_tasks"]);
  expect(await own.call()).toEqual({ text: "tasks of mara@example.test: water the plants", error: false });
  expect(same(x.tool.tokens(), [token])).toBe(true);
  const calls = x.tool.calls.length;
  await turnBy(x, x.sam);
  const other = proxyFor(x);
  expect((await other.request("tools/list")).result.tools).toEqual([]);
  expect((await other.call()).error).toBe(true);
  expect(x.tool.calls.length).toBe(calls);
  // The other person's turn asks for no link either: it is not the tool's person asking (LG42).
  expect(await x.h.sql`select * from tool_asks`).toEqual([]);
}, SLOW);

test("[LG29] a login is bound to the address it was made for: once the tool's address changes on the Board, the old one is retired with that change, never sent, and the tool needs a new login", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  await signIn(x);
  const other = new FakeTool(x.auth);
  onDone(async () => other.stop());
  const saved = await b.post("/presets/tool", { version: readSettings(x.h.t.home.settings).version, person: String(x.mara), name: "tasks", url: other.url, login: "sign-in", clientId: "", scopes: "" });
  expect(saved.text).toContain("Saved.");
  // Retired by the settings' own change, before any chat asked for the tool.
  expect(shape(await loginNow(x))).toMatchObject({ state: "missing", access: false, refresh: false });
  await turnBy(x, x.mara);
  expect(await proxyFor(x).call()).toEqual({ text: "tasks has no working login right now, so it cannot be used. The person gets a link to sign in again.", error: true });
  expect(other.calls.filter((c) => c.token !== null).length).toBe(0);
  expect(x.tool.tokens().length).toBe(0);
  expect(shape(await loginNow(x))).toMatchObject({ state: "missing", access: false, refresh: false });
  expect((await b.get(`/settings/people/${x.mara}`)).text).toContain("Mara Lind, tasks: needs a login since");
}, SLOW);

test("[LG29][LG32] a proxy whose settings name another address than the login's, as an older copy of the settings on an added machine may, sends nothing and changes nothing of the login", async () => {
  const x = await toolHome("sign-in");
  await signIn(x);
  const before = (await x.h.sql`select * from tool_logins`)[0];
  const beforeToken = (await loginNow(x)).access;
  const old = new FakeTool(x.auth);
  onDone(async () => old.stop());
  setting(x.h, { otherNames: ["hub.tail.test"], people: { [String(x.mara)]: { mcp: { tasks: { url: old.url, login: "sign-in" } } } } });
  await turnBy(x, x.mara);
  const p = proxyFor(x);
  expect(await p.call()).toEqual({ text: "tasks has no working login right now, so it cannot be used. The person gets a link to sign in again.", error: true });
  expect(old.calls.filter((c) => c.token !== null).length).toBe(0);
  expect((await x.h.sql`select * from tool_logins`)[0]).toEqual(before);
  // Once that machine has the settings the login was made under, the same login works there, with no new sign-in.
  setting(x.h, { otherNames: ["hub.tail.test"], people: { [String(x.mara)]: { mcp: { tasks: { url: x.tool.url, login: "sign-in" } } } } });
  expect(await p.call()).toEqual({ text: "tasks of mara@example.test: water the plants", error: false });
  expect(same(x.tool.tokens(), [beforeToken])).toBe(true);
}, SLOW);

test("[LG29][LG33] an address and the same address with a slash after its path are two resources: a login or a key made for one is never sent to the other", async () => {
  const x = await toolHome("sign-in");
  await signIn(x);
  setting(x.h, { otherNames: ["hub.tail.test"], people: { [String(x.mara)]: { mcp: { tasks: { url: `${x.tool.url}/`, login: "sign-in" } } } } });
  await turnBy(x, x.mara);
  expect(await proxyFor(x).call()).toEqual({ text: "tasks has no working login right now, so it cannot be used. The person gets a link to sign in again.", error: true });
  expect(x.tool.calls.filter((c) => c.token !== null).length).toBe(0);
  saveKey(x.h.t.home, { ...specOf(x), url: x.tool.url, login: "key" }, "tk-secret-0123");
  x.tool.keys.add("tk-secret-0123");
  setting(x.h, { otherNames: ["hub.tail.test"], people: { [String(x.mara)]: { mcp: { tasks: { url: `${x.tool.url}/`, login: "key" } } } } });
  expect(await proxyFor(x).call()).toEqual({ text: "tasks takes a key, and none is set on the Board yet.", error: true });
  expect(x.tool.calls.filter((c) => c.token !== null).length).toBe(0);
}, SLOW);

test("[LG33][LG29] a key is bound to the address it was typed for: once the tool's address changes, it is never sent and the tool needs a new key", async () => {
  const k = await toolHome("key");
  saveKey(k.h.t.home, specOf(k), "tk-secret-0123");
  k.tool.keys.add("tk-secret-0123");
  const moved = new FakeTool(null);
  onDone(async () => moved.stop());
  moved.keys.add("tk-secret-0123");
  setting(k.h, { people: { [String(k.mara)]: { mcp: { tasks: { url: moved.url, login: "key" } } } } });
  await turnBy(k, k.mara);
  expect(await proxyFor(k).call()).toEqual({ text: "tasks takes a key, and none is set on the Board yet.", error: true });
  expect(moved.calls).toEqual([]);
  expect((await k.b.get(`/settings/people/${k.mara}`)).text).toContain("Mara Lind, tasks: no key yet");
}, SLOW);

test("[LG33] a key typed on the Board is never written through a link in the Hub's home", async () => {
  const x = await toolHome("key");
  const b = x.b;
  const outside = join(x.h.t.root, "outside");
  mkdirSync(outside);
  mkdirSync(x.h.t.home.secrets, { recursive: true });
  symlinkSync(outside, join(x.h.t.home.secrets, "tool-keys"));
  const saved = await b.post("/tools/key", { person: String(x.mara), tool: "tasks", key: "tk-typed-4567" });
  expect(saved.text).toContain("is behind a link");
  expect(readdirSync(outside)).toEqual([]);
}, SLOW);

test("[LG30][LG41] a person presses Log in on the Board, signs in on the tool's own site, and the sign-in comes back to the Board by itself: PKCE and the resource travel, nothing is pasted, the browser is sent on to a clean page, and nothing of the sign-in is kept but the login", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  expect((await b.get(`/settings/people/${x.mara}`)).text).toContain("Mara Lind, tasks: not logged in yet Log in");
  const pressed = await b.post("/tools/login", { person: String(x.mara), tool: "tasks" });
  expect(pressed.text).toContain("Mara Lind, tasks: waiting for your sign-in Open the sign-in page Cancel");
  const link = linkIn(pressed.html);
  const back = await x.auth.signIn(link);
  // The tool's own site sends the browser back to the Board, whose callback is the redirect the Hub registered.
  expect(`${back.origin}${back.pathname}`).toBe(`${returnOrigin(x)}/tools/callback`);
  // The browser comes back under the host the Hub registered, and is sent on to a page with no code or state in its address.
  expect(await land(b, back)).toContain("tasks is signed in. You can close this page.");
  const asked = x.auth.asked[0]!;
  expect(asked.get("code_challenge_method")).toBe("S256");
  expect(asked.get("resource")).toBe(x.tool.url);
  const form = x.auth.tokenForms[0]!;
  expect(form.get("grant_type")).toBe("authorization_code");
  expect(form.get("resource")).toBe(x.tool.url);
  expect(form.get("code_verifier")?.length).toBeGreaterThanOrEqual(43);
  const login = await loginNow(x);
  expect(login.state).toBe("signed-in");
  expect(x.auth.valid.get(login.access)).toBe("mara@example.test");
  // The sign-in that finished is deleted.
  expect(await x.h.sql`select * from tool_signins`).toEqual([]);
  // The Status page shows the login, when it was renewed, the account it is signed in to, and Change (LG38 LG41).
  expect((await b.get(`/settings/people/${x.mara}`)).text).toMatch(/Mara Lind, tasks: signed in, renewed [^·]+ · signed in as mara@example\.test Change/);
  // The same link works once.
  expect(await land(b, back)).toContain("That sign-in is not running any more.");
}, SLOW);

test("[LG30] sign-in asks with the tool's own client ID where its server registers none, and with the scopes the settings name, else those the tool advertises", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  x.auth.registers = false;
  expect((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).text).toContain("The sign-in could not start: the tool's sign-in server takes no new clients, and the tool names no client ID in the settings");
  const redirect = `${returnOrigin(x)}/tools/callback`;
  x.auth.clients.set("hub-public", [redirect]);
  setting(x.h, { otherNames: ["hub.tail.test"], people: { [String(x.mara)]: { mcp: { tasks: { url: x.tool.url, login: "sign-in", clientId: "hub-public", scopes: ["tasks.read", "tasks.write"] } } } } });
  const first = await b.post("/tools/login", { person: String(x.mara), tool: "tasks" });
  const asked = new URL(linkIn(first.html)).searchParams;
  expect([asked.get("client_id"), asked.get("scope")]).toEqual(["hub-public", "tasks.read tasks.write"]);
  expect(await land(b, await x.auth.signIn(linkIn(first.html)))).toContain("tasks is signed in.");
  expect(x.auth.tokenForms.at(-1)!.get("client_id")).toBe("hub-public");
  // With no scopes of its own, the tool's advertised ones (RFC 9728 scopes_supported).
  x.tool.scopes = ["tasks"];
  setting(x.h, { otherNames: ["hub.tail.test"], people: { [String(x.mara)]: { mcp: { tasks: { url: x.tool.url, login: "sign-in", clientId: "hub-public" } } } } });
  expect(new URL(linkIn((await b.post("/tools/change", { person: String(x.mara), tool: "tasks" })).html)).searchParams.get("scope")).toBe("tasks");
}, SLOW);

test("[LG30] sign-in is used only with metadata that names the tool itself and its own sign-in server: another resource or another issuer fails the sign-in with why", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  const press = async () => (await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).text;
  const why = "The sign-in could not start: the tool's sign-in details name another address than the one they were asked at";
  x.tool.resource = "http://127.0.0.1:9/elsewhere";
  expect(await press()).toContain(why);
  // The same address with a slash after its path is another resource (RFC 9728 section 3.3: identical).
  x.tool.resource = `${x.tool.url}/`;
  expect(await press()).toContain(why);
  x.tool.resource = null;
  x.auth.issuer = "http://127.0.0.1:9";
  expect(await press()).toContain(why);
  expect(x.auth.clients.size).toBe(0);
  x.auth.issuer = null;
  expect(await press()).toContain("waiting for your sign-in");
}, SLOW);

releaseTest("[LG07] a tool's sign-in link works for Login link life, 15 minutes: after it the sign-in is deleted, and coming back from it signs nothing in", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  const link = linkIn((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).html);
  const back = await x.auth.signIn(link);
  x.h.t.clock.advance(15 * 60_000);
  expect(await land(b, back)).toContain("This sign-in link has expired.");
  expect(readTokens(x.h.t.home, x.mara, "tasks") === null).toBe(true);
  expect(await x.h.sql`select * from tool_signins`).toEqual([]);
  // A link left alone ends on the main machine's pass at the same age.
  const second = linkIn((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).html);
  expect(second).not.toBe(link);
  await x.h.start();
  await x.h.run(14 * 60);
  expect((await x.h.sql`select state from tool_signins`).map((r: { state: string }) => r.state)).toEqual(["waiting"]);
  await x.h.run(60);
  expect(await x.h.sql`select * from tool_signins`).toEqual([]);
}, SLOW);

test("[LG06] Cancel ends a tool's sign-in on its way and keeps nothing of it: coming back from the tool's site afterwards signs nothing in", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  const link = linkIn((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).html);
  const cancelled = await b.post("/tools/cancel", { person: String(x.mara), tool: "tasks" });
  expect(cancelled.text).toContain("The sign-in is cancelled and nothing of it is kept.");
  expect(cancelled.text).toContain("Mara Lind, tasks: not logged in yet Log in");
  expect(await x.h.sql`select * from tool_signins`).toEqual([]);
  const back = await x.auth.signIn(link);
  expect(await land(b, back)).toContain("That sign-in is not running any more.");
  expect(x.auth.tokenForms.length).toBe(0);
  expect(await x.h.sql`select * from tool_logins`).toEqual([]);
}, SLOW);

test("[LG06] Cancel pressed while a sign-in exchanges its code wins: the tokens that come back are not kept", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  const back = await x.auth.signIn(linkIn((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).html));
  x.auth.tokenDelay = 1500;
  const landing = land(b, back);
  for (let i = 0; i < 100 && !x.auth.tokenForms.length; i++) await Bun.sleep(20);
  // The Board offers Cancel while the code is exchanged.
  expect((await b.get(`/settings/people/${x.mara}`)).text).toMatch(/Mara Lind, tasks: waiting for your sign-in Open the sign-in page Cancel/);
  expect((await b.post("/tools/cancel", { person: String(x.mara), tool: "tasks" })).text).toContain("The sign-in is cancelled and nothing of it is kept.");
  expect(await landing).toContain("That sign-in is not running any more.");
  expect(await x.h.sql`select * from tool_logins`).toEqual([]);
  expect(await x.h.sql`select * from tool_signins`).toEqual([]);
}, SLOW);

test("[LG06] Cancel pressed while a sign-in is still being prepared wins: it never gets a link, and nothing of it is kept", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  x.tool.metaDelay = 1500;
  const pressing = b.post("/tools/login", { person: String(x.mara), tool: "tasks" });
  for (let i = 0; i < 100 && !x.tool.metaAsked; i++) await Bun.sleep(20);
  // The Board offers Cancel while the sign-in is prepared, before it has a link.
  expect((await b.get(`/settings/people/${x.mara}`)).text).toContain("Mara Lind, tasks: waiting for your sign-in Cancel");
  expect((await b.post("/tools/cancel", { person: String(x.mara), tool: "tasks" })).text).toContain("The sign-in is cancelled and nothing of it is kept.");
  const pressed = await pressing;
  expect(pressed.text).toContain("The sign-in could not start: it was cancelled while it was being prepared");
  expect(pressed.html).not.toContain("/authorize?");
  expect(await x.h.sql`select * from tool_signins`).toEqual([]);
}, SLOW);

test("[LG06] Cancel waits for a sign-in being finalized before it touches any sign-in row, so a Cancel and a callback never hold each other's rows", async () => {
  const x = await toolHome("sign-in");
  await startSignIn(x.h.sql, x.h.t.home, readSettings(x.h.t.home.settings), x.h.t.machine, x.h.t.clock, specOf(x));
  const other = connect(x.h.t.home, machineLogin(x.h.t.machine), undefined, 1);
  onDone(() => other.close());
  let release!: () => void;
  let held!: () => void;
  const holding = new Promise<void>((r) => { held = r; });
  // A finalization of the same person and tool holds its turn.
  const finalizing = other.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('imprnt-hub-tool-signin'), hashtext(${`${x.mara}/tasks`}))`;
    held();
    await new Promise<void>((r) => { release = r; });
  });
  await holding;
  let cancelled = false;
  const cancel = cancelSignIns(x.h.sql, x.h.t.home, x.mara, "tasks").then((v) => { cancelled = true; return v; });
  await Bun.sleep(300);
  expect(cancelled).toBe(false);
  release();
  await finalizing;
  expect(await cancel).toBe(true);
  expect(await x.h.sql`select * from tool_signins`).toEqual([]);
}, SLOW);

test("[LG30] a tool's metadata address keeps its query: RFC 9728 puts the well-known name between the host and the path", () => {
  expect(wellKnown("https://tools.example.test/mcp?tenant=home", "oauth-protected-resource")).toBe("https://tools.example.test/.well-known/oauth-protected-resource/mcp?tenant=home");
  expect(wellKnown("https://tools.example.test/mcp", "oauth-protected-resource")).toBe("https://tools.example.test/.well-known/oauth-protected-resource/mcp");
});

test("[LG30] two sign-ins of the same tool coming back at once both end: one installs its login, the other finds it ended, and neither waits on the other's rows", async () => {
  const x = await toolHome("sign-in");
  await signIn(x);
  const read = readSettings(x.h.t.home.settings);
  const backs: URL[] = [];
  for (let i = 0; i < 2; i++) backs.push(await x.auth.signIn((await startSignIn(x.h.sql, x.h.t.home, read, x.h.t.machine, x.h.t.clock, specOf(x))).link));
  // Each callback on a connection of its own, as the Board's requests are; the login's row is held while both reach
  // it, as a renewal or a Change holding it would.
  const own = () => { const c = connect(x.h.t.home, machineLogin(x.h.t.machine), undefined, 1); onDone(() => c.close()); return c; };
  let release!: () => void;
  let held!: () => void;
  const holding = new Promise<void>((r) => { held = r; });
  const holder = own().begin(async (tx) => {
    await tx`select 1 from tool_logins where person = ${x.mara} for update`;
    held();
    await new Promise<void>((r) => { release = r; });
  });
  await holding;
  const both = backs.map((back) => signedIn(own(), x.h.t.home, read, x.h.t.clock, back.searchParams.get("state")!, back.searchParams.get("code")));
  for (let i = 0; i < 200; i++) {
    if ((await x.h.sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`)[0].n >= 2) break;
    await Bun.sleep(25);
  }
  release();
  await holder;
  expect((await Promise.all(both)).map(String).sort()).toEqual(["That sign-in is not running any more. Press Log in for a new one.", "tasks is signed in. You can close this page."]);
  expect(await x.h.sql`select * from tool_signins`).toEqual([]);
}, SLOW);

test("[LG30] a callback the store cannot handle still sends the browser on to a clean page, its code and state out of the address", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  const back = await x.auth.signIn(linkIn((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).html));
  await x.h.t.services.stop("database");
  const r = await fetch(`http://127.0.0.1:${b.port}${back.pathname}${back.search}`, { redirect: "manual", headers: { host: back.host, "sec-fetch-site": "none" } });
  expect(r.status).toBe(303);
  expect(r.headers.get("location")).toMatch(/^\/settings\/people(\/\d+)?\?done=[A-Za-z0-9_-]+(#tools)?$/);
}, SLOW);

/** The Hub's lines in a Discord channel, without their grey mark. */
/** Mara or Sam writes in a shared Telegram group: the message's id as the store keeps it. */
const inGroup = (x: ToolHome, place: string, who: "mara" | "sam", text: string): string => String(x.h.telegram.say(Number(place), who === "mara" ? 501 : 502, text).message_id);

const lines = async (h: ChatHome, place: string) => (await h.said("discord", place)).map((l) => l.replace(/^-# /, ""));
const BROKEN = /^tasks needs a new login, so your chats work without it for now\. Open (http:\/\/127\.0\.0\.1:\d+\/authorize\?\S+) and sign in\. The link works for 15 minutes\.$/;
const ASKED = /^tasks needs a new login\. Open (http:\/\/127\.0\.0\.1:\d+\/authorize\?\S+) and sign in\. The link works for 15 minutes\.$/;

releaseTest("[LG31] one renewer: the Hub renews a tool login before it runs out, once for the person however many renewers tick, keeps the rotated refresh token, and the next call carries the new token", async () => {
  const x = await toolHome("sign-in");
  x.auth.expiresIn = 600;
  await signIn(x);
  const first = await loginNow(x);
  await x.h.start();
  // A 10-minute token is renewed at half its life, 5 minutes before it runs out.
  await x.h.run(290);
  expect(x.auth.refreshes.length).toBe(0);
  // Two renewers at the same moment: one renewal.
  x.h.t.clock.advance(15_000);
  await Promise.all([renewTools({ sql: x.h.sql, clock: x.h.t.clock, home: x.h.t.home }), renewTools({ sql: x.h.sql, clock: x.h.t.clock, home: x.h.t.home }), x.h.run(1)]);
  expect(same(x.auth.refreshes, [first.refresh])).toBe(true);
  const second = await loginNow(x);
  expect(second.access !== first.access).toBe(true);
  expect(second.refresh !== first.refresh).toBe(true);
  expect(second.state).toBe("works");
  // The rotated refresh token renews the next time.
  await x.h.run(310);
  expect(same(x.auth.refreshes, [first.refresh, second.refresh])).toBe(true);
  const third = (await loginNow(x)).access;
  await turnBy(x, x.mara);
  expect((await proxyFor(x).call()).error).toBe(false);
  expect(same(x.tool.tokens(), [third])).toBe(true);
}, SLOW);

test("[LG31][LG41] a renewal that ends after a Change changes nothing of the new login, whether it worked or was refused", async () => {
  const x = await toolHome("sign-in");
  x.auth.expiresIn = 600;
  await signIn(x);
  const renewing = async (meanwhile: () => Promise<void>) => {
    x.h.t.clock.advance(600_000);
    x.auth.tokenDelay = 1500;
    const forms = x.auth.tokenForms.length;
    const renewal = renewTools({ sql: x.h.sql, clock: x.h.t.clock, home: x.h.t.home });
    for (let i = 0; i < 100 && x.auth.tokenForms.length === forms; i++) await Bun.sleep(20);
    x.auth.tokenDelay = 0;
    await meanwhile();
    await renewal;
  };
  // A renewal of the first account that works, landing after a Change to a second.
  x.auth.account = "mara.work@example.test";
  await renewing(async () => { expect(await signIn(x)).toBe("tasks is signed in. You can close this page."); });
  const work = await loginNow(x);
  expect(x.auth.valid.get(work.access)).toBe("mara.work@example.test");
  expect(shape(work)).toMatchObject({ account: "mara.work@example.test", state: "signed-in" });
  // A renewal of the second, refused as that account is signed out on the tool's site, landing after a Change to a third.
  x.auth.account = "mara.home@example.test";
  await renewing(async () => { x.auth.signOut("mara.work@example.test"); expect(await signIn(x)).toBe("tasks is signed in. You can close this page."); });
  const home = await loginNow(x);
  expect(x.auth.valid.get(home.access)).toBe("mara.home@example.test");
  expect(home.refresh !== null).toBe(true);
  expect(home.state).toBe("signed-in");
}, SLOW);

test("[LG31][LG34] a refused renewal is a broken login: the person gets one line in General with a fresh link, never another while it stays broken, and the Board shows it", async () => {
  const x = await toolHome("sign-in");
  x.auth.expiresIn = 600;
  await signIn(x);
  x.auth.signOut();
  const b = x.b;
  const general = (await x.h.sql`select place from chats where person = ${x.mara} and general`)[0].place;
  await x.h.start();
  await x.h.run(305);
  expect(x.auth.refreshes.length).toBe(1);
  expect(shape(await loginNow(x))).toMatchObject({ state: "broken", refresh: false });
  await x.h.run(30);
  const said = (await lines(x.h, general)).filter((l) => l.startsWith("tasks "));
  expect(said.length).toBe(1);
  expect(said[0]).toMatch(BROKEN);
  // The link is a fresh sign-in of the tool's own site.
  expect((await x.h.sql`select count(*)::int as n from tool_signins where state = 'waiting'`)[0].n).toBe(1);
  expect(x.auth.refreshes.length).toBe(1);
  const status = (await b.get("/")).text + (await b.get(`/settings/people/${x.mara}`)).text;
  expect(status).toContain("tasks of Mara Lind has no working login.");
  expect(status).toMatch(/Mara Lind, tasks: needs a login since [^·]+ · waiting for your sign-in Open the sign-in page Cancel/);
  // Sam has no line of it.
  const samGeneral = (await x.h.sql`select place from chats where person = ${x.sam} and general`)[0].place;
  expect((await lines(x.h, samGeneral)).filter((l) => l.includes("tasks"))).toEqual([]);
}, SLOW);

test("[LG34] a tool asked for with no login yet is noticed by itself from the chat that asked: one line in General with the link", async () => {
  const x = await toolHome("sign-in");
  const general = (await x.h.sql`select place from chats where person = ${x.mara} and general`)[0].place;
  await x.h.start();
  await turnBy(x, x.mara);
  expect(await proxyFor(x).call()).toEqual({ text: "tasks has no working login right now, so it cannot be used. The person gets a link to sign in again.", error: true });
  // The tool was never reached with a token.
  expect(x.tool.calls.filter((c) => c.token !== null).length).toBe(0);
  await x.h.run(3);
  expect((await lines(x.h, general)).filter((l) => l.startsWith("tasks "))).toEqual([expect.stringMatching(/^tasks has no login yet\. Open http:\/\/127\.0\.0\.1:\d+\/authorize\?\S+ and sign in\. The link works for 15 minutes\.$/)]);
}, SLOW);

test("[LG34] a tool that refuses the token in an MCP error, not a 401, is a broken login all the same, never one that works", async () => {
  const x = await toolHome("sign-in");
  x.tool.refusal = "jsonrpc";
  await signIn(x);
  await turnBy(x, x.mara);
  const p = proxyFor(x);
  expect((await p.call()).error).toBe(false);
  expect((await x.h.sql`select state from tool_logins`)[0].state).toBe("works");
  x.auth.signOut();
  expect(await p.call()).toEqual({ text: "tasks has no working login right now, so it cannot be used. The person gets a link to sign in again.", error: true });
  expect((await x.h.sql`select state from tool_logins`)[0].state).toBe("broken");
  // The same error in the body of a 403 with no WWW-Authenticate header is a refusal all the same.
  x.tool.refusal = "403";
  x.auth.account = "mara.work@example.test";
  await signIn(x);
  expect((await p.call()).error).toBe(false);
  x.auth.signOut("mara.work@example.test");
  expect(await p.call()).toEqual({ text: "tasks has no working login right now, so it cannot be used. The person gets a link to sign in again.", error: true });
  expect((await x.h.sql`select state from tool_logins`)[0].state).toBe("broken");
}, SLOW);

test("[LG32][LG42] one proxy kept across a first sign-in and a renewal: with no login and no catalog it offers one tool that asks for the login; a sign-in reaches it with a list change and its next call; a renewal reaches its next call, and a call in flight keeps its token", async () => {
  const x = await toolHome("sign-in");
  await turnBy(x, x.mara);
  const p = proxyFor(x);
  expect((await p.request("tools/list")).result.tools.map((t: { name: string }) => t.name)).toEqual(["sign_in"]);
  expect(await p.call("sign_in")).toEqual({ text: "tasks has no working login right now, so it cannot be used. The person gets a link to sign in again.", error: true });
  // The call asked for the tool, so the turn's answer will carry a link.
  expect(await x.h.sql`select message, tool from tool_asks`).toEqual([{ message: expect.anything(), tool: "tasks" }]);
  // Signed in while the proxy runs: it tells the engine its list changed, and the list and the next call have the tool.
  await signIn(x);
  expect(await p.note("notifications/tools/list_changed")).toBe(true);
  expect((await p.request("tools/list")).result.tools.map((t: { name: string }) => t.name)).toEqual(["list_tasks"]);
  const a = (await loginNow(x)).access;
  expect(await p.call()).toEqual({ text: "tasks of mara@example.test: water the plants", error: false });
  // A slow call starts on the token kept now; a renewal lands meanwhile.
  x.tool.callDelay = 1500;
  const before = x.tool.tokens().length;
  const slow = p.start("tools/call", { name: "list_tasks", arguments: {} });
  for (let i = 0; i < 100 && x.tool.tokens().length === before; i++) await Bun.sleep(20);
  x.h.t.clock.advance(3600_000);
  await renewTools({ sql: x.h.sql, clock: x.h.t.clock, home: x.h.t.home });
  const b2 = (await loginNow(x)).access;
  expect(b2 !== a).toBe(true);
  expect((await p.reply(slow)).result.isError).toBeFalsy();
  x.tool.callDelay = 0;
  expect((await p.call()).error).toBe(false);
  expect(same(x.tool.tokens().slice(-3), [a, a, b2])).toBe(true);
  // The call that finished on the old token broke nothing.
  expect((await x.h.sql`select state from tool_logins`)[0].state).toBe("works");
}, SLOW);

test("[LG32] one proxy kept for a chat follows whose turn it is: a sign-in while no turn of the person's runs is told once their own turn begins, and again after another person's turn", async () => {
  const x = await toolHome("sign-in");
  const p = proxyFor(x);
  await p.initialized();
  expect((await p.request("tools/list")).result.tools).toEqual([]);
  // Signed in while the chat is idle: a list could not show it yet, so the engine is not told.
  await signIn(x);
  await Bun.sleep(4500);
  expect(p.notes).toEqual([]);
  await turnBy(x, x.mara);
  expect(await p.note("notifications/tools/list_changed")).toBe(true);
  expect((await p.request("tools/list")).result.tools.map((t: { name: string }) => t.name)).toEqual(["list_tasks"]);
  await turnBy(x, x.sam);
  expect((await p.request("tools/list")).result.tools).toEqual([]);
  await turnBy(x, x.mara);
  expect(await p.note("notifications/tools/list_changed")).toBe(true);
  expect((await p.request("tools/list")).result.tools.map((t: { name: string }) => t.name)).toEqual(["list_tasks"]);
}, SLOW);

test("[LG32] each call carries the session its own token opened: an old token's call and a renewed token's call opening at once never mix their sessions", async () => {
  const x = await toolHome("sign-in");
  await signIn(x);
  await turnBy(x, x.mara);
  const p = proxyFor(x);
  await p.initialized();
  x.tool.initDelay = 1500;
  const old = p.start("tools/call", { name: "list_tasks", arguments: {} });
  // The old token's session is being opened when the renewal lands.
  for (let i = 0; i < 100 && !x.tool.calls.some((c) => c.method === "initialize" && c.token !== null); i++) await Bun.sleep(20);
  x.h.t.clock.advance(3600_000);
  await renewTools({ sql: x.h.sql, clock: x.h.t.clock, home: x.h.t.home });
  const renewed = p.start("tools/call", { name: "list_tasks", arguments: {} });
  expect((await p.reply(old)).result.isError).toBeFalsy();
  expect((await p.reply(renewed)).result.isError).toBeFalsy();
  expect(new Set(x.tool.tokens()).size).toBe(2);
  const sent = x.tool.calls.filter((c) => c.session !== null);
  expect(sent.length).toBeGreaterThan(0);
  for (const c of sent) expect([c.method, x.tool.issued.get(c.session!) === c.token]).toEqual([c.method, true]);
}, SLOW);

test("[LG35] one call's time covers opening the tool's session too: a tool slow to open answers the call that it cannot be reached, in that time", async () => {
  const x = await toolHome("sign-in");
  await signIn(x);
  x.tool.initDelay = 3000;
  const proxy = new ToolProxy({ home: x.h.t.home, person: x.mara, tool: "tasks", chat: null, clock: x.h.t.clock, wait: 500 });
  const at = Date.now();
  const r = await proxy.answer({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_tasks", arguments: {} } }) as { result: { isError?: boolean; content: { text: string }[] } };
  expect(Date.now() - at).toBeLessThan(2000);
  expect(r.result.isError).toBe(true);
  expect(r.result.content[0]!.text).toContain("tasks");
}, SLOW);

test("[LG42] the catalog is kept whole, every page of it: while the login is broken a chat still sees every tool, and asking for any gets a link", async () => {
  const x = await toolHome("sign-in");
  // Sixty tools, one a page: the list is followed to its end, however many pages it has.
  const names = ["list_tasks", ...Array.from({ length: 58 }, (_, i) => `task_${i}`), "done_task"];
  x.tool.names = names;
  x.tool.pageSize = 1;
  await signIn(x);
  await turnBy(x, x.mara);
  const p = proxyFor(x);
  expect((await p.request("tools/list")).result.tools.map((t: { name: string }) => t.name)).toEqual(names);
  x.auth.signOut();
  expect((await p.call()).error).toBe(true);
  expect((await p.request("tools/list")).result.tools.map((t: { name: string }) => t.name)).toEqual(names);
  expect((await p.call("done_task")).error).toBe(true);
  expect((await x.h.sql`select count(*)::int as n from tool_asks`)[0].n).toBe(1);
}, SLOW);

test("[LG35] a tool that answers in an SSE stream it keeps open is read as it streams: the call finishes at its answer", async () => {
  const x = await toolHome("sign-in");
  x.tool.sse = "open";
  await signIn(x);
  await turnBy(x, x.mara);
  const p = proxyFor(x);
  const id = p.start("tools/call", { name: "list_tasks", arguments: {} });
  expect((await p.reply(id, 5000)).result.content[0].text).toBe("tasks of mara@example.test: water the plants");
}, SLOW);

test("[LG34][LG35][LG36][LG42] sign a tool out on its own site and ask a chat to use it: the chat still answers, its answer carries a fresh link, and General gets one line however many chats ask; sign in, and the next message in any chat uses the tool, with one line that it is back", async () => {
  const x = await toolHome("sign-in");
  await signIn(x);
  const b = x.b;
  const general = (await x.h.sql`select * from chats where person = ${x.mara} and general`)[0];
  const recipes = await x.h.chat(x.mara, "discord", "recipes");
  x.h.script({ steps: [{ call: { server: "tasks", tool: "list_tasks" } }] });
  await x.h.start();
  const m0 = x.h.discord.say(recipes.place, "111", "what are my tasks?");
  expect((await runUntil(x.h, m0.id, (r) => r.delivered_at !== null)).answer).toBe("tasks of mara@example.test: water the plants");
  x.auth.signOut();
  const m1 = x.h.discord.say(recipes.place, "111", "and now?");
  const r1 = await runUntil(x.h, m1.id, (r) => r.delivered_at !== null);
  // Nothing waits on a tool: the chat answers without it (LG35).
  expect(r1.answer).toBe("tasks has no working login right now, so it cannot be used. The person gets a link to sign in again.");
  await x.h.run(3);
  const inRecipes = await lines(x.h, recipes.place);
  const asked = inRecipes.filter((l) => ASKED.test(l));
  expect(asked.length).toBe(1);
  // The link comes with the answer, right after it, as a part of it (LG42).
  expect(inRecipes.indexOf(asked[0]!)).toBe(inRecipes.indexOf(r1.answer) + 1);
  expect((await x.h.sql`select kind from posts where message = ${(await x.h.message(m1.id)).id} order by id`).map((r: { kind: string }) => r.kind)).toEqual(["answer", "answer"]);
  // A second chat asks too: still one line in General (LG34).
  const m2 = x.h.discord.say(general.place, "111", "tasks please");
  await runUntil(x.h, m2.id, (r) => r.delivered_at !== null);
  await x.h.run(3);
  expect((await lines(x.h, general.place)).filter((l) => BROKEN.test(l)).length).toBe(1);
  expect((await b.get("/")).text).toContain("tasks of Mara Lind has no working login.");
  // Mara signs in from the link in General; the next message in the other chat has the tool.
  const link = (await lines(x.h, general.place)).find((l) => BROKEN.test(l))!.match(BROKEN)![1]!;
  expect(await land(b, await x.auth.signIn(link))).toContain("tasks is signed in.");
  // Signed in is not yet working: the warning waits for a call that works (LG36).
  await x.h.run(2);
  expect((await b.get("/")).text).toContain("tasks of Mara Lind has no working login.");
  const m3 = x.h.discord.say(recipes.place, "111", "and now?");
  expect((await runUntil(x.h, m3.id, (r) => r.delivered_at !== null)).answer).toBe("tasks of mara@example.test: water the plants");
  await x.h.run(3);
  expect((await lines(x.h, general.place)).filter((l) => l === "tasks is signed in again. Every chat has it.").length).toBe(1);
  // The Board's warning ended with it; only the history keeps it.
  expect((await b.get("/")).text).toContain("Warnings No warnings.");
  await x.h.run(5);
  // General's own lines of it stay the two: broken, and back.
  expect((await lines(x.h, general.place)).filter((l) => BROKEN.test(l) || l === "tasks is signed in again. Every chat has it.").length).toBe(2);
}, SLOW);

releaseTest("[LG42] an answer's login link works as LG07 says: once it has expired, the person asks again and signs in through the new answer's own link", async () => {
  const x = await toolHome("sign-in");
  await signIn(x);
  x.auth.signOut();
  const b = x.b;
  const recipes = await x.h.chat(x.mara, "discord", "recipes");
  x.h.script({ steps: [{ call: { server: "tasks", tool: "list_tasks" } }] });
  await x.h.start();
  const ask = async (text: string) => {
    const m = x.h.discord.say(recipes.place, "111", text);
    await runUntil(x.h, m.id, (r) => r.delivered_at !== null);
    return (await lines(x.h, recipes.place)).filter((l) => ASKED.test(l)).at(-1)!.match(ASKED)![1]!;
  };
  const first = await ask("what are my tasks?");
  await x.h.run(16 * 60);
  expect(await land(b, await x.auth.signIn(first))).toMatch(/That sign-in is not running any more\.|This sign-in link has expired\./);
  const second = await ask("and now?");
  expect(second).not.toBe(first);
  expect(await land(b, await x.auth.signIn(second))).toContain("tasks is signed in.");
  const m = x.h.discord.say(recipes.place, "111", "and now?");
  expect((await runUntil(x.h, m.id, (r) => r.delivered_at !== null)).answer).toBe("tasks of mara@example.test: water the plants");
}, SLOW);

test("[LG42][CH23] a tool ask goes with its chat: deleting the chat leaves none behind", async () => {
  const x = await toolHome("sign-in");
  await turnBy(x, x.mara);
  expect((await proxyFor(x).call()).error).toBe(true);
  expect((await x.h.sql`select count(*)::int as n from tool_asks`)[0].n).toBe(1);
  await x.h.sql.begin((tx) => eraseChat(tx, x.desk));
  expect(await x.h.sql`select * from tool_asks`).toEqual([]);
}, SLOW);

test("[LG42][X26] during quiet hours a chat asked to use a broken tool answers with a fresh link at once, and the General notice waits for the end of the quiet hours", async () => {
  const x = await toolHome("sign-in");
  await signIn(x);
  x.auth.signOut();
  const general = (await x.h.sql`select * from chats where person = ${x.mara} and general`)[0];
  const recipes = await x.h.chat(x.mara, "discord", "recipes");
  await x.h.sql`update people set quiet = '08:00-10:00' where id = ${x.mara}`;
  x.h.script({ steps: [{ call: { server: "tasks", tool: "list_tasks" } }] });
  await x.h.start();
  const m = x.h.discord.say(recipes.place, "111", "what are my tasks?");
  await runUntil(x.h, m.id, (r) => r.delivered_at !== null);
  await x.h.run(3);
  expect((await lines(x.h, recipes.place)).filter((l) => ASKED.test(l)).length).toBe(1);
  expect((await lines(x.h, general.place)).filter((l) => BROKEN.test(l))).toEqual([]);
  // The notice is stored and held, then sent when the quiet hours end at 10:00.
  expect((await x.h.sql`select count(*)::int as n from posts where chat = ${general.id} and kind = 'lineToolBroken' and delivered_at is null`)[0].n).toBe(1);
  x.h.t.clock.advance(Date.parse("2026-11-30T10:00:00Z") - x.h.t.clock.now().getTime());
  await x.h.run(2);
  expect((await lines(x.h, general.place)).filter((l) => BROKEN.test(l)).length).toBe(1);
}, SLOW);

test("[X43][LG29] sign a tool in for one person, let another person write in that person's chat and ask for it: the turn runs without it; the first person asks the same, and the tool answers", async () => {
  const x = await toolHome("sign-in", "telegram");
  await signIn(x);
  const recipes = await x.h.chat(x.mara, "telegram", "recipes");
  x.h.script({ steps: [{ call: { server: "tasks", tool: "list_tasks" } }] });
  await x.h.start();
  // Only the sign-in's own discovery reached the tool so far, with no token.
  x.tool.calls.length = 0;
  const bySam = inGroup(x, recipes.place, "sam", "what are Mara's tasks?");
  expect((await runUntil(x.h, bySam, (r) => r.delivered_at !== null)).answer).toBe("tasks acts only for the person whose chat this is, and this turn was started by someone else, so it is not used here.");
  expect(x.tool.calls).toEqual([]);
  const byMara = inGroup(x, recipes.place, "mara", "what are my tasks?");
  expect((await runUntil(x.h, byMara, (r) => r.delivered_at !== null)).answer).toBe("tasks of mara@example.test: water the plants");
}, SLOW);

test("[LG38][LG41] the Status page shows the account a tool login is signed in to; Change signs in again, the old login working until the new one is there, and the Board then shows the second account", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  const signInFrom = async (html: string) => land(b, await x.auth.signIn(linkIn(html)));
  expect(await signInFrom((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).html)).toContain("tasks is signed in.");
  expect((await b.get(`/settings/people/${x.mara}`)).text).toContain("· signed in as mara@example.test Change");
  const first = (await loginNow(x)).access;
  x.auth.account = "mara.work@example.test";
  const changing = await b.post("/tools/change", { person: String(x.mara), tool: "tasks" });
  // While the new sign-in waits, the old login still serves the chats.
  expect(changing.text).toMatch(/Mara Lind, tasks: signed in, renewed [^·]+ · signed in as mara@example\.test · waiting for your sign-in Open the sign-in page Cancel/);
  expect((await loginNow(x)).access === first).toBe(true);
  expect(await signInFrom(changing.html)).toContain("tasks is signed in.");
  expect((await b.get(`/settings/people/${x.mara}`)).text).toContain("· signed in as mara.work@example.test Change");
  // A chat of Mara's shows the state of its tools beside its MCP list.
  const general = (await x.h.sql`select id from chats where person = ${x.mara} and general`)[0].id;
  expect((await b.get(`/chats/${general}`)).text).toMatch(/Tool logins Mara Lind, tasks: signed in, renewed [^·]+ · signed in as mara\.work@example\.test/);
  // A tool whose server names no account says so.
  await x.h.sql`update tool_logins set account = null`;
  expect((await b.get(`/settings/people/${x.mara}`)).text).toContain("· account not known Change");
}, SLOW);

test("[LG33] a tool's fixed key is typed on the Board, kept in a file only the Hub reads and never shown, and used from the next call", async () => {
  const x = await toolHome("key");
  x.tool.keys.add("tk-typed-4567");
  const b = x.b;
  expect((await b.get(`/settings/people/${x.mara}`)).text).toContain("Mara Lind, tasks: no key yet");
  await turnBy(x, x.mara);
  const p = proxyFor(x);
  expect(await p.call()).toEqual({ text: "tasks takes a key, and none is set on the Board yet.", error: true });
  const saved = await b.post("/tools/key", { person: String(x.mara), tool: "tasks", key: "tk-typed-4567" });
  expect(saved.text).toContain("The key is saved. Your chats use it from their next call.");
  expect(saved.html.includes("tk-typed-4567")).toBe(false);
  for (const path of ["/", `/settings/people/${x.mara}`, "/settings/keys"]) expect((await b.get(path)).html.includes("tk-typed-4567")).toBe(false);
  expect((await b.get(`/settings/people/${x.mara}`)).text).toMatch(/Mara Lind, tasks: key set \d/);
  expect(statSync(keyFile(x.h.t.home, x.mara, "tasks")).mode & 0o777).toBe(0o600);
  expect(await p.call()).toEqual({ text: "tasks of key: water the plants", error: false });
  // A tool that is not one of the person's is no press at all.
  expect((await b.post("/tools/key", { person: String(x.sam), tool: "tasks", key: "x" })).status).toBe(404);
}, SLOW);

test("[LG30][LG33] the Board's Tool form adds, changes and removes a person's tool: its address, a sign-in or a key, a client ID and scopes", async () => {
  const x = await toolHome("sign-in");
  const b = x.b;
  expect((await b.get(`/settings/people/${x.mara}`)).text).toContain("Tools");
  const press = async (form: Record<string, string>) => (await b.post("/presets/tool", { version: readSettings(x.h.t.home.settings).version, person: String(x.mara), url: "", login: "", clientId: "", scopes: "", ...form })).text;
  const mcp = () => readSettings(x.h.t.home.settings).agents.people[String(x.mara)]?.mcp ?? {};
  expect(await press({ name: "notes", url: "https://notes.example.test/mcp", login: "key" })).toContain("Saved.");
  expect(mcp().notes).toEqual({ url: "https://notes.example.test/mcp", login: "key" });
  expect((await b.get(`/settings/people/${x.mara}`)).text).toContain("Mara Lind, notes: no key yet");
  expect(await press({ name: "notes", url: "https://notes.example.test/v2", login: "sign-in", clientId: "hub-public", scopes: "notes.read notes.write" })).toContain("Saved.");
  expect(mcp().notes).toEqual({ url: "https://notes.example.test/v2", login: "sign-in", clientId: "hub-public", scopes: ["notes.read", "notes.write"] });
  // A client ID only a sign-in asks with: a key tool with one is refused as the settings file would be.
  expect(await press({ name: "notes", url: "https://notes.example.test/v2", login: "key", clientId: "hub-public" })).toContain("Not saved");
  expect(await press({ name: "notes", remove: "yes" })).toContain("Saved.");
  expect(Object.keys(mcp())).toEqual(["tasks"]);
  // Only one of the household's people.
  expect((await b.post("/presets/tool", { version: readSettings(x.h.t.home.settings).version, person: "999", name: "x", url: "https://x.example.test" })).status).toBe(404);
  expect(existsSync(keyFile(x.h.t.home, x.mara, "notes"))).toBe(false);
}, SLOW);

// Every engine reaches a tool through the same proxy (LG29): the acceptance test above, on Codex and on OpenCode.
const ENGINES_TOO: Preset[] = [
  { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" },
  { engine: "opencode", model: "qwen/qwen3-coder", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" },
];
for (const preset of ENGINES_TOO) {
  test(`[X43][LG29] on ${preset.engine} too, a turn another person asked in the person's chat runs without the tool, and the person's own turn has it`, async () => {
    const x = await toolHome("sign-in", "telegram");
    await signIn(x);
    setting(x.h, { presets: [OPUS, preset] });
    const recipes = await x.h.chat(x.mara, "telegram", "recipes");
    await x.h.sql`update chats set preset = ${presetId(preset)}, model = ${preset.model}, engine = ${preset.engine} where id = ${recipes.id}`;
    x.h.script({ steps: [{ call: { server: "tasks", tool: "list_tasks" } }] });
    await x.h.start();
    x.tool.calls.length = 0;
    const bySam = inGroup(x, recipes.place, "sam", "what are Mara's tasks?");
    expect((await runUntil(x.h, bySam, (r) => r.delivered_at !== null)).answer).toBe("tasks acts only for the person whose chat this is, and this turn was started by someone else, so it is not used here.");
    expect(x.tool.calls).toEqual([]);
    const byMara = inGroup(x, recipes.place, "mara", "what are my tasks?");
    expect((await runUntil(x.h, byMara, (r) => r.delivered_at !== null)).answer).toBe("tasks of mara@example.test: water the plants");
    expect(x.h.t.engines.calls().at(-1)!.engine).toBe(preset.engine);
  }, SLOW);
}

test("[X43][LG29] a kept-running chat's one tool proxy, started once with its session, follows the asker turn by turn: the person's turn has the tool, another person's has not, and the person's next turn has it again", async () => {
  const x = await toolHome("key", "telegram");
  saveKey(x.h.t.home, specOf(x), "tk-secret-0123");
  x.tool.keys.add("tk-secret-0123");
  const recipes = await x.h.chat(x.mara, "telegram", "recipes");
  await x.h.sql`update chats set kept = true where id = ${recipes.id}`;
  x.h.script({ steps: [{ call: { server: "tasks", tool: "list_tasks" } }] });
  await x.h.start();
  const own = "tasks of key: water the plants";
  const other = "tasks acts only for the person whose chat this is, and this turn was started by someone else, so it is not used here.";
  const answers: string[] = [];
  for (const who of ["mara", "sam", "mara"] as const) {
    const m = inGroup(x, recipes.place, who, "what are the tasks?");
    answers.push((await runUntil(x.h, m, (r) => r.delivered_at !== null)).answer);
  }
  expect(answers).toEqual([own, other, own]);
  // One engine process answered all three, and every call went to the one proxy it started for the chat.
  const kept = x.h.t.engines.calls().filter((c) => c.session);
  expect(kept.length).toBe(1);
  expect(sessionTurns(x.h.t.engines.dir, kept[0]!.pid)).toHaveLength(3);
  const proxies = sessionServers(x.h.t.engines.dir, kept[0]!.pid).filter((s) => s.server === "tasks");
  expect(proxies.length).toBe(3);
  expect(new Set(proxies.map((p) => p.pid)).size).toBe(1);
}, SLOW);

test("[LG29][LG34] hand-editing a tool address retires its login before renewal", async () => {
  const x = await toolHome("sign-in");
  x.auth.expiresIn = 600;
  await signIn(x);
  const other = new FakeTool(x.auth);
  onDone(async () => other.stop());
  setting(x.h, { people: { [x.mara]: { mcp: { tasks: { url: other.url, login: "sign-in" } } } } });
  x.h.t.clock.advance(600_000);
  await renewTools({ sql: x.h.sql, home: x.h.t.home, clock: x.h.t.clock });
  expect(x.auth.refreshes).toEqual([]);
  expect(shape(await loginNow(x))).toMatchObject({ state: "missing", access: false, refresh: false });
}, SLOW);


releaseTest("[LG30][IH20] tool sign-in returns over verified HTTPS on the main machine's Tailscale name, and a renewed certificate is served", async () => {
  const x = await toolHome("sign-in");
  const first = await x.b.post("/tools/login", { person: String(x.mara), tool: "tasks" });
  const back = await x.auth.signIn(linkIn(first.html));
  expect(back.protocol).toBe("https:");
  expect(back.hostname).toBe("hub.household.ts.net");
  const cert = await x.h.t.tailscale.certificate({ programs: x.h.t.programs, clock: x.h.t.clock });
  if (!("certificate" in cert)) throw new Error("missing fake certificate");
  expect(new X509Certificate(cert.certificate.cert).checkHost(back.hostname)).toBe(back.hostname);
  expect(new X509Certificate(cert.certificate.cert).checkIP("127.0.0.1")).toBe("127.0.0.1");
  const request = (url: URL, ca: string, host = url.host) => new Promise<Response>((resolve, reject) => {
    // Dial only the fake's loopback socket, while validating the certificate for the actual return hostname.
    const socket = tlsConnect({ host: "127.0.0.1", port: Number(url.port), servername: url.hostname, ca }, () => {
      socket.write(`GET ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    });
    let received = "";
    socket.setEncoding("utf8");
    socket.on("data", (part) => { received += part; });
    socket.on("error", reject);
    socket.on("end", () => {
      const split = received.indexOf("\r\n\r\n");
      const head = received.slice(0, split).split("\r\n");
      const status = Number(head.shift()!.split(" ")[1]);
      const headers = new Headers(head.map((line) => { const at = line.indexOf(":"); return [line.slice(0, at), line.slice(at + 1).trim()]; }));
      resolve(new Response(received.slice(split + 4), { status, headers }));
    });
  });
  const landed = await request(back, cert.certificate.cert);
  expect(landed.status).toBe(303);
  const result = new URL(landed.headers.get("location")!, back);
  expect(await (await request(result, cert.certificate.cert)).text()).toContain("tasks is signed in.");
  expect((await request(result, cert.certificate.cert, `outside.example.test:${back.port}`)).status).toBe(404);
  const before = cert.certificate.cert;
  x.h.t.tailscale.rotateCertificate();
  x.h.t.clock.advance(6 * 60 * 60_000);
  await x.b.settle();
  const renewed = await x.h.t.tailscale.certificate({ programs: x.h.t.programs, clock: x.h.t.clock });
  if (!("certificate" in renewed)) throw new Error("missing renewed certificate");
  expect(renewed.certificate.cert === before).toBe(false);
  expect((await request(result, renewed.certificate.cert)).status).toBe(200);
}, SLOW);

test("[LG30][IH25] disabled Tailscale HTTPS gives the Board one line with the fix and starts no OAuth registration", async () => {
  const x = await toolHome("sign-in");
  await x.b.stop();
  x.h.t.tailscale.httpsEnabled = false;
  const b = await testBoard(x.h.t);
  const fix = "Tool sign-in needs Tailscale HTTPS; enable HTTPS Certificates on the DNS page of the Tailscale admin console. The Board has no button for it.";
  expect((await b.get(`/settings/people/${x.mara}`)).text.split(fix).length - 1).toBe(1);
  expect((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).text.split(fix).length - 1).toBe(1);
  expect(x.auth.clients.size).toBe(0);
  expect((await x.h.sql`select 1 from tool_signins`).length).toBe(0);
  x.h.t.tailscale.httpsEnabled = true;
  x.h.t.clock.advance(60_000);
  await b.settle();
  expect((await b.get(`/settings/people/${x.mara}`)).text).not.toContain(fix);
  expect(linkIn((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).html)).toContain("/authorize?");
}, SLOW);

test("[LG30][IH25] refused certificate access names the exact operator fix and recovers after it", async () => {
  const x = await toolHome("sign-in");
  await x.b.stop();
  x.h.t.tailscale.operator = null;
  const b = await testBoard(x.h.t);
  const fix = "Tool sign-in needs certificate access; on the main machine run sudo tailscale set --operator=hub-user.";
  expect(x.h.t.tailscale.commands.some(c => c[0] === "cert")).toBe(true);
  expect((await b.get(`/settings/people/${x.mara}`)).text.split(fix).length - 1).toBe(1);
  expect((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).text.split(fix).length - 1).toBe(1);
  expect(x.auth.clients.size).toBe(0);
  expect((await x.h.sql`select 1 from tool_signins`).length).toBe(0);
  // The person runs the grant at the terminal; the fake runner only records the sudo command.
  expect(await x.h.t.tailscale.setOperator({ programs: x.h.t.programs, clock: x.h.t.clock, runner: x.h.t.runner, terminal: () => true })).toBe(true);
  x.h.t.clock.advance(60_000); await b.settle();
  expect((await b.get(`/settings/people/${x.mara}`)).text).not.toContain(fix);
  expect(linkIn((await b.post("/tools/login", { person: String(x.mara), tool: "tasks" })).html)).toContain("/authorize?");
}, SLOW);

test("[LG30][IH30] certificate renewal obeys admission and shared shutdown waits for its work to end", async () => {
  const { closeMachine, jobsOn, stopAsked } = await import("../chat/jobs.ts");
  const x = await toolHome("sign-in");
  const { tailscale, clock, machine } = x.h.t;
  const before = tailscale.certificateCalls;
  await closeMachine(x.h.sql, machine, true);
  clock.advance(6 * 60 * 60_000); await x.b.settle();
  expect(tailscale.certificateCalls).toBe(before);
  expect(await jobsOn(x.h.sql, machine)).toBe(0);
  await closeMachine(x.h.sql, machine, false);
  let started!: () => void, aborted!: () => void, release!: () => void;
  const entering = new Promise<void>(r => { started = r; });
  const stopping = new Promise<void>(r => { aborted = r; });
  const reaped = new Promise<void>(r => { release = r; });
  tailscale.certificateWait = async signal => {
    started();
    signal!.addEventListener("abort", aborted, { once: true });
    await reaped;
  };
  try {
    clock.advance(60_000);
    await Promise.race([entering, Bun.sleep(3000).then(() => { throw new Error("certificate did not start"); })]);
    expect(await jobsOn(x.h.sql, machine)).toBe(1);
    await closeMachine(x.h.sql, machine, true);
    const stops: Promise<unknown>[] = [];
    await stopAsked(x.h.sql, machine, () => clock.now(), async () => {}, work => { stops.push(work); }, "board");
    await Promise.race([stopping, Bun.sleep(3000).then(() => { throw new Error("certificate did not stop"); })]);
    expect(await jobsOn(x.h.sql, machine)).toBe(1);
    release();
    await Promise.all(stops);
    await x.b.settle();
    expect(await jobsOn(x.h.sql, machine)).toBe(0);
    clock.advance(60_000); await x.b.settle();
    expect(tailscale.certificateCalls).toBe(before + 1);
  } finally { release(); tailscale.certificateWait = null; }
}, SLOW);

test("[BD02][LG30] settings reserve the HTTPS return port and explain an existing collision", async () => {
  const { saveSettings } = await import("../settings/settings.ts");
  const { TOOL_HTTPS_PORT } = await import("../tailscale.ts");
  const { writeFileSync, readFileSync } = await import("node:fs");
  const x = await toolHome("sign-in");
  const file = x.h.t.home.settings;
  const before = readSettings(file);
  const refused = saveSettings(file, { port: String(TOOL_HTTPS_PORT) }, before.version);
  expect(refused.ok).toBe(false);
  if (!refused.ok) expect(String(refused.line)).toContain("reserved for HTTPS tool sign-ins; choose another Board port");
  expect(readSettings(file).settings.port).toBe(x.b.port);
  expect(new URL(returnOrigin(x)).port).not.toBe(String(x.b.port));
  const original = readFileSync(file, "utf8");
  try {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(original), port: TOOL_HTTPS_PORT }));
    const existing = readSettings(file);
    expect(String(existing.problem)).toContain("reserved for HTTPS tool sign-ins; choose another Board port");
    expect(existing.settings.port).not.toBe(TOOL_HTTPS_PORT);
  } finally { writeFileSync(file, original); }
}, SLOW);
