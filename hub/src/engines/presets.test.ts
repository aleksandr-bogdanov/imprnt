import { household, ownTurn, tool, until } from "../chat/test-lifecycle.ts";
import { request } from "../chat/lifecycle.ts";
import { setting, type ChatHome } from "../chat/test-chats.ts";
import { cachedEfforts, effortFix, engineVersionOn, refusedEffort } from "./efforts.ts";
import { line } from "../text/catalog.ts";
import { claudeDriver } from "./claude.ts";
import { sessionSetups } from "./test-engine.ts";
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { testBoard, textOf } from "../board/test-board.ts";
import { readSettings } from "../settings/settings.ts";
import { machineLogin } from "../home.ts";
import { runCheck } from "../check.ts";
import { upgradeStore } from "../install.ts";
import { PinnedClock } from "../clock.ts";
import { connect } from "../store/postgres.ts";
import { doneAll, onDone, testHome, type TestHome } from "../test-home.ts";
import {
  DEFAULT_AGENTS, DEFAULT_PRESET, DEFAULT_MODEL, DEFAULT_PRICE, modelFor, modelsOf, presetFor, presetId, presetName, presetNamedBy, presetProblem as problem,
  addPreset, agentsFromFile, copyOf, editPreset, presetsFitting, removePreset, setHouseholdMachine, setLogin, setPerson, type Agents, type Preset,
} from "./presets.ts";

/** The reason a person reads, as plain text. */
/** The efforts Add a setup offers for one engine and way of paying, in the order the form lists them. */
async function addOffers(b: { get(path: string): Promise<{ html: string }> }, combo: string): Promise<string[]> {
  // Each model's option carries its own efforts, which the page's script puts in Effort as the model is picked.
  return [...new Set([...(await b.get(`/settings/agents/new/${combo}`)).html.matchAll(/ data-efforts="([^"]*)"/g)].flatMap((m) => m[1]!.split(" ")))];
}
const presetProblem = (p: unknown): string | null => problem(p);

/**
 * Moves a chat to `base` at another effort, as a person picks that preset on its page: a chat has no effort of its own,
 * so another effort is another preset (EN03 BD54). The preset is written as a file edit would, unchecked, so what the
 * engine makes of the effort is what is tested.
 */
async function onEffort(h: ChatHome, b: { post(path: string, form: Record<string, string>): Promise<{ text: string }> }, c: { id: number }, base: Preset, effort: string): Promise<Preset> {
  const to = { ...base, effort };
  const presets = JSON.parse(readFileSync(h.t.home.settings, "utf8")).presets as Preset[];
  if (!presets.some((p) => presetId(p) === presetId(to))) setting(h, { presets: [...presets, to] });
  expect((await b.post(`/chats/${c.id}/setup`, { preset: presetId(to) })).text).toContain("Updated.");
  expect(await until(h, async () => (await h.sql`select preset from chats where id = ${c.id}`)[0].preset === presetId(to))).toBe(true);
  return to;
}

afterEach(doneAll);

const SLOW = 60_000;
const OPUS: Preset = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan", description: "Opus on your Claude plan" };
const OPUS_FORM = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan", description: "Opus on your Claude plan" };
const CODEX_KEY: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "key", key: "openai-tokens" };

/** An installed home with its Board, and a page's version for the next press. */
async function board() {
  const t = testHome();
  const r = await t.install();
  if (r.code !== 0) throw new Error(r.said.join("\n"));
  const b = await testBoard(t);
  const version = async () => (await b.settings()).html.match(/name="version" value="([^"]+)"/)![1]!;
  const press = async (path: string, form: Record<string, string>) => b.post(path, { version: await version(), ...form });
  return { t, b, press };
}

/** Adds the household's people to the store, as the install does; their ids, by name. */
async function addPeople(t: TestHome, ...people: string[]): Promise<Record<string, string>> {
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  try {
    const ids: Record<string, string> = {};
    for (const name of people) ids[name] = String((await sql`insert into people (name, added_at) values (${name}, ${t.clock.now()}) returning id`)[0].id);
    return ids;
  } finally { await sql.close(); }
}

test("[LG22] the documented default prices match the shipped input, cached-input and output prices", () => {
  const spec = readFileSync(new URL("../../../specs/208-logins-and-usage.md", import.meta.url), "utf8");
  const row = spec.split("\n").find(l => l.startsWith("| Prices |"))!;
  const prices = Object.fromEntries([...row.matchAll(/\$(\d+(?:\.\d+)?) (input|cached input|output)/g)]
    .map(([, amount, kind]) => [kind === "cached input" ? "cached" : kind, Number(amount)]));
  expect(prices).toEqual({ input: DEFAULT_PRICE.input, cached: DEFAULT_PRICE.cached, output: DEFAULT_PRICE.output });
});

test("[EN03][EN04] a preset is five settings, and its ID comes from exactly those five: the same settings give the same ID, any change another; its Room changes none", () => {
  // The formula, recomputed outside the code: sha256 over the five settings as JSON in key order, first sixteen hex.
  const canonical = JSON.stringify({ effort: "high", engine: "claude-code", model: "opus", pays: "plan", provider: "anthropic" });
  expect(presetId(OPUS)).toBe(createHash("sha256").update(canonical).digest("hex").slice(0, 16));
  expect(presetId(OPUS)).toMatch(/^[0-9a-f]{16}$/);
  expect(presetId({ ...OPUS })).toBe(presetId(OPUS));
  // Each of the five changes the ID; what names, describes or offers does not.
  const changed: Preset[] = [
    { ...OPUS, engine: "codex" }, { ...OPUS, model: "sonnet" }, { ...OPUS, provider: "openai" }, { ...OPUS, effort: "max" }, { ...OPUS, pays: "key" },
  ];
  expect(new Set([presetId(OPUS), ...changed.map(presetId)]).size).toBe(6);
  const described: Preset = { ...OPUS, description: "another line", models: ["sonnet"], room: 400_000 };
  expect(presetId(described)).toBe(presetId(OPUS));
  // Each of the five is required: a preset without one is no preset the Hub runs.
  expect(presetProblem(OPUS)).toBeNull();
  for (const part of ["engine", "model", "provider", "effort", "pays"] as const) {
    const { [part]: _, ...rest } = OPUS;
    expect(presetProblem(rest)).not.toBeNull();
  }
});

test("[EN04] a preset's Room is set on the Board with the preset, 200,000 tokens when none is typed, and changes no ID", async () => {
  const { t, b, press } = await board();
  await press("/presets/add", { ...OPUS_FORM, room: "400,000" });
  const saved = readSettings(t.home.settings).agents.presets.find((p) => p.engine === "claude-code")!;
  expect(saved.room).toBe(400_000);
  expect(presetId(saved)).toBe(presetId(OPUS));
  const page = (await b.get("/settings/agents")).html;
  expect(page).toMatch(/name="room" value="400000"/);
  // The default setup names no room, and reads the default.
  expect(page).toMatch(/name="room" value="200000"/);
  expect(problem({ ...OPUS, room: 0 })).not.toBeNull();
  const refused = await press("/presets/add", { ...OPUS_FORM, model: "sonnet", room: "lots" });
  expect(refused.text).toContain("context size must be a whole number of at least 1 token");
}, SLOW);

test("[EN04][CH49] a preset's compaction is set on its card: in its normal words, a new ID its chats follow; cleared, the household's applies again", async () => {
  const { t, b, press } = await board();
  const { "Dr Rossi": rossi } = await addPeople(t, "Dr Rossi");
  await press("/presets/add", OPUS_FORM);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const [c] = await sql`insert into chats (person, platform, place, name, name_key, machine, added_at, preset, engine) values (${Number(rossi)}, 'telegram', '-5', 'Budget', 'budget', ${t.machine}, ${t.clock.now()}, ${presetId(OPUS)}, 'claude-code') returning id`;
  const page = (await b.get("/settings/agents")).html;
  expect(page).toMatch(/name="compaction"/);
  const card = { preset: presetId(OPUS), model: "opus", effort: "high", description: "Opus on your Claude plan", room: "" };
  expect((await press("/presets/edit", { ...card, compaction: "Share 80" })).text).toContain("Saved");
  const early = readSettings(t.home.settings).agents.presets.find((p) => p.engine === "claude-code")!;
  expect(early.compaction).toBe("share 80");
  // Its chats are asked to follow it to its new ID.
  expect((await sql`select args from requests where chat = ${c.id} and kind = 'change'`).map((r: { args: unknown }) => r.args)).toEqual([{ preset: presetId(early) }]);
  expect((await press("/presets/edit", { ...card, preset: presetId(early), compaction: "sometimes" })).text).toContain("Not saved");
  expect((await press("/presets/edit", { ...card, preset: presetId(early), compaction: "" })).text).toContain("Saved");
  expect(readSettings(t.home.settings).agents.presets.find((p) => p.engine === "claude-code")!.compaction).toBeUndefined();
}, SLOW);

test("[X13] the default settings hold one agent setup, OpenCode on paid DeepSeek V4.1 Flash through OpenRouter, and it is the household's default", () => {
  const t = testHome({ core: false });
  const r = readSettings(t.home.settings);
  expect(r.agents.presets).toEqual([{ engine: "opencode", model: DEFAULT_MODEL, provider: "openrouter", effort: "default", pays: "key", key: "openrouter" }]);
  expect(DEFAULT_MODEL).toBe("deepseek/deepseek-v4.1-flash");
  expect(r.agents.household).toBe(presetId(DEFAULT_PRESET));
  expect(presetProblem(DEFAULT_PRESET)).toBeNull();
  // A person the household has not set anything for runs on it.
  expect(presetFor(r.agents, "Mara Lind")).toEqual({ id: presetId(DEFAULT_PRESET), preset: DEFAULT_PRESET, model: DEFAULT_MODEL, machine: null });
});

test("[CH06] a settings file without the household's default machine reads as the main machine; once set, a save of any other agent setting keeps it", () => {
  const t = testHome({ core: false });
  expect(readSettings(t.home.settings).agents.householdMachine).toBeNull();
  const old = agentsFromFile({ household: presetId(DEFAULT_PRESET) });
  expect("agents" in old && old.agents.householdMachine).toBeNull();
  const set = setHouseholdMachine(DEFAULT_AGENTS(), "studio");
  if (!("agents" in set)) throw new Error("not set");
  expect(set.agents.householdMachine).toBe("studio");
  const login = setLogin(set.agents, { engine: "claude-code", person: "", machines: "" });
  expect("agents" in login && login.agents.householdMachine).toBe("studio");
  // Empty goes back to the main machine; a value that is no machine name is refused, typed or in the file.
  const back = setHouseholdMachine(set.agents, "");
  expect("agents" in back && back.agents.householdMachine).toBeNull();
  expect(setHouseholdMachine(set.agents, "no such machine")).toEqual({ refused: line("defaultNotSaved", { reason: line("badHouseholdMachine") }) });
  expect(agentsFromFile({ householdMachine: 5 })).toEqual({ reason: line("badHouseholdMachine") });
});

test("[EN07][EN08] set another person's default to a per-token setup on the Board: their new chats and councils use it, never yours, and with no default of their own the household's applies", async () => {
  const { t, b, press } = await board();
  const ids = await addPeople(t, "Mara Lind", "Dr Rossi");
  const [mara, rossi] = [ids["Mara Lind"]!, ids["Dr Rossi"]!];
  // Each of the household's people has their own form, by the store's list.
  const page = (await b.settings()).text;
  expect(page).toContain("Mara Lind");
  expect(page).toContain("Dr Rossi");
  expect((await press("/presets/add", { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "key", key: "openai-tokens" })).text).toContain("Added Codex gpt-5.5");
  expect((await press("/presets/add", OPUS_FORM)).text).toContain("Added Opus on your Claude plan");
  // Mara (you) on Opus; Dr Rossi on the per-token Codex setup, with a machine.
  expect((await press("/presets/person", { person: mara, preset: presetId(OPUS), machine: "" })).text).toContain("Saved");
  expect((await press("/presets/person", { person: rossi, preset: presetId(CODEX_KEY), machine: "studio" })).text).toContain("Saved");
  // Kept by the person's id: the settings hold only what is set for them.
  const a = readSettings(t.home.settings).agents;
  expect(Object.keys(a.people).sort()).toEqual([mara, rossi].sort());
  expect(presetFor(a, rossi)).toMatchObject({ id: presetId(CODEX_KEY), preset: CODEX_KEY, model: "gpt-5.5", machine: "studio" });
  expect(presetFor(a, mara)?.id).toBe(presetId(OPUS));
  // Someone with no default of their own gets the household's, never another person's.
  expect(presetFor(a, "999")?.id).toBe(presetId(DEFAULT_PRESET));
  // Only one of the household's people has a default of their own.
  expect((await press("/presets/person", { person: "999", preset: presetId(OPUS), machine: "" })).status).toBe(404);
  expect((await press("/presets/person", { person: mara, preset: "", machine: "" })).text).toContain("Saved");
  expect(presetFor(readSettings(t.home.settings).agents, mara)?.id).toBe(presetId(DEFAULT_PRESET));
  // With no household default either, a person with none of their own gets nothing, while Dr Rossi keeps his.
  expect((await press("/presets/household", { preset: "" })).text).toContain("Saved");
  const none = readSettings(t.home.settings).agents;
  expect(presetFor(none, mara)).toBeNull();
  expect(presetFor(none, rossi)?.id).toBe(presetId(CODEX_KEY));
  // A name that is no person's own entry is never looked up on the object behind the settings.
  expect(presetFor(none, "constructor")).toBeNull();
}, SLOW);

test("[EN02] Claude Code runs on a Claude plan, Codex on a ChatGPT plan or a key its preset names, OpenCode on a key, and a plan names no key", () => {
  expect(presetProblem(OPUS)).toBeNull();
  expect(presetProblem(CODEX_KEY)).toBeNull();
  expect(presetProblem({ engine: "codex", model: "gpt-5.5", provider: "openai", effort: "high", pays: "plan" })).toBeNull();
  expect(presetProblem(DEFAULT_PRESET)).toBeNull();
  expect(presetProblem({ ...OPUS, pays: "key", key: "anthropic" })).toBe("Claude Code only supports a subscription");
  expect(presetProblem({ ...DEFAULT_PRESET, pays: "plan", key: undefined })).toBe("OpenCode only supports an API key");
  // A plan is with the provider of its engine; a key preset names its key; a plan preset holds none it could move to.
  expect(presetProblem({ engine: "codex", model: "minimax-m2", provider: "minimax", effort: "high", pays: "plan" })).toBe("model or provider is not supported by this engine");
  expect(presetProblem({ ...CODEX_KEY, key: undefined })).toBe("uses an API key, but none is selected");
  expect(presetProblem({ ...OPUS, key: "anthropic" })).toBe("uses a subscription, so it cannot take an API key");
});

test("[EN06] a model is named as its engine takes it: a short name such as opus is a model, and code adds no model names to a preset", () => {
  expect(presetProblem(OPUS)).toBeNull();
  expect(modelsOf(OPUS)).toEqual(["opus"]);
  expect(modelFor(OPUS)).toBe("opus");
  // A model with a space or a line break in it is not a name an engine takes.
  expect(presetProblem({ ...OPUS, model: "opus 4" })).toBe("model or provider is not supported by this engine");
});

for (const known of [true, false]) test(`[EN25][EN15] chat setup ${known ? "forwards formerly restricted efforts" : "forwards unknown variants"} (night L1 chat)`, async () => {
  const preset: Preset = known ? { ...OPUS, model: "claude-opus-4-6" } : { ...DEFAULT_PRESET, model: "future-model" };
  const { h, mara } = await household({ preset });
  const c = await h.chat(mara.id, "discord", "Budget");
  const b = await testBoard(h.t);
  const effort = known ? "xhigh" : "deep";
  await onEffort(h, b, c, preset, effort);
  const m = h.discord.say(c.place, "111", "hello");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  const call = h.t.engines.calls().at(-1)!;
  if (preset.engine === "claude-code") expect(call.args[call.args.indexOf("--effort") + 1]).toBe(effort);
  else expect(sessionSetups(h.t.engines.dir, call.pid).at(-1)?.effort).toBe(effort);
}, SLOW);

test("[EN25][MS25] the latest engine choices include its held effort even without an answer, and replace older choices without gating", async () => {
  // The engine lists default, low and high for the model, and takes deep too when it is asked for.
  const preset: Preset = { ...DEFAULT_PRESET, model: "future-model" };
  const { h, mara } = await household({ preset });
  const deep = await h.chat(mara.id, "discord", "Budget");
  const other = await h.chat(mara.id, "discord", "Shopping");
  const b = await testBoard(h.t);
  for (const [c, effort] of [[deep, "deep"], [other, "high"]] as const) await onEffort(h, b, c, preset, effort);
  // The first run on deep ends without an answer, after the engine took the effort.
  h.script({ steps: [{ die: "the engine closed unexpectedly" }] });
  const first = h.discord.say(deep.place, "111", "hello");
  expect(await until(h, async () => !!(await h.message(first.id))?.outcome || (await h.message(first.id))?.held === "setup")).toBe(true);
  expect((await h.message(first.id)).held).toBeNull();
  expect(await cachedEfforts(h.sql, preset, preset.model, h.t.machine)).toEqual(["default", "low", "high", "deep"]);
  h.script({ steps: [{ text: "Answered." }] });
  const high = h.discord.say(other.place, "111", "hello");
  expect(await until(h, async () => !!(await h.message(high.id))?.delivered_at)).toBe(true);
  expect(await cachedEfforts(h.sql, preset, preset.model, h.t.machine)).toEqual(["default", "low", "high"]);
  const next = h.discord.say(deep.place, "111", "again");
  expect(await until(h, async () => !!(await h.message(next.id))?.delivered_at || (await h.message(next.id))?.held === "setup")).toBe(true);
  expect((await h.message(next.id)).held).toBeNull();
  expect(sessionSetups(h.t.engines.dir, h.t.engines.calls().at(-1)!.pid).at(-1)?.effort).toBe("deep");
}, SLOW);

test("[EN25][MS25] a resumed conversation records the model choices and held effort before another conversation replaces them", async () => {
  // The kept chat's conversation begins on one preset and goes on, resumed, on another preset's model at an unlisted
  // effort: the same engine keeps the conversation.
  const { h, mara } = await household({ preset: { ...DEFAULT_PRESET, model: "old-model" } });
  const b = await testBoard(h.t);
  const later: Preset = { ...DEFAULT_PRESET, model: "future-model" };
  const added = await b.post("/presets/add", { engine: later.engine, model: later.model, provider: later.provider, effort: later.effort, pays: later.pays, key: later.key!, version: readSettings(h.t.home.settings).version });
  expect(added.text).toContain("Added");
  const kept = await h.chat(mara.id, "discord", "Budget");
  const other = await h.chat(mara.id, "discord", "Shopping");
  await h.sql`update chats set kept = true where id = ${kept.id}`;
  const answered = async (c: { place: string }, text: string) => {
    const m = h.discord.say(c.place, "111", text);
    expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at || (await h.message(m.id))?.held === "setup")).toBe(true);
    return h.message(m.id);
  };
  const change = (c: { id: number }, effort: string) => onEffort(h, b, c, later, effort);
  expect((await answered(kept, "hello")).held).toBeNull();
  const conversation = (await h.sql`select session from chats where id = ${kept.id}`)[0].session;
  expect(conversation).toBeTruthy();
  await change(kept, "deep");
  expect((await answered(kept, "on the new model")).held).toBeNull();
  expect((await h.sql`select session from chats where id = ${kept.id}`)[0].session).toBe(conversation);
  expect(sessionSetups(h.t.engines.dir, h.t.engines.calls().at(-1)!.pid).at(-1)).toMatchObject({ effort: "deep" });
  expect(await cachedEfforts(h.sql, later, later.model, h.t.machine)).toEqual(["default", "low", "high", "deep"]);
  // Another chat's fresh conversation on that model lists its variants without deep.
  await change(other, "high");
  expect((await answered(other, "hello")).held).toBeNull();
  expect(await cachedEfforts(h.sql, later, later.model, h.t.machine)).toEqual(["default", "low", "high"]);
  expect((await answered(kept, "again")).held).toBeNull();
  expect(await cachedEfforts(h.sql, later, later.model, h.t.machine)).toEqual(["default", "low", "high", "deep"]);
}, SLOW);

test("[EN25] obsolete catalog choices leave the cache, Add a preset's form and refusal advice", async () => {
  const preset: Preset = { ...DEFAULT_PRESET, model: "future-model" };
  const { h, mara } = await household({ preset });
  const c = await h.chat(mara.id, "discord", "Budget");
  const b = await testBoard(h.t);
  const answer = async () => {
    const m = h.discord.say(c.place, "111", "hello");
    expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  };
  h.script({ efforts: ["default", "none", "old-effort"], steps: [{ text: "Answered." }] });
  await answer();
  expect(await cachedEfforts(h.sql, preset, preset.model, h.t.machine)).toEqual(["default", "none", "old-effort"]);
  expect(await addOffers(b, "opencode-key")).toEqual(["default", "none", "old-effort"]);
  h.script({ efforts: ["default", "none", "new-effort"], steps: [{ text: "Answered." }] });
  await answer();
  const choices = await cachedEfforts(h.sql, preset, preset.model, h.t.machine);
  expect(choices).toEqual(["default", "none", "new-effort"]);
  expect(await addOffers(b, "opencode-key")).toContain("new-effort");
  expect(await addOffers(b, "opencode-key")).not.toContain("old-effort");
  // The form offers only what an engine listed, under the engine that listed it: no fixed list, no other engine's names.
  expect((await addOffers(b, "opencode-key")).sort()).toEqual(["default", "new-effort", "none"]);
  const advice = effortFix({ ...preset, effort: "high" }, preset.model, choices);
  expect(advice).toContain("none, new-effort");
  expect(advice).not.toContain("old-effort");
}, SLOW);

test("[EN25] an effort missing from the engine's latest list is refused as a preset saves it, in the engine's terms; once the engine lists it, the preset is saved and a chat runs on it", async () => {
  const preset: Preset = { ...DEFAULT_PRESET, model: "future-model" };
  const { h, mara } = await household({ preset });
  // The list the engine gave on an earlier run lacks "none"; the engine lists and takes it on its next run.
  await h.sql`insert into model_efforts (engine, version, provider, model, efforts) values ('opencode', ${await engineVersionOn(h.sql, h.t.machine, "opencode")}, 'openrouter', ${preset.model}, ${JSON.stringify(["default", "low", "high", "ultra"])}::text::jsonb)`;
  h.script({ efforts: ["default", "none", "low", "high"], steps: [{ text: "Answered." }] });
  const c = await h.chat(mara.id, "discord", "Budget");
  const b = await testBoard(h.t);
  const before = readFileSync(h.t.home.settings, "utf8");
  const form = { engine: "opencode", model: preset.model, provider: "openrouter", effort: "none", pays: "key", key: "openrouter" };
  const said = "its engine does not take the effort none for model future-model. It takes default, low, high, ultra";
  // A joined machine without the engine, or one no check read, runs no version that could take it.
  await h.sql`insert into machines (machine, name, kind, state, asked_at, joined_at) values ('attic', 'Attic', 'added', 'joined', ${h.t.clock.now()}, ${h.t.clock.now()})`;
  await h.sql`insert into engine_programs (machine, engine) values ('attic', 'opencode')`;
  expect((await b.post("/presets/add", { ...form, version: readSettings(h.t.home.settings).version })).text).toContain(`Could not add preset: ${said}`);
  expect(readFileSync(h.t.home.settings, "utf8")).toBe(before);
  // A run on the listed default effort brings the engine's latest list, which names none.
  const first = h.discord.say(c.place, "111", "hello");
  expect(await until(h, async () => !!(await h.message(first.id))?.delivered_at)).toBe(true);
  expect(await cachedEfforts(h.sql, preset, preset.model, h.t.machine)).toEqual(["default", "none", "low", "high"]);
  expect((await b.post("/presets/add", { ...form, version: readSettings(h.t.home.settings).version })).text).toContain("Added");
  const none = presetId({ ...preset, effort: "none" });
  expect((await b.post(`/chats/${c.id}/setup`, { preset: none })).text).toContain("Updated.");
  expect(await until(h, async () => (await h.sql`select preset from chats where id = ${c.id}`)[0].preset === none)).toBe(true);
  const m = h.discord.say(c.place, "111", "again");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at || (await h.message(m.id))?.held === "setup")).toBe(true);
  expect((await h.message(m.id)).held).toBeNull();
  expect(sessionSetups(h.t.engines.dir, h.t.engines.calls().at(-1)!.pid).at(-1)?.effort).toBe("none");
}, SLOW);

test("[EN25][EN21] effort lists are kept per engine version: a machine on a newer version reads none of the older one's, so an effort the old list refused is saved and judged on the next run, and the older version's refusal holds nothing", async () => {
  const { h, mara } = await household({ preset: OPUS });
  const check = (at: string) => runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: new PinnedClock(at), machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  const listed = ["low", "medium", "high", "xhigh", "max"];
  await check("2026-12-06T10:00:00Z");
  const [{ version: first }] = await h.sql`select version from engine_programs where machine = ${h.t.machine} and engine = 'claude-code'`;
  expect(first).toBe("2.1.332");
  await h.sql`insert into model_efforts (engine, version, provider, model, efforts) values ('claude-code', ${first}, 'anthropic', 'opus', ${JSON.stringify(listed)}::text::jsonb)`;
  const c = await h.chat(mara.id, "discord", "Budget");
  const b = await testBoard(h.t);
  const ultra: Preset = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "ultra", pays: "plan" };
  const ask = async () => b.post("/presets/add", { engine: "claude-code", model: "opus", provider: "anthropic", effort: "ultra", pays: "plan", version: readSettings(h.t.home.settings).version });
  const refused = String(line("presetNotAdded", { reason: "its engine does not take the effort ultra for model opus. It takes low, medium, high, xhigh, max" }));
  expect((await ask()).text).toContain(refused);
  // A check that reads the same version keeps reading its list.
  await check("2026-12-06T10:05:00Z");
  expect(await cachedEfforts(h.sql, OPUS, "opus", h.t.machine)).toEqual(listed);
  expect((await ask()).text).toContain(refused);
  // A newer Claude Code has no list of its own yet, so "ultra" is saved for the engine to judge; the older version's
  // list is kept as that version's.
  h.script({ version: { "claude-code": "2.1.340 (Claude Code)" } });
  await check("2026-12-06T10:10:00Z");
  expect(await cachedEfforts(h.sql, OPUS, "opus", h.t.machine)).toBeNull();
  expect(await h.sql`select 1 from model_efforts where version = ${first}`).toHaveLength(1);
  expect((await ask()).text).toContain("Added");
  expect((await b.post(`/chats/${c.id}/setup`, { preset: presetId(ultra) })).text).toContain("Updated.");
  expect(await until(h, async () => (await h.sql`select preset from chats where id = ${c.id}`)[0].preset === presetId(ultra))).toBe(true);
  // The engine judges it on the next run: this one refuses "ultra" and lists what it takes, which becomes its list.
  h.script({ version: { "claude-code": "2.1.340 (Claude Code)" }, steps: [{ text: "Answered on the default effort." }] });
  const m = h.discord.say(c.place, "111", "hello");
  expect(await until(h, async () => (await h.message(m.id))?.held === "setup")).toBe(true);
  expect(h.t.engines.calls().at(-1)!.args).toContain("ultra");
  expect(await cachedEfforts(h.sql, OPUS, "opus", h.t.machine)).toEqual(listed);
  expect((await h.sql`select engine_version from turns order by id desc limit 1`)[0].engine_version).toBe("2.1.340");
  // The next version takes "ultra": the refusal 2.1.340 recorded holds nothing on it, and the engine runs it.
  const calls = h.t.engines.calls().length;
  h.script({ version: { "claude-code": "2.1.341 (Claude Code)" }, claudeEfforts: [...listed, "ultra"], steps: [{ text: "Answered on ultra." }] });
  await check("2026-12-06T10:15:00Z");
  expect(await cachedEfforts(h.sql, OPUS, "opus", h.t.machine)).toBeNull();
  const next = h.discord.say(c.place, "111", "again");
  expect(await until(h, async () => !!(await h.message(next.id))?.delivered_at)).toBe(true);
  expect(h.t.engines.calls().length).toBeGreaterThan(calls);
  expect(h.t.engines.calls().at(-1)!.args).toContain("ultra");
}, SLOW);

test("[EN25][EN21] a machine on an older engine version holds nothing on one running a newer version: its list and refusal neither hold a chat nor refuse a save there, and Add a preset offers every machine's version's efforts", async () => {
  const ultra: Preset = { ...OPUS, effort: "ultra" };
  const { h, mara } = await household({ preset: ultra });
  const check = (at: string) => runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: new PinnedClock(at), machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  const listed = ["low", "medium", "high", "xhigh", "max"];
  // This machine runs 2.1.341, which takes "ultra" and has listed nothing yet.
  h.script({ version: { "claude-code": "2.1.341 (Claude Code)" }, claudeEfforts: [...listed, "ultra"], steps: [{ text: "Answered on ultra." }] });
  await check("2026-12-06T10:00:00Z");
  // Another machine of the household runs 2.1.337: its engine refused "ultra" on this setup and listed what it takes.
  await h.sql`insert into machines (machine, name, kind, state, asked_at, joined_at) values ('laptop', 'Laptop', 'added', 'joined', ${h.t.clock.now()}, ${h.t.clock.now()})`;
  await h.sql`insert into engine_programs (machine, engine, version) values ('laptop', 'claude-code', '2.1.337')`;
  await h.sql`insert into model_efforts (engine, version, provider, model, efforts) values ('claude-code', '2.1.337', 'anthropic', 'opus', ${JSON.stringify([...listed, "laptop-only"])}::text::jsonb)`;
  await h.sql`insert into turns (at, preset_id, engine, model, ended, reason, engine_version)
              values (${h.t.clock.now()}, ${presetId(ultra)}, 'claude-code', 'opus', 'failed', ${String(line("turnEffort", { effort: "ultra", model: "opus" }))}, '2.1.337')`;
  expect(await refusedEffort(h.sql, ultra, "opus", "laptop")).not.toBeNull();
  expect(await refusedEffort(h.sql, ultra, "opus", h.t.machine)).toBeNull();
  // A chat here runs on "ultra" and is answered.
  const c = await h.chat(mara.id, "discord", "Budget");
  const m = h.discord.say(c.place, "111", "hello");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at || (await h.message(m.id))?.held === "setup")).toBe(true);
  expect((await h.message(m.id)).held).toBeNull();
  expect(h.t.engines.calls().at(-1)!.args).toContain("ultra");
  // A save of "ultra" here is not refused by the laptop's list.
  const b = await testBoard(h.t);
  const form = { engine: "claude-code", model: "claude-opus-4-6", provider: "anthropic", effort: "ultra", pays: "plan" };
  await h.sql`insert into model_efforts (engine, version, provider, model, efforts) values ('claude-code', '2.1.337', 'anthropic', 'claude-opus-4-6', ${JSON.stringify(listed)}::text::jsonb)`;
  expect((await b.post("/presets/add", { ...form, version: readSettings(h.t.home.settings).version })).text).toContain("Added");
  // Add an agent setup may run on either machine, so it offers the laptop's version's efforts too.
  expect(await addOffers(b, "claude-code-plan")).toContain("laptop-only");
  // Once this machine's version lists efforts without it too, a household setup on it is refused at the save.
  await h.sql`insert into model_efforts (engine, version, provider, model, efforts) values ('claude-code', '2.1.341', 'anthropic', 'claude-opus-4-6', ${JSON.stringify(listed)}::text::jsonb)`;
  expect((await b.post("/presets/add", { ...form, model: "claude-opus-4-6", effort: "turbo", version: readSettings(h.t.home.settings).version })).text).toContain("Could not add preset: its engine does not take the effort turbo for model claude-opus-4-6. It takes low, medium, high, xhigh, max");
}, SLOW);

test("[EN25][MS25] the engine's own refusal of an effort its cached list names still holds the message by name, keeps it, and offers only efforts other than the refused one", async () => {
  const preset: Preset = { ...DEFAULT_PRESET, model: "future-model", effort: "none" };
  const { h, mara } = await household({ preset });
  // The cached list names "none", but the engine refuses it now.
  await h.sql`insert into model_efforts (engine, version, provider, model, efforts) values ('opencode', ${await engineVersionOn(h.sql, h.t.machine, "opencode")}, 'openrouter', ${preset.model}, ${JSON.stringify(["default", "none", "high"])}::text::jsonb)`;
  h.script({ efforts: ["default", "high"], steps: [{ text: "Never asked." }] });
  const c = await h.chat(mara.id, "discord", "Budget");
  const m = h.discord.say(c.place, "111", "hello");
  expect(await until(h, async () => (await h.message(m.id))?.held === "setup")).toBe(true);
  expect(await h.message(m.id)).toMatchObject({ held: "setup", outcome: null, answer: null });
  const named = "its engine does not take the effort none for model future-model. Choose one of high on the Board. Your message was saved.";
  expect(await until(h, async () => !!(await h.card(m.id))?.text.includes(named))).toBe(true);
  // Another chat on the same setup is held on the engine's refusal too, with no engine started again.
  const side = await h.chat(mara.id, "discord", "Shopping");
  const next = h.discord.say(side.place, "111", "again");
  expect(await until(h, async () => (await h.message(next.id))?.held === "setup")).toBe(true);
  expect(h.t.engines.calls()).toHaveLength(1);
}, SLOW);

test("[EN25] Claude Code's ignored-effort warning is its refusal once its line is whole, with the values it names or none", () => {
  const read = (said: string) => claudeDriver.effortIgnored!(said, "turbo");
  const head = "Warning: Unknown --effort value 'turbo' \u2014 ignoring it and using the default effort.";
  expect(read(`${head} Valid values: low, medium, high, xhigh, max.\n`)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  // A shorter warning is still the refusal, with no list.
  expect(read(`${head}\n`)).toEqual([]);
  expect(read(`starting\nWarning: Unknown --effort value 'turbo'\nmore\n`)).toEqual([]);
  // Half a line is not yet read as anything.
  expect(read(`${head} Valid values: low, med`)).toBeNull();
  expect(read("Warning: something else\n")).toBeNull();
});

test("[EN25] only a line that starts with Claude Code's ignored-effort warning and quotes the run's own effort is its refusal of that effort", () => {
  const read = (said: string, effort = "turbo") => claudeDriver.effortIgnored!(said, effort);
  const tail = "\u2014 ignoring it and using the default effort. Valid values: low, medium, high, xhigh, max.\n";
  expect(read(`Unknown --effort value 'turbo' ${tail}`)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(read(`starting\nWarning: Unknown --effort value 'turbo' ${tail}`)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  // The same words inside another line, such as a server's own output passed on, are no refusal.
  expect(read(`[server] Warning: Unknown --effort value 'turbo' ${tail}`)).toBeNull();
  expect(read(`Server stderr: Unknown --effort value 'turbo' ${tail}`)).toBeNull();
  // A warning about another effort than the run's is no refusal of the run's.
  expect(read(`Warning: Unknown --effort value 'ultra' ${tail}`)).toBeNull();
  expect(read(`Warning: Unknown --effort value 'turbo' ${tail}`, "turb")).toBeNull();
});

for (const [effort, runs] of [["High", "high"], ["med", "medium"], ["ultracode", "xhigh"]] as const) test(`[EN25] the fake Claude Code takes ${effort} as 2.1.337 does, so a setup on it is answered on ${runs}, never held`, async () => {
  const preset: Preset = { ...OPUS, effort };
  const { h, mara } = await household({ preset });
  const c = await h.chat(mara.id, "discord", "Budget");
  await h.sql`update chats set kept = true where id = ${c.id}`;
  h.script({ steps: [{ text: "Answered." }] });
  const m = h.discord.say(c.place, "111", "hello");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at || (await h.message(m.id))?.held === "setup")).toBe(true);
  expect((await h.message(m.id)).held).toBeNull();
  const call = h.t.engines.calls().at(-1)!;
  expect(call.args[call.args.indexOf("--effort") + 1]).toBe(effort);
  expect(sessionSetups(h.t.engines.dir, call.pid).at(-1)?.effort).toBe(runs);
  expect(await cachedEfforts(h.sql, preset, "opus", h.t.machine)).toBeNull();
}, SLOW);

test("[EN25][SL04] a kept-running chat whose Claude Code effort its engine refuses starts no session again before a message", async () => {
  const preset: Preset = { ...OPUS, effort: "turbo" };
  const { h, mara } = await household({ preset });
  const c = await h.chat(mara.id, "discord", "Budget");
  await h.sql`update chats set kept = true where id = ${c.id}`;
  expect(await until(h, async () => h.t.engines.calls().length > 0)).toBe(true);
  for (let i = 0; i < 6; i++) { await h.run(2); await Bun.sleep(50); }
  expect(h.t.engines.calls()).toHaveLength(1);
  // A message still runs once, and its turn records the refusal that holds it.
  const m = h.discord.say(c.place, "111", "hello");
  expect(await until(h, async () => (await h.message(m.id))?.held === "setup")).toBe(true);
}, SLOW);

test("[EN25][EN21][SL04] a kept-running chat whose effort an older Claude Code refused starts its session again, with no message, once a check reads a newer version that takes it", async () => {
  const preset: Preset = { ...OPUS, effort: "turbo" };
  const { h, mara } = await household({ preset });
  const check = (at: string) => runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: new PinnedClock(at), machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  await check("2026-12-06T10:00:00Z");
  const c = await h.chat(mara.id, "discord", "Budget");
  await h.sql`update chats set kept = true where id = ${c.id}`;
  expect(await until(h, async () => h.t.engines.calls().length > 0)).toBe(true);
  for (let i = 0; i < 3; i++) { await h.run(2); await Bun.sleep(50); }
  expect(h.t.engines.calls()).toHaveLength(1);
  // A newer Claude Code takes "turbo": once a check reads it, the chat's session starts again with no message, on turbo.
  h.script({ version: { "claude-code": "2.1.341 (Claude Code)" }, claudeEfforts: ["low", "medium", "high", "xhigh", "max", "turbo"] });
  await check("2026-12-06T10:10:00Z");
  expect(await until(h, async () => h.t.engines.calls().length > 1)).toBe(true);
  const started = h.t.engines.calls().at(-1)!;
  expect(started.args).toContain("turbo");
  expect(await h.sql`select 1 from messages where chat = ${c.id}`).toHaveLength(0);
  // That session runs on turbo: the next message is answered in it, with no start of its own.
  for (let i = 0; i < 3; i++) { await h.run(2); await Bun.sleep(50); }
  h.script({ version: { "claude-code": "2.1.341 (Claude Code)" }, claudeEfforts: ["low", "medium", "high", "xhigh", "max", "turbo"], steps: [{ text: "Answered on turbo." }] });
  const m = h.discord.say(c.place, "111", "hello");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  expect(h.t.engines.calls()).toHaveLength(2);
  expect(sessionSetups(h.t.engines.dir, started.pid).at(-1)?.effort).toBe("turbo");
}, SLOW);

for (const kept of [false, true]) test(`[EN25] Claude Code's warning that it ignores an effort is its refusal${kept ? ", in a kept-running session too" : ""}: the message is held by name, never answered on its default effort, and its valid values are the model's list`, async () => {
  const preset: Preset = { ...OPUS, effort: "turbo" };
  const { h, mara } = await household({ preset });
  const c = await h.chat(mara.id, "discord", "Budget");
  await h.sql`update chats set kept = ${kept} where id = ${c.id}`;
  h.script({ steps: [{ text: "Answered on the default effort." }] });
  const m = h.discord.say(c.place, "111", "hello");
  expect(await until(h, async () => (await h.message(m.id))?.held === "setup")).toBe(true);
  expect(await h.message(m.id)).toMatchObject({ held: "setup", outcome: null, answer: null, delivered_at: null });
  const named = "its engine does not take the effort turbo for model opus. Choose one of low, medium, high, xhigh, max on the Board. Your message was saved.";
  expect(await until(h, async () => !!(await h.card(m.id))?.text.includes(named))).toBe(true);
  expect(await cachedEfforts(h.sql, preset, "opus", h.t.machine)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  // Another chat's message on the same setup waits on the same refusal, with no engine started for it.
  const calls = h.t.engines.calls().length;
  const side = await h.chat(mara.id, "discord", "Shopping");
  await h.sql`update chats set kept = ${kept} where id = ${side.id}`;
  const next = h.discord.say(side.place, "111", "again");
  expect(await until(h, async () => (await h.message(next.id))?.held === "setup")).toBe(true);
  expect(h.t.engines.calls()).toHaveLength(calls);
}, SLOW);

for (const engine of ["opencode", "codex"] as const) {
  test(`[EN15][BD54] ${engine}: the chat page's form saved unchanged leaves the chat on its preset, its effort with it`, async () => {
    const preset: Preset = engine === "opencode" ? { ...DEFAULT_PRESET, model: "future-model", effort: "deep" }
      : { engine: "codex", model: "gpt-6.1-sol", provider: "openai", effort: "ultra", pays: "plan" };
    const { h, mara } = await household({ preset });
    const c = await h.chat(mara.id, "discord", "Budget");
    const b = await testBoard(h.t);
    const page = await b.get(`/chats/${c.id}`);
    expect(page.status).toBe(200);
    const form = page.html.match(new RegExp(`<form method="post" action="/chats/${c.id}/setup#change">([\\s\\S]*?)</form>`))![1]!;
    // Submit what a browser selects: the selected option, or the first option when none is selected.
    const fields: Record<string, string> = {};
    for (const select of form.matchAll(/<select [^>]*\bname="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
      const options = [...select[2]!.matchAll(/<option value="([^"]*)"([^>]*)>/g)];
      fields[select[1]!] = textOf((options.find((o) => /\bselected\b/.test(o[2]!)) ?? options[0])![1]!);
    }
    for (const input of form.matchAll(/<input name="([^"]+)" value="([^"]*)"/g)) fields[input[1]!] = textOf(input[2]!);
    // The form picks the preset and nothing of it (EN03).
    expect(Object.keys(fields)).toEqual(["preset"]);
    expect(fields.preset).toBe(presetId(preset));
    expect((await b.post(`/chats/${c.id}/setup`, fields)).text).toContain(line("lineSetupChangeRefused", { chat: "Budget", reason: line("reasonNoChange") }));
    expect(await h.sql`select 1 from requests where chat = ${c.id}`).toHaveLength(0);
    h.script({ steps: [{ text: "Answered." }] });
    const m = h.discord.say(c.place, "111", "hello");
    expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at || (await h.message(m.id))?.held === "setup")).toBe(true);
    const call = h.t.engines.calls().at(-1)!;
    expect(engine === "codex" ? call.args.join(" ") : JSON.stringify(sessionSetups(h.t.engines.dir, call.pid).at(-1))).toContain(preset.effort);
  }, SLOW);
}

test("[EN25] setup saves every named effort for the engine to accept or refuse", async () => {
  const { t, press } = await board();
  for (const p of [
    { ...OPUS_FORM, model: "claude-opus-4-6", effort: "xhigh" },
    { ...OPUS_FORM, model: "claude-sonnet-4-6[1m]", effort: "xhigh" },
    { ...OPUS_FORM, effort: "minimal" },
    { ...OPUS_FORM, effort: "future-effort" },
    { engine: "codex", model: "gpt-5.5", provider: "openai", pays: "key", key: "openai-tokens", effort: "max" },
    { engine: "codex", model: "gpt-6-luna", provider: "openai", pays: "key", key: "openai-tokens", effort: "ultra" },
  ] as (Preset & Record<string, string>)[]) {
    expect((await press("/presets/add", p)).text).toContain("Added");
    expect(readSettings(t.home.settings).agents.presets.map(({ madeAt: _, ...saved }) => saved)).toContainEqual(p);
  }
  expect(presetProblem({ ...OPUS, models: ["claude-sonnet-4-6"], effort: "xhigh" })).toBeNull();
  for (const effort of ["", "two words", "high\nlow"]) expect(presetProblem({ ...OPUS, effort })).not.toBeNull();
}, SLOW);

test("[EN25] an effort name is 1 to 32 letters, digits, - or _: any other is refused as a preset or a chat's ask names it, before it reaches an engine", async () => {
  const why = "effort must be 1 word of up to 32 letters, digits, hyphens or underscores";
  for (const effort of ["x", "x".repeat(32), "future-effort", "deep_2", "High"]) expect(presetProblem({ ...OPUS, effort })).toBeNull();
  for (const effort of ["x".repeat(33), "x".repeat(200_000), "a.b", "a'b", "max;rm", "turbo\u200b", "two words"]) expect(presetProblem({ ...OPUS, effort })).toBe(why);
  const { t, press } = await board();
  const before = readFileSync(t.home.settings, "utf8");
  expect((await press("/presets/add", { ...OPUS_FORM, effort: "x".repeat(33) })).text).toContain(`Could not add preset: ${why}`);
  expect(readFileSync(t.home.settings, "utf8")).toBe(before);
  const { h, mara } = await household({ preset: OPUS });
  const c = await h.chat(mara.id, "discord", "Budget");
  const asked = await tool(await ownTurn(h, c.id, mara.id, "think harder"), "chat_change", { effort: "x".repeat(33) });
  expect(asked).toEqual({ refused: true, text: `Could not update Budget: ${why}.` });
  expect(await h.sql`select 1 from questions where kind = 'setup-change'`).toHaveLength(0);
}, SLOW);

test("[EN23] a preset has a one-line description, shown where it is set up; with none it is named by its engine and model", async () => {
  expect(presetName(OPUS)).toBe("Opus on your Claude plan");
  expect(presetName(CODEX_KEY)).toBe("Codex gpt-5.5");
  expect(presetProblem({ ...OPUS, description: "two\nlines" })).toBe("name must be on a single line");
  const { press, b } = await board();
  await press("/presets/add", OPUS_FORM);
  const page = (await b.settings()).text;
  expect(page).toContain("Opus on your Claude plan");
  expect(page).toContain(`${DEFAULT_MODEL} on OpenRouter`);
  // Nobody reads or types an ID.
  expect(page).not.toContain(presetId(OPUS));
}, SLOW);

test("[EN24] a chat names a preset in plain words, by its description or a model's name; words that fit a plan and a key are refused, never picked", () => {
  const sonnetKey: Preset = { engine: "opencode", model: "anthropic/sonnet", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" };
  const sonnetPlan: Preset = { engine: "claude-code", model: "sonnet", provider: "anthropic", effort: "medium", pays: "plan" };
  const a: Agents = { ...DEFAULT_AGENTS(), presets: [OPUS, CODEX_KEY, sonnetKey, sonnetPlan] };
  expect<unknown>(presetNamedBy(a, "Opus on your claude plan")).toEqual({ id: presetId(OPUS), preset: OPUS });
  expect<unknown>(presetNamedBy(a, "gpt-5.5")).toEqual({ id: presetId(CODEX_KEY), preset: CODEX_KEY });
  expect<unknown>(presetNamedBy(a, "sonnet")).toEqual({ refused: "sonnet matches both a subscription preset and an API key preset: OpenCode anthropic/sonnet, Claude Code sonnet. Specify one by name." });
  expect<unknown>(presetNamedBy(a, "Claude Code sonnet")).toEqual({ id: presetId(sonnetPlan), preset: sonnetPlan });
  expect<unknown>(presetNamedBy(a, "gemini")).toEqual({ refused: "No preset matches gemini. Available presets: Opus on your Claude plan, Codex gpt-5.5, OpenCode anthropic/sonnet, Claude Code sonnet." });
});

test("[EN26][EN07] a Claude Code preset may offer a list of models for workers and seats, and the preset ID stays; a person's default is the preset whole, its own model", () => {
  const offering: Preset = { ...OPUS, models: ["sonnet", "haiku"] };
  expect(presetProblem(offering)).toBeNull();
  expect(modelsOf(offering)).toEqual(["opus", "sonnet", "haiku"]);
  expect(modelFor(offering, "sonnet")).toBe("sonnet");
  expect(modelFor(offering, "gpt-5.5")).toBeNull();
  expect(presetId(offering)).toBe(presetId(OPUS));
  expect(presetProblem({ ...CODEX_KEY, models: ["gpt-5.5-mini"] })).toBe("only Claude Code presets allow switching models in chat");
  // A person's default names a preset and nothing of it: a model an older Hub kept beside it is dropped as it is saved.
  const a: Agents = { ...DEFAULT_AGENTS(), presets: [DEFAULT_PRESET, offering], people: { "Mara Lind": { preset: presetId(offering), model: "haiku" } } };
  expect(presetFor(a, "Mara Lind")).toEqual({ id: presetId(OPUS), preset: offering, model: "opus", machine: null });
  const picked = setPerson(a, "Mara Lind", { preset: presetId(offering) });
  if (!("agents" in picked)) throw new Error(picked.refused);
  expect(picked.agents.people["Mara Lind"]).toEqual({ preset: presetId(OPUS) });
});

test("[EN03][EN04][EN34] a preset holds its compaction: one of its own enters its ID and none keeps the five's; a copy is named after its preset and the difference, and the presets that fit keep its compaction and room first", () => {
  // A preset that follows the household's compaction keeps the ID it always had.
  expect(presetId({ ...OPUS, room: 300_000, madeAt: "2026-12-01T00:00:00.000Z", madeBy: "7" } as Preset)).toBe(presetId(OPUS));
  const share: Preset = { ...OPUS, compaction: "share 80" };
  expect(presetProblem(share)).toBeNull();
  expect(presetId(share)).not.toBe(presetId(OPUS));
  expect(presetId({ ...OPUS, compaction: "off" })).not.toBe(presetId(share));
  // Kept in its normal words, so one compaction is one ID; a value that does not parse is refused.
  expect(presetProblem({ ...OPUS, compaction: "SHARE  80" })).not.toBeNull();
  expect(presetProblem({ ...OPUS, compaction: "sometimes" })).not.toBeNull();
  expect(presetProblem({ ...OPUS, madeAt: "yesterday" })).not.toBeNull();
  // A copy keeps everything but the difference, which names it; the time and person it records are its maker's.
  const plain: Preset = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "medium", pays: "plan", room: 300_000, madeBy: "3", madeAt: "2026-01-01T00:00:00.000Z" };
  expect(copyOf(plain, { effort: "high" })).toEqual({ engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan", room: 300_000, description: "Claude Code opus (high effort)" });
  expect(copyOf(OPUS, { model: "sonnet", effort: "max", compaction: "share 80" }).description).toBe("Opus on your Claude plan (sonnet, max effort, compaction share 80)");
  expect(copyOf(plain, { effort: "medium", model: "opus" })).toBe(plain);
  // The presets that fit: same engine, provider, payer and key, with the model and effort asked; same compaction and room first.
  const high = copyOf(plain, { effort: "high" });
  const highShare: Preset = { ...high, compaction: "share 80", description: "High, compacting early" };
  const highRoom: Preset = { ...high, room: 300_000, description: "High, same room" };
  const a: Agents = { ...DEFAULT_AGENTS(), presets: [DEFAULT_PRESET, plain, highShare, highRoom, { ...high, engine: "codex", provider: "openai", model: "opus", description: "Codex" }] };
  expect(presetsFitting(a, plain, { model: "opus", effort: "high" }).map(presetName)).toEqual(["High, same room", "High, compacting early"]);
  expect(presetsFitting(a, plain, { model: "opus", effort: "max" })).toEqual([]);
  // The Board sets and clears a preset's compaction on its card; another one gives it another ID.
  const b: Agents = { ...DEFAULT_AGENTS(), presets: [DEFAULT_PRESET, OPUS] };
  const set = editPreset(b, presetId(OPUS), { description: "Opus on your Claude plan", room: "", compaction: " Share 80 " });
  if (!("agents" in set)) throw new Error(set.refused);
  expect(set.agents.presets[1]).toMatchObject({ compaction: "share 80" });
  const back = editPreset(set.agents, presetId(share), { description: "Opus on your Claude plan", room: "", compaction: "" });
  if (!("agents" in back)) throw new Error(back.refused);
  expect(back.agents.presets[1]!.compaction).toBeUndefined();
  expect(editPreset(b, presetId(OPUS), { description: "x", room: "", compaction: "sometimes" })).toHaveProperty("refused");
  // A preset added is stamped with when it was made.
  const added = addPreset(b, CODEX_KEY, new Date("2026-12-22T10:00:00.000Z"));
  if (!("agents" in added)) throw new Error(added.refused);
  expect(added.agents.presets.at(-1)!.madeAt).toBe("2026-12-22T10:00:00.000Z");
});

test("[EN36][EN35] an older Hub's chat with a model, effort or compaction of its own moves to the preset that runs it whole, found or made; a person's default model and a change still open move the same way; a second run changes nothing", async () => {
  const { h, mara } = await household({ start: false, preset: OPUS });
  const offering: Preset = { ...OPUS, models: ["sonnet"] };
  const max: Preset = { ...OPUS, effort: "max", description: "Opus at max" };
  setting(h, { presets: [offering, max], household: presetId(OPUS), people: { [mara.id]: { preset: presetId(OPUS), model: "sonnet" } } });
  const chat = async (name: string, own: { preset?: string; model?: string; effort?: string; compaction?: string; session?: string }) => {
    const c = await h.chat(mara.id, "discord", name);
    await h.sql`update chats set preset = ${own.preset ?? presetId(OPUS)}, engine = 'claude-code', model = ${own.model ?? null}, effort = ${own.effort ?? null},
                compaction = ${own.compaction ?? null}, session = ${own.session ?? null}, session_preset = ${own.session ? presetId({ ...OPUS, effort: own.effort ?? OPUS.effort }) : null} where id = ${c.id}`;
    return Number(c.id);
  };
  // One that a preset already runs, one that needs a copy with its model and effort, one with its own compaction, and one whose preset is gone.
  const atMax = await chat("At max", { effort: "max" });
  const sonnetLow = await chat("Sonnet low", { model: "sonnet", effort: "low", session: "conversation-1" });
  const early = await chat("Compacts early", { compaction: "share 80" });
  const gone = await chat("Gone", { preset: "0000000000000000", effort: "low" });
  const asking = await chat("Asking", {});
  // A chat that follows its person's default, with its own compaction.
  const follows = await chat("Follows", { compaction: "quiet 60" });
  await h.sql`update chats set preset = null where id = ${follows}`;
  const ask = await request(h.sql, { chat: asking, kind: "change", person: mara.id, args: { effort: "max" }, at: h.t.clock.now() });
  await upgradeStore(h.t.home, h.t.machine);
  const row = async (id: number) => (await h.sql`select preset, model, effort, compaction, session_preset from chats where id = ${id}`)[0];
  const sonnetLowId = presetId({ ...OPUS, model: "sonnet", effort: "low" });
  expect(await row(atMax)).toEqual({ preset: presetId(max), model: null, effort: null, compaction: null, session_preset: null });
  // The conversation goes on under the ID it now runs on.
  expect(await row(sonnetLow)).toEqual({ preset: sonnetLowId, model: null, effort: null, compaction: null, session_preset: sonnetLowId });
  expect((await row(early)).preset).toBe(presetId({ ...OPUS, compaction: "share 80" }));
  expect((await row(follows)).preset).toBe(presetId({ ...OPUS, compaction: "quiet 60" }));
  expect(await row(gone)).toMatchObject({ preset: "0000000000000000", effort: "low" });
  expect((await h.sql`select args from requests where id = ${ask}`)[0].args).toEqual({ preset: presetId(max) });
  // The copies are named after their preset and the difference, made by nobody, and every preset is stamped now.
  const after = readSettings(h.t.home.settings).agents;
  expect(after.presets.map((p) => [presetName(p), p.madeBy])).toEqual([
    ["Opus on your Claude plan", undefined], ["Opus at max", undefined], ["Opus on your Claude plan (sonnet, low effort)", undefined],
    ["Opus on your Claude plan (compaction share 80)", undefined], ["Opus on your Claude plan (compaction quiet 60)", undefined], ["Opus on your Claude plan (sonnet)", undefined],
  ]);
  expect(after.presets.every((p) => !Number.isNaN(Date.parse(p.madeAt!)))).toBe(true);
  expect(after.people[String(mara.id)]).toEqual({ preset: presetId({ ...OPUS, model: "sonnet" }) });
  // With nothing left to move, a second run changes nothing.
  const file = readFileSync(h.t.home.settings, "utf8");
  const chats = await h.sql`select * from chats order by id`;
  await upgradeStore(h.t.home, h.t.machine);
  expect(readFileSync(h.t.home.settings, "utf8")).toBe(file);
  expect(await h.sql`select * from chats order by id`).toEqual(chats);
}, SLOW);

test("[EN35] a preset no chat has run a turn on for 30 days is named on Status for information, with no press; one younger than that, or run on, is not", async () => {
  const { h, mara } = await household({ start: false, preset: OPUS });
  const ago = (days: number) => new Date(h.t.clock.now().getTime() - days * 86_400_000).toISOString();
  const spare: Preset = { ...OPUS, effort: "low", description: "Spare", madeAt: ago(40) };
  const young: Preset = { ...OPUS, effort: "max", description: "Young", madeAt: ago(10) };
  setting(h, { presets: [{ ...OPUS, madeAt: ago(60) }, spare, young], household: presetId(OPUS) });
  const c = await h.chat(mara.id, "discord", "Budget");
  await h.sql`insert into turns (at, chat, preset_id, engine, model, ended) values (${new Date(ago(5))}, ${c.id}, ${presetId(OPUS)}, 'claude-code', 'opus', 'answered')`;
  // A turn on it before the 30 days counts for nothing.
  await h.sql`insert into turns (at, chat, preset_id, engine, model, ended) values (${new Date(ago(31))}, ${c.id}, ${presetId(spare)}, 'claude-code', 'opus', 'answered')`;
  await runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: new PinnedClock(h.t.clock.now().toISOString()), machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  const raised = (await h.sql`select key from warnings where kind = 'preset-unused'`).map((w: { key: string }) => w.key);
  expect(raised).toHaveLength(1);
  expect(raised[0]).toContain(presetId(spare));
  const status = (await (await testBoard(h.t)).get("/")).html;
  const info = status.slice(status.indexOf("st-info"));
  expect(info).toContain(`Spare: <span class="st-value">unused for 30 days</span>`);
  expect(info).toContain(line("presetUnusedTodo"));
  expect(status).not.toContain("Young: ");
}, SLOW);

test("[EN27] Remove is on every card, and the household default's is refused; another preset goes in one press, and the people and chats on it move to the household default", async () => {
  const { t, b, press } = await board();
  const { "Dr Rossi": rossi } = await addPeople(t, "Dr Rossi");
  await press("/presets/add", OPUS_FORM);
  await press("/presets/person", { person: rossi!, preset: presetId(OPUS), machine: "" });
  // Remove is on every card, the household default's too, whose press says what comes first.
  const cards = (await b.get("/settings/agents")).html;
  expect(cards.match(/action="\/presets\/remove"/g)?.length).toBe(2);
  expect((await press("/presets/remove", { preset: presetId(DEFAULT_PRESET) })).text).toContain(line("removeDefault"));
  expect(removePreset(readSettings(t.home.settings).agents, presetId(DEFAULT_PRESET))).toEqual({ refused: line("removeDefault") });
  expect((await press("/presets/remove", { preset: presetId(OPUS) })).text).toContain("Removed Opus on your Claude plan");
  const a = readSettings(t.home.settings).agents;
  expect(a.presets.map(presetId)).toEqual([presetId(DEFAULT_PRESET)]);
  expect(a.people[rossi!]?.preset).toBeUndefined();
}, SLOW);
