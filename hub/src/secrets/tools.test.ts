import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mcpFor, type McpEntry } from "../engines/driver.ts";
import { readSettings } from "../settings/settings.ts";
import { CLI, doneAll, onDone } from "../test-home.ts";
import { BUN_SEALED } from "../bun-run.ts";
import { chatHome, setting, type ChatHome } from "../chat/test-chats.ts";
import { testBoard, type TestBoard } from "../board/test-board.ts";
import { markWorks, readTokens, renewTools, signedIn, toolLogins } from "../tools/logins.ts";
import { ProxySession } from "../tools/test-proxy.ts";
import { FakeAuth, FakeTool } from "../tools/test-tool.ts";
import { answer, HUB_TOOLS } from "../mcp/server.ts";
import { CHAT_TOOLS } from "../mcp/chat-tools.ts";
import { WORKER_TOOL } from "../workers/tool.ts";
import { MESSAGE_TOOL } from "../messages/tool.ts";
import { COUNCIL_TOOL } from "../councils/tool.ts";
import { MAIL_TOOL } from "../mail/tool.ts";
import { SECRET_TOOL } from "./chat.ts";
import { twoMachines } from "../machines/test-machines.ts";
import { copiesOf, holds, madeUp } from "./test-secrets.ts";
import { heldHere } from "./store.ts";
import { line } from "../text/catalog.ts";

// Page 219 with a person's tools: a tool's fixed key typed on the Board into the store, reaching the tool only through
// the Hub's proxy in that person's own turns (SE21 SE10); a tool login, the tool's own sign-in, whose tokens only the
// store holds, with its verifier and client secret while it is on its way (SE07 SE04); and the Hub's MCP tools, none of
// which sets a secret (SE08). No assertion hands a value to `expect`.

afterEach(doneAll, 60_000);

const SLOW = 120_000;

interface ToolHome { h: ChatHome; b: TestBoard; auth: FakeAuth; tool: FakeTool; mara: number; sam: number; desk: number }

async function toolHome(login: "sign-in" | "key"): Promise<ToolHome> {
  const h = await chatHome();
  const auth = new FakeAuth();
  const tool = new FakeTool(login === "sign-in" ? auth : null);
  onDone(async () => { tool.stop(); auth.stop(); });
  const { id: mara } = await h.person("Mara Lind", { discord: "111" });
  const { id: sam } = await h.person("Sam Okafor", { discord: "222" });
  setting(h, { otherNames: ["hub.tail.test"], people: { [String(mara)]: { mcp: { tasks: { url: tool.url, login } } } } });
  const desk = await h.chat(mara, "discord", "desk");
  return { h, b: await testBoard(h.t), auth, tool, mara: Number(mara), sam: Number(sam), desk: Number(desk.id) };
}

/** A turn of Mara's chat asked by `asker`, as the turn loop has it while it runs. */
async function turnBy(x: ToolHome, asker: number): Promise<void> {
  await x.h.sql`update turn_records set decided = 'answered' where chat = ${x.desk} and decided is null`;
  const at = x.h.t.clock.now();
  const [m] = await x.h.sql`insert into messages (chat, platform_id, kind, person, text, received_at, outcome) values (${x.desk}, ${`t-${Math.random()}`}, 'person', ${asker}, 'tasks?', ${at}, 'stopped') returning id`;
  await x.h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder) values ('message', ${m.id}, ${x.desk}, 'elsewhere', ${at}, ${{ engine: "claude-code" }}, 'test', 'test', 'kept')`;
}

/** The MCP list the engine of Mara's chat is handed, a session kept running whose turns carry its folder: what the person's MCP file names. */
function listFor(x: ToolHome): McpEntry[] {
  const list = mcpFor({ home: x.h.t.home, programs: x.h.t.programs, hub: { bun: process.execPath, cli: CLI } }, { vault: "/nowhere/vault", chat: x.desk, person: String(x.mara) }, join(x.h.t.work, "kept"));
  if ("refused" in list) throw new Error(list.refused);
  return list;
}

test("[SE21][SE10] a tool's fixed key is typed on the Board into the store; the person's MCP list names only the tool, and the key reaches the tool only in that person's own turns", async () => {
  const x = await toolHome("key");
  const key = madeUp("tk-");
  x.tool.keys.add(key);
  const set = await x.b.post("/secrets/set", { name: `tool-keys/${x.mara}/tasks`, value: key });
  expect(set.text).toContain("Saved the tasks key");
  // Held in the store, in its one file there, and listed as Mara's, typed on the Board.
  expect(holds(join(x.h.t.home.secrets, "tool-keys", String(x.mara), "tasks"), key)).toBe(true);
  expect((await x.h.sql`select holder, set_by from secrets where name = ${`tool-keys/${x.mara}/tasks`}`)[0]).toEqual({ holder: x.h.t.machine, set_by: "board" });
  expect((await x.b.get("/secrets")).text).toContain(`tasks key · Mara Lind · on ${x.h.t.machine} · Set`);
  // The MCP list names the tool, through the Hub's proxy, never its key or address (SE21).
  const list = listFor(x);
  expect(list.find((e) => e.name === "tasks")!.args).toEqual([...BUN_SEALED, CLI, "tool", "--home", x.h.t.home.root, "--name", "tasks", "--person", String(x.mara), "--chat", String(x.desk), "--folder", join(x.h.t.work, "kept")]);
  expect(JSON.stringify(list).includes(key)).toBe(false);
  expect(readFileSync(x.h.t.home.settings, "utf8").includes(key)).toBe(false);
  // Mara's own turn: the proxy adds her key. A turn Sam asked: the tool hears nothing (SE10 X43).
  const entry = list.find((e) => e.name === "tasks")!;
  await turnBy(x, x.mara);
  const own = new ProxySession(x.h.t, entry);
  onDone(() => own.close());
  expect((await own.call()).error).toBe(false);
  expect(x.tool.calls.filter((c) => c.token === key).length).toBeGreaterThan(0);
  const heard = x.tool.calls.length;
  await turnBy(x, x.sam);
  const other = new ProxySession(x.h.t, entry);
  onDone(() => other.close());
  expect((await other.call()).error).toBe(true);
  expect(x.tool.calls.length).toBe(heard);
}, SLOW);

/** The sign-ins of Mara's tasks on their way, as the store holds them: each one's file, and its row in the list. */
async function signInsHeld(x: ToolHome): Promise<{ files: string[]; rows: string[] }> {
  const dir = join(x.h.t.home.secrets, "signins", String(x.mara), "tasks");
  return {
    files: existsSync(dir) ? readdirSync(dir) : [],
    rows: (await x.h.sql`select name from secrets where name like 'signins/%' order by name`).map((r: any) => r.name.split("/").at(-1)),
  };
}

/** Log in pressed on the Board: the link to the tool's own sign-in. */
async function logIn(x: ToolHome): Promise<string> {
  const pressed = await x.b.post("/tools/login", { person: String(x.mara), tool: "tasks" });
  // The page's part for tools: a mailbox's part beside it does take an app password (ML02).
  const tools = /<section class="sgrp" id="tools">[\s\S]*?<\/section>/.exec(pressed.html)![0];
  expect(tools).not.toContain('type="password"');
  return pressed.html.match(/href="([^"]+authorize[^"]+)"/)![1]!.replace(/&amp;/g, "&");
}

test("[SE07][SE04] a tool login is the tool's own sign-in from a link, with no field for a password; while it is on its way its verifier and client secret are in the store, listed, and nowhere else; they go when it ends, signed in, cancelled or expired", async () => {
  const x = await toolHome("sign-in");
  x.auth.secret = madeUp("cs-");
  // The Board offers Log in, which gives the tool's own sign-in page: nothing asks for a password (SE07).
  expect((await x.b.get("/")).html).not.toContain('type="password"');
  const link = await logIn(x);
  expect(link.startsWith(x.auth.url)).toBe(true);
  // On its way: one file in the store with its verifier and the client secret, one row in the list, nothing elsewhere.
  const open = await signInsHeld(x);
  expect([open.files.length, open.rows]).toEqual([1, open.files]);
  const held = JSON.parse(readFileSync(join(x.h.t.home.secrets, "signins", String(x.mara), "tasks", open.files[0]!), "utf8")) as { verifier: string; clientSecret: string };
  expect([held.verifier.length >= 43, held.clientSecret === x.auth.secret]).toEqual([true, true]);
  const signInFile = join(x.h.t.home.secrets, "signins", String(x.mara), "tasks", open.files[0]!);
  expect(await copiesOf(x.h.t.root, [x.h.t.home], x.h.sql, held.verifier, [signInFile])).toEqual([]);
  expect(await copiesOf(x.h.t.root, [x.h.t.home], x.h.sql, held.clientSecret, [signInFile])).toEqual([]);
  expect((await x.b.get("/secrets")).text).toMatch(new RegExp(`Pending tasks sign-in · Mara Lind · on ${x.h.t.machine} · Set .+ by sign-in`));
  // Signed in: the tokens go into the store, and the sign-in's file and row go.
  const back = await x.auth.signIn(link);
  const read = readSettings(x.h.t.home.settings);
  expect(String(await signedIn(x.h.sql, x.h.t.home, read, x.h.t.clock, back.searchParams.get("state")!, back.searchParams.get("code")))).toBe(line("toolSignedIn", { tool: "tasks" }));
  expect(await signInsHeld(x)).toEqual({ files: [], rows: [] });
  const tokens = readTokens(x.h.t.home, x.mara, "tasks")!;
  expect(x.auth.valid.get(tokens.access)).toBe("mara@example.test");
  // Listed by the account the sign-in used (SE12 LG41), and no copy of a token or of the sign-in anywhere else (SE04).
  expect((await x.h.sql`select set_by from secrets where name = ${`tool-logins/${x.mara}/tasks`}`)[0].set_by).toBe("account:mara@example.test");
  // The login's tokens and the client secret its renewal needs are in its one file; the verifier is nowhere.
  const loginFile = join(x.h.t.home.secrets, "tool-logins", String(x.mara), "tasks");
  for (const v of [tokens.access, tokens.refresh ?? tokens.access, held.clientSecret]) expect(await copiesOf(x.h.t.root, [x.h.t.home], x.h.sql, v, [loginFile])).toEqual([]);
  expect(await copiesOf(x.h.t.root, [x.h.t.home], x.h.sql, held.verifier)).toEqual([]);
  // Cancelled: Cancel on the Board takes the file with it.
  await logIn(x);
  expect((await signInsHeld(x)).files.length).toBe(1);
  await x.b.post("/tools/cancel", { person: String(x.mara), tool: "tasks" });
  expect(await signInsHeld(x)).toEqual({ files: [], rows: [] });
  // Expired: past Login link life, the main machine's tick deletes it, file and row.
  await logIn(x);
  expect((await signInsHeld(x)).files.length).toBe(1);
  x.h.t.clock.advance((read.settings.loginLinkLife + 1) * 60_000);
  await toolLogins({ sql: x.h.sql, clock: x.h.t.clock, machine: x.h.t.machine, home: x.h.t.home, apps: {} });
  expect(await signInsHeld(x)).toEqual({ files: [], rows: [] });
}, SLOW);

test("[SE15] a tool login removed on the Board while its renewal is on its way stays removed: the renewal's tokens are never written back", async () => {
  const x = await toolHome("sign-in");
  const back = await x.auth.signIn(await logIn(x));
  const read = readSettings(x.h.t.home.settings);
  expect(String(await signedIn(x.h.sql, x.h.t.home, read, x.h.t.clock, back.searchParams.get("state")!, back.searchParams.get("code")))).toBe(line("toolSignedIn", { tool: "tasks" }));
  // Due for renewal, and the tool's token server slow to answer.
  x.h.t.clock.advance(3600_000);
  x.auth.tokenDelay = 1500;
  const asked = x.auth.tokenForms.length;
  const renewal = renewTools({ sql: x.h.sql, clock: x.h.t.clock, home: x.h.t.home });
  // Removed while the tool's token server holds the renewal's request, before it answers.
  for (let i = 0; i < 100 && x.auth.tokenForms.length === asked; i++) await Bun.sleep(20);
  expect([x.auth.tokenForms.length, x.auth.refreshes.length]).toEqual([asked + 1, 0]);
  expect((await x.b.post("/secrets/remove", { name: `tool-logins/${x.mara}/tasks`, yes: "yes" })).text).toContain("Removed the tasks account");
  await renewal;
  expect(x.auth.refreshes.length).toBe(1);
  expect(readTokens(x.h.t.home, x.mara, "tasks") === null).toBe(true);
  expect((await x.h.sql`select state from tool_logins`)[0].state).toBe("missing");
  expect((await x.b.get("/secrets")).text).toContain(`tasks account · Mara Lind · on ${x.h.t.machine} · Not set`);
}, SLOW);

test("[SE12][SE15] a tool login retired by a change of its tool's address while its renewal is on its way stays not set: the renewal's tokens are never written back, and a call that ends late makes it work no more", async () => {
  const x = await toolHome("sign-in");
  const back = await x.auth.signIn(await logIn(x));
  const read = readSettings(x.h.t.home.settings);
  expect(String(await signedIn(x.h.sql, x.h.t.home, read, x.h.t.clock, back.searchParams.get("state")!, back.searchParams.get("code")))).toBe(line("toolSignedIn", { tool: "tasks" }));
  const version = Number((await x.h.sql`select version from tool_logins`)[0].version);
  x.h.t.clock.advance(3600_000);
  x.auth.tokenDelay = 1500;
  const asked = x.auth.tokenForms.length;
  const renewal = renewTools({ sql: x.h.sql, clock: x.h.t.clock, home: x.h.t.home });
  // The tool's address changes on the Board while its token server holds the renewal's request.
  for (let i = 0; i < 100 && x.auth.tokenForms.length === asked; i++) await Bun.sleep(20);
  expect([x.auth.tokenForms.length, x.auth.refreshes.length]).toEqual([asked + 1, 0]);
  const moved = new FakeTool(x.auth);
  onDone(async () => moved.stop());
  const saved = await x.b.post("/presets/tool", { version: readSettings(x.h.t.home.settings).version, person: String(x.mara), name: "tasks", url: moved.url, login: "sign-in", clientId: "", scopes: "" });
  expect(saved.text).toContain(line("settingsSaved"));
  await renewal;
  expect(x.auth.refreshes.length).toBe(1);
  expect(readTokens(x.h.t.home, x.mara, "tasks") === null).toBe(true);
  expect((await x.h.sql`select state from tool_logins`)[0].state).toBe("missing");
  // A call with the old login that ends only now changes nothing either.
  await markWorks(x.h.sql, x.mara, "tasks", version, x.h.t.clock.now());
  expect((await x.h.sql`select state from tool_logins`)[0].state).toBe("missing");
  expect((await x.b.get("/secrets")).text).toContain(`tasks account · Mara Lind · on ${x.h.t.machine} · Not set`);
}, SLOW);

test("[SE13] a tool sign-in in progress has Show like any listed value, which gives the client secret its tool's registration gave, and Cancel still ends it; a sign-in whose tool gave none has nothing to show", async () => {
  const x = await toolHome("sign-in");
  x.auth.secret = madeUp("cs-");
  await logIn(x);
  const name = `signins/${x.mara}/tasks/${(await signInsHeld(x)).files[0]}`;
  const row = (await x.b.get("/secrets")).html.split("<li>").find((r) => r.includes(`value="${name}"`))!;
  expect(row.includes('action="/secrets/show#')).toBe(true);
  const shown = await x.b.post("/secrets/show", { name });
  expect(shown.html.includes(x.auth.secret)).toBe(true);
  expect((await x.b.get("/secrets")).html.includes(x.auth.secret)).toBe(false);
  await x.b.post("/tools/cancel", { person: String(x.mara), tool: "tasks" });
  expect(await signInsHeld(x)).toEqual({ files: [], rows: [] });
  // A public client, which its tool gives no secret: Show says there is nothing to show, and never the verifier.
  x.auth.secret = null;
  await logIn(x);
  const open = `signins/${x.mara}/tasks/${(await signInsHeld(x)).files[0]}`;
  const verifier = (JSON.parse(readFileSync(join(x.h.t.home.secrets, ...open.split("/")), "utf8")) as { verifier: string }).verifier;
  const none = await x.b.post("/secrets/show", { name: open });
  expect(none.text).toContain(line("secretCannotShow", { secret: line("secretSignIn", { tool: "tasks" }) }));
  expect(none.html.includes(verifier)).toBe(false);
}, SLOW);

test("[SE07][LG30] a sign-in an added machine's turn asks a link for is made on the main machine, so the callback there finds its verifier and client secret, and the login works", async () => {
  const x = await twoMachines();
  await x.joined();
  const auth = new FakeAuth();
  auth.secret = madeUp("cs-");
  const tool = new FakeTool(auth);
  onDone(async () => { tool.stop(); auth.stop(); });
  setting(x.h, { people: { [String(x.mara.id)]: { mcp: { tasks: { url: tool.url, login: "sign-in" } } } } });
  expect(await x.until(() => !!readSettings(x.a.home.settings).agents.people[String(x.mara.id)]?.mcp?.tasks)).toBe(true);
  const c = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${c.id}`;
  x.a.engines.script({ steps: [{ call: { server: "tasks", tool: "list_tasks" } }] });
  const asked = x.h.discord.say(c.place, "111", "what are my tasks?");
  expect(await x.until(async () => (await x.h.said("discord", c.place)).some((l) => l.includes("needs a new login")))).toBe(true);
  const said = (await x.h.said("discord", c.place)).find((l) => l.includes("needs a new login"))!;
  const link = said.match(/Open (\S+) and sign in/)![1]!;
  expect(link.startsWith(auth.url)).toBe(true);
  expect(asked.id).toBeDefined();
  // The attic holds nothing of it: the main machine does, beside the one its General's line got (LG34).
  expect(existsSync(join(x.a.home.secrets, "signins"))).toBe(false);
  expect(readdirSync(join(x.h.t.home.secrets, "signins", String(x.mara.id), "tasks")).length).toBeGreaterThan(0);
  // Back from the tool's site to the main machine's Board, which signs it in.
  const back = await auth.signIn(link);
  const read = readSettings(x.h.t.home.settings);
  expect(String(await signedIn(x.h.sql, x.h.t.home, read, x.h.t.clock, back.searchParams.get("state")!, back.searchParams.get("code")))).toBe(line("toolSignedIn", { tool: "tasks" }));
  expect(readTokens(x.h.t.home, x.mara.id, "tasks") !== null).toBe(true);
}, SLOW);

test("[SE08] no tool lets a chat's model set a secret: the Hub's one secret tool takes only the name of one to show, and a call that brings a value changes nothing", async () => {
  const x = await toolHome("key");
  const offered = (answer({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { home: x.h.t.home, chat: x.desk }) as { result: { tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] } }).result.tools;
  expect(offered.map((t) => t.name)).toEqual([...HUB_TOOLS, ...CHAT_TOOLS, WORKER_TOOL, MESSAGE_TOOL, COUNCIL_TOOL, SECRET_TOOL, MAIL_TOOL].map((t) => t.name));
  // The one tool about secrets takes a name to show and nothing else, so it can carry no value in (SE08).
  expect(Object.keys(offered.find((t) => t.name === "hub_secret")!.inputSchema.properties)).toEqual(["show"]);
  expect((offered.find((t) => t.name === "hub_secret")!.inputSchema as { additionalProperties?: unknown }).additionalProperties).toBe(false);
  // No other tool's input names a token, a password, a secret or a value (a message's key only marks it as sent once).
  for (const t of offered.filter((t) => t.name !== "hub_secret")) expect(Object.keys(t.inputSchema.properties ?? {}).filter((k) => /token|password|secret|value|api.?key/i.test(k))).toEqual([]);
  // A call that brings a value along posts a Show line at most, and stores no value anywhere.
  const value = madeUp("tk-");
  await answer({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "hub_secret", arguments: { show: `the tasks key`, value } } }, { home: x.h.t.home, chat: x.desk });
  expect(heldHere(x.h.t.home).filter((n) => n.startsWith("tool-keys"))).toEqual([]);
  expect(await copiesOf(x.h.t.root, [x.h.t.home], x.h.sql, value)).toEqual([]);
}, SLOW);
