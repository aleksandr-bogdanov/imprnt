import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PRESET, presetId, type Preset } from "../engines/presets.ts";
import type { Step } from "../engines/test-engine.ts";
import { bootId } from "../machine.ts";
import { endGroup, groupGone } from "../engines/driver.ts";
import { onStart, orphans } from "./cutoff.ts";
import { startJob, stopAsked } from "./jobs.ts";
import { doneAll, onDone } from "../test-home.ts";
import { ask, decide, follow, registerKind } from "./questions.ts";
import { storeLine, storeLong } from "./posts.ts";
import { talkOf, unharvested } from "./harvest.ts";
import { request } from "./lifecycle.ts";
import { chatHome, OPUS, runUntil, setting } from "./test-chats.ts";
import { chatNamed, makeFolders, press, read, realVault, until } from "./test-lifecycle.ts";
import { line } from "../text/catalog.ts";
import { said } from "../text/said.ts";
import { makeNote, voiceHome } from "../voice/test-voice.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll, 60_000);
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
const core = (tool: string, args: Record<string, unknown>): Step => ({ call: { server: "imprnt", tool, arguments: args } });
const start = core("harvest", { action: "start" });
const save = core("save", { harvest: "{{harvest}}", notes: [{ area: "life", text: "---\ntype: note\nsummary: Our grocery budget.\ntags: [home]\n---\n# Grocery budget\n\nFor [[people/unknown]]: 400 a month.\n" }] });
const finish = core("harvest", { action: "finish", harvest: "{{harvest}}" });

releaseTest("[HV07][CH49][EN22][VN34][CT03] production harvest reads voice words, including late words and recovered turns", async () => {
  for (const mode of ["ready", "late", "carry"]) {
    const late = mode === "late";
    const { h, rec, start: startChats } = await voiceHome();
    const mara = await h.person("Mara Lind", { telegram: 501 });
    realVault(h, mara.id);
    const chat = mara.telegram!;
    const words = "The plumber is booked for Monday at noon.";
    rec.then = mode === "ready" ? { words } : { fail: "connection refused" };
    if (mode === "carry") h.script({ steps: [{ tool: "Write", input: { file_path: "booking.txt" } }, { die: true }] });
    await startChats();
    h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(3) });
    await h.run(4);
    if (mode !== "carry") expect((await h.sql`select delivered_at from messages where chat = ${chat.id} and kind = 'person'`)[0].delivered_at).not.toBeNull();
    if (mode === "carry") {
      rec.then = { words };
      h.t.clock.advance(300_000);
      await h.run(2);
      h.script({ steps: [{ text: "Understood." }] });
      const [q] = await h.sql`select id, version from questions where kind = 'cut-off' and state = 'open'`;
      expect(q).toBeDefined();
      const deps = { sql: h.sql, settingsFile: h.t.home.settings, clock: h.t.clock };
      const chosen = await decide(deps, Number(q.id), Number(q.version), 0, mara.id, h.t.clock.now());
      expect(chosen.decided).toBe(true);
      if (chosen.decided) await follow(deps, chosen.row);
      await h.run(4);
      expect((await h.sql`select answered_at from messages where kind = 'carry-on'`)[0].answered_at).not.toBeNull();
    }
    if (late) {
      h.script({ cases: [{ when: "Harvest conversation", steps: [start, finish] }], steps: [{ text: "Understood." }] });
      await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
      expect(await until(h, async () => !!(await chatNamed(h, chat.name))?.compacted_at, 250)).toBe(true);
      rec.then = { words };
      h.t.clock.advance(300_000);
      await h.run(2);
      h.telegram.say(501, 501, "Did you get my voice note?");
      await h.run(4);
      expect(h.t.engines.calls().at(-1)!.stdin).toContain(words);
      expect((await h.sql`select went_with from voices`)[0].went_with).not.toBeNull();
      await h.sql`update chats set compacted_at = null where id = ${chat.id}`;
    } else if (mode === "ready") expect(h.t.engines.calls().at(-1)!.stdin).toContain(words);
    const go = join(h.t.root, "finish-voice-harvest.json");
    h.script({ cases: [{ when: "Harvest conversation", steps: [start, { wait: go }] }], steps: [{ text: "Booking preserved." }] });
    await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
    let input: any[] = [];
    expect(await until(h, () => {
      const call = h.t.engines.calls().at(-1);
      const file = call && join(call.cwd, "harvest-talk.json");
      if (!file || !existsSync(file)) return false;
      input = JSON.parse(readFileSync(file, "utf8"));
      return true;
    }, 250)).toBe(true);
    const spoken = input.filter((t) => t.text.includes(words));
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatchObject({ who: "Mara Lind", answer: expect.any(String), at: expect.any(String) });
    expect(spoken[0].text).toMatch(lineLike("agentVoiceWords"));
    if (late) expect(spoken[0].text).toContain("Did you get my voice note?");
    writeFileSync(go, JSON.stringify([finish]));
    expect(await until(h, async () => !!(await chatNamed(h, chat.name))?.compacted_at, 250)).toBe(true);
    const after = (await chatNamed(h, chat.name))!;
    expect(Number(after.harvested_to)).toBe(Number(after.compacted_to));
    expect((await talkOf(h.sql, after)).some((t) => t.text.includes(words))).toBe(false);
    await h.stop({ endTurns: true });
  }
}, 180_000);

async function home(preset = OPUS) {
  const h = await chatHome({ preset, telegram: false });
  await makeFolders(h);
  const mara = await h.person("Mara Lind", { discord: "111" });
  const vault = realVault(h, mara.id);
  const chat = await h.chat(mara.id, "discord", "Budget");
  await h.start();
  const m = h.discord.say(chat.place, "111", "Our grocery budget is 400 a month.");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  return { h, mara, vault, chat, m };
}

test("[CH43][CH46][CH49][HV20][HV25][HV32] production compaction saves through Core and carries its notes into the handover", async () => {
  const { h, chat, vault } = await home();
  setting(h, { presets: [{ ...OPUS, background: 50, notice: 80, hold: 95 }] });
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 85, ${new Date(h.t.clock.now().getTime() + 3_600_000)}, ${h.t.clock.now()})`;
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, save, finish] }], steps: [{ text: "Grocery budget holds the monthly decision." }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))?.compacted_at, 250)).toBe(true);
  expect(readFileSync(join(vault, "wiki", "life", "grocery-budget.md"), "utf8")).toContain("400 a month");
  const handover = h.t.engines.calls().at(-1)!;
  expect(handover.stdin).toContain("Grocery budget");
  expect((await h.sql`select * from jobs where kind = 'harvest'`)[0]).toMatchObject({ engine: "claude-code", login: "household" });
  expect((await h.sql`select * from turns where handover`).length).toBe(2);
  expect(readdirSync(h.t.work).filter((n) => n.startsWith(`${chat.id}-`))).toEqual([]);
}, 180_000);

test("[CH49][HV20][HV22] model claims never replace Core's result, and an unfinished harvest is dropped before retry", async () => {
  const { h, chat, vault } = await home();
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, save, { text: "All saved successfully." }] }], steps: [{ text: "Handover." }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select 1 from requests where chat = ${chat.id} and state = 'done'`).length > 0, 250)).toBe(true);
  expect((await chatNamed(h, "Budget"))!.compacted_at).toBeNull();
  expect(existsSync(join(vault, "wiki", "life", "grocery-budget.md"))).toBe(false);
  expect((await chatNamed(h, "Budget"))!.harvested_to).toBeNull();
  // Empty Core harvests succeed; no note is required for a valid receipt.
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, finish] }], steps: [{ text: "Nothing worth keeping." }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))?.compacted_at, 250)).toBe(true);
  // The compact's own line says nothing was new; the empty harvest has none that says Saved.
  expect(await until(h, async () => (await h.sql`select shows from questions where kind = 'compacted'`)[0]?.shows.endsWith("Nothing new for the vault."))).toBe(true);
  await h.run(3);
  expect(await h.sql`select shows from questions where kind = 'zone-undo'`).toEqual([] as never);
}, 180_000);

releaseTest("[EN22][EN32] when the old plan is held, an engine change or fallback hands over first and harvests on the new engine afterwards", async () => {
  for (const fallback of [false, true]) {
    const next = fallback ? DEFAULT_PRESET : CODEX;
    const { h, chat, mara } = await home();
    setting(h, { presets: [OPUS, next], household: presetId(OPUS), people: { [String(mara.id)]: { fallback: presetId(next) } } });
    await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date(h.t.clock.now().getTime() + 3_600_000)}, ${h.t.clock.now()})`;
    h.script({ cases: [{ when: "Harvest conversation", steps: [start, finish] }], steps: [{ text: "Continue with the budget." }] });
    await request(h.sql, { chat: chat.id, kind: "change", args: fallback ? { fallback: "on", preset: presetId(next) } : { preset: presetId(next) }, at: h.t.clock.now() });
    expect(await until(h, async () => !!(await chatNamed(h, "Budget"))?.compacted_at, 250)).toBe(true);
    const after = (await chatNamed(h, "Budget"))!;
    expect(fallback ? after.fallback : after.preset).toBe(presetId(next));
    expect(await until(h, async () => !!(await chatNamed(h, "Budget"))?.harvested_to, 250)).toBe(true);
    expect(await h.sql`select kind, engine from jobs where chat = ${chat.id} and kind in ('handover', 'harvest') order by id`)
      .toEqual([{ kind: "handover", engine: next.engine }, { kind: "harvest", engine: next.engine }]);
    await h.stop({ endTurns: true });
  }
}, 180_000);

test("[HV33][HV18][HV22] one harvest runs at a time and shutdown drops its unpublished Core branch after stopping the engine", async () => {
  const { h, chat, vault } = await home();
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, save, { hang: true }] }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  const branches = join(vault, ".git", "imprnt-branch");
  expect(await until(h, () => existsSync(branches) && readdirSync(branches).some((n) => existsSync(join(branches, n, "tree", "wiki", "life", "grocery-budget.md"))), 250)).toBe(true);
  const harvest = h.t.engines.calls().at(-1)!;
  expect(JSON.parse(readFileSync(join(harvest.cwd, "harvest-talk.json"), "utf8"))).toMatchObject([{ who: "Mara Lind", text: "Our grocery budget is 400 a month.", at: expect.any(String) }]);
  const second = await h.chat(chat.person, "discord", "Garden");
  await request(h.sql, { chat: second.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  await h.run(6, ["turn"]);
  expect((await h.sql`select * from jobs where kind = 'harvest' and stopped_at is null`).length).toBe(1);
  await h.stop({ endTurns: true });
  expect((await h.sql`select * from jobs where kind = 'harvest' and stopped_at is null`).length).toBe(0);
  expect(readdirSync(branches)).toEqual([]);
  expect(existsSync(join(vault, "wiki", "life", "grocery-budget.md"))).toBe(false);
  expect((await chatNamed(h, "Budget"))!.harvested_to).toBeNull();
  expect(() => process.kill(harvest.pid, 0)).toThrow();
}, 180_000);

test("[HV15] five silent minutes stop a production harvest and leave the same talk unharvested", async () => {
  const { h, chat, vault } = await home();
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, { hang: true }] }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  const branches = join(vault, ".git", "imprnt-branch");
  expect(await until(h, () => existsSync(branches) && readdirSync(branches).length > 0, 250)).toBe(true);
  // Give the start reply time to reach the driver's event reader before advancing the silence deadline.
  await h.run(1, ["turn"]);
  await Bun.sleep(50);
  h.t.clock.advance(301_000);
  expect(await until(h, async () => (await h.sql`select 1 from requests where chat = ${chat.id} and state = 'done'`).length > 0, 250)).toBe(true);
  expect(readdirSync(branches)).toEqual([]);
  expect((await chatNamed(h, "Budget"))!.harvested_to).toBeNull();
}, 180_000);


test("[X08][HV34][HV33] production harvesting cannot bypass its branch or delete a live note", async () => {
  const { h, chat, vault } = await home();
  // First create a real note through the production harvest path.
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, save, finish] }], steps: [{ text: "Budget recorded." }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))?.compacted_at, 250)).toBe(true);
  const note = join(vault, "wiki", "life", "grocery-budget.md");
  const before = readFileSync(note, "utf8");
  const m = h.discord.say(chat.place, "111", "Keep our budget as it is.");
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  await h.sql`update chats set compacted_at = null where id = ${chat.id}`;
  const remove = { notes: [{ id: "life/grocery-budget", remove: true, yes: true }] };
  const stray = { notes: [{ area: "life", text: "---\ntype: note\nsummary: Unapproved live write.\ntags: [home]\n---\n# Stray note\n\nFor [[people/unknown]]: must stay out.\n" }] };
  h.script({ cases: [{ when: "Harvest conversation", steps: [
    core("rules", {}), core("save", remove), start, core("save", remove), core("save", stray),
    core("save", { ...remove, harvest: "{{harvest}}" }),
    core("save", { ...stray, harvest: "another-harvest" }),
    core("documents", { action: "remove", id: "life/grocery-budget", yes: true }),
    finish, core("save", stray),
  ] }], steps: [{ text: "Budget unchanged." }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))?.compacted_at, 250)).toBe(true);
  expect(existsSync(note)).toBe(true);
  expect(readFileSync(note, "utf8")).toBe(before);
  expect(existsSync(join(vault, "wiki", "life", "stray-note.md"))).toBe(false);
}, 180_000);

test("[HV16][HV18][HV33] restart recovery holds a surviving harvester until its process group and branch are gone", async () => {
  const { h, chat, vault } = await home();
  await h.stop({ endTurns: true });
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, save, { hang: true }] }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  let engine = 0;
  onDone(async () => { if (engine) { endGroup(engine); await groupGone(engine); } });
  expect(await h.t.services.start("chats")).toBe("started");
  const hub = Number(readFileSync(join(h.t.home.services, "chats.pid"), "utf8"));
  expect(hub).toBeGreaterThan(1);
  const branches = join(vault, ".git", "imprnt-branch");
  let job: any;
  for (let i = 0; i < 1500; i++) {
    job = (await h.sql`select * from jobs where kind = 'harvest' and stopped_at is null`)[0];
    engine = Number(job?.pid ?? 0);
    if (engine && existsSync(branches) && readdirSync(branches).some((n) => existsSync(join(branches, n, "tree", "wiki", "life", "grocery-budget.md")))) break;
    await Bun.sleep(20);
  }
  expect(engine).toBeGreaterThan(1);
  process.kill(hub, "SIGKILL");
  for (let i = 0; i < 200; i++) { try { process.kill(hub, 0); await Bun.sleep(10); } catch { break; } }
  rmSync(join(h.t.home.services, "chats.pid"), { force: true });
  expect(() => process.kill(engine, 0)).not.toThrow();
  const rec = (await h.sql`select * from turn_records where job = ${job.id}`)[0];
  expect(rec).toMatchObject({ owner: "harvest", pid: engine });
  const work = join(h.t.root, "imprnt-hub-turns");
  const folder = join(work, rec.folder);
  const d = { sql: h.sql, clock: h.t.clock, machine: h.t.machine, apps: {}, settingsFile: h.t.home.settings,
    boot: async () => "", work, programs: h.t.programs, bun: process.execPath };
  // Without a known boot recovery must retain the slot, exclusion and branch, and show why.
  await onStart(d);
  expect((await h.sql`select stopped_at from jobs where id = ${job.id}`)[0].stopped_at).toBeNull();
  expect(existsSync(folder)).toBe(true);
  expect((await h.sql`select 1 from warnings where kind = 'harvest-running'`)).toHaveLength(1);
  expect(await startJob(h.sql, { chat: chat.id, kind: "harvest", label: "another harvest", machine: h.t.machine, at: h.t.clock.now() }, () => {})).toBeNull();
  // Once its boot is known, recovery ends the recorded group before releasing its job or cleaning the branch.
  h.t.clock.advance(120_000);
  d.boot = bootId;
  await onStart(d);
  await orphans(d);
  expect(() => process.kill(engine, 0)).toThrow();
  expect((await h.sql`select stopped_at from jobs where id = ${job.id}`)[0].stopped_at).not.toBeNull();
  expect(existsSync(folder)).toBe(false);
  expect(readdirSync(branches)).toEqual([]);
  expect(existsSync(join(vault, "wiki", "life", "grocery-budget.md"))).toBe(false);
  expect((await chatNamed(h, "Budget"))!.harvested_to).toBeNull();
  expect((await h.sql`select 1 from warnings where kind = 'harvest-running'`)).toHaveLength(0);
  // An older Hub wrote only the job's PID. It too must hold its slot until the group is proved gone.
  const old = Bun.spawn(["/bin/sleep", "60"], { detached: true, env: {}, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  onDone(async () => { endGroup(old.pid); await old.exited; });
  const [legacy] = await h.sql`insert into jobs (chat, kind, label, machine, started_at, pid, slot)
                             values (${chat.id}, 'harvest', 'old harvest', ${h.t.machine}, ${h.t.clock.now()}, ${old.pid}, 'shared') returning id`;
  await onStart(d);
  expect((await h.sql`select stopped_at from jobs where id = ${legacy.id}`)[0].stopped_at).toBeNull();
  await h.sql`update jobs set stop_asked = true where id = ${legacy.id}`;
  const stopping: Promise<unknown>[] = [];
  await stopAsked(h.sql, h.t.machine, () => h.t.clock.now(), async () => {}, (p) => stopping.push(p));
  await Promise.all(stopping);
  expect((await h.sql`select stopped_at from jobs where id = ${legacy.id}`)[0].stopped_at).toBeNull();
  endGroup(old.pid);
  await old.exited;
  await orphans(d);
  expect((await h.sql`select stopped_at from jobs where id = ${legacy.id}`)[0].stopped_at).not.toBeNull();
}, 180_000);


test("[HV07][AP15][CH49][EN22] harvest input carries Hub lines and later button decisions without another person message", async () => {
  const { h, chat, mara } = await home();
  registerKind("harvest-choice", {});
  const deps = { sql: h.sql, settingsFile: h.t.home.settings, clock: h.t.clock };
  const approved = await ask(deps, { chat: chat.id, person: mara.id, kind: "harvest-choice", shows: "Book the plumber for Monday?" }, h.t.clock.now());
  expect(await until(h, async () => !!(await h.sql`select platform_id from questions where id = ${approved}`)[0].platform_id)).toBe(true);
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, finish] }], steps: [{ text: "Waiting for the booking decision." }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))?.compacted_at, 250)).toBe(true);
  const covered = (await chatNamed(h, "Budget"))!.harvested_to;
  h.t.clock.advance(1000);
  await press(h, "harvest-choice", "✅ Approve");
  const decided = (await h.sql`select * from questions where id = ${approved}`)[0];
  await storeLine(h.sql, undefined, chat, "lineNoPreset", {}, h.t.clock.now());
  await storeLong(h.sql, chat, "writeSavedList", { notes: "Already saved fixture", problems: "" }, h.t.clock.now());
  expect(await until(h, async () => !(await h.sql`select 1 from posts where chat = ${chat.id} and delivered_at is null`).length)).toBe(true);
  expect(await unharvested(h.sql, (await chatNamed(h, "Budget"))!)).toBe(true);
  const later = await ask(deps, { chat: chat.id, person: mara.id, kind: "harvest-choice", shows: "Book a second visit?" }, h.t.clock.now());
  const go = join(h.t.root, "finish-harvest.json");
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, { wait: go }] }], steps: [{ text: "The booking decision is preserved." }] });
  await h.sql`update chats set compacted_at = null where id = ${chat.id}`;
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  let input: any[] = [];
  expect(await until(h, () => {
    const call = h.t.engines.calls().at(-1);
    const file = call && join(call.cwd, "harvest-talk.json");
    if (!file || !existsSync(file)) return false;
    input = JSON.parse(readFileSync(file, "utf8"));
    return input.some((t) => t.decision?.state === "approved");
  }, 250)).toBe(true);
  expect(input.find((t) => t.text === "Book the plumber for Monday?")).toMatchObject({ kind: "question", answer: line("buttonApprove"), decision: { state: "approved", by: "Mara Lind", at: new Date(decided.decided_at).toISOString() } });
  expect(input.some((t) => t.kind === "hub" && t.text.includes(line("lineNoPreset")))).toBe(true);
  expect(input.find((t) => t.text === "Book a second visit?")?.decision.state).toBe("open");
  expect(input.every((t) => t.source === undefined)).toBe(true);
  expect(JSON.stringify(input)).not.toContain("Already saved fixture");
  expect(JSON.stringify(input)).not.toContain("Our grocery budget is 400 a month.");
  // A decision after this snapshot remains due even when this harvest succeeds.
  h.t.clock.advance(1000);
  await press(h, "harvest-choice", "❌ Withdraw");
  writeFileSync(go, JSON.stringify([finish]));
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))?.compacted_at, 250)).toBe(true);
  const after = (await chatNamed(h, "Budget"))!;
  expect(after.harvested_to).toBe(covered);
  const remaining = await talkOf(h.sql, after);
  expect(remaining.find((t) => t.text === "Book a second visit?")?.decision).toMatchObject({ state: "withdrawn", by: "Mara Lind" });
  expect(remaining.some((t) => t.text === "Book the plumber for Monday?")).toBe(false);
  expect((await h.sql`select state from questions where id = ${later}`)[0].state).toBe("withdrawn");
}, 180_000);

test("[HV02][HV03][HV26][HV13] asked in a chat in any words, the chat's model starts the Hub's harvest: the Hub says so at once, Core saves, and one line names the notes with Show changes; Core's own Harvest tool is refused in a chat", async () => {
  const { h, chat, vault } = await home();
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, save, finish] }],
    // Its answer is the last tool's result: Core's own Harvest tool, which a chat may not call.
    steps: [{ call: { server: "hub", tool: "chat_harvest", arguments: {} } }, core("harvest", { action: "start" })] });
  const m = h.discord.say(chat.place, "111", "keep what we said about money in my notes");
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  const saved = (l: string) => l === "New note: **Grocery budget**";
  expect(await until(h, () => read(h, chat.place).some(saved), 250)).toBe(true);
  const said = read(h, chat.place);
  expect(said.some((l) => l.includes(line("mcpHarvestHubTool")))).toBe(true);
  expect(said.indexOf(line("lineHarvesting"))).toBeGreaterThan(-1);
  expect(said.indexOf(line("lineHarvesting"))).toBeLessThan(said.findIndex(saved));
  expect(readFileSync(join(vault, "wiki", "life", "grocery-budget.md"), "utf8")).toContain("400 a month");
  const [q] = await h.sql`select buttons from questions where kind = 'zone-undo' order by id desc limit 1`;
  expect(q.buttons.map((b: { label: string }) => b.label)).toEqual([line("buttonShowChanges")]);
  expect((await h.sql`select state from requests where kind = 'harvest'`).map((r: any) => r.state)).toEqual(["done"]);
}, 180_000);

test("[HV15][HV22][HV36] the silence stop and the time limit are settings, a chat's own longer limit counts, and Core's reason is named in the chat with whether it tries again", async () => {
  const { h, chat } = await home();
  setting(h, { harvestSilence: 30, harvestLimit: 2, timeZone: "UTC" });
  await h.sql`update chats set harvest_limit = 3 where id = ${chat.id}`;
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, { hang: true }] }] });
  await request(h.sql, { chat: chat.id, kind: "harvest", args: { by: "daily" }, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select 1 from jobs where kind = 'harvest' and stopped_at is null`).length > 0, 250)).toBe(true);
  await h.run(1, ["turn"]);
  await Bun.sleep(50);
  // Past the household's two minutes, inside the chat's three: it runs on.
  h.t.clock.advance(150_000);
  await h.run(3, ["turn"]);
  expect((await h.sql`select 1 from jobs where kind = 'harvest' and stopped_at is null`).length).toBe(1);
  h.t.clock.advance(40_000);
  expect(await until(h, () => read(h, chat.place).includes(line("lineHarvestFailedLong", { time: "3 minutes" })), 250)).toBe(true);
  expect((await chatNamed(h, "Budget"))!.harvest_failed).toMatchObject({ key: "harvestWhyPastLimit", again: false });
  // A save Core could not make: the harvest says so, and the next one tries again.
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, core("harvest", { action: "finish", harvest: "{{harvest}}", unsaved: ["the dentist date"] })] }] });
  await request(h.sql, { chat: chat.id, kind: "harvest", args: { by: "board" }, at: h.t.clock.now() });
  expect(await until(h, () => read(h, chat.place).some((l) => l.startsWith(`The harvest has failed because ${line("harvestWhyUnsaved", { what: "the dentist date" })}. Nothing was saved. The next harvest tries again at `)), 250)).toBe(true);
  expect((await chatNamed(h, "Budget"))!.harvest_failed).toMatchObject({ key: "harvestWhyUnsaved", again: true });
  expect((await h.sql`select what from warnings where kind = 'harvest-failed'`)[0].what.slots.reason.key).toBe("harvestWhyUnsaved");
  // A save Core refused and the harvester never redid: the chat, the Board's error and the log say why Core refused it.
  const untagged = core("save", { harvest: "{{harvest}}", notes: [{ area: "life", text: "---\ntype: note\nsummary: The dentist.\n---\n# Dentist\n\nThe dentist is on Friday.\n" }] });
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, untagged, finish] }] });
  await request(h.sql, { chat: chat.id, kind: "harvest", args: { by: "board" }, at: h.t.clock.now() });
  const why = "it could not save: Dentist (The note has no tags, or no title: it has no tags)";
  expect(await until(h, () => read(h, chat.place).some((l) => l.startsWith(`The harvest has failed because ${why}. Nothing was saved. The next harvest tries again at `)), 250)).toBe(true);
  expect((await chatNamed(h, "Budget"))!.harvest_failed).toMatchObject({ key: "harvestWhyUnsaved", again: true });
  expect(String(said((await h.sql`select what from warnings where kind = 'harvest-failed'`)[0].what.slots.reason))).toBe(why);
  expect(readFileSync(join(h.t.home.logs, "hub.log"), "utf8")).toContain("Harvest failed for Budget: a save failed and was not redone: Dentist (The note has no tags, or no title: it has no tags)");
  // A harvester silent past the silence stop is stopped, and the next harvest tries again.
  setting(h, { harvestSilence: 2 });
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, { hang: true }] }] });
  await request(h.sql, { chat: chat.id, kind: "harvest", args: { by: "board" }, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select 1 from jobs where kind = 'harvest' and stopped_at is null`).length > 0, 250)).toBe(true);
  await h.run(1, ["turn"]);
  h.t.clock.advance(130_000);
  expect(await until(h, () => read(h, chat.place).some((l) => l.startsWith(`The harvest has failed because ${line("harvestWhySilent", { time: "2 minutes" })}. Nothing was saved. The next harvest tries again at `)), 250)).toBe(true);
}, 180_000);

test("[HV31][HV29][HV13] an archived chat's daily harvest still shows the save and lets its owner undo it with alerts off", async () => {
  const { h, chat, mara, vault } = await home();
  await request(h.sql, { chat: chat.id, kind: "archive", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, chat.name))?.state === "archived")).toBe(true);
  setting(h, { people: { [String(mara.id)]: { harvestAlert: "off" } } });
  h.script({ cases: [{ when: "Harvest conversation", steps: [start, save, finish] }] });
  await request(h.sql, { chat: chat.id, kind: "harvest", args: { by: "daily" }, at: h.t.clock.now() });
  const saved = () => h.discord.messages.find((m) => m.channel_id === chat.place && m.content.includes("New note: **Grocery budget**"));
  expect(await until(h, () => !!saved(), 250)).toBe(true);
  expect(saved()!.flags & 4096).toBe(4096);
  const note = join(vault, "wiki", "life", "grocery-budget.md");
  expect(existsSync(note)).toBe(true);
  await press(h, "zone-undo", line("buttonShowChanges"));
  expect(await until(h, () => h.discord.buttons(saved()!.id).some((b) => b.label === line("buttonUndo")))).toBe(true);
  await press(h, "zone-undo", line("buttonUndo"));
  expect(await until(h, () => !existsSync(note))).toBe(true);
  expect((await chatNamed(h, chat.name))?.state).toBe("archived");
}, 180_000);
