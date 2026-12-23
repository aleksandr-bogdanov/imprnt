import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCheck } from "../check.ts";
import { said } from "../text/said.ts";
import { CLI, doneAll, onDone } from "../test-home.ts";
import { redact } from "./cards.ts";
import { ask, registerKind } from "./questions.ts";
import { openApps, startChats } from "./runtime.ts";
import type { Preset } from "../engines/presets.ts";
import { cardUntil, chatHome, driven, runUntil, setting, stepIn, type ChatHome } from "./test-chats.ts";
import { line } from "../text/catalog.ts";

// Page 202: the status card, from the turn's first moment to what is left after the answer.

// Room for the chats to stop when a failing test left a turn running: no cluster is left behind.
afterEach(doneAll, 60_000);

const SLOW = 180_000;

const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };

// A flow that asks, as a later unit's will: with no subject and nothing to run on a press.
registerKind("test", {});

/** Every card of the bot in a Discord channel. */
const cardPosts = async (h: ChatHome) => (await h.sql`select platform_id from cards where platform_id is not null`).map((r: any) => r.platform_id);

test("[PC01] while a turn is open the chat shows typing with no gap, also right after each post of the bot, which clears it; it stops once the answer has landed", async () => {
  const h = await chatHome();
  const { id: maraId, telegram: tg, discord: dc } = await h.person("Mara Lind", { telegram: 501, discord: "111" });
  const go = driven(h, [{ tool: "Bash", input: { command: "sleep 30" } }]);
  await h.start();
  const m = h.telegram.say(501, 501, "Run the long job");
  const row = await runUntil(h, String(m.message_id), (r) => r.acked_at !== null);
  await h.run(10, ["turn"]);
  // A question posted between two renewals of typing: the bot's message clears it, and it is shown again at once.
  const lastTyping = () => h.telegram.typingSeen.filter((x) => x.kind === "typing").at(-1)!.at;
  for (let i = 0; i < 10 && h.t.clock.now().getTime() - lastTyping() !== 1000; i++) await h.run(1, ["turn"]);
  expect(h.t.clock.now().getTime() - lastTyping()).toBe(1000);
  await ask({ sql: h.sql, settingsFile: h.t.home.settings, clock: h.t.clock }, { chat: tg!.id, person: maraId, kind: "test", shows: "Run it again after?" }, h.t.clock.now());
  await h.run(20, ["turn"]);
  go([{ text: "Done." }]);
  const done = await runUntil(h, String(m.message_id), (r) => r.delivered_at !== null);
  const seen = h.telegram.typingSeen.filter((x) => x.chat === tg!.place);
  const from = seen.find((x) => x.kind === "typing")!.at;
  // Typing starts as the message comes, and shows until the answer lands, through the card's post and the question's.
  expect(from - new Date(row.received_at).getTime()).toBeLessThanOrEqual(2000);
  expect(seen.filter((x) => x.kind === "message" && x.at < new Date(done.delivered_at).getTime()).length).toBeGreaterThanOrEqual(2);
  expect(h.telegram.typingGaps(tg!.place, from, new Date(done.delivered_at).getTime())).toEqual([]);
  const after = seen.filter((x) => x.kind === "typing").length;
  await h.run(20);
  expect(h.telegram.typingSeen.filter((x) => x.chat === tg!.place && x.kind === "typing").length).toBe(after);
  // On Discord typing lasts 10 seconds: renewed within that.
  const go2 = driven(h, [{ tool: "Bash", input: { command: "sleep 30" } }]);
  const d = h.discord.say(dc!.place, "111", "And the other job");
  await runUntil(h, d.id, (r) => r.acked_at !== null);
  await h.run(30, ["turn"]);
  const dt = h.discord.requests.filter((r) => r.method === "POST" && r.path.endsWith(`/channels/${dc!.place}/typing`)).map((r) => r.at);
  for (let i = 1; i < dt.length; i++) expect(dt[i]! - dt[i - 1]!).toBeLessThanOrEqual(10_000);
  expect(dt.length).toBeGreaterThanOrEqual(4);
  go2([{ text: "Done too." }]);
  await runUntil(h, d.id, (r) => r.delivered_at !== null);
}, SLOW);

test("[PC02][PC03] the card appears as the turn starts, before the engine takes a step, and is edited in place: one card per message, also after the posting side restarts", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ wait: join(h.t.root, "first.json") }] });
  // The machine that runs the turn, and the posting side, which the test restarts.
  const turnSide = startChats({
    home: h.t.home, sql: h.sql, clock: h.t.clock, machine: h.t.machine, log: h.t.log, apps: await openApps(h.t.home, h.sql), parts: { read: true, turns: true, post: false },
    turn: { home: h.t.home, programs: h.t.programs, sql: h.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: h.t.work },
  });
  onDone(() => turnSide.stop({ endTurns: true }));
  const tick = async (n: number) => { for (let i = 0; i < n; i++) { await h.run(1, ["turn"]); await turnSide.idle(["turn"]); await Bun.sleep(20); } };
  await h.start({ parts: { read: false, turns: false, post: true } });
  const m = h.discord.say(dc!.place, "111", "Plan the week");
  await tick(2);
  let card = await h.card(m.id);
  // No step from the engine yet, and the card is there.
  expect(card?.text).toMatch(/^-# working · \ds$/);
  expect((await h.sql`select events from cards`)[0].events.filter((e: any) => e.kind === "tool" || e.kind === "text")).toEqual([]);
  writeFileSync(join(h.t.root, "first.json"), JSON.stringify([{ tool: "Read", input: { file_path: "/notes/week.md" } }, { wait: join(h.t.root, "second.json") }]));
  for (let i = 0; i < 60 && !(await h.card(m.id))?.text.includes(line("stepRead")); i++) await tick(1);
  card = await h.card(m.id);
  expect(card!.text).toContain(line("stepRead"));
  const first = card!.id;
  // The posting side restarts while the turn runs: the same card goes on being edited, and none is posted again.
  await h.stop();
  await h.start({ parts: { read: false, turns: false, post: true } });
  writeFileSync(join(h.t.root, "second.json"), JSON.stringify([{ text: "Monday: dentist." }]));
  for (let i = 0; i < 60 && !(await h.message(m.id)).delivered_at; i++) await tick(1);
  await tick(3);
  expect(await cardPosts(h)).toEqual([first]);
  expect((await h.card(m.id))!.text).toStartWith("-# done · ");
  const mine = h.discord.messages.filter((x) => x.author.id === h.discord.bot.id && x.channel_id === dc!.place);
  expect(mine.map((x) => x.content)).toEqual([expect.stringMatching(/^-# done/), "Monday: dentist."]);
  // A very fast answer still gets its card.
  h.script({ steps: [{ text: "Quick one." }] });
  const fast = h.discord.say(dc!.place, "111", "Quick?");
  for (let i = 0; i < 60 && !(await h.message(fast.id))?.delivered_at; i++) await tick(1);
  await tick(2);
  expect((await h.card(fast.id))?.text).toMatch(/^-# done · \ds/);
}, SLOW);

test("[PC04] the card shows the current step only from the engine's real events: no timer adds or changes a step", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { editPace: 1 });
  const go = driven(h, [{ tool: "Grep", input: { pattern: "dentist" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "When is the dentist?");
  expect(await cardUntil(h, m.id, (t) => t.includes(line("stepSearch")))).toMatch(/^-# searching files · \ds$/);
  // A minute with no event: the step stays the one the engine reported; only its time moves.
  await h.run(60, ["turn"]);
  const card = (await h.card(m.id))!.text;
  expect(card).toMatch(/^-# searching files · 1m( \d+s)?$/);
  const steps = (await h.sql`select events from cards`)[0].events.filter((e: any) => e.kind === "tool" || e.kind === "text");
  expect(steps.map((e: any) => [e.kind, e.name, e.input])).toEqual([["tool", "Grep", { pattern: "dentist" }]]);
  go([{ tool: "WebSearch", input: { query: "dentist opening hours" } }, { wait: join(h.t.root, "never.json") }]);
  expect(await cardUntil(h, m.id, (t) => t.includes(line("stepWeb")))).toMatch(/^-# using the web · 1m/);
  writeFileSync(join(h.t.root, "never.json"), JSON.stringify([{ text: "Friday at ten." }]));
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
}, SLOW);

test("[PC05] a routine change edits the card at most once per edit pace; a change of state edits it at once", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const go = driven(h, [{ tool: "Bash", input: { command: "make" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "Build it");
  await cardUntil(h, m.id, (t) => t.includes(line("stepShell")));
  const id = (await h.card(m.id))!.id;
  const edits = () => h.discord.edits.filter((e) => e.id === id);
  const before = edits().length;
  // 40 s of a running time that changes every second: at most one edit per 10 s.
  await h.run(40, ["turn"]);
  const routine = edits().slice(before);
  expect(routine.length).toBeGreaterThanOrEqual(3);
  expect(routine.length).toBeLessThanOrEqual(4);
  const at = h.discord.requests.filter((r) => r.method === "PATCH" && r.path.endsWith(`/messages/${id}`)).map((r) => r.at);
  for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(10_000);
  // The answer lands right after an edit: the done edit comes at once, not 10 s later.
  go([{ text: "Built." }]);
  const done = await runUntil(h, m.id, (r) => r.delivered_at !== null);
  await h.run(1);
  const last = edits().at(-1)!;
  expect(last.content).toStartWith("-# done · ");
  const landed = h.discord.requests.filter((r) => r.method === "PATCH" && r.path.endsWith(`/messages/${id}`)).at(-1)!.at;
  expect(landed - new Date(done.delivered_at).getTime()).toBeLessThanOrEqual(1000);
}, SLOW);

test("[PC07] with no step for the idle time the card adds how long ago the last step came", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { editPace: 1 });
  const go = driven(h, [{ tool: "Bash", input: { command: "backup" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "Back up the photos");
  await cardUntil(h, m.id, (t) => t.includes(line("stepShell")));
  await h.run(100, ["turn"]);
  expect((await h.card(m.id))!.text).not.toContain("idle");
  const text = await cardUntil(h, m.id, (t) => t.includes("idle"), 30);
  expect(text).toMatch(/^-# running shell command · 2m( \d+s)? · idle 2m( \d+s)?$/);
  go([{ text: "Backed up." }]);
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
}, SLOW);

test("[PC08][PC13] the card says done only after the platform took every part of the answer, as done · time · tool calls", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { afterAnswer: "line" });
  const go = driven(h, [{ tool: "Read", input: { file_path: "a.md" } }, { tool: "Grep", input: { pattern: "b" } }, { tool: "Bash", input: { command: "c" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "Three steps please");
  await cardUntil(h, m.id, (t) => t.includes(line("stepShell")));
  // An answer of two parts, the second of which fails: the platform took the first, and the card is not done.
  const one = `All three done. ${"a".repeat(1400)}`;
  const two = `And the details. ${"b".repeat(1400)}`;
  h.discord.onPost = (_c, content) => { if (content === two) h.discord.failing = { status: 503, times: 1, channel: dc!.place }; };
  go([{ text: `${one}\n\n${two}` }]);
  await runUntil(h, m.id, (r) => r.answer !== null);
  await h.run(3, ["turn"]);
  h.discord.onPost = null;
  expect(await h.said("discord", dc!.place)).toEqual([one]);
  expect((await h.card(m.id))!.text).not.toContain("done");
  h.t.clock.advance(30_000);
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  await h.run(1);
  expect(await h.said("discord", dc!.place)).toEqual([one, two]);
  expect((await h.card(m.id))!.text).toMatch(/^-# done · \d+s · 3 tool calls$/);
  // With no tool call the count is left out.
  h.script({ steps: [{ text: "Hi." }] });
  const plain = h.discord.say(dc!.place, "111", "Hello");
  await runUntil(h, plain.id, (r) => r.delivered_at !== null);
  await h.run(2);
  expect((await h.card(plain.id))!.text).toMatch(/^-# done · \ds$/);
}, SLOW);

test("[PC09] the answer never waits for the card: a card that cannot be edited holds up no part of the answer", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const go = driven(h, [{ tool: "Bash", input: { command: "ls" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "List it");
  await cardUntil(h, m.id, (t) => t.includes(line("stepShell")));
  h.discord.failingEdits = 1000;
  go([{ text: "Here is the list." }]);
  const row = await runUntil(h, m.id, (r) => r.delivered_at !== null);
  expect(row.delivered_at).not.toBeNull();
  expect(await h.said("discord", dc!.place)).toEqual(["Here is the list."]);
  expect((await h.card(m.id))!.text).not.toContain("done");
  // The card tries again on its own schedule, the one way out's: from Retry start, doubling, at most Retry most apart.
  h.discord.failingEdits = 0;
  h.t.clock.advance(15 * 60_000);
  await h.run(2);
  expect((await h.card(m.id))!.text).toStartWith("-# done");
}, SLOW);

test("[PC10][PC11] Reaction only: ⏳ on the person's message on Discord, a ⏳ message of its own on Telegram that goes after the answer, no card while it works, then one line", async () => {
  const h = await chatHome();
  const { discord: dc, telegram: tg } = await h.person("Mara Lind", { discord: "111", telegram: 501 });
  setting(h, { whileWorking: "reaction" });
  let go = driven(h, [{ tool: "Bash", input: { command: "ls" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "Count the files");
  await runUntil(h, m.id, (r) => r.started_at !== null);
  await h.run(3, ["turn"]);
  expect(h.discord.messages.find((x) => x.id === m.id)!.reactions).toEqual(["⏳"]);
  expect(h.discord.posts(dc!.place)).toEqual([]);
  go([{ text: "Twelve files." }]);
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  await h.run(2);
  expect(h.discord.messages.find((x) => x.id === m.id)!.reactions).toEqual([]);
  expect(h.discord.posts(dc!.place)).toEqual(["Twelve files.", expect.stringMatching(/^-# done · \d+s · 1 tool call$/)]);
  // Telegram has no reaction for this: a message that is just ⏳, deleted after the answer.
  go = driven(h, [{ tool: "Bash", input: { command: "ls" } }]);
  const t = h.telegram.say(501, 501, "And here?");
  await runUntil(h, String(t.message_id), (r) => r.started_at !== null);
  await h.run(3, ["turn"]);
  expect(h.telegram.posts(tg!.place)).toEqual(["⏳"]);
  go([{ text: "Nine files." }]);
  await runUntil(h, String(t.message_id), (r) => r.delivered_at !== null);
  await h.run(2);
  expect(h.telegram.posts(tg!.place)).toEqual(["Nine files.", expect.stringMatching(/^done · \d+s · 1 tool call$/)]);
}, SLOW);

test("[PC11] Reaction only's ⏳ needs Add Reactions on Discord: the check names it where the bot lacks it, and Discord refuses the ⏳ there until it is given", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const role = h.discord.members.get(h.discord.bot.id)![0]!;
  const general = h.discord.channels.get(dc!.place)!;
  general.permission_overwrites.push({ id: role, type: 0, allow: "0", deny: String(1 << 6) });
  const check = async () => (await runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs }))
    .findings.filter((f) => f.kind === "bot-feature-rights").map((f): string => said(f.what));
  expect(await check()).toEqual([line("rightsReactionsWhat", { rights: "Add Reactions", place: "Lind household · General" })]);
  const m = h.discord.say(dc!.place, "111", "Hello");
  const app = (await openApps(h.t.home, h.sql)).discord!;
  expect(await app.react(dc!.place, m.id, "⏳", true)).toBe("refused");
  general.permission_overwrites = [];
  expect(await check()).toEqual([]);
  expect(await app.react(dc!.place, m.id, "⏳", true)).toBe("done");
}, SLOW);

test("[PC12] after the reply: One line, the default, Every step and Nothing, each its own choice beside the card or the hourglass while it works; steps under an hourglass's reply come without a sound", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const once = async (text: string) => {
    h.script({ steps: [{ tool: "Bash", input: { command: "ls" } }, { text }] });
    const m = h.discord.say(dc!.place, "111", `Please: ${text}`);
    await runUntil(h, m.id, (r) => r.delivered_at !== null);
    await h.run(2);
    return m.id;
  };
  await h.start();
  const start = await once("As it comes.");
  expect((await h.card(start))!.text).toMatch(/^-# done · \d+s · 1 tool call$/);
  setting(h, { afterAnswer: "trail" });
  const every = await once("Every step.");
  expect((await h.card(every))!.text).toMatch(/^-# done · \d+s · 1 tool call\n-# • running shell command: ls\n-# • writing a reply$/);
  setting(h, { afterAnswer: "line", detail: "trail" });
  const one = await once("One line.");
  expect((await h.card(one))!.text).toMatch(/^-# done · \d+s · 1 tool call$/);
  setting(h, { afterAnswer: "remove" });
  const gone = await once("Removed.");
  const row = (await h.sql`select k.platform_id, k.removed from cards k join messages m on m.id = k.message where m.platform_id = ${gone}`)[0];
  expect(row.removed).toBe(true);
  expect(h.discord.messages.some((x) => x.id === row.platform_id)).toBe(false);
  // Its done line landed first, then it went.
  expect(h.discord.edits.filter((e) => e.id === row.platform_id).at(-1)!.content).toMatch(/^-# done · /);
  // Discord's flag of a message that makes no sound.
  const flags = async (message: string) => { const id = (await h.card(message))!.id; return h.discord.messages.find((x) => x.id === id)!.flags; };
  setting(h, { afterAnswer: "line", whileWorking: "reaction" });
  const react = await once("Reacted.");
  expect((await h.card(react))!.text).toMatch(/^-# done · \d+s · 1 tool call$/);
  expect(await flags(react)).toBe(0);
  setting(h, { afterAnswer: "trail", whileWorking: "reaction" });
  const steps = await once("Reacted, every step.");
  expect((await h.card(steps))!.text).toMatch(/^-# done · \d+s · 1 tool call\n-# • running shell command: ls\n-# • writing a reply$/);
  expect(await flags(steps)).toBe(4096);
}, SLOW);

test("[PC16][PC26] a stopped turn and an undelivered answer show the whole card with a bold lead, whatever the choice; a card is a small grey line on Discord and an italic one on Telegram", async () => {
  const h = await chatHome();
  const { discord: dc, telegram: tg } = await h.person("Mara Lind", { discord: "111", telegram: 501 });
  setting(h, { afterAnswer: "remove" });
  driven(h, [{ tool: "Bash", input: { command: "sleep 3600" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "Wait an hour");
  await cardUntil(h, m.id, (t) => t.includes(line("stepShell")));
  await h.sql`update cards set stop_asked = true`;
  await runUntil(h, m.id, (r) => r.outcome === "stopped");
  const stopped = await cardUntil(h, m.id, (t) => t.includes("Interrupted"));
  expect(stopped).toMatch(/^-# \*\*Interrupted\.\*\* Stop was pressed\. Pick what to do next below\.\n-# last: running shell command$/);
  // An answer Telegram does not take after 5 tries: the card says so with its lead, in italics, its lead in bold.
  h.script({ steps: [{ tool: "Read", input: { file_path: "x" } }, { text: "The answer." }] });
  h.telegram.onPost = (_c, text) => { if (text === "The answer.") h.telegram.failing = { code: 502, times: 1 }; };
  const t = h.telegram.say(501, 501, "Tell me");
  await runUntil(h, String(t.message_id), (r) => r.answer !== null);
  for (let i = 0; i < 5; i++) { h.t.clock.advance(15 * 60_000); await h.run(2); }
  h.telegram.onPost = null;
  const card = h.telegram.sent.find((x) => x.text.startsWith(line("leadNotDelivered")))!;
  expect(card.text).toMatch(/^Answer not delivered yet\. Still trying · \d+h \d+m\nlast: reading a file$/);
  expect(card.entities).toEqual([{ type: "italic", offset: 0, length: card.text.length }, { type: "bold", offset: 0, length: line("leadNotDelivered").length }]);
  expect(tg).toBeDefined();
}, SLOW);

test("[PC12][PC16] a ⏳ Telegram no longer lets the bot delete, 48 hours on, holds up no final card: Reaction only's one line after the answer, and a stopped turn's whole card", async () => {
  const h = await chatHome();
  const { id: mara, telegram: tg } = await h.person("Mara Lind", { telegram: 501 });
  // Two silent days pass no limit of hers, so no card comes for a wait meanwhile: only the ⏳ shows.
  await h.sql`update people set step_limit = 1000000 where id = ${mara}`;
  setting(h, { whileWorking: "reaction" });
  const go = driven(h, [{ tool: "Bash", input: { command: "ls" } }]);
  await h.start();
  const t = h.telegram.say(501, 501, "Take your time");
  await runUntil(h, String(t.message_id), (r) => r.started_at !== null);
  await h.run(3, ["turn"]);
  expect(h.telegram.posts(tg!.place)).toEqual(["⏳"]);
  // Two days on, the ⏳ can no longer be deleted: the answer and the card's one line come all the same, and the card settles.
  h.t.clock.advance(49 * 3_600_000);
  go([{ text: "Done at last." }]);
  await runUntil(h, String(t.message_id), (r) => r.delivered_at !== null);
  await h.run(3);
  expect(h.telegram.posts(tg!.place)).toEqual(["⏳", "Done at last.", expect.stringMatching(/^done · 49h · 1 tool call$/)]);
  expect((await h.sql`select settled, hourglass from cards`)[0]).toEqual({ settled: true, hourglass: null });
  // A turn stopped two days after its ⏳ came shows its whole card.
  driven(h, [{ tool: "Bash", input: { command: "sleep 3600" } }]);
  const s = h.telegram.say(501, 501, "Wait for it");
  await runUntil(h, String(s.message_id), (r) => r.started_at !== null);
  await h.run(3, ["turn"]);
  expect(h.telegram.posts(tg!.place).at(-1)).toBe("⏳");
  h.t.clock.advance(49 * 3_600_000);
  await h.sql`update cards set stop_asked = true where not settled`;
  await runUntil(h, String(s.message_id), (r) => r.outcome === "stopped");
  expect(await cardUntil(h, String(s.message_id), (x) => x.includes("Interrupted"))).toMatch(/^Interrupted\. Stop was pressed\. Pick what to do next below\.\nlast: running shell command$/);
  expect((await h.sql`select settled, hourglass from cards where stop_asked`)[0]).toEqual({ settled: true, hourglass: null });
}, SLOW);

test("[PC17] the detail level sets what the card says: Off only working and the time, Actions the step, Everything every event the engine reported, in full through the end, one line each", async () => {
  const h = await chatHome({ preset: CODEX });
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { detail: "off", editPace: 1 });
  let go = driven(h, [{ tool: "shell", input: { command: "ls -la" } }]);
  await h.start();
  let m = h.discord.say(dc!.place, "111", "Off, please");
  await runUntil(h, m.id, (r) => r.started_at !== null);
  await stepIn(h, m.id);
  await h.run(2, ["turn"]);
  expect((await h.card(m.id))!.text).toMatch(/^-# working · \d+s$/);
  setting(h, { detail: "actions" });
  expect(await cardUntil(h, m.id, (t) => t.includes(line("stepShell")))).toMatch(/^-# running shell command · \d+s$/);
  go([{ text: "Done." }]);
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  setting(h, { detail: "everything" });
  const long = "word ".repeat(80).trim();
  go = driven(h, [{ tool: "shell", input: { command: 'printf "a  b"', output: "line one\n  indented\tcolumn\n" } }, { text: long }]);
  m = h.discord.say(dc!.place, "111", "Everything, please");
  const all = await cardUntil(h, m.id, (t) => t.includes(long));
  expect(all.split("\n")[0]).toMatch(/^-# working · \d+s$/);
  go([{ text: "Done." }]);
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  await h.run(2);
  // App-server reports raw JSON-RPC responses and notifications, including the final usage.
  const lines = (await h.card(m.id))!.text.split("\n");
  expect(lines[0]).toMatch(/^-# done · \d+s · 1 tool call$/);
  const [{ reported }] = await h.sql`select reported from cards where message = (select id from messages where platform_id = ${m.id})`;
  const events = (reported as string[]).map((e) => JSON.parse(e));
  expect(lines[1]).toBe("-# ... 3 earlier steps");
  expect(lines.slice(2)).toEqual((reported as string[]).slice(3).map((e) => `-# • ${e}`));
  expect(events.filter((e) => e.method).map((e) => e.method)).toEqual([
    "turn/started", "item/started", "item/completed", "item/completed", "item/completed", "thread/tokenUsage/updated", "turn/completed",
  ]);
  expect(events[0].result.turn.status).toBe("inProgress");
  const completed = events.filter((e) => e.method === "item/completed");
  expect(completed[0].params.item).toMatchObject({ type: "commandExecution", command: 'printf "a  b"', aggregatedOutput: "line one\n  indented\tcolumn\n", exitCode: 0 });
  expect(completed.slice(1).map((e) => e.params.item.text)).toEqual([long, "Done."]);
  expect(events.at(-2).params.tokenUsage.last).toMatchObject({ inputTokens: 10, cachedInputTokens: 2, outputTokens: 5 });
  expect(events.at(-1).params.turn.status).toBe("completed");
}, SLOW);

test("[PC18] Full shows the real command, search or file under the step, with links and anything shaped like a token removed first", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { detail: "full" });
  const go = driven(h, [{ tool: "Bash", input: { command: "curl -H 'Authorization: Bearer abc.def' https://api.example.com/v1?key=1 && echo sk-live0123456789abcdefgh done --password=\"correct \\\"horse\\\" battery staple\"" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "Fetch it");
  const text = await cardUntil(h, m.id, (t) => t.includes("↳"));
  // A quoted password goes whole, its spaces and the quotes escaped inside it and all.
  // Yes or no about the line, so a failing test never prints what it should have removed.
  expect(/^-# running shell command · \d+s\n-# ↳ curl -H 'Authorization: && echo done --password=""$/.test(text)).toBe(true);
  expect(/abc\.def|example\.com|sk-live|horse|battery|staple/.test(text)).toBe(false);
  go([{ tool: "Read", input: { file_path: "/notes/garden.md" } }, { wait: join(h.t.root, "end.json") }]);
  expect(await cardUntil(h, m.id, (t) => t.includes(line("stepRead")))).toMatch(/^-# reading a file · \d+s\n-# ↳ \/notes\/garden\.md$/);
  writeFileSync(join(h.t.root, "end.json"), JSON.stringify([{ text: "Fetched." }]));
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  await h.run(2);
  expect((await h.card(m.id))!.text).toMatch(/^-# done · \d+s · 2 tool calls\n-# last: reading a file\n-# ↳ \/notes\/garden\.md$/);
  // On Everything too: a field named for a credential loses its value whatever it looks like, and the escaped quote
  // ends no quoted password early.
  setting(h, { detail: "everything" });
  const all = driven(h, [{ tool: "Bash", input: { command: 'login --password="correct \\"horse\\" battery staple"', password: "correct horse battery staple", apiKey: "plain words here", note: "kept as it is" } }]);
  const e = h.discord.say(dc!.place, "111", "Log in");
  const events = await cardUntil(h, e.id, (t) => t.includes("tool_use"));
  expect(events.includes('"input":{"command":"login --password=\\"\\"","password":"","apiKey":"","note":"kept as it is"}')).toBe(true);
  expect(/horse|battery|staple|plain words/.test(events)).toBe(false);
  // A credential after a space, and one inside JSON a command carries, go too.
  expect(redact('login --password "correct horse battery staple" now') === 'login --password "" now' ).toBe(true);
  expect(redact("login --token s3cret-words now") === 'login --token "" now' ).toBe(true);
  expect(/horse/.test(redact('curl -d "{\\"password\\": \\"correct horse\\"}" https://x'))).toBe(false);
  all([{ text: "In." }]);
  await runUntil(h, e.id, (r) => r.delivered_at !== null);
}, SLOW);

test("[PC19] Trail keeps every step as its own line; more than fits keeps the newest with how many earlier steps were left out, in one message", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { detail: "trail", editPace: 1 });
  let go = driven(h, [{ tool: "Grep", input: { pattern: "rent" } }, { tool: "Grep", input: { pattern: "water" } }, { tool: "Grep", input: { pattern: "power" } }]);
  await h.start();
  let m = h.discord.say(dc!.place, "111", "Three searches");
  const three = await cardUntil(h, m.id, (t) => t.includes("power"));
  expect(three.split("\n").slice(1)).toEqual(["-# • searching files: rent", "-# • searching files: water", "-# • searching files: power"]);
  go([{ text: "Found." }]);
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  const many = Array.from({ length: 60 }, (_, i) => ({ tool: "Bash", input: { command: `step number ${i} ${"x".repeat(40)}` } }));
  go = driven(h, many);
  m = h.discord.say(dc!.place, "111", "Sixty steps");
  const full = await cardUntil(h, m.id, (t) => t.includes("step number 59"));
  const lines = full.split("\n");
  expect(full.length).toBeLessThanOrEqual(2000);
  expect(lines[1]).toMatch(/^-# \.\.\. (\d+) earlier steps$/);
  const left = Number(lines[1]!.match(/(\d+) earlier/)![1]);
  expect(lines.length - 2 + left).toBe(60);
  expect(lines.at(-1)).toBe(`-# • ${line("stepShell")}: step number 59 ${"x".repeat(40)}`);
  // The chat's machine, with a name of 63 characters, goes out of touch: its reason comes in the card's first line,
  // and the steps make room for it, so the card still fits Discord's 2000 characters.
  const machine = `attic-${"x".repeat(57)}`;
  await h.sql`update chats set machine = ${machine} where id = ${dc!.id}`;
  const away = await cardUntil(h, m.id, (t) => t.includes(machine));
  expect(away.split("\n")[0]).toMatch(new RegExp(`^-# working · \\d+s · ${machine} is off or offline`));
  expect(away.length).toBeLessThanOrEqual(2000);
  expect(away.split("\n").at(-1)).toBe(`-# • ${line("stepShell")}: step number 59 ${"x".repeat(40)}`);
  await h.sql`update chats set machine = ${h.t.machine} where id = ${dc!.id}`;
  go([{ text: "Done." }]);
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  expect(h.discord.messages.filter((x) => x.author.id === h.discord.bot.id && x.content.includes("earlier steps")).length).toBe(1);
}, SLOW);

test("[PC17][PC18] repeated progress cleaning preserves benign arguments following a password", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { detail: "full" });
  const go = driven(h, [{ tool: "Bash", input: { command: 'login --password "invented private phrase" --region eu' } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "Log in");
  const full = await cardUntil(h, m.id, (t) => t.includes("--region"));
  expect(full).toContain('--password "" --region eu');
  expect(full).not.toContain("private");
  setting(h, { detail: "everything" });
  const everything = await cardUntil(h, m.id, (t) => t.includes("tool_use"));
  expect(everything).toContain('--region eu');
  expect(everything).not.toContain("private");
  go([{ text: "Done." }]);
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
}, SLOW);

test("[PC02][PC09] a deleted Discord status card is settled once, never edited or posted again, and the answer still lands", async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  const finish = driven(h, [{ tool: "Read", input: { file_path: "notes.txt" } }]);
  await h.start();
  const message = h.discord.say(mara.discord!.place, "111", "hello");
  await cardUntil(h, message.id, (text) => text.includes("working") || text.includes("reading"));
  const card = await h.card(message.id);
  expect(card).not.toBeNull();
  h.discord.remove(card!.id);
  finish([{ text: "Here is the answer." }]);
  expect((await runUntil(h, message.id, (r) => !!r.delivered_at))?.delivered_at).toBeTruthy();
  await h.run(11, ["turn"]);
  const stored = () => h.sql`select k.* from cards k join messages m on m.id = k.message where m.platform_id = ${message.id}`;
  expect((await stored())[0]).toMatchObject({ removed: true, settled: true, tries: 0, next_try_at: null });
  const edits = () => h.discord.requests.filter((r) => r.method === "PATCH" && r.path.endsWith(`/messages/${card!.id}`)).length;
  const count = edits();
  await h.run(60, ["turn"]);
  expect(edits()).toBe(count);
  expect(h.discord.posts(mara.discord!.place)).toEqual(["Here is the answer."]);
}, SLOW);
