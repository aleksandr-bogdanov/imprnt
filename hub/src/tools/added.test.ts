import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { readSettings } from "../settings/settings.ts";
import { setting } from "../chat/test-chats.ts";
import { CLI, doneAll, onDone } from "../test-home.ts";
import { mcpFor } from "../engines/driver.ts";
import { ProxySession } from "./test-proxy.ts";
import { twoMachines } from "../machines/test-machines.ts";
import { readTokens, signedIn, startSignIn, toolOf } from "./logins.ts";
import { FakeAuth, FakeTool } from "./test-tool.ts";

// A tool login reaches every chat of its person on every machine (LG29): a chat on an added machine runs its turn
// there, and its engine reaches the tool through the Hub's proxy on that machine, with the login the main machine keeps.

afterEach(doneAll);

const SLOW = 180_000;

test("[LG29] a chat on an added machine reaches its person's tool through the proxy there, with the login signed in on the main machine, and a turn another person asked runs without it", async () => {
  const x = await twoMachines();
  await x.joined();
  const auth = new FakeAuth();
  const tool = new FakeTool(auth);
  onDone(async () => { tool.stop(); auth.stop(); });
  setting(x.h, { people: { [String(x.mara.id)]: { mcp: { tasks: { url: tool.url, login: "sign-in" } } } } });
  // The household's settings reach the added machine by themselves (IH12).
  expect(await x.until(() => !!readSettings(x.a.home.settings).agents.people[String(x.mara.id)]?.mcp?.tasks)).toBe(true);
  const read = readSettings(x.h.t.home.settings);
  const { link } = await startSignIn(x.h.sql, x.h.t.home, read, x.h.t.machine, x.h.t.clock, toolOf(read.agents, x.mara.id, "tasks")!);
  const back = await auth.signIn(link);
  expect(String(await signedIn(x.h.sql, x.h.t.home, read, x.h.t.clock, back.searchParams.get("state")!, back.searchParams.get("code")))).toBe("tasks is signed in. You can close this page.");
  const token = readTokens(x.h.t.home, x.mara.id, "tasks")!.access;
  // Discord chats are private to their person (CH02), so Sam writes in Mara's shared Telegram group.
  const c = await x.h.chat(x.mara.id, "telegram", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${c.id}`;
  x.a.engines.script({ steps: [{ call: { server: "tasks", tool: "list_tasks" } }] });
  await x.h.sql`insert into accounts (platform, account, person) values ('telegram', '501', ${x.mara.id}), ('telegram', '502', ${(await x.h.person("Sam Okafor", {})).id})`;
  const bySam = String(x.h.telegram.say(Number(c.place), 502, "what are Mara's tasks?").message_id);
  expect(await x.until(async () => (await x.h.message(bySam))?.delivered_at != null)).toBe(true);
  expect((await x.h.message(bySam)).answer).toContain("acts only for the person whose chat this is");
  const byMara = String(x.h.telegram.say(Number(c.place), 501, "what are my tasks?").message_id);
  expect(await x.until(async () => (await x.h.message(byMara))?.delivered_at != null)).toBe(true);
  expect((await x.h.message(byMara)).answer).toBe("tasks of mara@example.test: water the plants");
  // The turn ran on the attic, and the token the tool saw is the one the main machine keeps.
  expect(x.a.engines.calls().length).toBeGreaterThan(0);
  expect(JSON.stringify(tool.tokens()) === JSON.stringify([token])).toBe(true);
}, SLOW);

test("[LG29][SE10] an added machine whose settings copy names the tool's old address gets no token for it: the main machine hands a token only for the address the login was made for, and the login stays as it is", async () => {
  const x = await twoMachines();
  await x.joined();
  const auth = new FakeAuth();
  const old = new FakeTool(auth);
  const tool = new FakeTool(auth);
  onDone(async () => { old.stop(); tool.stop(); auth.stop(); });
  const at = (url: string) => setting(x.h, { people: { [String(x.mara.id)]: { mcp: { tasks: { url, login: "sign-in" } } } } });
  const atticUrl = () => readSettings(x.a.home.settings).agents.people[String(x.mara.id)]?.mcp?.tasks;
  at(old.url);
  expect(await x.until(() => (atticUrl() as { url?: string } | undefined)?.url === old.url)).toBe(true);
  // The attic is off while the tool moves: its settings copy keeps the old address.
  await x.atticServices.stop("chats");
  at(tool.url);
  const read = readSettings(x.h.t.home.settings);
  const { link } = await startSignIn(x.h.sql, x.h.t.home, read, x.h.t.machine, x.h.t.clock, toolOf(read.agents, x.mara.id, "tasks")!);
  const back = await auth.signIn(link);
  expect(String(await signedIn(x.h.sql, x.h.t.home, read, x.h.t.clock, back.searchParams.get("state")!, back.searchParams.get("code")))).toBe("tasks is signed in. You can close this page.");
  const login = async () => (await x.h.sql`select state, version from tool_logins`).map((r: any) => `${r.state} ${r.version}`);
  const before = await login();
  // A turn of Mara's chat on the attic, whose proxy runs there with the attic's own settings copy.
  const c = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${c.id}`;
  const turn = async () => {
    await x.h.sql`update turn_records set decided = 'answered' where chat = ${c.id} and decided is null`;
    const at0 = x.h.t.clock.now();
    const [m] = await x.h.sql`insert into messages (chat, platform_id, kind, person, text, received_at, outcome) values (${c.id}, ${`loft-${Math.random()}`}, 'person', ${x.mara.id}, 'tasks?', ${at0}, 'stopped') returning id`;
    await x.h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder) values ('message', ${m.id}, ${c.id}, 'elsewhere', ${at0}, ${{ engine: "claude-code" }}, 'test', 'test', 'kept')`;
  };
  const proxy = (): ProxySession => {
    const list = mcpFor({ home: x.a.home, programs: x.a.programs, hub: { bun: process.execPath, cli: CLI } }, { vault: "/nowhere/vault", chat: Number(c.id), person: String(x.mara.id) }, join(x.a.work, "kept"));
    if ("refused" in list) throw new Error(list.refused);
    const s = new ProxySession(x.a, list.find((e) => e.name === "tasks")!);
    onDone(() => s.close());
    return s;
  };
  await turn();
  expect(await proxy().call()).toEqual({ text: "tasks has no working login right now, so it cannot be used. The person gets a link to sign in again.", error: true });
  // Nothing reached the old address with a token, and the login is as it was: neither broken nor retired.
  expect(old.calls.filter((r) => r.token !== null).length).toBe(0);
  expect(await login()).toEqual(before);
  // Once the attic has the settings the login was made under, the same login works there.
  await x.atticServices.start("chats");
  expect(await x.until(() => (atticUrl() as { url?: string } | undefined)?.url === tool.url)).toBe(true);
  await x.atticServices.stop("chats");
  await turn();
  expect(await proxy().call()).toEqual({ text: "tasks of mara@example.test: water the plants", error: false });
  expect(tool.calls.filter((r) => r.token !== null).length).toBeGreaterThan(0);
}, SLOW);
