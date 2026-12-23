import { usageLines } from "./lines.ts";
import { connect } from "../store/postgres.ts";
import { ADMIN_LOGIN } from "../home.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { modelsIn, priceAt } from "../engines/openrouter.ts";
import { DEFAULT_PRESET, presetId, type Preset } from "../engines/presets.ts";
import { fakeLogin } from "../engines/test-engine.ts";
import { costOf, costWords } from "../board/chats.ts";
import { DEFAULTS, readSettings } from "../settings/settings.ts";
import { cannotRun } from "../chat/setup.ts";
import { request } from "../chat/lifecycle.ts";
import { FakeHarvester } from "../chat/test-lifecycle.ts";
import { said } from "../text/said.ts";
import { doneAll, onDone } from "../test-home.ts";
import { testBoard } from "../board/test-board.ts";
import { cardUntil, chatHome, OPUS, runUntil, setting, type ChatHome } from "../chat/test-chats.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

// Page 208's logins, keys and costs as the chats meet them: a turn records its cost, a refused login or a key with no
// credit holds the message and says so once per person, and a real reply ends it.

afterEach(doneAll, 60_000);

const SLOW = 180_000;
const KEYED: Preset = { engine: "opencode", model: "qwen/qwen3-coder", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" };
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };

/** The Hub's lines in a Discord channel, without their grey mark. */
const lines = async (h: ChatHome, place: string) => (await h.said("discord", place)).map((l) => l.replace(/^-# /, ""));

test("[X13][LG19][LG22] the default OpenRouter setup records paid usage and never assumes an unknown price is zero", async () => {
  const h = await chatHome({ preset: DEFAULT_PRESET });
  // Invented provider prices exercise accounting without claiming a current tariff.
  setting(h, { prices: [{ model: "deepseek/deepseek-v4.1-flash", input: 1, output: 4, from: "2026-01-01" }] });
  const { discord: chat } = await h.person("Mara Lind", { discord: "111" });
  h.script({ tokens: { input: 1000, output: 500, cached: 0 } });
  await h.start();
  const first = h.discord.say(chat!.place, "111", "hello");
  await runUntil(h, first.id, r => r.answered_at !== null);
  expect(await h.sql`select model, cost::float8 as cost, price_input::float8 as input, price_output::float8 as output from turns order by id`).toEqual([
    { model: "deepseek/deepseek-v4.1-flash", cost: 0.003, input: 1, output: 4 },
  ]);
  setting(h, { prices: [] });
  const second = h.discord.say(chat!.place, "111", "again");
  await runUntil(h, second.id, r => r.answered_at !== null);
  expect((await h.sql`select cost from turns order by id desc limit 1`)[0].cost).toBeNull();
}, SLOW);

test("[X13][LG22] a fresh household's default setup records a real cost from the built-in price, cached input included", async () => {
  const h = await chatHome({ preset: DEFAULT_PRESET });
  // Nobody typed a price: the settings file holds none.
  expect(JSON.parse(readFileSync(h.t.home.settings, "utf8")).prices).toBeUndefined();
  const { discord: chat } = await h.person("Mara Lind", { discord: "111" });
  // A default turn as OpenCode reports one: most input fresh, a little from the provider's cache.
  h.script({ tokens: { input: 28596, output: 4, cached: 256 } });
  await h.start();
  const first = h.discord.say(chat!.place, "111", "pong");
  await runUntil(h, first.id, r => r.answered_at !== null);
  const [turn] = await h.sql`select model, cost::float8 as cost, price_input::float8 as input, price_output::float8 as output, price_cached::float8 as cached from turns order by id`;
  expect(turn).toMatchObject({ model: "deepseek/deepseek-v4.1-flash", input: 0.05, output: 0.48, cached: 0.018 });
  expect(turn.cost).toBeCloseTo((28596 * 0.05 + 256 * 0.018 + 4 * 0.48) / 1e6, 12);
}, SLOW);

test("[LG19][LG22] Codex cached input uses its recorded cache price (night H5)", async () => {
  const h = await chatHome({ preset: CODEX });
  setting(h, { prices: [{ model: CODEX.model, input: 0.26, cached: 0.13, output: 0.38, from: "2026-11-01" }] });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  h.script({ tokens: { input: 10070, output: 94, cached: 8960 } });
  await h.start();
  const m = h.discord.say(md!.place, "111", "pong");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect(Number((await h.sql`select cost from turns order by id limit 1`)[0].cost)).toBeCloseTo((1110 * 0.26 + 8960 * 0.13 + 94 * 0.38) / 1e6, 10);
  expect(Number((await h.sql`select price_cached from turns order by id limit 1`)[0].price_cached)).toBe(0.13);
  setting(h, { prices: [{ model: CODEX.model, input: 0.26, output: 0.38, from: "2026-11-01" }] });
  h.script({ tokens: { input: 20140, output: 188, cached: 17920 } });
  const b = h.discord.say(md!.place, "111", "again");
  expect((await runUntil(h, b.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await h.sql`select cost from turns order by id desc limit 1`)[0].cost).toBeNull();
}, SLOW);

for (const engine of ["codex", "opencode"] as const) test(`[LG08][LG28][MS15] ${engine} refused key immediately holds every chat and says why (night M1)`, async () => {
  const preset: Preset = { ...KEYED, engine, effort: engine === "codex" ? "low" : "default" };
  const h = await chatHome({ preset });
  const { id, discord: md } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ refuse: { codex: "unexpected status 401 Unauthorized: User not found., url: https://openrouter.ai/api/v1/responses", opencode: { type: "provider.auth", status: 401, message: "User not found." } } }] });
  await h.start();
  const m = h.discord.say(md!.place, "111", "hello");
  await h.run(8);
  expect((await lines(h, md!.place)).filter((l) => lineLike("lineKeyRefused").test(l))).toEqual([line("lineKeyRefused", { provider: "openrouter", chats: md!.name })]);
  const side = await h.chat(id, "discord", "shopping");
  const other = h.discord.say(side.place, "111", "also hello");
  await h.run(8);
  for (const msg of [m, other]) expect(await cardUntil(h, msg.id, (text) => text.includes(line("waitKey")))).toContain(line("waitKey"));
  expect((await h.sql`select state from logins`)[0].state).toBe("missing");
  for (const msg of [m, other]) {
    expect((await h.message(msg.id)).held).toBe("login");
    expect((await h.card(msg.id))!.buttons.some((b) => b.label === "Stop")).toBe(false);
  }
  await h.run(301);
  expect(h.t.engines.calls()).toHaveLength(1);
  h.script({});
  const b = await testBoard(h.t);
  await b.post("/secrets/set", { name: "keys/openrouter", value: "invented-replacement-key" });
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await runUntil(h, other.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await lines(h, md!.place)).filter((l) => lineLike("lineKeyRefused").test(l))).toHaveLength(1);
}, SLOW);

for (const recovery of [false, true]) test(`[LG08][LG11][LG13][X35] key ${recovery ? "recovery" : "warning"} and its marker survive a failed post together (review M1)`, async () => {
  const h = await chatHome({ preset: KEYED });
  const { id } = await h.person("Mara Lind", { discord: "111" });
  await h.chat(id, "discord", "Shopping");
  await h.sql`insert into logins (provider, login, machine, state) values ('key:openrouter', '', '', 'broken')`;
  const d = { sql: h.sql, clock: h.t.clock, home: h.t.home, machine: h.t.machine, apps: {} };
  const cause = "key-refused|key:openrouter";
  const kind = recovery ? "lineKeyWorks" : "lineKeyRefused";
  if (recovery) {
    await usageLines(d);
    await h.sql`update logins set state = 'works'`;
  }
  const admin = connect(h.t.home, ADMIN_LOGIN);
  onDone(() => admin.close());
  await admin.unsafe(`create function test_fail_post() returns trigger language plpgsql as $$ begin if new.kind = '${kind}' then raise exception 'test refused post'; end if; return new; end $$`);
  await admin.unsafe(`create trigger test_fail_post before insert on posts for each row execute function test_fail_post()`);
  await expect(usageLines(d)).rejects.toThrow("test refused post");
  expect((await h.sql`select 1 from posts where kind = ${kind}`).length).toBe(0);
  expect((await h.sql`select 1 from told where cause = ${cause}`).length).toBe(recovery ? 1 : 0);
  await admin.unsafe(`drop trigger test_fail_post on posts`);
  // Repeated and overlapping passes must still store exactly one line per person.
  await Promise.all([usageLines(d), usageLines(d)]);
  await usageLines(d);
  const rows = await h.sql`select text from posts where kind = ${kind}`;
  expect(rows).toHaveLength(1);
  if (!recovery) expect(rows[0].text).toContain("Shopping");
  expect((await h.sql`select 1 from told where cause = ${cause}`).length).toBe(recovery ? 0 : 1);
}, SLOW);

test("[X03][X18] provider error with an endpoint URL is catalog text in chat (night L3)", async () => {
  const h = await chatHome({ preset: KEYED });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ fail: 'No endpoints found that support tool use. Try disabling "edit". For details visit: https://openrouter.ai/docs/routing' }] });
  await h.start();
  const m = h.discord.say(md!.place, "111", "hello");
  await h.run(10);
  const row = (await h.sql`select reason from turns order by id limit 1`)[0];
  expect(row.reason).toBe(line("turnProviderReason", { reason: "No endpoints found that support tool use" }));
  expect((await h.card(m.id))!.text).not.toContain("openrouter.ai");
}, SLOW);

test("[LG19][LG22] every turn records its cost: Claude Code's as it reports it, at API prices on a plan; another engine's from its tokens and the price in force on its day; with no price, null and \"no price recorded\", never 0", async () => {
  const h = await chatHome({ preset: OPUS });
  setting(h, { presets: [OPUS, KEYED, CODEX], prices: [
    { model: "qwen/qwen3-coder", input: 2, output: 10, from: "2026-01-01" },
    { model: "qwen/qwen3-coder", input: 1, output: 4, from: "2026-11-01" },
    { model: "qwen/qwen3-coder", input: 9, output: 9, from: "2026-12-15" },
  ] });
  const { id, discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const keyed = await h.chat(id, "discord", "keyed");
  await h.sql`update chats set preset = ${presetId(KEYED)}, model = ${KEYED.model}, engine = 'opencode' where id = ${keyed.id}`;
  const codex = await h.chat(id, "discord", "codex");
  await h.sql`update chats set preset = ${presetId(CODEX)}, model = ${CODEX.model}, engine = 'codex' where id = ${codex.id}`;
  h.script({ cost: 0.4321, tokens: { input: 1000, output: 500, cached: 0 } });
  await h.start();
  const a = h.discord.say(dc!.place, "111", "on the plan");
  expect((await runUntil(h, a.id, (r) => r.answered_at !== null)).answered_at).not.toBeNull();
  const b = h.discord.say(keyed.place, "111", "on the key");
  expect((await runUntil(h, b.id, (r) => r.answered_at !== null)).answered_at).not.toBeNull();
  const c = h.discord.say(codex.place, "111", "on codex");
  expect((await runUntil(h, c.id, (r) => r.answered_at !== null)).answered_at).not.toBeNull();
  const turns = await h.sql`select chat::int as chat, cost::float8 as cost, pays, provider from turns order by id` as { chat: number; cost: number | null; pays: string; provider: string }[];
  // Claude Code's own figure, at API prices on its plan.
  expect(turns[0]).toEqual({ chat: Number(dc!.id), cost: 0.4321, pays: "plan", provider: "claude-code" });
  // The price from 1 November: 1000 input at 1 dollar and 500 output at 4 dollars per million tokens.
  expect(turns[1]).toEqual({ chat: Number(keyed.id), cost: 0.003, pays: "key", provider: "key:openrouter" });
  // No price for Codex's model: null, never 0.
  expect(turns[2]).toEqual({ chat: Number(codex.id), cost: null, pays: "plan", provider: "codex" });
  // Each turn records the price it used beside its cost: the key's input and output price and the date it is from.
  const prices = await h.sql`select price_input::float8 as input, price_output::float8 as output, price_from as "from" from turns order by id`;
  expect(prices).toEqual([{ input: null, output: null, from: null }, { input: 1, output: 4, from: "2026-11-01" }, { input: null, output: null, from: null }]);
  const page = { zone: "UTC", gaps: [], dashboards: false };
  const since = new Date("2026-11-01T00:00:00Z");
  expect(costWords(page, await costOf(h.sql, dc!.id, since))).toBe(line("costAtApi", { amount: "0.43" }));
  expect(costWords(page, await costOf(h.sql, keyed.id, since))).toBe(line("costWeek", { amount: "0.00" }));
  expect(costWords(page, await costOf(h.sql, codex.id, since))).toBe(line("costNone"));
}, SLOW);

test("[LG19][LG22][LG17] a resumed Codex turn's tokens and cost are what its running total grew by since the session's last turn, at its model's price, and the Board counts them once", async () => {
  const h = await chatHome({ preset: CODEX });
  setting(h, { prices: [{ model: "gpt-5.5", input: 2, output: 8, from: "2026-11-01" }] });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  h.script({ tokens: { input: 1000, output: 500, cached: 0 } });
  await h.start();
  const a = h.discord.say(md!.place, "111", "first");
  expect((await runUntil(h, a.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  // Codex reports the thread's total: the second turn's total holds the first's.
  h.script({ tokens: { input: 3000, output: 1500, cached: 0 } });
  const b = h.discord.say(md!.place, "111", "second");
  expect((await runUntil(h, b.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  const turns = await h.sql`select session, cost::float8 as cost, input_tokens::int as input, output_tokens::int as output, run_input::int as run from turns order by id` as { session: string; cost: number; input: number; output: number; run: number }[];
  expect(turns[1]!.session).toBe(turns[0]!.session);
  // Each turn keeps its own tokens, the growth of the total, once; the running total is kept apart.
  expect(turns.map((t) => [t.input, t.output, t.run])).toEqual([[1000, 500, 1000], [2000, 1000, 3000]]);
  expect(turns.map((t) => t.cost)).toEqual([(1000 * 2 + 500 * 8) / 1e6, (2000 * 2 + 1000 * 8) / 1e6]);
  // The Board counts each turn's own: 1500 and 3000 tokens, never the totals added up.
  expect((await (await testBoard(h.t)).get("/providers/codex")).text).toContain("2026-11-30: 2 turns, 4,500 tokens");
}, SLOW);

test("[LG08][LG09][LG11][LG13][MS25] a refused login is noticed from the real reply: each person who uses it gets one line per machine, the message waits and its card says why; once a real reply works, each person told gets one line and the waiting message is answered", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const { discord: sd } = await h.person("Sam Okafor", { discord: "222" });
  const recipes = await h.chat(mara, "discord", "recipes");
  // The login worked once, then its credentials are gone: the next reply is refused.
  await h.start();
  const first = h.discord.say(md!.place, "111", "hello");
  expect((await runUntil(h, first.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await h.sql`select state from logins`)[0].state).toBe("works");
  rmSync(join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), ".credentials.json"));
  const m = h.discord.say(recipes.place, "111", "what is for dinner?");
  const n = h.discord.say(md!.place, "111", "and tomorrow?");
  await h.run(6);
  // One line in General for each person who uses the login on this machine, never one per chat (X35).
  const broken = line("lineLoginBroken", { provider: "Claude", machine: h.t.machine, address: `http://${h.t.machine}:1337`, button: "Sign in again" });
  expect((await lines(h, md!.place)).filter((l) => l.includes("needs a new sign-in"))).toEqual([broken]);
  expect((await lines(h, sd!.place)).filter((l) => l.includes("needs a new sign-in"))).toEqual([broken]);
  // No message is dropped: they wait, none failed, and the card says why.
  for (const x of [m, n]) expect((await h.message(x.id)).outcome).toBeNull();
  expect((await h.message(m.id)).held ?? (await h.message(n.id)).held).toBe("login");
  expect((await h.card(m.id) ?? await h.card(n.id))!.text).toContain(line("waitLogin"));
  expect((await h.sql`select state from logins`)[0].state).toBe("broken");
  // Nothing runs to test the login: no engine start until the retry is due.
  const starts = h.t.engines.calls().length;
  await h.run(10);
  expect(h.t.engines.calls().length).toBe(starts);
  // Someone logs in; the retry after Retry is a real reply, which works, and each person told hears it once.
  fakeLogin(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  await h.run(5 * 60);
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await runUntil(h, n.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(2);
  const works = line("lineLoginWorks", { provider: "Claude", machine: h.t.machine });
  expect((await lines(h, md!.place)).filter((l) => l === works)).toEqual([works]);
  expect((await lines(h, sd!.place)).filter((l) => l === works)).toEqual([works]);
  expect((await h.sql`select state from logins`)[0].state).toBe("works");
  expect(await h.sql`select * from told`).toEqual([]);
}, SLOW);

/** OpenRouter's 402 body, as its docs give it (Limits: "Handling 402 errors"), with the `limit_source` named. */
const orBody = (source: string, reason = "") => JSON.stringify({ error: { code: 402, message: "This request would exceed your available credits.", metadata: { ...(reason ? { reason } : {}), limit_source: source, remedy_hint: "Add credits." } } });

test("[LG40] a key whose provider says the account has no credit: the message waits and its card says so, each person is told once naming their chats that wait, by the provider's name and site, the Board warns; a try that fails otherwise keeps the warning; the next try that works ends it, the chat goes on and each person told hears it is back", async () => {
  expect(DEFAULTS().creditRetry).toBe(30);
  const FAMILY: Preset = { ...KEYED, key: "family-credit" };
  const h = await chatHome({ preset: FAMILY });
  writeFileSync(join(h.t.home.keys, "family-credit"), "sk-or-v1-test-0123456789abcdef\n");
  setting(h, { creditRetry: 2 });
  const { id, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const keyed = await h.chat(id, "discord", "keyed");
  const other = await h.chat(id, "discord", "other");
  // OpenRouter's 402 for a balance that cannot cover the request, as OpenCode 2.1.4 reports it: its session error
  // with the provider's body.
  h.script({ steps: [{ refuse: { opencode: { type: "provider.quota", status: 402, message: "Insufficient credits", body: orBody("openrouter_credits") } } }] });
  await h.start();
  const m = h.discord.say(keyed.place, "111", "plan the week");
  const o = h.discord.say(other.place, "111", "and the shopping");
  await h.run(8);
  for (const x of [m, o]) expect((await h.message(x.id)).outcome).toBeNull();
  const told = (await lines(h, md!.place)).filter((l) => l.includes("out of credit"));
  expect(told).toEqual([line("lineOutOfCredit", { provider: "openrouter", chats: "keyed and other", n: "2" })]);
  expect((await h.card(m.id))!.text).toContain(line("waitCredit"));
  const [w] = await h.sql`select * from warnings where kind = 'out-of-credit'`;
  expect<string>(said(w.what)).toBe(`openrouter: ${line("creditValue", { time: "30 Nov 2026 at 09:00" })}.`);
  const b = await testBoard(h.t);
  expect((await b.get("/")).text).toContain("OpenRouter key Spent over 7 days");
  // The next try fails another way: the warning stays, and nobody hears the credit is back.
  h.script({ steps: [{ refuse: { opencode: { type: "provider.internal", status: 500, message: "upstream error" } } }] });
  const starts = h.t.engines.calls().length;
  await h.run(60);
  expect(h.t.engines.calls().length).toBe(starts);
  await h.run(70);
  expect(h.t.engines.calls().length).toBe(starts + 1);
  await h.run(3);
  expect((await lines(h, md!.place)).filter((l) => l.includes("credit again"))).toEqual([]);
  expect((await h.sql`select * from warnings where kind = 'out-of-credit'`).length).toBe(1);
  // Credit is added; no new message is needed: the try after Credit retry answers both.
  h.script({});
  await h.run(130);
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await runUntil(h, o.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(2);
  expect((await lines(h, md!.place)).filter((l) => l.includes("credit again"))).toEqual([line("lineCreditBack", { provider: "openrouter" })]);
  expect(await h.sql`select * from warnings where kind = 'out-of-credit'`).toEqual([]);
}, SLOW);

for (const key of [false, true]) test(`[LG08][LG40][MS25] an acknowledged ${key ? "credit" : "login"} retry that loses admission stays queued (merge review)`, async () => {
  const h = await chatHome({ preset: key ? KEYED : OPUS });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  if (key) h.script({ steps: [{ refuse: { opencode: { type: "provider.quota", status: 402, message: "Insufficient credits", body: orBody("openrouter_credits") } } }] });
  else rmSync(join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), ".credentials.json"));
  await h.start();
  const m = h.discord.say(md!.place, "111", "Plan dinner");
  expect((await runUntil(h, m.id, (r) => r.held !== null)).held).toBe(key ? "credit" : "login");
  await h.stop();
  const row = await h.message(m.id);
  expect(row.acked_at).not.toBeNull();
  const admin = connect(h.t.home, ADMIN_LOGIN);
  onDone(() => admin.close());
  // Another chat takes the due retry after this chat's eligibility check, during its message claim.
  // The trigger makes that interleaving deterministic without replacing the real admission code.
  await admin.unsafe(`create function test_retry_taken() returns trigger language plpgsql as $$ begin
    update logins set retry_at = '${new Date(h.t.clock.now().getTime() + 60_000).toISOString()}';
    return new; end $$`);
  await admin.unsafe(`create trigger test_retry_taken after update of taken on messages for each row
    when (new.taken and old.held is not null) execute function test_retry_taken()`);
  await h.sql`update logins set retry_at = ${h.t.clock.now()}`;
  h.script({});
  if (!key) fakeLogin(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  const starts = h.t.engines.calls().length;
  await h.start();
  await h.run(3);
  expect(h.t.engines.calls().length).toBe(starts);
  expect((await h.message(m.id)).taken).toBe(false);
  expect((await h.message(m.id)).held).toBe(key ? "credit" : "login");
  await admin.unsafe("drop trigger test_retry_taken on messages");
  await h.run(61);
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await h.sql`select state from logins`)[0].state).toBe("works");
}, SLOW);

releaseTest("[MS15][LG28] a provider that fails is told only on its second failure, on the Board; the card says why from the first failure; it is tried again every Retry, and the message is answered once it works", async () => {
  expect(DEFAULTS().providerRetry).toBe(5);
  expect(DEFAULTS().failuresBeforeTelling).toBe(2);
  const h = await chatHome({ preset: KEYED });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  // OpenRouter's in-flight budget, a 402 its docs call passing, is the provider failing, never no credit.
  h.script({ steps: [{ refuse: { opencode: { type: "provider.quota", status: 402, message: "in-flight budget", body: orBody("openrouter_in_flight_budget", "in_flight_budget_exhausted") } } }] });
  await h.start();
  const m = h.discord.say(md!.place, "111", "hello");
  await h.run(5);
  expect((await h.message(m.id)).held).toBe("provider");
  expect(await h.sql`select * from warnings where kind = 'out-of-credit'`).toEqual([]);
  // The first failure: nobody hears of it.
  expect(await h.sql`select * from warnings where kind = 'provider-failing'`).toEqual([]);
  expect((await h.card(m.id))?.text ?? "").toMatch(lineLike("waitLastTry"));
  expect(h.t.engines.calls().length).toBe(1);
  // OpenCode's own free-usage limit is the provider failing too (to-session-error.ts: provider.free-limit).
  h.script({ steps: [{ refuse: { opencode: { type: "provider.free-limit", message: "Free usage limit reached" } } }] });
  await h.run(5 * 60);
  expect(h.t.engines.calls().length).toBe(2);
  await h.run(3);
  const [w] = await h.sql`select * from warnings where kind = 'provider-failing'`;
  expect<string>(said(w.what)).toBe(`openrouter: ${line("failingValue", { count: "2" })}. Last error: ${line("turnProviderReason", { reason: "Free usage limit reached" })}.`);
  expect((await h.card(m.id))!.text).toMatch(/the model provider returned an error: "Free usage limit reached"\. Trying again in \d+ s/);
  h.script({});
  await h.run(5 * 60);
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(2);
  expect(await h.sql`select * from warnings where kind = 'provider-failing'`).toEqual([]);
}, SLOW);

test("[LG25] a key has no plan window and never pauses for one: with the plan at its hold line, a chat on a key still answers and nothing is read as its window", async () => {
  const h = await chatHome({ preset: KEYED });
  setting(h, { presets: [KEYED, OPUS] });
  const { id, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const plan = await h.chat(id, "discord", "plan");
  await h.sql`update chats set preset = ${presetId(OPUS)}, model = 'opus', engine = 'claude-code' where id = ${plan.id}`;
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date("2026-11-30T12:00:00Z")}, ${h.t.clock.now()})`;
  await h.start();
  const k = h.discord.say(md!.place, "111", "on the key");
  const p = h.discord.say(plan.place, "111", "on the plan");
  expect((await runUntil(h, k.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(3);
  expect((await h.message(k.id)).delivered_at).not.toBeNull();
  expect((await h.message(p.id)).acked_at).toBeNull();
  expect((await h.sql`select engine from windows`).map((r: { engine: string }) => r.engine)).toEqual(["claude-code"]);
}, SLOW);

test("[LG01][LG02] each machine keeps its own login: a login refused on one machine holds only the chats there and names that machine; a person with a login of their own runs on it, everyone else on the household's", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const { discord: sd } = await h.person("Sam Okafor", { discord: "222" });
  setting(h, { logins: [{ engine: "claude-code", person: String(mara) }] });
  fakeLogin(engineHome(h.t.home, "claude-code", `person-${mara}`), "claude-code");
  await h.start();
  const m = h.discord.say(md!.place, "111", "mine");
  const s = h.discord.say(sd!.place, "222", "household");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await runUntil(h, s.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  const homes = h.t.engines.calls().map((c) => c.env.CLAUDE_CONFIG_DIR);
  expect(homes.sort()).toEqual([engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), engineHome(h.t.home, "claude-code", `person-${mara}`)].sort());
  // Mara's own login broken on this machine holds her chats here; the household's broken on the machine "attic" holds
  // nothing here, and nobody here is told of it.
  const far = new Date("2026-12-01T00:00:00Z");
  await h.sql`insert into logins (provider, login, machine, state, why, since, retry_at, worked) values ('claude-code', ${`person-${mara}`}, ${h.t.machine}, 'broken', 'Not logged in', ${h.t.clock.now()}, ${far}, true)
              on conflict (provider, login, machine) do update set state = 'broken', why = excluded.why, since = excluded.since, retry_at = excluded.retry_at`;
  await h.sql`insert into logins (provider, login, machine, state, why, since, retry_at, worked) values ('claude-code', 'household', 'attic', 'broken', 'Not logged in', ${h.t.clock.now()}, ${far}, true)`;
  const held = h.discord.say(md!.place, "111", "still here?");
  const sam = h.discord.say(sd!.place, "222", "and me?");
  expect((await runUntil(h, sam.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(3);
  expect((await h.message(held.id)).acked_at).toBeNull();
  expect((await lines(h, md!.place)).filter((l) => l.includes("needs a new sign-in"))).toEqual([line("lineLoginBroken", { provider: "Claude", machine: h.t.machine, address: `http://${h.t.machine}:1337`, button: "Sign in again" })]);
  expect((await lines(h, sd!.place)).filter((l) => l.includes("needs a new sign-in"))).toEqual([]);
}, SLOW);

releaseTest("[LG08][LG13][LG28] each engine's own refused-login words, as its pinned source writes them, hold the message and reach each person, and a real reply that works ends it: Claude Code's `authentication_failed`, Codex's refresh refused for good on its error stream; Codex's failed connection is the provider failing", async () => {
  const h = await chatHome({ preset: OPUS });
  setting(h, { presets: [OPUS, CODEX] });
  const { id, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const codex = await h.chat(id, "discord", "codex");
  await h.sql`update chats set preset = ${presetId(CODEX)}, model = ${CODEX.model}, engine = 'codex' where id = ${codex.id}`;
  await h.start();
  const answered = async (place: string, text: string) => { const m = h.discord.say(place, "111", text); expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull(); };
  await answered(md!.place, "hello");
  await answered(codex.place, "hello");
  // Claude Code: the assistant message's `error` (Agent SDK, SDKAssistantMessageError).
  h.script({ steps: [{ refuse: { claude: "authentication_failed" } }] });
  const c = h.discord.say(md!.place, "111", "on claude");
  await h.run(4);
  expect((await h.message(c.id)).held).toBe("login");
  // Codex: "Your access token could not be refreshed ..." on its error stream as it ends (login/src/auth/manager.rs).
  h.script({ steps: [{ die: "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again." }] });
  const x = h.discord.say(codex.place, "111", "on codex");
  await h.run(4);
  expect((await h.message(x.id)).held).toBe("login");
  expect((await h.message(x.id)).outcome).toBeNull();
  const said = (await lines(h, md!.place)).filter((l) => l.includes("needs a new sign-in"));
  expect(said.sort()).toEqual([line("lineLoginBroken", { provider: "ChatGPT", machine: h.t.machine, address: `http://${h.t.machine}:1337`, button: "Sign in again" }),
    line("lineLoginBroken", { provider: "Claude", machine: h.t.machine, address: `http://${h.t.machine}:1337`, button: "Sign in again" })]);
  // Both logged in again: the retry is a real reply, and each works again.
  h.script({});
  await h.run(5 * 60);
  for (const m of [c, x]) expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(2);
  expect((await lines(h, md!.place)).filter((l) => l.includes("works again")).sort()).toEqual([line("lineLoginWorks", { provider: "ChatGPT", machine: h.t.machine }), line("lineLoginWorks", { provider: "Claude", machine: h.t.machine })]);
  // Codex's "Connection failed: ..." (protocol/src/error.rs, ConnectionFailed) is the provider failing: the message waits.
  h.script({ steps: [{ die: "Connection failed: error sending request for url (https://chatgpt.com/backend-api/codex/responses)" }] });
  const f = h.discord.say(codex.place, "111", "again");
  await h.run(4);
  expect((await h.message(f.id)).held).toBe("provider");
  expect((await h.message(f.id)).outcome).toBeNull();
}, SLOW);

test("[LG09] a login reads logged in only once a real reply proved it: a first reply that fails on the provider leaves it not verified", async () => {
  const h = await chatHome({ preset: CODEX });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  const b = await testBoard(h.t);
  h.script({ steps: [{ die: "stream disconnected before completion: error decoding response body" }] });
  await h.start();
  const m = h.discord.say(md!.place, "111", "hello");
  await h.run(4);
  expect((await h.message(m.id)).held).toBe("provider");
  const page = (await b.get("/providers/codex")).text;
  expect(page).toContain(`${h.t.machine}: ${line("loginRowUnverified")}`);
  expect(page).not.toMatch(lineLike("loginRowWorks"));
  h.script({});
  await h.run(5 * 60);
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await b.get("/providers/codex")).text).toContain(`${h.t.machine}: ${line("loginRowWorks", { time: "30 Nov 2026 at 09:0" })}`);
}, SLOW);

test("[LG02] a person's own login counts where a setup is checked: a person with only their own login can run the plan on a machine and nobody else can, and the machine's published logins follow a login that finishes", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara } = await h.person("Mara Lind", { discord: "111" });
  const { id: sam } = await h.person("Sam Okafor", { discord: "222" });
  setting(h, { logins: [{ engine: "claude-code", person: String(mara) }] });
  rmSync(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), { recursive: true, force: true });
  fakeLogin(engineHome(h.t.home, "claude-code", `person-${mara}`), "claude-code");
  await h.start();
  await h.run(2);
  const published = async () => ((await h.sql`select logins from in_touch where machine = ${h.t.machine}`)[0]?.logins ?? []) as string[];
  expect(await published()).toContain(`claude-code/person-${mara}`);
  const a = readSettings(h.t.home.settings).agents;
  expect(cannotRun(a, OPUS, h.t.machine, await published(), String(mara))).toBeNull();
  expect(cannotRun(a, OPUS, h.t.machine, await published(), String(sam))).not.toBeNull();
  // The household's login finishes on this machine: the next tick publishes it, and Sam can run the plan.
  fakeLogin(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  await h.run(2);
  expect(cannotRun(a, OPUS, h.t.machine, await published(), String(sam))).toBeNull();
}, SLOW);

test("[LG02][MS25] a compact's harvest and handover pass the gate every run passes, on the chat's own login: at the hold line nothing of it runs; a refused login on its handover is recorded as a turn's", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { logins: [{ engine: "claude-code", person: String(mara) }] });
  fakeLogin(engineHome(h.t.home, "claude-code", `person-${mara}`), "claude-code");
  const harvester = new FakeHarvester();
  await h.start({ harvester });
  const m = h.discord.say(md!.place, "111", "hello");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  // The plan held: a compact by the setting harvests nothing and writes no handover.
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', ${`person-${mara}`}, 'five_hour', 100, ${new Date("2026-11-30T12:00:00Z")}, ${h.t.clock.now()})`;
  const starts = h.t.engines.calls().length;
  await request(h.sql, { chat: md!.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  await h.run(6);
  expect(harvester.runs).toEqual([]);
  expect(h.t.engines.calls().length).toBe(starts);
  expect((await lines(h, md!.place)).some((l) => lineLike("waitPlan").test(l))).toBe(true);
  // Released: the compact asked again runs, and its handover runs in Mara's own login's home.
  await h.sql`delete from windows`;
  rmSync(join(engineHome(h.t.home, "claude-code", `person-${mara}`), ".credentials.json"));
  await request(h.sql, { chat: md!.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  await h.run(6);
  expect(harvester.runs.length).toBe(1);
  expect(h.t.engines.calls().length).toBe(starts + 1);
  const handover = h.t.engines.calls().at(-1)!;
  expect(handover.env.CLAUDE_CONFIG_DIR).toBe(engineHome(h.t.home, "claude-code", `person-${mara}`));
  // Its login refused: the login's state says so, as a turn's would, and the compact, which cannot run now, says why.
  expect((await h.sql`select state from logins where login = ${`person-${mara}`}`)[0].state).toBe("broken");
  expect((await lines(h, md!.place)).some((l) => l.includes(line("waitLogin")))).toBe(true);
  // A message meanwhile waits on the refused login, and is answered once the login works again.
  const w = h.discord.say(md!.place, "111", "still there?");
  await h.run(4);
  expect((await h.message(w.id)).acked_at).toBeNull();
  fakeLogin(engineHome(h.t.home, "claude-code", `person-${mara}`), "claude-code");
  await h.run(5 * 60);
  expect((await runUntil(h, w.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await h.sql`select state from logins where login = ${`person-${mara}`}`)[0].state).toBe("works");
}, SLOW);

test("[X26] the lines of logins and plans are types a person marks important: during quiet hours a login line of a type marked important comes through, and the Board offers each type", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const { id: sam, discord: sd } = await h.person("Sam Okafor", { discord: "222" });
  // 09:00 now: both are in quiet hours; Mara marked a broken login important.
  await h.sql`update people set quiet = '08:00-10:00' where id in (${mara}, ${sam})`;
  await h.sql`update people set important = ${h.sql.array(["lineLoginMissing"], "text")} where id = ${mara}`;
  rmSync(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), { recursive: true, force: true });
  await h.start();
  h.discord.say(md!.place, "111", "hello");
  await h.run(6);
  const missing = line("lineLoginMissing", { provider: "Claude", machine: h.t.machine, address: `http://${h.t.machine}:1337`, button: "Sign in" });
  expect((await lines(h, md!.place)).filter((l) => l.includes("has no login"))).toEqual([missing]);
  expect((await lines(h, sd!.place)).filter((l) => l.includes("has no login"))).toEqual([]);
  const b = await testBoard(h.t);
  const [first] = await h.sql`select id from people order by id limit 1`;
  expect((await b.get(`/settings/people/${first.id}`)).text).toContain(line("typeLoginMissing"));
}, SLOW);

test("[LG04] a login's person is one plain word: a setting that names a path is refused where settings are read and shown on the Board, and no login home outside the Hub's is ever made", async () => {
  const h = await chatHome({ preset: OPUS });
  const b = await testBoard(h.t);
  setting(h, { logins: [{ engine: "codex", person: "../../../../outside" }] });
  const read = readSettings(h.t.home.settings);
  expect(String(read.problem)).toContain(line("badLogins"));
  expect(read.agents.logins).toEqual([]);
  for (const bad of ["person-../../x", "..", "", "a/b", "."]) expect(() => engineHome(h.t.home, "codex", bad)).toThrow("[login-name]");
  await b.post("/check", {});
  await b.settle();
  expect((await b.get("/")).text).toContain(`Reason: ${line("badSettingsFile", { reason: line("badLogins") })}`);
}, SLOW);

test("[LG14][LG10] page 208's settings are on the Board: a plan preset's three lines, and a plan's login with its person and machines, each saved through the settings and refused when out of range", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara } = await h.person("Mara Lind", { discord: "111" });
  const b = await testBoard(h.t);
  const version = async () => (await b.settings()).html.match(/name="version" value="([^"]+)"/)![1]!;
  const page = (await b.get("/settings/agents")).text + (await b.get("/settings/keys")).text;
  for (const words of [line("planLineBackground"), line("planLoginsWho")]) expect(page).toContain(words);
  await b.post("/presets/lines", { version: await version(), preset: presetId(OPUS), background: "70", notice: "80", hold: "90" });
  expect(readSettings(h.t.home.settings).agents.presets[0]).toEqual({ ...OPUS, background: 70, notice: 80, hold: 90 });
  const refused = await b.post("/presets/lines", { version: await version(), preset: presetId(OPUS), background: "70", notice: "80", hold: "101" });
  expect(refused.text).toContain("Not saved:");
  expect(readSettings(h.t.home.settings).agents.presets[0]!.hold).toBe(90);
  await b.post("/presets/login", { version: await version(), engine: "codex", person: String(mara), machines: "attic, cellar" });
  expect(readSettings(h.t.home.settings).agents.logins).toEqual([{ engine: "codex", person: String(mara), machines: ["attic", "cellar"] }]);
  expect((await b.get("/settings/keys")).text).toContain("Codex: Mara Lind on attic, cellar");
  await b.post("/presets/login", { version: await version(), engine: "codex", person: String(mara), machines: "", remove: "yes" });
  expect(readSettings(h.t.home.settings).agents.logins).toEqual([]);
}, SLOW);

test("[EN32][LG40][MS15] a chat on its fallback is the fallback's: a key out of credit there holds it with the credit reason on its card, and its person is told the chat waits on that key", async () => {
  const CODEX_KEY: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "key", key: "openai" };
  const h = await chatHome({ preset: CODEX });
  writeFileSync(join(h.t.home.keys, "openai"), "sk-test-0123456789abcdef\n");
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { presets: [CODEX, CODEX_KEY], household: presetId(CODEX), people: { [String(mara)]: { fallback: presetId(CODEX_KEY) } } });
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('codex', 'household', 'five_hour', 100, ${new Date("2026-11-30T12:00:00Z")}, ${h.t.clock.now()})`;
  // Codex's QuotaExceeded, which it gives for an `insufficient_quota` answer (codex-api/src/api_bridge.rs).
  h.script({ steps: [{ refuse: { codex: "Quota exceeded. Check your plan and billing details." } }] });
  await h.start();
  const m = h.discord.say(md!.place, "111", "hello");
  await h.run(6);
  expect((await h.sql`select fallback from chats where id = ${md!.id}`)[0].fallback).toBe(presetId(CODEX_KEY));
  expect((await h.message(m.id)).held).toBe("credit");
  expect((await cardUntil(h, m.id, (t) => t.includes("credit")))).toContain(line("waitCredit"));
  expect((await lines(h, md!.place)).filter((l) => l.includes("out of credit"))).toEqual([line("lineOutOfCredit", { provider: "openai", chats: "General", n: "30" })]);
}, SLOW);

/** OpenAI's error body for an organization with no prepaid credit left (OpenAI API docs, Error codes). */
const NO_CREDIT_BODY = JSON.stringify({ error: { message: "Your organization has no prepaid credits remaining.", type: "insufficient_quota", code: "credit_balance_exhausted" } });
const OPENAI_KEY: Preset = { engine: "opencode", model: "gpt-5.5", provider: "openai", effort: "default", pays: "key", key: "openai" };

test("[LG40] OpenAI's 429 `credit_balance_exhausted` is out of credit, read before its status: the message waits with the credit reason; the line reaches only a person with a chat that waits, and names only those", async () => {
  const h = await chatHome({ preset: OPENAI_KEY });
  writeFileSync(join(h.t.home.keys, "openai"), "sk-test-0123456789abcdef\n");
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  const { discord: sd } = await h.person("Sam Okafor", { discord: "222" });
  h.script({ steps: [{ refuse: { opencode: { type: "provider.quota", status: 429, message: "Your organization has no prepaid credits remaining.", body: NO_CREDIT_BODY } } }] });
  await h.start();
  const m = h.discord.say(md!.place, "111", "plan the week");
  await h.run(6);
  expect((await h.message(m.id)).held).toBe("credit");
  expect((await h.card(m.id))!.text).toContain(line("waitCredit"));
  const credit = (who: string) => line("lineOutOfCredit", { provider: "openai", chats: who, n: "30" });
  expect((await lines(h, md!.place)).filter((l) => l.includes("out of credit"))).toEqual([credit("General")]);
  // Sam's chat is on the key, and nothing of his waits: nobody tells him his chats wait.
  expect((await lines(h, sd!.place)).filter((l) => l.includes("out of credit"))).toEqual([]);
  const s = h.discord.say(sd!.place, "222", "and mine?");
  expect((await runUntil(h, s.id, () => true)).acked_at).toBeNull();
  await h.run(4);
  expect((await h.message(s.id)).acked_at).toBeNull();
  expect((await lines(h, sd!.place)).filter((l) => l.includes("out of credit"))).toEqual([credit("General")]);
}, SLOW);

test("[LG28] a throttle is the provider failing, never out of credit: OpenAI's 429 that names no credit through OpenCode, and Codex's `RateLimitExceeded` inside its stream, wait and are answered on the try after Retry", async () => {
  const h = await chatHome({ preset: OPENAI_KEY });
  writeFileSync(join(h.t.home.keys, "openai"), "sk-test-0123456789abcdef\n");
  setting(h, { presets: [OPENAI_KEY, CODEX] });
  const { id, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const codex = await h.chat(id, "discord", "codex");
  await h.sql`update chats set preset = ${presetId(CODEX)}, model = ${CODEX.model}, engine = 'codex' where id = ${codex.id}`;
  h.script({ steps: [{ refuse: { opencode: { type: "provider.rate-limit", status: 429, message: "Rate limit reached for requests", body: JSON.stringify({ error: { message: "Rate limit reached for requests", type: "requests", code: "rate_limit_exceeded" } }) } } }] });
  await h.start();
  const m = h.discord.say(md!.place, "111", "on the key");
  await h.run(4);
  expect((await h.message(m.id)).held).toBe("provider");
  // Codex's RateLimitExceeded, as protocol/src/error.rs renders it: "rate limit exceeded: {0}".
  h.script({ steps: [{ refuse: { codex: "rate limit exceeded: Rate limit reached for gpt-5.5 in organization org-test on tokens per min." } }] });
  const x = h.discord.say(codex.place, "111", "on codex");
  await h.run(4);
  expect((await h.message(x.id)).held).toBe("provider");
  expect((await h.message(x.id)).outcome).toBeNull();
  expect(await h.sql`select * from warnings where kind = 'out-of-credit'`).toEqual([]);
  h.script({});
  await h.run(5 * 60);
  for (const y of [m, x]) expect((await runUntil(h, y.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
}, SLOW);

releaseTest("[LG28] OpenCode invalid provider output is held and told on its second failure; a working reply ends it", async () => {
  const h = await chatHome({ preset: KEYED });
  writeFileSync(join(h.t.home.keys, "openrouter"), "sk-or-v1-test-0123456789abcdef\n");
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  // OpenCode 2.1.4's session errors: core/src/session/to-session-error.ts, Authentication and InvalidProviderOutput.
  for (const [type, message] of [["provider.invalid-output", "The provider's answer could not be read"]] as const) {
    h.script({ steps: [{ refuse: { opencode: { type, message } } }] });
    await h.start();
    const m = h.discord.say(md!.place, "111", type);
    await h.run(4);
    expect((await runUntil(h, m.id, (r) => r.held !== null)).held).toBe("provider");
    expect((await h.message(m.id)).outcome).toBeNull();
    await h.run(5 * 60);
    expect(await cardUntil(h, m.id, (t) => lineLike("waitLastTry").test(t))).toContain(`${line("turnProviderReason", { reason: "The provider's answer could not be read" })}.`);
    const [w] = await h.sql`select * from warnings where kind = 'provider-failing'`;
    expect<string>(said(w.what)).toBe(`openrouter: ${line("failingValue", { count: "2" })}. Last error: ${line("turnProviderReason", { reason: "The provider's answer could not be read" })}.`);
    h.script({});
    await h.run(5 * 60);
    expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
    await h.run(2);
    expect(await h.sql`select * from warnings where kind = 'provider-failing'`).toEqual([]);
  }
}, SLOW);

for (const kept of [false, true]) test(`[LG08][MS25] an old key's late refusal never holds the key set meanwhile, kept=${kept} (review M1)`, async () => {
  const h = await chatHome({ preset: KEYED });
  const { id, discord: first } = await h.person("Mara Lind", { discord: "111" });
  const second = await h.chat(id, "discord", "Recipes");
  await h.sql`update chats set kept = ${kept}`;
  const a = join(h.t.root, "first-key-result.json");
  const b = join(h.t.root, "late-key-result.json");
  h.script({ cases: [{ when: "first old request", steps: [{ wait: a }] }], steps: [{ wait: b }] });
  await h.start();
  const one = h.discord.say(first!.place, "111", "first old request");
  const two = h.discord.say(second.place, "111", "second old request");
  // Both runs hold the old key; the turns run on while the clock moves, so nothing here waits for them to end.
  for (let i = 0; i < 20 && h.t.engines.calls().length < 2; i++) await h.run(1, ["turn"]);
  expect(h.t.engines.calls()).toHaveLength(2);
  const state = async () => (await h.sql`select state from logins where provider = 'key:openrouter'`)[0]?.state;
  const refused = [{ refuse: { opencode: { type: "provider.auth", status: 401, message: "User not found." } } }];
  writeFileSync(a, JSON.stringify(refused));
  expect((await runUntil(h, one.id, (r) => r.held === "login")).held).toBe("login");
  expect(await state()).toBe("missing");
  await (await testBoard(h.t)).post("/secrets/set", { name: "keys/openrouter", value: "invented-replacement-key" });
  expect(await state()).toBe("unverified");
  h.script({});
  writeFileSync(b, JSON.stringify(refused));
  // The second old run's refusal lands after the replacement: it says nothing of the new key.
  for (let i = 0; i < 300 && (await h.sql`select 1 from turns where ended <> 'answered'`).length < 2; i++) await Bun.sleep(20);
  expect(await h.sql`select 1 from turns where ended <> 'answered'`).toHaveLength(2);
  expect(["unverified", "works"]).toContain(await state());
  expect((await runUntil(h, one.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await runUntil(h, two.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect(await state()).toBe("works");
}, SLOW);

test("[MS15] a provider's failure stays on the card through its retry, until a try works (review N1)", async () => {
  const h = await chatHome({ preset: KEYED });
  const { discord: chat } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ refuse: { opencode: { type: "provider.rate-limit", status: 429, message: "Rate limited upstream" } } }] });
  await h.start();
  const m = h.discord.say(chat!.place, "111", "Hello");
  await h.run(5);
  expect((await h.message(m.id)).held).toBe("provider");
  expect((await h.card(m.id))?.text ?? "").toMatch(lineLike("waitLastTry"));
  // The retry streams a reply and then waits on its model: the provider has not yet answered a try.
  const release = join(h.t.root, "retry-result.json");
  h.script({ steps: [{ text: "Trying again." }, { tool: "bash", input: { command: "ls" } }, { wait: release }] });
  h.t.clock.advance(5 * 60_000);
  for (let i = 0; i < 20 && h.t.engines.calls().length < 2; i++) await h.run(1, ["turn"]);
  expect(h.t.engines.calls()).toHaveLength(2);
  expect(await cardUntil(h, m.id, (text) => text.includes(line("stepShell")), 20)).toContain(line("stepShell"));
  expect((await h.message(m.id)).held).toBeNull();
  await h.run(3, ["turn"]);
  expect((await h.card(m.id))!.text).toContain(line("turnProviderReason", { reason: "Rate limited upstream" }));
  writeFileSync(release, JSON.stringify([{ text: "Recovered." }]));
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(2);
  expect((await h.card(m.id))?.text ?? "").not.toMatch(lineLike("waitLastTry"));
}, SLOW);

test("[LG22][EN26] OpenRouter's list gives each model its maker, its efforts and its price in dollars per million tokens, at the hour asked; batch variants and models without tools are left out", () => {
  const raw = (id: string, name: string, more: object = {}) => ({ id, name, supported_parameters: ["tools"], architecture: { input_modalities: ["text"], output_modalities: ["text"] }, pricing: { prompt: "0.00000005", completion: "0.00000048", input_cache_read: "0.000000018" }, ...more });
  const [flash, auto, ...rest] = modelsIn({ data: [
    raw("vendor/flash", "Vendor: Flash 1", { created: 2, reasoning: { supported_efforts: ["high", "low"] }, pricing: { prompt: "0.00000005", completion: "0.00000048", input_cache_read: "0.000000018", overrides: [{ utc_days: ["monday"], utc_start: 1000, utc_end: 0, prompt: "0.0000001", completion: "0.00000096" }] } }),
    raw("openrouter/auto", "Auto Router", { created: 1, pricing: { prompt: "-1", completion: "-1" } }),
    raw("vendor/flash:batch", "Vendor: Flash 1 (batch)"), raw("vendor/draw", "Vendor: Draw", { supported_parameters: [] }),
  ] });
  expect(rest).toEqual([]);
  expect(flash).toMatchObject({ id: "vendor/flash", group: "Vendor", name: "Flash 1", efforts: ["high", "low"], price: { input: 0.05, output: 0.48, cached: 0.018 } });
  expect(auto).toMatchObject({ group: "OpenRouter", name: "Auto Router" });
  expect(priceAt(auto, new Date("2026-12-14T12:00:00Z"))).toBeNull();
  expect(priceAt(flash, new Date("2026-12-14T09:59:00Z"))).toMatchObject({ model: "vendor/flash", input: 0.05, output: 0.48 });
  expect(priceAt(flash, new Date("2026-12-14T23:59:00Z"))).toMatchObject({ input: 0.1, output: 0.96 });
  expect(priceAt(flash, new Date("2026-12-15T12:00:00Z"))).toMatchObject({ input: 0.05 });
});
