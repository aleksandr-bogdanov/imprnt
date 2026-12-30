import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cardEvent } from "../chat/cards.ts";
import { openApps } from "../chat/runtime.ts";
import { chatHome, type ChatHome } from "../chat/test-chats.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { doneAll, onDone } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { rigOf, type RepairRig } from "./test-repair.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

const SLOW = 120_000;

const set = (h: ChatHome, typed: Record<string, string>) => {
  const saved = saveSettings(h.t.home.settings, typed, readSettings(h.t.home.settings).version);
  if (!saved.ok) throw new Error(saved.line);
};
const minutes = (h: ChatHome, n: number) => h.t.clock.advance(n * 60_000);

/** A chat with a turn running on the fake engine as `steps` say, and the rig over the same home. */
async function running(steps: unknown[]): Promise<{ h: ChatHome; r: RepairRig; chat: { id: number; place: string }; first: string }> {
  const h = await chatHome({ telegram: false });
  const p = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: steps as never });
  const first = h.discord.say(p.discord!.place, "111", "build the site").id;
  await h.start();
  // Until the engine's first step is on the card: the fake engine is a program of its own, which takes real time.
  for (let i = 0; i < 200; i++) {
    await h.run(1, ["turn"]);
    if ((await h.sql`select 1 from cards where jsonb_array_length(events) > 0`).length) break;
    await Bun.sleep(25);
  }
  const r = rigOf(h.t, h.sql);
  // The chats' own connection is alive in these tests: only their turns are looked at.
  await h.sql`update bots set read_at = ${h.t.clock.now()}`;
  r.state.since = new Date(h.t.clock.now().getTime() + 10 * 3_600_000);
  return { h, r, chat: { id: Number(p.discord!.id), place: p.discord!.place }, first };
}

/** Waits until the turn's card holds `n` steps, the fake engine being a program of its own. */
async function steps(h: ChatHome, n: number): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if ((await h.sql`select 1 from cards where jsonb_array_length(events) >= ${n}`).length) return;
    await h.run(1, ["turn"]);
    await Bun.sleep(25);
  }
  throw new Error(`the card never held ${n} steps`);
}

const stopAsked = async (h: ChatHome, platformId: string) =>
  (await h.sql`select k.stop_asked from cards k join messages m on m.id = k.message where m.platform_id = ${platformId}` as { stop_asked: boolean }[])[0]?.stop_asked;

test("[SR05] a running tool command is no hang: a command silent for 40 minutes is left, one past the command limit restarts the chat", async () => {
  const { h, r, first } = await running([{ start: "Bash", input: { command: "make all" } }]);
  try {
    minutes(h, 40);
    await r.pass();
    expect(await stopAsked(h, first)).toBe(false);
    minutes(h, 81);
    await r.pass();
    expect(await stopAsked(h, first)).toBe(true);
    // The turn's machine ends the engine as a Stop does, and the message is never sent again (CT03).
    await h.run(2, ["turn"]);
    const m = await h.message(first);
    expect(m.outcome).toBe("stopped");
    expect((await h.sql`select stop_cause from cards where message = ${m.id}`)[0].stop_cause).toBe("brokeStall");
    expect((await r.history()).some((x) => x.includes(`${line("problemCommandLong", { chat: "General", minutes: "121" })}, repaired by choosing to restart General.`))).toBe(true);
  } finally { await h.stop({ endTurns: true }); }
}, SLOW);

test("[SR05] a silent model with no tool running is a hang: past the stall time the chat is restarted", async () => {
  const { h, r, first } = await running([{ text: "Let me look." }, { hang: true }]);
  try {
    minutes(h, 29);
    await r.pass();
    expect(await stopAsked(h, first)).toBe(false);
    minutes(h, 2);
    await r.pass();
    expect(await stopAsked(h, first)).toBe(true);
  } finally { await h.stop({ endTurns: true }); }
}, SLOW);

test("[SR05] a tool that ended leaves a silent model to the stall time; one still running after a text keeps the command limit", async () => {
  // Claude Code reports a tool's result in a user message after it ran: the tool's end, from the engine's own stream.
  const ended = await running([{ tool: "Bash", input: { command: "ls" } }, { toolResult: "a b" }, { hang: true }]);
  try {
    minutes(ended.h, 29);
    await ended.r.pass();
    expect(await stopAsked(ended.h, ended.first)).toBe(false);
    minutes(ended.h, 2);
    await ended.r.pass();
    expect(await stopAsked(ended.h, ended.first)).toBe(true);
  } finally { await ended.h.stop({ endTurns: true }); }
  const going = await running([{ tool: "Bash", input: { command: "make all" } }, { text: "Still building." }, { hang: true }]);
  try {
    await steps(going.h, 2);
    minutes(going.h, 40);
    await going.r.pass();
    expect(await stopAsked(going.h, going.first)).toBe(false);
    minutes(going.h, 81);
    await going.r.pass();
    expect(await stopAsked(going.h, going.first)).toBe(true);
  } finally { await going.h.stop({ endTurns: true }); }
}, SLOW);

test("[SR05] a chat that keeps calling tools for 2 hours is never restarted, and a message sent behind its turn is never a reason", async () => {
  // Each step of the engine waits for its file: a command that ends, then the next one 10 minutes later, each from the
  // engine's own stream, for 130 minutes.
  const next = (i: number) => `/tmp/${process.pid}-sr05-${i}-${Date.now()}.json`;
  // One file past the last step, so the turn is still waiting on its next step when the test looks.
  const files = Array.from({ length: 15 }, (_, i) => next(i));
  const { h, r, chat, first } = await running([{ tool: "Bash", input: { command: "step 0" } }, { toolResult: "ok" }, { wait: files[1] }]);
  try {
    const waiting = h.discord.say(chat.place, "111", "and then the docs").id;
    await h.run(1, ["turn"]);
    for (let i = 1; i <= 13; i++) {
      minutes(h, 10);
      writeFileSync(files[i]!, JSON.stringify([{ tool: "Bash", input: { command: `step ${i}` } }, { toolResult: "ok" }, { wait: files[i + 1] }]));
      await steps(h, i + 1);
      await r.pass();
    }
    expect(await stopAsked(h, first)).toBe(false);
    // The second message is in the first one's turn, whose card alone is watched: its own never starts (MS34).
    const second = await h.message(waiting);
    expect(second.answer).toBeNull();
    expect((await h.sql`select count(*)::int as n from cards where message = ${second.id} and started_at is not null` as { n: number }[])[0]!.n).toBe(0);
    expect((await r.history()).filter((x) => lineLike("repairWorked").test(x))).toEqual([]);
  } finally {
    await h.stop({ endTurns: true });
    for (const f of files) rmSync(f, { force: true });
  }
}, SLOW);

test("[SR05] a turn waiting for a person's press on a question it asked is never timed out: the question waits with no time limit", async () => {
  const { h, r, chat, first } = await running([{ text: "Which one?" }, { hang: true }]);
  try {
    await h.sql`insert into questions (chat, person, kind, shows, buttons, asked_at) values (${chat.id}, (select person from chats where id = ${chat.id}), 'agent', 'Which one?', '[]'::jsonb, ${h.t.clock.now()})`;
    for (const m of [60, 61, 24 * 60]) { minutes(h, m); await r.pass(); }
    expect(await stopAsked(h, first)).toBe(false);
  } finally { await h.stop({ endTurns: true }); }
}, SLOW);

test("[SR05] each running command has its own start: the oldest ending never ages a younger one", async () => {
  const next = `/tmp/${process.pid}-sr05-overlap-${Date.now()}.json`;
  const { h, r, first } = await running([{ tool: "Bash", input: { command: "make a" } }, { wait: next }]);
  try {
    minutes(h, 60);
    writeFileSync(next, JSON.stringify([{ tool: "Bash", input: { command: "make b" } }, { toolResult: "a done", id: "tool_0" }, { hang: true }]));
    await steps(h, 2);
    // The second command has run 70 minutes, the first, now ended, would be 130: no restart.
    minutes(h, 70);
    await r.pass();
    expect(await stopAsked(h, first)).toBe(false);
    minutes(h, 51);
    await r.pass();
    expect(await stopAsked(h, first)).toBe(true);
  } finally { await h.stop({ endTurns: true }); rmSync(next, { force: true }); }
}, SLOW);

test("[SR05] the stall time and the command limit are settings, and with Stuck work off the Hub warns instead", async () => {
  const { h, r, first } = await running([{ text: "Let me look." }, { hang: true }]);
  try {
    set(h, { stallTime: "10", stuckWork: "off" });
    minutes(h, 11);
    await r.pass();
    expect(await stopAsked(h, first)).toBe(false);
    expect((await r.warnings()).filter((w) => w.kind === "repair-off").map((w) => w.text)).toEqual([line("repairPermissionOff", { Problem: "The model in General has not responded for 11 minutes", repair: "restart General" })]);
  } finally { await h.stop({ endTurns: true }); }
}, SLOW);

test("[SR07][X08] a ⏳ left after the answer: with Its own messages off neither the running card loop nor self-repair touches it and the Board warns; on, the card loop's own removal takes it, one history line", async () => {
  const h = await chatHome({ telegram: false });
  const p = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ text: "Done." }] });
  const sent = h.discord.say(p.discord!.place, "111", "hello");
  await h.start();
  await h.run(5);
  const m = await h.message(sent.id);
  expect(m.delivered_at).not.toBeNull();
  set(h, { ownMessages: "off" });
  // The ⏳ is still there after the answer, as a removal that never landed leaves it, and the chats keep running.
  sent.reactions = [line("cardHourglass")];
  await h.sql`update cards set hourglass = 'reaction', settled = false where message = ${m.id}`;
  const apps = await openApps(h.t.home, h.sql);
  const r = rigOf(h.t, h.sql, { apps });
  await h.sql`update bots set read_at = ${h.t.clock.now()}`;
  r.state.since = new Date(h.t.clock.now().getTime() + 3_600_000);
  try {
    minutes(h, 2);
    await h.run(3);
    await r.pass();
    await h.run(3);
    expect(sent.reactions).toEqual([line("cardHourglass")]);
    expect((await r.warnings()).filter((w) => w.kind === "repair-off").map((w) => w.text)).toEqual([line("repairPermissionOff", { Problem: "A ⏳ remained in General after the reply", repair: "clear the ⏳" })]);
    // Switched on, the running loop's next tick takes an unsettled card's ⏳ off by itself and self-repair then finds
    // it gone; with the chats stopped, self-repair's pass through the same keeper is what removes it.
    await h.stop();
    set(h, { ownMessages: "on" });
    minutes(h, 1);
    await r.pass();
    expect(sent.reactions).toEqual([]);
    expect((await h.sql`select hourglass from cards where message = ${m.id}` as { hourglass: string | null }[])[0]!.hourglass).toBeNull();
    expect((await r.history()).filter((x) => x.includes("repaired by choosing to clear the ⏳."))).toHaveLength(1);
    expect((await r.warnings()).filter((w) => w.kind.startsWith("repair-"))).toEqual([]);
  } finally { await h.stop(); }
}, SLOW);

test("[X08] card upkeep Its own messages holds back is warned of, a running card's edit too, and stays to do until the switch is on again", async () => {
  const gate = join(mkdtempSync(join(tmpdir(), "imprnt-hub-gate-")), "go");
  onDone(async () => rmSync(dirname(gate), { recursive: true, force: true }));
  const { h, r, chat, first } = await running([{ text: "Let me build." }, { wait: gate }]);
  try {
    const m = await h.message(first);
    const card = async () => (await h.sql`select platform_id, removed, held, settled from cards where message = ${m.id}` as { platform_id: string | null; removed: boolean; held: boolean; settled: boolean }[])[0]!;
    for (let i = 0; i < 50 && !(await card()).platform_id; i++) await h.run(1, ["turn"]);
    const posted = (await card()).platform_id!;
    expect(posted).not.toBeNull();
    const shown = () => h.discord.messages.find((x) => x.id === posted)?.content ?? null;
    const off = line("repairPermissionOff", { Problem: "1 status cards are out of date", repair: "update them" });
    const warned = async () => (await r.warnings()).filter((w) => w.kind.startsWith("repair-")).map((w) => w.text);
    set(h, { ownMessages: "off" });
    // A new step while the turn runs: the card should show it, and the switch holds the edit back.
    const before = shown();
    await cardEvent(h.sql, Number(m.id), { kind: "tool", name: "shell", input: { command: "make all" } }, h.t.clock.now());
    await h.run(3, ["turn"]);
    expect(shown()).toBe(before);
    expect(await card()).toEqual({ platform_id: posted, removed: false, held: true, settled: false });
    await r.pass();
    expect(await warned()).toEqual([off]);
    // On: the edit lands, the warning goes. Remove after the answer is chosen, the answer lands, the card is edited to
    // its done line, and its removal fails for now.
    set(h, { ownMessages: "on" });
    // Permission resumes ordinary upkeep, including its configured edit pace.
    await h.run(readSettings(h.t.home.settings).settings.editPace + 1, ["turn"]);
    expect(shown()).not.toBe(before);
    minutes(h, 1);
    await r.pass();
    expect(await warned()).toEqual([]);
    await h.sql`update chats set after_answer = 'remove' where place = ${chat.place}`;
    h.discord.failingDeletes = 1;
    writeFileSync(gate, JSON.stringify([{ text: "Built." }]));
    for (let i = 0; i < 200 && !(await h.message(first)).delivered_at; i++) { await h.run(1, ["turn"]); await Bun.sleep(25); }
    for (let i = 0; i < 20 && h.discord.failingDeletes; i++) await h.run(1);
    expect(h.discord.failingDeletes).toBe(0);
    const done = shown();
    expect(done).toStartWith("-# done");
    // Off before its next try: the removal stays to do, and is warned of, until the switch is on and the card goes.
    set(h, { ownMessages: "off" });
    minutes(h, 1);
    await h.run(3);
    expect(shown()).toBe(done);
    expect(await card()).toEqual({ platform_id: posted, removed: false, held: true, settled: false });
    await r.pass();
    expect(await warned()).toEqual([off]);
    set(h, { ownMessages: "on" });
    minutes(h, 1);
    await h.run(3);
    expect(await card()).toEqual({ platform_id: posted, removed: true, held: false, settled: true });
    expect(shown()).toBeNull();
    minutes(h, 1);
    await r.pass();
    expect(await warned()).toEqual([]);
  } finally { await h.stop({ endTurns: true }); }
}, SLOW);

test("[SR34][SR30][SR11] a silent connection is reconnected by its adapter alone, at the connection wait; its tries count across passes and restarts until a read proves it, and the third failed is one warning", async () => {
  const h = await chatHome();
  let r = rigOf(h.t, h.sql, { reconnect: () => {} });
  const discordAlive = () => h.sql`update bots set read_at = ${h.t.clock.now()} where platform = 'discord'`;
  const telegramRead = () => h.sql`update bots set read_at = ${h.t.clock.now()} where platform = 'telegram'`;
  await h.sql`update bots set read_at = ${h.t.clock.now()}`;
  for (let i = 0; i < 4; i++) { minutes(h, 1); await discordAlive(); await r.pass(); }
  expect(r.reconnected).toEqual([]);
  minutes(h, 1);
  await discordAlive();
  await r.pass();
  // Only Telegram's adapter: no part of the Hub is restarted, so no turn anywhere is cut.
  expect(r.reconnected).toEqual(["telegram"]);
  expect(r.parts.calls).toEqual([]);
  // Not repaired until a read proves it: no history line yet, and the problem stays while it waits.
  expect((await r.history()).filter((x) => x.includes("connection"))).toEqual([]);
  minutes(h, 1);
  await discordAlive();
  await telegramRead();
  await r.pass();
  expect((await r.history()).filter((x) => x.includes("connection"))).toEqual([line("repairConnection", { time: "2026-11-30 09:05", platform: "Telegram", machine: h.t.machine, minutes: "5" })]);
  // Silent again, with the wait a setting: each try counts, and the process hosting them restarting loses none.
  set(h, { connectionWait: "2" });
  minutes(h, 2);
  await discordAlive();
  await r.pass();
  expect(r.reconnected).toEqual(["telegram", "telegram"]);
  r = rigOf(h.t, h.sql, { reconnect: () => {} });
  for (const wait of [1, 4, 25, 5]) { minutes(h, wait); await discordAlive(); await r.pass(); }
  expect(r.reconnected).toEqual(["telegram", "telegram"]);
  expect((await h.sql`select cardinality(tries) as n from repairs where kind = 'connection'`)[0].n).toBe(3);
  const w = (await r.warnings()).filter((x) => x.kind === "repair-failed");
  expect(w.map((x) => x.text)).toEqual([line("repairLastFailed", { Problem: `The Telegram connection on ${h.t.machine} is not responding`, repair: "restart the Telegram connection", n: "3", cause: "it is still not responding" })]);
  // A read at last: the warning goes, and the repair is its one line.
  minutes(h, 1);
  await discordAlive();
  await telegramRead();
  await r.pass();
  expect((await r.warnings()).filter((x) => x.kind.startsWith("repair-"))).toEqual([]);
}, SLOW);

test("[SR05] a command an engine names no ID for, as a kept-running Codex reports one, still has its own clock: the command limit, not the stall time", async () => {
  const { h, r, first } = await running([{ text: "Let me build." }, { hang: true }]);
  try {
    const m = await h.message(first);
    await cardEvent(h.sql, Number(m.id), { kind: "tool", name: "shell", input: { command: "make all" } }, h.t.clock.now());
    minutes(h, 40);
    await r.pass();
    expect(await stopAsked(h, first)).toBe(false);
    // Its end, also with no ID, ends it: then the silent model has the stall time again.
    await cardEvent(h.sql, Number(m.id), { kind: "toolEnd" }, h.t.clock.now());
    minutes(h, 31);
    await r.pass();
    expect(await stopAsked(h, first)).toBe(true);
  } finally { await h.stop({ endTurns: true }); }
}, SLOW);
