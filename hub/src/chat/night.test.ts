import { request, done, type RequestRow } from "./lifecycle.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import { onDone } from "../test-home.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { doneAll } from "../test-home.ts";
import { household, ownTurn as openOwnTurn, press, tool, until } from "./test-lifecycle.ts";
import type { ChatHome } from "./test-chats.ts";
import { turnNow, type McpContext } from "../mcp/server.ts";
import { line, line as catalogLine } from "../text/catalog.ts";
import { basename, join } from "node:path";
import { driven, setting } from "./test-chats.ts";
import { turnIn } from "./asker.ts";
import { ownTurn } from "../tools/logins.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

test("[X43][LG29][SE10] worker reports retain the requesting person through their continuation turn", async () => {
  // Discord chats are private to their person (CH02), so Sam asks in Mara's shared Telegram group.
  const { h, mara } = await household({ telegram: true });
  const sam = await h.person("Sam Reed", { telegram: 502 });
  const chat = await h.chat(mara.id, "telegram", "Recipes");
  h.script({ cases: [
    { when: "You are worker", steps: [{ text: "Three soups." }] },
    { when: "The report of your worker", steps: [{ tool: "Bash", input: { command: "sleep 600" } }, { wait: "continue" }] },
  ], steps: [{ call: { server: "hub", tool: "hub_worker", arguments: { action: "start", task: "Find soups" } } }] });
  h.telegram.say(Number(chat.place), 502, "Find soups with a worker");
  // The turn of the engine running in the chat now, by that engine's own folder.
  const running = async () => turnIn(h.sql, chat.id, (await h.sql`select folder from turn_records where chat = ${chat.id} and owner = 'message' and ended is null and decided is null`)[0]?.folder);
  expect(await until(h, async () => (await running()).continues === sam.id, 180)).toBe(true);
  expect(ownTurn(mara.id, await running())).toBe(false);
}, SLOW);

test("[SE04][X27] engine credentials are removed before card, turn and worker events enter the database", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  const secret = "invented private phrase";
  h.script({ cases: [{ when: "You are worker", steps: [{ tool: "Bash", input: { command: `login --password "${secret}"`, password: secret, note: "ordinary detail" } }, { text: "Found soup." }] },
    { when: "The report of your worker", steps: [{ text: "Soup ready." }] }],
    steps: [{ tool: "Bash", input: { command: `login --password "${secret}"`, password: secret, note: "ordinary detail" } },
      { call: { server: "hub", tool: "hub_worker", arguments: { action: "start", task: "Find soup" } } }] });
  h.discord.say(chat.place, "111", "Find soup with a worker");
  expect(await until(h, async () => (await h.sql`select 1 from workers where state = 'done'`).length > 0, 180)).toBe(true);
  for (const rows of [await h.sql`select events, reported from cards`, await h.sql`select events from turn_records`, await h.sql`select reported_events from workers`]) {
    const stored = JSON.stringify(rows);
    expect(stored).toContain("ordinary detail");
    expect(stored).not.toContain(secret);
  }
}, SLOW);

test("[CT17][PC30] default runtime shutdown aborts and reaps a running per-message turn", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  driven(h, [{ tool: "Bash", input: { command: "sleep 600" } }]);
  h.discord.say(chat.place, "111", "Wait here");
  expect(await until(h, () => h.t.engines.calls().length > 0)).toBe(true);
  const runtime = h.chats!;
  const stopped = h.stop();
  try { expect(await Promise.race([stopped.then(() => true), Bun.sleep(3000).then(() => false)])).toBe(true); }
  finally { await runtime.stop({ endTurns: true }); await stopped; }
}, SLOW);


test("[CH20] archive retry never restores a view permission revoked between attempts", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  const channel = h.discord.channels.get(chat.place)!;
  const role = { id: "333", type: 0, allow: String(1n << 10n), deny: "0" };
  channel.permission_overwrites.push(role);
  h.discord.failingOverwrites = 100;
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select archived_overwrites from chats where id = ${chat.id}`)[0]?.archived_overwrites !== null)).toBe(true);
  role.allow = "0"; role.deny = String(1n << 10n);
  h.discord.failingOverwrites = 0;
  expect(await until(h, async () => (await h.sql`select state from chats where id = ${chat.id}`)[0]?.state === "archived")).toBe(true);
  await request(h.sql, { chat: chat.id, kind: "reopen", at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from chats where id = ${chat.id}`)[0]?.state === "open")).toBe(true);
  expect(channel.permission_overwrites.find((o) => o.id === role.id)).toEqual(role);
}, SLOW);

test("[EN15][CH44] completing a request waits for concurrent creation before reopening admission", async () => {
  const { h, mara } = await household({ start: false });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  const id = await request(h.sql, { chat: chat.id, kind: "change", args: { model: "first" }, at: h.t.clock.now() });
  const r = (await h.sql`select * from requests where id = ${id}`)[0] as RequestRow;
  const other = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  onDone(() => other.close());
  let completing!: Promise<void>;
  await h.sql.begin(async (tx) => {
    await request(tx, { chat: chat.id, kind: "change", args: { model: "second" }, at: h.t.clock.now() });
    completing = done(other, r, h.t.clock.now());
    await Bun.sleep(200);
  });
  await completing;
  expect((await h.sql`select changing from chats where id = ${chat.id}`)[0].changing).toBe(true);
}, SLOW);

test("[EN15][EN32][BD35][BD37] a setup change replaces the active fallback and the Board shows that active setup", async () => {
  const { presetId } = await import("../engines/presets.ts");
  const { testBoard } = await import("../board/test-board.ts");
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const own = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" } as const;
  const fallback = { ...own, model: "gpt-5.4", pays: "key", key: "openai" } as const;
  const harder = { ...fallback, effort: "high" } as const;
  const { h, mara } = await household({ preset: own });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  writeFileSync(join(h.t.home.keys, "openai"), "invented-key");
  setting(h, { presets: [own, fallback, harder], household: presetId(own), people: { [mara.id]: { fallback: presetId(fallback) } } });
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('codex', 'household', 'five_hour', 100, ${new Date(h.t.clock.now().getTime() + 3600000)}, ${h.t.clock.now()})`;
  await h.sql`update chats set preset = ${presetId(own)}, fallback = ${presetId(fallback)}, engine = 'codex' where id = ${chat.id}`;
  const board = await testBoard(h.t);
  expect((await board.get(`/chats/${chat.id}`)).text).toContain("Model gpt-5.4 Last reply");
  await h.stop();
  const id = await request(h.sql, { chat: chat.id, kind: "change", args: { preset: presetId(harder) }, at: h.t.clock.now() });
  const { compactions } = await import("./compact.ts");
  const { openApps } = await import("./runtime.ts");
  const { FakeHarvester } = await import("./test-lifecycle.ts");
  const { CLI } = await import("../test-home.ts");
  await compactions({ ...h.t, sql: h.sql, apps: await openApps(h.t.home, h.sql), harvester: new FakeHarvester(), ending: new AbortController().signal,
    turn: { ...h.t, sql: h.sql, hub: { bun: process.execPath, cli: CLI } } }, () => {});
  expect((await h.sql`select state from requests where id = ${id}`)[0].state).toBe("done");
  const row = (await h.sql`select fallback, preset from chats where id = ${chat.id}`)[0];
  expect(row).toEqual({ fallback: null, preset: presetId(harder) });
  await h.start();
  h.script({ steps: [{ text: "Changed." }] });
  const message = h.discord.say(chat.place, "111", "Go on");
  expect(await until(h, async () => !!(await h.message(message.id))?.answer)).toBe(true);
  expect(h.t.engines.calls().at(-1)?.args.join(" ")).toContain("model_reasoning_effort=\"high\"");
}, SLOW);

test("[EN28] a suffixed model variant is refused instead of being accepted as a dated version", async () => {
  const { h, mara } = await household({ preset: { engine: "claude-code", provider: "anthropic", model: "claude-opus-4-5", effort: "high", pays: "plan" } });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.script({ model: "claude-opus-4-5-mini", steps: [{ text: "Wrong variant." }] });
  const m = h.discord.say(chat.place, "111", "Hello");
  expect(await until(h, async () => !!(await h.message(m.id))?.outcome)).toBe(true);
  expect((await h.message(m.id)).answer).toBeNull();
  expect((await h.said("discord", chat.place)).join("\n")).not.toContain("Wrong variant.");
}, SLOW);


test("[SE04][X27][X03][X18] failed engine reasons quote one cleaned sentence in the catalog line", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  const { line } = await import("../text/catalog.ts");
  const cases = [
    ['Unexpected response: password="invented private phrase"', "Unexpected response"],
    ['Capacity exhausted at https://provider.example/help token="invented private phrase". Try later.', "Capacity exhausted at"],
    ['Capacity exhausted; request body: private dinner request', "Capacity exhausted"],
    ['Capacity exhausted. POST /v1/responses {"prompt":"private dinner request"}', "Capacity exhausted"],
    ['Capacity exhausted\nrequest: private dinner request', "Capacity exhausted"],
    ['{"request":"private dinner request"}', ""],
    ["Could not open /invented/internal/location", ""],
    ["Capacity " + "temporarily ".repeat(30), "Capacity " + "temporarily ".repeat(12).trim() + "…"],
  ];
  for (const [raw, reason] of cases) {
    h.script({ steps: [{ fail: raw! }] });
    const m = h.discord.say(chat.place, "111", "Hello");
    expect(await until(h, async () => !!(await h.message(m.id))?.outcome)).toBe(true);
    const expected = String(reason ? line("turnProviderReason", { reason }) : line("turnProviderFailed"));
    expect((await h.sql`select reason from turns order by id desc limit 1`)[0].reason).toBe(expected);
    expect((await h.sql`select text from posts where kind = 'lineNoAnswer' order by id desc limit 1`)[0].text).toContain(expected);
  }
  for (const rows of [await h.sql`select reason from turns`, await h.sql`select events from turn_records`, await h.sql`select text from posts`, await h.sql`select why from logins`])
    expect(JSON.stringify(rows)).not.toContain("invented private phrase");
  const shown = JSON.stringify([await h.sql`select reason from turns`, await h.sql`select text from posts`]);
  for (const privateText of ["provider.example", "private dinner request", "/v1/responses", "Try later"]) expect(shown).not.toContain(privateText);
}, SLOW);

test("[CH20] reconnecting an archived channel never restores grants from the deleted channel", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.discord.channels.get(chat.place)!.permission_overwrites.push({ id: "333", type: 0, allow: String(1n << 11n), deny: "0" });
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from chats where id = ${chat.id}`)[0].state === "archived")).toBe(true);
  h.discord.channels.delete(chat.place);
  await h.sql`update chats set gone_at = ${h.t.clock.now()} where id = ${chat.id}`;
  await request(h.sql, { chat: chat.id, kind: "reconnect", at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select gone_at from chats where id = ${chat.id}`)[0].gone_at === null)).toBe(true);
  const place = (await h.sql`select place from chats where id = ${chat.id}`)[0].place;
  expect(place).not.toBe(chat.place);
  await request(h.sql, { chat: chat.id, kind: "reopen", at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from chats where id = ${chat.id}`)[0].state === "open")).toBe(true);
  expect(h.discord.channels.get(place)!.permission_overwrites.find((o) => o.id === "333")).toBeUndefined();
}, SLOW);

test("[EN15][BD54] Board and chat-tool changes resolve against the active fallback", async () => {
  const { presetId } = await import("../engines/presets.ts");
  const { testBoard } = await import("../board/test-board.ts");
  const own = { engine: "claude-code", provider: "anthropic", model: "opus", effort: "medium", pays: "plan" } as const;
  const fb = { ...own, model: "sonnet", effort: "high", models: ["haiku"] };
  const { h, mara } = await household({ start: false, preset: own });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  setting(h, { presets: [own, fb] });
  await h.sql`update chats set preset = ${presetId(own)}, fallback = ${presetId(fb)} where id = ${chat.id}`;
  const board = await testBoard(h.t);
  // The fallback it runs on is what the page's choice is weighed against: picking it changes nothing.
  expect((await board.post(`/chats/${chat.id}/setup`, { preset: presetId(fb) })).text).toContain(line("lineSetupChangeRefused", { chat: "Recipes", reason: line("reasonNoChange") }));
  expect(await h.sql`select 1 from requests where kind = 'change'`).toEqual([]);
  const ctx = await openOwnTurn(h, chat.id, mara.id, "Use haiku");
  expect((await tool(ctx, "chat_change", { model: "haiku" })).refused).toBe(false);
  // Asked in the chat, it waits for Approve as a question of its own: a copy of the fallback with that model (EN15 EN34 AP13).
  expect((await h.sql`select subject from questions where kind = 'setup-change'`)[0].subject.asked.copy).toMatchObject({ model: "haiku", effort: "high", description: "Claude Code sonnet (haiku)" });
}, SLOW);

test("[EN22] approving a preset of another effort while on the fallback preserves the personal conversation home", async () => {
  const { presetId } = await import("../engines/presets.ts");
  const { engineHome } = await import("../engines/driver.ts");
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const own = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" } as const;
  const fb = { ...own, pays: "key", key: "openai" } as const;
  const harder = { ...fb, effort: "high" } as const;
  const { h, mara } = await household({ preset: own });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  const login = `person-${mara.id}`;
  mkdirSync(engineHome(h.t.home, "codex", login), { recursive: true });
  writeFileSync(join(engineHome(h.t.home, "codex", login), "auth.json"), "{}");
  writeFileSync(join(h.t.home.keys, "openai"), "invented-key");
  setting(h, { presets: [own, fb, harder], logins: [{ engine: "codex", person: String(mara.id) }], people: { [mara.id]: { fallback: presetId(fb) } } });
  h.script({ steps: [{ conversation: true }] });
  const first = h.discord.say(chat.place, "111", "Hello");
  expect(await until(h, async () => !!(await h.message(first.id))?.answer)).toBe(true);
  const session = (await h.sql`select session from chats where id = ${chat.id}`)[0].session;
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('codex', ${login}, 'five_hour', 100, ${new Date(h.t.clock.now().getTime() + 3600000)}, ${h.t.clock.now()})`;
  await h.sql`update chats set preset = ${presetId(own)}, fallback = ${presetId(fb)} where id = ${chat.id}`;
  const id = await request(h.sql, { chat: chat.id, kind: "change", args: { preset: presetId(harder) }, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from requests where id = ${id}`)[0].state === "done")).toBe(true);
  const next = h.discord.say(chat.place, "111", "Continue");
  expect(await until(h, async () => !!(await h.message(next.id))?.answer)).toBe(true);
  expect((await h.sql`select session from chats where id = ${chat.id}`)[0].session).toBe(session);
  expect(h.t.engines.calls().at(-1)?.env.CODEX_HOME).toBe(engineHome(h.t.home, "codex", login));
}, SLOW);


for (const engine of ["codex", "opencode"] as const) test(`[EN28] per-message ${engine} verifies identity and refuses an unidentified answer`, async () => {
  const preset = engine === "codex" ? { engine, provider: "openai", model: "gpt-5.5", effort: "medium", pays: "plan" as const }
    : { engine, provider: "openrouter", model: "qwen/qwen3-coder:free", effort: "default", pays: "key" as const, key: "openrouter" };
  const { h, mara } = await household({ preset });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ text: "Verified answer." }] });
  const first = h.discord.say(chat.place, "111", "Hello");
  expect(await until(h, async () => !!(await h.message(first.id))?.answer)).toBe(true);
  expect((await h.sql`select reported_model from turns where chat = ${chat.id}`)[0].reported_model).toContain(preset.model);
  // Force the cleanup interleaving that used to make this assertion intermittent.
  expect(await until(h, async () => (await h.sql`select folder from turn_records where chat = ${chat.id}`)[0]?.folder === null)).toBe(true);
  const record = (await h.sql`select folder, ran_in from turn_records where chat = ${chat.id}`)[0];
  const { basename } = await import("node:path");
  expect(record.ran_in).toBe(basename(h.t.engines.calls().at(-1)!.cwd));
  expect(record.ran_in).toBeTruthy();
  h.script({ model: "", steps: [{ text: "Unidentified answer." }] });
  const next = h.discord.say(chat.place, "111", "Continue");
  expect(await until(h, async () => !!(await h.message(next.id))?.outcome)).toBe(true);
  expect((await h.message(next.id)).answer).toBeNull();
  expect((await h.said("discord", chat.place)).join("\n")).not.toContain("Unidentified answer.");
}, SLOW);

test("[SE04][X27][CT01] streamed credentials are absent from stored events and recovered answers", async () => {
  const { replayed } = await import("../engines/driver.ts");
  const preset = { engine: "opencode", model: "qwen/qwen3-coder:free", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" } as const;
  const { h, mara } = await household({ preset });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  // The first ACP chunk ends at the opening quote; the credential arrives in the next event.
  h.script({ steps: [{ text: 'password="invented private phrase" ordinary ending', splitAt: 10 }] });
  const message = h.discord.say(chat.place, "111", "Hello");
  expect(await until(h, async () => !!(await h.message(message.id))?.answer)).toBe(true);
  const [record] = await h.sql`select events from turn_records where chat = ${chat.id}`;
  const recovered = replayed(record.events, { presetId: "test", engine: "opencode", model: preset.model });
  expect(recovered.text).toBe('password="" ordinary ending');
  expect((await h.message(message.id)).answer).toBe(recovered.text);
  for (const rows of [await h.sql`select events from turn_records where chat = ${chat.id}`, await h.sql`select reported from cards where chat = ${chat.id}`]) {
    expect(JSON.stringify(rows)).not.toMatch(/invented|private|phrase/);
    expect(JSON.stringify(rows)).toContain("ordinary ending");
  }
}, SLOW);

for (const kept of [false, true]) test(`[LG02][EN15][EN22] changing a household key conversation to a personal plan keeps its conversation and selects personal authentication (kept=${kept})`, async () => {
  const { presetId } = await import("../engines/presets.ts");
  const { engineHome } = await import("../engines/driver.ts");
  const { fakeLogin } = await import("../engines/test-engine.ts");
  const plan = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" } as const;
  const keyed = { ...plan, pays: "key", key: "openai" } as const;
  const { h, mara } = await household({ preset: keyed });
  const { writeFileSync } = await import("node:fs");
  writeFileSync(`${h.t.home.keys}/openai`, "invented-key");
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set kept = ${kept} where id = ${chat.id}`;
  const login = `person-${mara.id}`;
  fakeLogin(engineHome(h.t.home, "codex", login), "codex");
  setting(h, { presets: [keyed, plan], logins: [{ engine: "codex", person: String(mara.id) }] });
  h.script({ steps: [{ conversation: true }] });
  const first = h.discord.say(chat.place, "111", "Hello");
  expect(await until(h, async () => !!(await h.message(first.id))?.answer)).toBe(true);
  const session = (await h.sql`select session from chats where id = ${chat.id}`)[0].session;
  expect(h.t.engines.calls().at(-1)?.env.CODEX_HOME).toBe(engineHome(h.t.home, "codex", "household"));
  const id = await request(h.sql, { chat: chat.id, kind: "change", args: { preset: presetId(plan) }, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from requests where id = ${id}`)[0].state === "done")).toBe(true);
  if (kept) expect(await until(h, async () => (await h.sql`select 1 from jobs where chat = ${chat.id} and kind = 'session' and login = ${login} and stopped_at is null`).length > 0)).toBe(true);
  const next = h.discord.say(chat.place, "111", "Continue");
  const answered = await until(h, async () => !!(await h.message(next.id))?.answer);
  expect(answered).toBe(true);
  expect((await h.sql`select session from chats where id = ${chat.id}`)[0].session).toBe(session);
  expect(h.t.engines.calls().at(-1)?.env.CODEX_HOME).toBe(engineHome(h.t.home, "codex", login));
  expect((await h.message(next.id)).answer).toBe(`conversation ${session}: turn 2`);
}, SLOW);

for (const name of ["mcp__imprnt__undo", "imprnt_undo"]) test(`[PC17][CT09] ${name} lists history unless a commit is named (N7)`, async () => {
  const { h, mara } = await household(name === "imprnt_undo" ? { preset: OPEN_REVIEW } : {});
  for (const [i, input] of [{}, { limit: 5 }, { commit: "abc123" }].entries()) {
    const chat = await h.chat(mara.id, "discord", `Recipes ${i}`);
    h.script({ steps: [{ start: name, input }] });
    const m = h.discord.say(chat.place, "111", "Recent changes");
    expect(await until(h, async () => (await h.sql`select events from cards where message = (select id from messages where platform_id = ${m.id})`)[0]?.events?.length > 0)).toBe(true);
    const { stepLine } = await import("./cards.ts");
    const events = (await h.sql`select events from cards where message = (select id from messages where platform_id = ${m.id})`)[0].events;
    const { actionOf } = await import("../engines/record.ts");
    expect(actionOf(events[0].name, events[0].input).kind).toBe("commit" in input ? "change" : "read");
    expect(String(stepLine(events[0]))).toBe("commit" in input ? catalogLine("stepVaultUndo") : catalogLine("stepVaultHistory"));
    await h.sql`update cards set stop_asked = true where message = (select id from messages where platform_id = ${m.id})`;
    await h.run(5);

  }
}, SLOW);

test("[EN33][LG19] per-message Claude finishes its shell work before the one accounted answer (N4)", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ background: true }], cost: 0.003 });
  const m = h.discord.say(chat.place, "111", "Run the task");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  expect((await h.said("discord", chat.place)).join("\n")).toContain("foreground task finished");
  expect(Number((await h.sql`select cost from turns where chat = ${chat.id}`)[0].cost)).toBe(0.003);
}, SLOW);

const OPEN_REVIEW = { engine: "opencode", model: "deepseek/deepseek-v3.2", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" } as const;

for (const kept of [false, true]) test(`[EN11][EN13] first OpenCode step has Hub and vault tools, including after resume, kept=${kept} (B3)`, async () => {
  const { h, mara } = await household({ preset: OPEN_REVIEW });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  if (kept) await h.sql`update chats set kept = true where id = ${chat.id}`;
  h.script({ steps: [{ tools: true }] });
  for (let i = 0; i < 2; i++) {
    const m = h.discord.say(chat.place, "111", "Use both tool servers immediately");
    const answered = await until(h, async () => !!(await h.message(m.id))?.answer);
    expect({ answered, turns: await h.sql`select ended, reason from turns` }).toMatchObject({ answered: true });
    const answer = (await h.message(m.id)).answer;
    expect(answer).toContain("mcp__hub");
    expect(answer).toContain("mcp__imprnt");
  }
}, SLOW);

test("[EN28][EN05] rejected OpenCode model records the asked model, never its config fallback (N6)", async () => {
  const preset = { ...OPEN_REVIEW, model: "invented/nonexistent" };
  const { h, mara } = await household({ preset });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.script({ unavailableModel: preset.model, model: "openrouter/invented/fallback" });
  const m = h.discord.say(chat.place, "111", "Hello");
  expect(await until(h, async () => !!(await h.message(m.id))?.outcome)).toBe(true);
  const [row] = await h.sql`select model, reported_model, input_tokens from turns where chat = ${chat.id}`;
  expect(row.model).toBe(preset.model);
  expect(row.reported_model).toBeNull();
  expect(row.input_tokens).toBeNull();
}, SLOW);

for (const kept of [false, true]) releaseTest(`[EN25][MS25] unknown effort refusal sticks across retries, chats and restarts; a change back to an effort outside the engine's list is refused as it is asked kept=${kept} (L1)`, async () => {
  const { testBoard } = await import("../board/test-board.ts");
  const { readSettings } = await import("../settings/settings.ts");
  const preset = { ...OPEN_REVIEW, effort: "high" };
  const { h, mara } = await household({ preset });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  if (kept) await h.sql`update chats set kept = true where id = ${chat.id}`;
  h.script({ efforts: ["default"], steps: [{ text: "Now answered." }] });
  const m = h.discord.say(chat.place, "111", "Hello");
  const held = await until(h, async () => (await h.message(m.id))?.held === "setup");
  expect({ held, turns: await h.sql`select preset_id, model, ended, reason from turns`, message: await h.message(m.id) }).toMatchObject({ held: true });
  const side = await h.chat(mara.id, "discord", "Shopping");
  if (kept) await h.sql`update chats set kept = true where id = ${side.id}`;
  const next = h.discord.say(side.place, "111", "Also hello");
  await h.run(3);
  expect(h.t.engines.calls()).toHaveLength(1);
  await h.run(301);
  expect(h.t.engines.calls()).toHaveLength(1);
  expect((await h.message(next.id)).held).toBe("setup");
  expect((await h.card(next.id))?.text).toContain("Choose default (no effort)");
  expect((await h.card(next.id))?.buttons.some((b) => b.label === "Stop")).toBe(false);
  const b = await testBoard(h.t);
  expect((await b.get("/")).text).toContain("Choose default (no effort)");
  await h.stop();
  await h.start();
  await h.run(301);
  expect(h.t.engines.calls()).toHaveLength(1);
  // Changing the actual effort releases the held message; another description does not.
  for (const c of [chat, side]) await request(h.sql, { chat: c.id, kind: "change", args: { effort: "default" }, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await h.message(m.id))?.answer)).toBe(true);
  expect(await until(h, async () => !!(await h.message(next.id))?.answer)).toBe(true);
  expect(await h.sql`select 1 from warnings where kind = 'effort-refused'`).toHaveLength(0);
  // The engine's latest list lacks "high": a change back to it is refused as it is asked, in the engine's terms (EN25).
  const change = await b.post(`/chats/${chat.id}/setup`, { preset: readSettings(h.t.home.settings).agents.household!, effort: "high" });
  expect(change.text).toContain(`The change to Recipes was not made: ${catalogLine("effortNotListed", { effort: "high", model: "deepseek/deepseek-v3.2", efforts: "default" })}.`);
}, SLOW);

for (const state of ["failed", "needs_auth", "disabled", "pending"]) test(`[LG35][EN11][EN13] personal MCP ${state} never blocks ready Hub and Core tools (review B3)`, async () => {
  const { h, mara } = await household({ preset: OPEN_REVIEW });
  setting(h, { people: { [mara.id]: { mcp: { notes: { command: "invented-notes-server" } } } } });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.script({ mcpStates: { notes: state }, steps: [{ tools: true }] });
  const m = h.discord.say(chat.place, "111", "Hello");
  expect(await until(h, async () => !!(await h.message(m.id))?.answer, 15)).toBe(true);
  expect((await h.message(m.id)).answer).toContain("mcp__hub");
  expect((await h.message(m.id)).answer).toContain("mcp__imprnt");
}, SLOW);

for (const kept of [false, true]) for (const [state, wait] of [["failed", undefined], ["pending", 300]] as const) test(`[LG35][X04][CT09] own Core server ${state} is told as tools that did not start, never the provider, kept=${kept} (review r2 medium)`, async () => {
  const { line } = await import("../text/catalog.ts");
  const { h, mara } = await household({ preset: OPEN_REVIEW });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  if (kept) await h.sql`update chats set kept = true where id = ${chat.id}`;
  h.script({ mcpStates: { imprnt: state }, ...(wait ? { readyWaitMs: wait } : {}), steps: [{ text: "Never asked." }] });
  const m = h.discord.say(chat.place, "111", "Save this to my vault");
  expect(await until(h, async () => !!(await h.message(m.id))?.outcome, 30)).toBe(true);
  const expected = String(catalogLine("turnMcpNotReady"));
  expect(await h.sql`select ended, reason from turns where chat = ${chat.id}`).toEqual([{ ended: "failed", reason: expected }]);
  expect((await h.message(m.id)).answer).toBeNull();
  expect((await h.message(m.id)).held).toBeNull();
  expect(await until(h, async () => (await h.said("discord", chat.place)).join("\n").includes(expected))).toBe(true);
  await h.run(3);
  const said = (await h.said("discord", chat.place)).join("\n");
  expect(said).not.toContain("stopped part way");
  expect(said).not.toContain("model provider");
  // Nothing is held on the key: the provider was never asked.
  expect(await h.sql`select state from logins where state <> 'works'`).toHaveLength(0);
  // The message is told once and not tried again.
  await h.run(301);
  expect(await h.sql`select 1 from turns where chat = ${chat.id}`).toHaveLength(1);
  if (!kept) expect(h.t.engines.calls()).toHaveLength(1);
}, SLOW);

test(`[SL05][X03] a link at the readiness folder refuses the start with its line, and the chat goes on once it is gone (review r2 low 2)`, async () => {
  const { line } = await import("../text/catalog.ts");
  const { mkdirSync, rmSync, symlinkSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { sessionFolder } = await import("../engines/session.ts");
  const { h, mara } = await household({ preset: OPEN_REVIEW });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set kept = true where id = ${chat.id}`;
  const folder = sessionFolder(h.t.work, Number(chat.id));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const plugin = join(folder, "hub-mcp-ready");
  const elsewhere = join(h.t.root, "elsewhere");
  const linked = plugin;
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, linked);
  h.script({ steps: [{ text: "Answered." }] });
  const m = h.discord.say(chat.place, "111", "Hello");
  expect(await until(h, async () => !!(await h.message(m.id))?.outcome, 30)).toBe(true);
  const expected = String(catalogLine("sessionFileRefused"));
  expect(await h.sql`select reason from turns where chat = ${chat.id}`).toEqual([{ reason: expected }]);
  expect(await until(h, async () => (await h.said("discord", chat.place)).join("\n").includes(expected))).toBe(true);
  rmSync(linked);
  const next = h.discord.say(chat.place, "111", "Again");
  expect(await until(h, async () => !!(await h.message(next.id))?.answer, 30)).toBe(true);
  expect((await h.message(next.id)).answer).toBe("Answered.");
}, SLOW);

for (const kept of [false, true]) test(`[MS19] OpenCode thinking text never becomes a posted answer, kept=${kept} (night-real3 low)`, async () => {
  const { h, mara } = await household({ preset: OPEN_REVIEW });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  if (kept) await h.sql`update chats set kept = true where id = ${chat.id}`;
  // The real v3.2 event was message text containing a tag, not an ACP agent_thought_chunk.
  // The fake emits agent_message_chunk deltas with the same messageId, including split tags.
  const thought = "<thinking>\nThe user wants me to remember the bike lock code.\n</thinking>";
  for (const [text, splitAt, expected] of [
    [thought + "\nSaved the note.", 4, "Saved the note."],
    [" \n" + thought + "\nThe code is 4711.", thought.length - 3, "The code is 4711."],
    [thought, 20, ""],
    ["<thinking>\nThe MCP instructions are no longer available", 6, ""],
    ["An ordinary answer after the unfinished thought.", 3, "An ordinary answer after the unfinished thought."],
    ['The literal tag is `<thinking>` in this example.', 5, 'The literal tag is `<thinking>` in this example.'],
    ["<thi", 2, "<thi"],
  ] as const) {
    // An earlier message must not become the answer when the last one contains only reasoning.
    h.script({ steps: [{ text: "Let me check." }, { text, splitAt }] });
    const m = h.discord.say(chat.place, "111", "Remember or recall the note");
    expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
    expect((await h.message(m.id)).answer).toBe(expected);
    expect((await h.said("discord", chat.place)).at(-1)).toBe(expected || `-# ${catalogLine("lineEmptyAnswer")}`);
  }
  expect(h.t.engines.calls()).toHaveLength(kept ? 1 : 7);
}, SLOW);

for (const kept of [false, true]) test(`[SE04][X27][PC18] reasoning filtering preserves raw credential redaction, kept=${kept} (review B3 high 1)`, async () => {
  const { replayed } = await import("../engines/driver.ts");
  const { h, mara } = await household({ preset: OPEN_REVIEW });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  if (kept) await h.sql`update chats set kept = true where id = ${chat.id}`;
  const prefix = '<thinking>password="';
  const secret = "invented private phrase";
  h.script({ steps: [{ text: prefix + secret + '"</thinking>Saved.', splitAt: prefix.length }] });
  const m = h.discord.say(chat.place, "111", "Save the note");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  expect((await h.message(m.id)).answer).toBe("Saved.");
  const records = await h.sql`select events from turn_records where chat = ${chat.id}`;
  expect(replayed(records[0].events, { presetId: "test", engine: "opencode", model: OPEN_REVIEW.model }).text).toBe("Saved.");
  const cards = await h.sql`select events, reported from cards where chat = ${chat.id}`;
  expect(JSON.stringify(cards)).toContain("thinking");
  for (const stored of [records, cards, await h.said("discord", chat.place)]) {
    expect(JSON.stringify(stored)).not.toContain(secret);
  }
}, SLOW);

for (const stale of ["server.js", "server.ts", "server-package", "outside-link", "inside-link", "dangling-index"] as const) test(`[EN11][EN13] OpenCode rebuilds its owned readiness directory after ${stale}, on every start (review B3 high 2)`, async () => {
  const { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { sessionFolder } = await import("../engines/session.ts");
  const { h, mara } = await household({ preset: OPEN_REVIEW });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set kept = true where id = ${chat.id}`;
  const plugin = join(sessionFolder(h.t.work, Number(chat.id)), "hub-mcp-ready");
  const elsewhere = join(h.t.root, "outside-plugin.js");
  writeFileSync(elsewhere, "export default {}; // unchanged");
  for (let start = 0; start < 2; start++) {
    mkdirSync(plugin, { recursive: true });
    mkdirSync(join(plugin, "unrelated"));
    writeFileSync(join(plugin, "unrelated", "old.txt"), "stale");
    if (stale === "server-package") {
      mkdirSync(join(plugin, "server"));
      writeFileSync(join(plugin, "server", "package.json"), JSON.stringify({ main: "entry.js" }));
      writeFileSync(join(plugin, "server", "entry.js"), "export default {};");
    } else if (stale === "outside-link") symlinkSync(elsewhere, join(plugin, "server.js"));
    else if (stale === "inside-link") {
      writeFileSync(join(plugin, "other.js"), "export default {};");
      symlinkSync("other.js", join(plugin, "server.js"));
    } else if (stale === "dangling-index") symlinkSync(join(h.t.root, "absent"), join(plugin, "index.js"));
    else writeFileSync(join(plugin, stale), "export default {};");
    h.script({ steps: [{ tools: true }] });
    if (start > 0) await h.start();
    const m = h.discord.say(chat.place, "111", "Which tools are ready?");
    expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
    const answer = (await h.message(m.id)).answer;
    expect(answer).toContain("mcp__hub");
    expect(answer).toContain("mcp__imprnt");
    expect(readdirSync(plugin)).toEqual(["index.js"]);
    expect(readFileSync(elsewhere, "utf8")).toBe("export default {}; // unchanged");
    // End the process but preserve its working directory, as on a resumed session start.
    await h.stop();
    if (start === 0) {
      const { rmSync } = await import("node:fs");
      rmSync(join(plugin, "index.js"));
    }
  }
}, SLOW);

test('[LG27] a standalone Codex key turn records its household home so the ChatGPT reading waits', async () => {
  const { writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { presetId } = await import('../engines/presets.ts');
  const { chatgptReading } = await import('../logins/windows.ts');
  const plan = { engine: 'codex', provider: 'openai', model: 'gpt-5.5', effort: 'medium', pays: 'plan' } as const;
  const key = { ...plan, pays: 'key', key: 'openai' } as const;
  const { h, mara } = await household({ start: false, preset: plan });
  writeFileSync(join(h.t.home.keys, 'openai'), 'invented-key');
  setting(h, { presets: [plan, key], household: presetId(plan) });
  const chat = await h.chat(mara.id, 'discord', 'Recipes');
  await h.sql`update chats set preset = ${presetId(key)} where id = ${chat.id}`;
  const go = join(h.t.root, 'go.json');
  const reset = Math.floor(h.t.clock.now().getTime() / 1000) + 10 * 3600;
  h.script({ codexAt: h.t.clock.now().toISOString(), codexLimits: { primary: { used_percent: 55, window_minutes: 300, resets_at: reset } }, steps: [{ text: 'Working' }, { wait: go }] });
  await h.start();
  const m = h.discord.say(chat.place, '111', 'Work until released');
  expect(await until(h, async () => !!(await h.message(m.id))?.started_at)).toBe(true);
  h.t.clock.advance(3600000);
  await chatgptReading({ ...h.t, sql: h.sql });
  expect(await h.sql`select * from windows`).toHaveLength(0);
  expect((await h.sql`select login from jobs where chat = ${chat.id} and kind = 'turn' and stopped_at is null`)[0].login).toBe('household');
  writeFileSync(go, JSON.stringify([{ text: 'Done' }]));
  expect(await until(h, async () => !!(await h.message(m.id))?.answer)).toBe(true);
  expect(await until(h, async () => (await h.sql`select 1 from jobs where chat = ${chat.id} and kind = 'turn' and stopped_at is null`).length === 0)).toBe(true);
  await chatgptReading({ ...h.t, sql: h.sql });
  expect((await h.sql`select used from windows where name = 'five_hour'`).map((x: { used: number }) => Number(x.used))).toEqual([55]);
}, SLOW);

/**
 * An approved fix running in a chat, as `runApproved` opens it: its open record, carrying its engine's own folder, and
 * its `fixes` row; and the context its Hub server is launched with, which names its approver and that folder.
 */
async function fixIn(h: ChatHome, chat: number, approver: number): Promise<McpContext> {
  const folder = join(h.t.work, `${chat}-fix-${crypto.randomUUID()}`);
  const [r] = await h.sql`insert into turn_records (owner, chat, machine, started_at, preset, preset_id, model, folder)
    values ('fix', ${chat}, 'elsewhere', ${h.t.clock.now()}, ${{ engine: "claude-code" }}, 'test', 'test', ${basename(folder)}) returning id`;
  await h.sql`insert into fixes (warning, problem, owner, pressed_at, plan, state, approver, chat, record)
    values (${`here/vault-${r.id}`}, ${{ key: "x" }}, ${approver}, ${h.t.clock.now()}, 'Merge two notes', 'fixing', ${approver}, ${chat}, ${r.id})`;
  return { home: h.t.home, chat, person: approver, clock: h.t.clock, folder };
}

/** A turn of the chat on an errand another chat's agent sent: its context names no person, as its launch does. */
async function errandIn(h: ChatHome, chat: number, from: number, person: number): Promise<McpContext> {
  const ctx = await openOwnTurn(h, chat, person, "the answer from Desk");
  await h.sql`update messages set kind = 'errand', from_chat = ${from} where id = (select message from turn_records where folder = ${basename(ctx.folder!)})`;
  return { ...ctx, person: null };
}

const closed = (h: ChatHome, ctx: McpContext) => h.sql`update turn_records set ended = 'answered', decided = 'answered' where folder = ${basename(ctx.folder!)}`;

test("[X43][WK07][WK11][CO17][CO35][SR21] a fix running in Mara's General lends its asker to no other turn there, nor borrows theirs: an errand only proposes a worker and cannot stop her council, Bob's worker is his, the fix's is hers", async () => {
  const { h, mara } = await household();
  const bob = await h.person("Bob Hale", { discord: "222" });
  const general = await h.chat(mara.id, "discord", "General");
  const desk = await h.chat(bob.id, "discord", "Desk");
  await h.run(1);
  // A council of Mara's, reading its seats' answers in her General.
  const at = h.t.clock.now();
  await h.sql`insert into councils (chat, asker, label, question, started_at, checkpoint_at, state) values (${general.id}, ${mara.id}, 'Soups', 'Which soup?', ${at}, ${at}, 'reading')`;
  const workers = async () => await h.sql`select task, asker from workers where council is null order by id` as { task: string; asker: number | null }[];
  // An errand from Bob's chat, with a fix of Mara's opened beside it, newer.
  const errand = await errandIn(h, general.id, desk.id, mara.id);
  const fix = await fixIn(h, general.id, mara.id);
  expect(await tool(errand, "hub_worker", { action: "start", task: "Errand soups" })).toEqual({ text: catalogLine("mcpWorkerProposedAsked"), refused: false });
  expect(await workers()).toEqual([]);
  expect(await tool(errand, "hub_council", { action: "stop" })).toEqual({ text: catalogLine("mcpCouncilPersonOnly"), refused: true });
  expect((await h.sql`select state from councils`)[0].state).not.toBe("stopped");
  await closed(h, errand);
  // Bob's own message in her General, newer than the fix: the fix's worker is Mara's, never Bob's.
  const bobs = await openOwnTurn(h, general.id, bob.id, "a worker please");
  expect((await tool(fix, "hub_worker", { action: "start", task: "Fix soups" })).refused).toBe(false);
  // Another fix of hers opened beside Bob's turn, newer: Bob's worker is his own, never Mara's.
  await fixIn(h, general.id, mara.id);
  expect((await tool(bobs, "hub_worker", { action: "start", task: "Bob soups" })).refused).toBe(false);
  expect((await workers()).map((w) => [w.task, Number(w.asker)])).toEqual([["Fix soups", mara.id], ["Bob soups", bob.id]]);
}, SLOW);

test("[X43][AM02][AM12][AM30] beside a running fix, Mara's own turn sends her message as hers, and the fix's engine, which answers no message, sends none, whichever turn is newer", async () => {
  const { h, mara } = await household({ start: false });
  const bob = await h.person("Bob Hale", { discord: "222" });
  const general = await h.chat(mara.id, "discord", "General");
  await h.chat(mara.id, "discord", "Pantry");
  const mine = await openOwnTurn(h, general.id, mara.id, "tell the pantry");
  const fix = await fixIn(h, general.id, mara.id);
  expect((await tool(mine, "hub_message", { action: "send", target: "Pantry", text: "Soup tonight." })).refused).toBe(false);
  const [m] = await h.sql`select message from turn_records where folder = ${basename(mine.folder!)}`;
  const sent = async () => await h.sql`select text, asked_by, chain from messages where from_chat = ${general.id} order by id` as { text: string; asked_by: number; chain: number }[];
  expect((await sent()).map((x) => [x.text, Number(x.asked_by), Number(x.chain)])).toEqual([["Soup tonight.", mara.id, Number(m.message)]]);
  await closed(h, mine);
  // Bob's own message, newer than the fix: the fix's engine sends nothing on his request.
  await openOwnTurn(h, general.id, bob.id, "tell the pantry too");
  expect(await tool(fix, "hub_message", { action: "send", target: "Pantry", text: "Leek too." })).toEqual({ text: catalogLine("mcpMessageNotSent", { reason: catalogLine("messageWhyNoTurn") }), refused: true });
  expect(await sent()).toHaveLength(1);
}, SLOW);

test("[EN33][X43][AP04][VN26] a session kept running reads each call's turn by its own folder: Bob's message's turn is Bob's, with a fix of Mara's running newer beside it", async () => {
  const { h, mara } = await household({ start: false });
  const bob = await h.person("Bob Hale", { discord: "222" });
  const general = await h.chat(mara.id, "discord", "General");
  const kept: McpContext = { home: h.t.home, chat: general.id, clock: h.t.clock, kept: true, folder: join(h.t.work, `${general.id}-session`) };
  const bobs = await openOwnTurn(h, general.id, bob.id, "a question for me");
  await h.sql`update turn_records set folder = ${basename(kept.folder!)} where folder = ${basename(bobs.folder!)}`;
  const [m] = await h.sql`select message from turn_records where folder = ${basename(kept.folder!)}`;
  await fixIn(h, general.id, mara.id);
  expect(await turnNow(kept)).toMatchObject({ person: bob.id, message: Number(m.message) });
}, SLOW);

test("[CH16][X43][SR21] a fix in Mara's General archives, compacts and changes none of her chats, alone or beside her own turn there; her own turn's engine still does", async () => {
  const { h, mara } = await household({ start: false });
  const general = await h.chat(mara.id, "discord", "General");
  await h.chat(mara.id, "discord", "Pantry");
  const fix = await fixIn(h, general.id, mara.id);
  const refusal = { text: catalogLine("mcpOwnMessage"), refused: true };
  const calls = [["chat_archive", { chat: "Pantry" }], ["chat_compact", {}], ["chat_change", { effort: "low" }]] as const;
  for (const [name, args] of calls) expect(await tool(fix, name, args)).toEqual(refusal);
  // Her own message, taken and unanswered beside the fix: the fix's engine borrows nothing from her turn.
  const mine = await openOwnTurn(h, general.id, mara.id, "archive the pantry");
  for (const [name, args] of calls) expect(await tool(fix, name, args)).toEqual(refusal);
  expect(await h.sql`select * from requests`).toEqual([]);
  expect(await tool(mine, "chat_archive", { chat: "Pantry" })).toEqual({ text: catalogLine("mcpChatAsked", { what: "Pantry" }), refused: false });
  expect((await h.sql`select kind, person from requests`).map((r: any) => [r.kind, Number(r.person)])).toEqual([["archive", mara.id]]);
}, SLOW);

test("[X43][SZ09][AP04] a harvest's offer to share a note too asks the chat's own person, whose notes it harvests, though another person wrote there last", async () => {
  const { h, mara } = await household();
  const bob = await h.person("Bob Hale", { discord: "222" });
  const general = mara.discord!;
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, taken, answer) values (${general.id}, 'bob-last', ${bob.id}, 'person', 'The plumber came.', ${h.t.clock.now()}, true, 'Noted.')`;
  const harvest: McpContext = { home: h.t.home, chat: general.id, harvest: true, clock: h.t.clock };
  let told: { text: string; refused: boolean } | undefined;
  void tool(harvest, "ask", { action: { kind: "zone-share", note: "life/plumber", to: "shared", name: "Plumber", links: "Boiler room" } }).then((r) => { told = r; });
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'zone-share' and platform_id is not null`).length === 1, 30)).toBe(true);
  expect(Number((await h.sql`select person from questions where kind = 'zone-share'`)[0].person)).toBe(mara.id);
  // Hers to answer: her Withdraw ends the ask.
  await press(h, "zone-share", "❌ Withdraw", "111");
  expect(await until(h, () => told !== undefined, 30)).toBe(true);
  expect(told!.refused).toBe(false);
}, SLOW);
