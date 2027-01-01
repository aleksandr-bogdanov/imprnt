import { afterEach, expect, test } from "bun:test";
import { line } from "../text/catalog.ts";
import { releaseTest } from "../test-gate.ts";
import { join } from "node:path";
import { writeValue } from "../secrets/store.ts";
import { testBoard } from "../board/test-board.ts";
import { ADMIN_LOGIN, machineLogin } from "../home.ts";
import { answer, HUB_TOOLS } from "../mcp/server.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { doneAll, onDone } from "../test-home.ts";
import { storeBackground } from "./intake.ts";
import { ask, claim, correct, decide, keepQuestions, QuestionRefused, registerKind, settingQuestion } from "./questions.ts";
import { chatHome, type ChatHome } from "./test-chats.ts";

// Page 212: a question with buttons, built as far as the question goes; the flows that ask are later units', so each
// test asks its own question, as such a flow will.

// Room for the chats to stop when a failing test left a turn running: no cluster is left behind.
afterEach(doneAll, 60_000);

const SLOW = 180_000;

// The test flows that ask: with no subject and nothing to run on a press.
registerKind("test", {});
registerKind("share", {});

async function gateway(h: ChatHome): Promise<void> {
  for (let i = 0; i < 500 && !h.discord.gateway.some((g) => g.identified); i++) await Bun.sleep(10);
}

/** The question's message as the platform shows it now. */
async function shown(h: ChatHome, id: number): Promise<{ id: string; text: string; buttons: { label: string; id: string }[]; raw: any }> {
  const q = (await h.sql`select q.platform_id, c.platform from questions q join chats c on c.id = q.chat where q.id = ${id}`)[0];
  if (q.platform === "discord") {
    const m = h.discord.messages.find((x) => x.id === q.platform_id)!;
    return { id: m.id, text: m.content, buttons: h.discord.buttons(m.id), raw: m };
  }
  const m = h.telegram.sent.find((x) => String(x.message_id) === q.platform_id)!;
  return { id: String(m.message_id), text: m.text, buttons: h.telegram.buttons(m.message_id), raw: m };
}

const stateOf = async (h: ChatHome, id: number) => (await h.sql`select state from questions where id = ${id}`)[0].state;
const retryStart = (h: ChatHome) => readSettings(h.t.home.settings).settings.retryStart;
/** What a flow asks with: the store, the settings and the clock. */
const kinds = (h: ChatHome) => ({ sql: h.sql, settingsFile: h.t.home.settings, clock: h.t.clock });

async function household() {
  const h = await chatHome();
  const mara = await h.person("Mara Lind", { discord: "111", telegram: 501 });
  const sam = await h.person("Sam Okafor", { discord: "222", telegram: 502 });
  await h.start();
  await gateway(h);
  return { h, mara, sam };
}

/**
 * The settings' lock, held by another process (a connection of its own) until `release`; `waiting(n)` resolves once n
 * saves wait behind it, each on its own connection.
 */
async function holdSettings(h: ChatHome): Promise<{ release(): Promise<void>; waiting(n: number): Promise<void> }> {
  const holder = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  const look = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  let free!: () => void;
  const held = new Promise<void>((r) => { free = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const tx = holder.begin(async (q) => { await q`select pg_advisory_xact_lock(hashtext('imprnt-hub-settings'))`; locked(); await held; });
  // Whatever the test did, the lock is let go and its transaction ended before its clients close, which waits for it.
  onDone(async () => { free(); await tx.catch(() => {}); await holder.close(); await look.close(); });
  await isLocked;
  return {
    async release() { free(); await tx; },
    async waiting(n) {
      for (let i = 0; i < 1000; i++) {
        if ((await look`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`)[0].n >= n) return;
        await Bun.sleep(10);
      }
      throw new Error(`${n} saves never waited for the settings`);
    },
  };
}

test("[AP01][AP12][AP15][AP13] on Discord a question shows exactly what will be done with Approve and Withdraw; Approve does only that, removes both buttons and says who approved it and when; before it nothing changes", async () => {
  const { h, mara } = await household();
  const id = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  await h.run(1);
  let q = await shown(h, id);
  expect(q.text).toBe(line("questionSetting", { setting: line("settingRetryStart"), from: "30", to: "60" }));
  expect(q.buttons).toEqual([{ label: line("buttonApprove"), id: `q:${id}:1:0` }, { label: line("buttonWithdraw"), id: `q:${id}:1:1` }]);
  expect(q.raw.components[0].components.map((b: any) => b.style)).toEqual([3, 4]);
  // Nothing runs on the question alone, and no code takes a yes from an open one.
  await h.run(5);
  expect(retryStart(h)).toBe(30);
  expect(await claim(h.sql, id, "setting", h.t.clock.now())).toBeNull();
  const before = readSettings(h.t.home.settings).settings;
  expect(await h.discord.press(q.id, "111", q.buttons[0]!.id)).toMatchObject({ answered: true, response: { type: 7 } });
  await h.run(1);
  q = await shown(h, id);
  expect(q.text).toBe(`**Approved** by Mara Lind, 2026-11-30 09:00.\n${line("questionSetting", { setting: line("settingRetryStart"), from: "30", to: "60" })}`);
  expect(q.buttons).toEqual([]);
  // Only that setting changed.
  expect(readSettings(h.t.home.settings).settings).toEqual({ ...before, retryStart: 60 });
  // The yes is used once: a press that still arrives, and the door to the yes, give nothing more.
  expect(await h.discord.press(q.id, "111", `q:${id}:1:1`)).toEqual({ answered: true, response: { type: 6 } });
  expect(await stateOf(h, id)).toBe("approved");
  expect(await claim(h.sql, id, "setting", h.t.clock.now())).toBeNull();
}, SLOW);

test("[AP01][AP16] on Telegram, in a private chat and in a group, the same two buttons: Approve runs it, Withdraw takes it back and nothing of it is done", async () => {
  const { h, mara } = await household();
  const group = await h.chat(mara.id, "telegram", "family");
  const yes = await ask(kinds(h), settingQuestion(mara.telegram!.id, mara.id, "retryStart", "45"), h.t.clock.now());
  const no = await ask(kinds(h), settingQuestion(group.id, mara.id, "retryMost", "20"), h.t.clock.now());
  await h.run(1);
  const a = await shown(h, yes);
  const b = await shown(h, no);
  expect(a.buttons.map((x) => x.label)).toEqual([line("buttonApprove"), line("buttonWithdraw")]);
  expect(b.buttons.map((x) => x.label)).toEqual([line("buttonApprove"), line("buttonWithdraw")]);
  h.telegram.press(501, Number(a.id), 501, a.buttons[0]!.id);
  h.telegram.press(group.place, Number(b.id), 501, b.buttons[1]!.id);
  await h.run(2);
  expect((await shown(h, yes)).text).toBe(`Approved by Mara Lind, 2026-11-30 09:00.\n${line("questionSetting", { setting: line("settingRetryStart"), from: "30", to: "45" })}`);
  expect((await shown(h, yes)).raw.entities).toEqual([{ type: "bold", offset: 0, length: line("leadApproved").length }]);
  expect((await shown(h, no)).text).toBe(`Withdrawn by Mara Lind, 2026-11-30 09:00.\n${line("questionSetting", { setting: line("settingRetryMost"), from: "15", to: "20" })}`);
  expect((await shown(h, no)).buttons).toEqual([]);
  expect(retryStart(h)).toBe(45);
  expect(readSettings(h.t.home.settings).settings.retryMost).toBe(15);
}, SLOW);

test("[AP04][AP16][AP20] someone else's Approve or Withdraw does nothing, and only they see a short note, on Discord and in a Telegram group; a flow's own Share button keeps every rule, Withdraw beside it", async () => {
  const { h, mara } = await household();
  const id = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  await h.run(1);
  const q = await shown(h, id);
  const note = line("questionNotYours", { person: "Mara Lind" });
  for (const b of q.buttons) {
    expect(await h.discord.press(q.id, "222", b.id)).toMatchObject({ answered: true, response: { type: 7 } });
    for (let i = 0; i < 100 && h.discord.followups.length < q.buttons.indexOf(b) + 1; i++) await Bun.sleep(10);
    expect(h.discord.followups.at(-1)).toEqual({ content: note, flags: 64, allowed_mentions: { parse: [] } });
  }
  await h.run(1);
  expect(await stateOf(h, id)).toBe("open");
  expect((await shown(h, id)).buttons.length).toBe(2);
  // In a Telegram group, a question with the flow's own button, which names no Withdraw: the default one comes with it.
  const group = await h.chat(mara.id, "telegram", "family");
  const share = await ask(kinds(h), { chat: group.id, person: mara.id, kind: "share", shows: "Share the note Recipes with the household?", buttons: [{ label: "Share", role: "approve" }] }, h.t.clock.now());
  await h.run(1);
  const s = await shown(h, share);
  expect(s.buttons).toEqual([{ label: line("buttonShare"), id: `q:${share}:1:0` }, { label: line("buttonWithdraw"), id: `q:${share}:1:1` }]);
  const press = h.telegram.press(group.place, Number(s.id), 502, s.buttons[0]!.id);
  await h.run(2);
  expect(h.telegram.answers.get(press)).toEqual({ text: note });
  expect(await stateOf(h, share)).toBe("open");
  expect((await shown(h, share)).buttons.length).toBe(2);
  h.telegram.press(group.place, Number(s.id), 501, s.buttons[1]!.id);
  await h.run(2);
  expect(await stateOf(h, share)).toBe("withdrawn");
  expect((await shown(h, share)).buttons).toEqual([]);
}, SLOW);

test("[AP05][AP18] a question waits a day unless its flow gives it less; one that expires loses its buttons and says so, and a late press does nothing, Withdraw too", async () => {
  const { h, mara } = await household();
  const waits = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  const hour = new Date(h.t.clock.now().getTime() + 3_600_000);
  const preview = await ask(kinds(h), { ...settingQuestion(mara.telegram!.id, mara.id, "retryMost", "20"), expiresAt: hour }, h.t.clock.now());
  await h.run(1);
  const p = await shown(h, preview);
  // Telegram keeps the press while the Hub is down; it reaches the Hub after the hour has passed, and withdraws nothing.
  await h.stop();
  h.telegram.press(501, Number(p.id), 501, p.buttons[1]!.id);
  h.t.clock.advance(3_600_000);
  await h.start();
  await h.run(2);
  expect(await stateOf(h, preview)).toBe("expired");
  expect((await shown(h, preview)).text).toBe(`${line("questionExpired")}\n${line("questionSetting", { setting: line("settingRetryMost"), from: "15", to: "20" })}`);
  expect((await shown(h, preview)).buttons).toEqual([]);
  expect(readSettings(h.t.home.settings).settings.retryMost).toBe(15);
  // One that expires by itself, with no press, says so too; a late Approve does nothing either.
  const late = await ask(kinds(h), { ...settingQuestion(mara.discord!.id, mara.id, "fileWait", "90"), expiresAt: new Date(h.t.clock.now().getTime() + 60_000) }, h.t.clock.now());
  await h.run(1);
  const l = await shown(h, late);
  await h.run(60);
  expect(await stateOf(h, late)).toBe("expired");
  expect((await shown(h, late)).buttons).toEqual([]);
  await h.discord.press(l.id, "111", l.buttons[0]!.id);
  await h.run(1);
  expect(await stateOf(h, late)).toBe("expired");
  expect(readSettings(h.t.home.settings).settings.fileWait).toBe(60);
  // The one its flow gave no time waits its day, and not longer: no press is a no.
  expect(await stateOf(h, waits)).toBe("open");
  const w = await shown(h, waits);
  // A save's line asks nothing, so its button stays.
  const save = await ask(kinds(h), { chat: mara.discord!.id, person: mara.id, kind: "zone-undo", proposal: { shows: "Saved to Car", commits: ["abc"], look: true } }, h.t.clock.now());
  h.t.clock.advance(24 * 3_600_000);
  await h.discord.press(w.id, "111", w.buttons[0]!.id);
  await h.run(1);
  expect(await stateOf(h, waits)).toBe("expired");
  expect((await shown(h, waits)).buttons).toEqual([]);
  expect(readSettings(h.t.home.settings).settings.retryStart).not.toBe(60);
  expect(await stateOf(h, save)).toBe("open");
}, SLOW);

test("[AP15] a decided question whose message was deleted is let go at the first try, and nothing is posted in its place", async () => {
  const { h, mara } = await household();
  const id = await ask(kinds(h), { ...settingQuestion(mara.discord!.id, mara.id, "fileWait", "90"), expiresAt: new Date(h.t.clock.now().getTime() + 60_000) }, h.t.clock.now());
  await h.run(1);
  const gone = await shown(h, id);
  h.discord.messages.splice(h.discord.messages.findIndex((x) => x.id === gone.id), 1);
  const left = h.discord.messages.length;
  await h.run(60);
  expect(await stateOf(h, id)).toBe("expired");
  expect((await h.sql`select shown = state || ':' || version as settled, tries from questions where id = ${id}`)[0]).toEqual({ settled: true, tries: 0 });
  expect(h.discord.messages).toHaveLength(left);
}, SLOW);

test("[AP15] a message a person pressed on is edited before the others that wait to be, and those from the newest up", async () => {
  const { h, mara } = await household();
  const at = h.t.clock.now(), ids: number[] = [];
  for (const n of [1, 2, 3]) ids.push(await ask(kinds(h), { chat: mara.discord!.id, person: mara.id, kind: "test", shows: `Question ${n}.`, buttons: [{ label: "Yes", role: "approve" }] }, at));
  await h.run(3);
  const messages = await Promise.all(ids.map(async (id) => (await shown(h, id)).id));
  await h.sql`update questions set version = version + 1`;
  await h.sql`update questions set shown = null where id = ${ids[0]!}`;
  const edited: string[] = [];
  const app: any = { edit: async (_: string, id: string) => { edited.push(id); return { ok: true, id }; } };
  await keepQuestions({ sql: h.sql, settingsFile: h.t.home.settings, clock: h.t.clock, apps: { discord: app } } as any, mara.discord!.id);
  expect(edited).toEqual([messages[0]!, messages[2]!, messages[1]!]);
}, SLOW);

test("[AP14][AP07] a corrected request edits the same message, never a second one; a press on the older version approves nothing", async () => {
  const { h, mara } = await household();
  const id = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  await h.run(1);
  const old = await shown(h, id);
  const next = settingQuestion(mara.discord!.id, mara.id, "retryStart", "90");
  expect(await correct(kinds(h), id, next)).toBe(true);
  // A press made on the older version, as the message was being edited.
  expect(await h.discord.press(old.id, "111", old.buttons[0]!.id)).toMatchObject({ answered: true, response: { type: 7 } });
  await h.run(1);
  expect(await stateOf(h, id)).toBe("open");
  expect(retryStart(h)).toBe(30);
  const now = await shown(h, id);
  expect(now.id).toBe(old.id);
  expect(now.text).toBe(line("questionSetting", { setting: line("settingRetryStart"), from: "30", to: "90" }));
  expect((await h.sql`select snapshot from questions where id = ${id}`)[0].snapshot).toBe("30");
  expect(now.buttons.map((b) => b.id)).toEqual([`q:${id}:2:0`, `q:${id}:2:1`]);
  expect(h.discord.messages.filter((x) => x.author.id === h.discord.bot.id).length).toBe(1);
  await h.discord.press(now.id, "111", now.buttons[0]!.id);
  await h.run(1);
  expect(retryStart(h)).toBe(90);
}, SLOW);

releaseTest("[AP17] with the Hub offline a press on Discord fails where the person sees it and the buttons stay; a press on Telegram reaches the Hub when it is back, and one the Hub could not decide comes again", async () => {
  const { h, mara } = await household();
  const dq = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  const tq = await ask(kinds(h), settingQuestion(mara.telegram!.id, mara.id, "retryMost", "20"), h.t.clock.now());
  await h.run(1);
  const d = await shown(h, dq);
  const t = await shown(h, tq);
  await h.stop();
  const offline = h.discord.press(d.id, "111", d.buttons[0]!.id);
  h.t.clock.advance(3000);
  expect(await offline).toEqual({ answered: false });
  // The store is in the way when the press comes: deciding it fails, so the read position stays where it was.
  const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
  onDone(() => admin.close());
  expect((await shown(h, dq)).buttons.length).toBe(2);
  await admin`alter table questions rename to questions_away`;
  const press = h.telegram.press(501, Number(t.id), 501, t.buttons[0]!.id);
  h.t.clock.advance(5 * 60_000);
  await h.start();
  await gateway(h);
  await h.run(2);
  await admin`alter table questions_away rename to questions`;
  await h.run(3);
  // Telegram's press arrived with no second press; Discord's needs pressing again, and then works.
  expect(await stateOf(h, tq)).toBe("approved");
  expect(readSettings(h.t.home.settings).settings.retryMost).toBe(20);
  expect(h.telegram.answers.get(press)).toEqual({});
  expect(await stateOf(h, dq)).toBe("open");
  expect(await h.discord.press(d.id, "111", d.buttons[0]!.id)).toMatchObject({ answered: true, response: { type: 7 } });
  await h.run(1);
  expect(retryStart(h)).toBe(60);
  // A press whose id no store holds is answered and changes nothing, and the read goes on past it.
  const junk = h.telegram.press(501, Number(t.id), 501, "q:99999999999999999999:1:0");
  const next = h.telegram.say(501, 501, "Still reading?");
  await h.run(2);
  expect(h.telegram.answers.get(junk)).toEqual({});
  expect(await h.message(String(next.message_id))).toMatchObject({ text: "Still reading?" });
}, SLOW);

test("[AP19] when what a question would change changed since it was asked, Approve runs nothing, the message says what changed, and a new question shows it as it is now", async () => {
  const { h, mara } = await household();
  const id = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  await h.run(1);
  const q = await shown(h, id);
  // Someone changes that setting on the Board meanwhile.
  expect(saveSettings(h.t.home.settings, { retryStart: "45" }, readSettings(h.t.home.settings).version).ok).toBe(true);
  await h.discord.press(q.id, "111", q.buttons[0]!.id);
  await h.run(2);
  expect(retryStart(h)).toBe(45);
  expect(await shown(h, id)).toMatchObject({ text: `${line("questionChanged", { what: line("settingRetryStart") })}\n${line("questionSetting", { setting: line("settingRetryStart"), from: "30", to: "60" })}`, buttons: [] });
  // The one who asked asks again: the new question shows the setting as it is now, and keeps that same value.
  expect(Number((await h.sql`select count(*)::int as n from questions`)[0].n)).toBe(1);
  const again = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  await h.run(1);
  expect(await shown(h, again)).toMatchObject({ text: line("questionSetting", { setting: line("settingRetryStart"), from: "45", to: "60" }), buttons: [{ label: line("buttonApprove") }, { label: line("buttonWithdraw") }] });
  expect((await h.sql`select snapshot from questions where id = ${again}`)[0].snapshot).toBe("45");
  // Any flow's kind: a note's last commit, as a later flow keeps it. The Hub holds it against the snapshot at the press.
  let commit = "c1";
  registerKind("test-note", { build: () => ({ shows: "Rename the note Recipes?", subject: { what: "the note Recipes" }, snapshot: commit }), current: () => commit });
  const note = await ask(kinds(h), { chat: mara.discord!.id, person: mara.id, kind: "test-note", proposal: { note: "Recipes" } }, h.t.clock.now());
  await h.run(1);
  const n = await shown(h, note);
  commit = "c2";
  await h.discord.press(n.id, "111", n.buttons[0]!.id);
  await h.run(1);
  expect(await stateOf(h, note)).toBe("stale");
  expect((await shown(h, note)).text).toBe(`${line("questionChanged", { what: "the note Recipes" })}\nRename the note Recipes?`);
}, SLOW);

test("[AP19][AP12][AP15] the Board's saves and an approved question's take turns under one lock: both changes are kept, and a yes that a save overtook runs nothing; Discord has its answer within its 3 seconds meanwhile", async () => {
  const { h, mara } = await household();
  const b = await testBoard(h.t);
  const first = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  await h.run(1);
  const q = await shown(h, first);
  // A Board save of another setting and the approval come at once, while another process holds the settings.
  let lock = await holdSettings(h);
  const board = b.post("/settings", { version: readSettings(h.t.home.settings).version, fileWait: "90" });
  await lock.waiting(1);
  // Someone else's press still gets its note, and the asker's press its answer, though the work waits.
  expect(await h.discord.press(q.id, "222", q.buttons[0]!.id)).toMatchObject({ answered: true, response: { type: 7 } });
  expect(await h.discord.press(q.id, "111", q.buttons[0]!.id)).toMatchObject({ answered: true, response: { type: 7 } });
  await lock.waiting(2);
  // Nothing is written while the lock is held.
  expect(readSettings(h.t.home.settings).settings).toMatchObject({ fileWait: 60, retryStart: 30 });
  await lock.release();
  expect((await board).text).toContain(line("settingsSaved"));
  await h.run(2);
  expect(readSettings(h.t.home.settings).settings).toMatchObject({ fileWait: 90, retryStart: 60 });
  expect(await stateOf(h, first)).toBe("approved");
  // A yes whose setting a Board save changes first, while the yes waits its turn: it runs nothing and asks again.
  const second = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryMost", "20"), h.t.clock.now());
  await h.run(1);
  const r = await shown(h, second);
  lock = await holdSettings(h);
  const save = b.post("/settings", { version: readSettings(h.t.home.settings).version, retryMost: "25" });
  await lock.waiting(1);
  expect(await h.discord.press(r.id, "111", r.buttons[0]!.id)).toMatchObject({ answered: true, response: { type: 7 } });
  await lock.waiting(2);
  await lock.release();
  expect((await save).text).toContain(line("settingsSaved"));
  await h.run(2);
  expect(readSettings(h.t.home.settings).settings.retryMost).toBe(25);
  expect(await stateOf(h, second)).toBe("stale");
  expect((await shown(h, second)).text).toStartWith(line("questionChanged", { what: line("settingRetryMost") }));
  // Nothing is asked in its place by the Hub: the one who asked asks again with what is there now.
  expect(await h.sql`select shows from questions where id > ${second}`).toEqual([]);
}, SLOW);

test("[X24] one approval is one message: the preview, its details folded, and its buttons; two actions are two messages", async () => {
  const { h, mara } = await household();
  const a = await ask(kinds(h), { chat: mara.discord!.id, person: mara.id, kind: "test", shows: "Delete the chat garden?", details: "It holds 212 messages and 3 files." }, h.t.clock.now());
  const b = await ask(kinds(h), { chat: mara.discord!.id, person: mara.id, kind: "test", shows: "Delete the chat recipes?" }, h.t.clock.now());
  const t = await ask(kinds(h), { chat: mara.telegram!.id, person: mara.id, kind: "test", shows: "Delete the chat garden?", details: "It holds 212 messages and 3 files." }, h.t.clock.now());
  await h.run(1);
  const one = await shown(h, a);
  expect(one.text).toBe("Delete the chat garden?\n||It holds 212 messages and 3 files.||");
  expect(one.buttons.length).toBe(2);
  const two = await shown(h, b);
  expect(two.id).not.toBe(one.id);
  expect(two.buttons.map((x) => x.id)).toEqual([`q:${b}:1:0`, `q:${b}:1:1`]);
  const tg = await shown(h, t);
  expect(tg.text).toBe("Delete the chat garden?\nIt holds 212 messages and 3 files.");
  expect(tg.raw.entities).toEqual([{ type: "expandable_blockquote", offset: "Delete the chat garden?".length + 1, length: "It holds 212 messages and 3 files.".length }]);
  expect(tg.buttons.length).toBe(2);
}, SLOW);

test("[AP15][AP21] a question that could not be shown with its result line, or a button label too long for Discord, is refused before anything is stored; the Ask tool says so as its error, and a call that fails gets a protocol error", async () => {
  const h = await chatHome();
  const mara = await h.person("Mara Lind", { discord: "111", telegram: 501 });
  const k = kinds(h);
  // 1990 characters fit Discord's 2000 now, but not with "Approved by Mara Lind, ..." above them once pressed.
  const long = "x".repeat(1990);
  await expect(ask(k, { chat: mara.discord!.id, person: mara.id, kind: "test", shows: long }, h.t.clock.now())).rejects.toBeInstanceOf(QuestionRefused);
  // Telegram holds 4096: the same question fits there.
  expect(await ask(k, { chat: mara.telegram!.id, person: mara.id, kind: "test", shows: long }, h.t.clock.now())).toBeGreaterThan(0);
  // A correction that would not fit is refused, and the question stays as it was.
  const id = await ask(k, { chat: mara.discord!.id, person: mara.id, kind: "test", shows: "Delete the chat garden?" }, h.t.clock.now());
  await expect(correct(k, id, { shows: long })).rejects.toBeInstanceOf(QuestionRefused);
  expect((await h.sql`select shows, version from questions where id = ${id}`)[0]).toEqual({ shows: "Delete the chat garden?", version: 1 });
  // A kind no flow registered is never asked.
  await expect(ask(k, { chat: mara.discord!.id, person: mara.id, kind: "nobody", shows: "Anything?" }, h.t.clock.now())).rejects.toBeInstanceOf(QuestionRefused);
  // Through the Ask tool: a choice of 81 characters cannot be a Discord button.
  const ctx = { home: h.t.home, chat: mara.discord!.id, person: mara.id, clock: h.t.clock };
  const refused = await answer({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ask", arguments: { question: "Which one?", choices: ["y".repeat(81), "Friday"] } } }, ctx);
  expect(refused).toEqual({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: line("questionTooLong", { most: "2000", label: "80" }) }, { type: "text", text: line("mcpRefusedNext") }], isError: true } });
  // An action the agent asks for is its flow's to check: a setting that is none, or a kind that acts on nothing, is refused.
  const call = (action: unknown) => answer({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "ask", arguments: { action } } }, ctx);
  expect(await call({ kind: "setting", name: "noSuchSetting", to: "60" })).toMatchObject({ result: { content: [{ text: line("questionBadSetting", { setting: "noSuchSetting", value: "60" }) }, { text: line("mcpRefusedNext") }], isError: true } });
  expect(await call({ kind: "setting", name: "retryStart", to: "forever" })).toMatchObject({ result: { content: [{ text: line("questionBadSetting", { setting: "retryStart", value: "forever" }) }, { text: line("mcpRefusedNext") }], isError: true } });
  expect(await call({ kind: "setting", name: "port", to: "8080" })).toMatchObject({ result: { content: [{ text: line("questionBadSetting", { setting: "port", value: "8080" }) }, { text: line("mcpRefusedNext") }], isError: true } });
  expect(await call({ kind: "ask", what: "anything" })).toMatchObject({ result: { isError: true } });
  // Choices the agent got wrong are refused as they are, never cut down, filtered or swapped for Approve.
  for (const choices of [["Monday"], ["a", "b", "c", "d", "e", "f"], ["Monday", 3], ["Monday", " "]]) {
    expect(await answer({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "ask", arguments: { question: "Which day?", choices } } }, ctx))
      .toEqual({ jsonrpc: "2.0", id: 10, result: { content: [{ type: "text", text: line("mcpAskBadChoices") }, { type: "text", text: line("mcpRefusedNext") }], isError: true } });
  }
  expect(Number((await h.sql`select count(*)::int as n from questions`)[0].n)).toBe(2);
  // A store that does not answer: the call gets the protocol's internal error with a catalog line, never silence.
  const away = await answer({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "ask", arguments: { question: "Which one?" } } }, { ...ctx, home: { ...h.t.home, database: join(h.t.root, "no-database") } });
  expect(away).toEqual({ jsonrpc: "2.0", id: 8, error: { code: -32603, message: line("mcpAskFailed") } });
}, SLOW);

test("[AP21][AP04] any agent asks with the Hub's Ask tool for the person whose message it answers: a button for each choice, the press back to the agent with the question's id; an action that needs a yes is asked as its flow's own, which runs it on the press", async () => {
  const h = await chatHome();
  // Discord chats are private to their person (CH02), so Sam writes in Mara's shared Telegram group.
  const mara = await h.person("Mara Lind", { telegram: 501 });
  await h.person("Sam Okafor", { telegram: 502 });
  const group = await h.chat(mara.id, "telegram", "family group");
  const place = Number(group.place);
  await h.start();
  const go = join(h.t.root, "go.json");
  h.script({ steps: [{ wait: go }] });
  const m = h.telegram.say(place, 501, "Book the plumber");
  for (let i = 0; i < 300 && !(await h.message(String(m.message_id)))?.acked_at; i++) { await h.run(1, ["turn"]); await Bun.sleep(10); }
  // Sam writes in the chat while Mara's turn runs: the question is still Mara's.
  const sam = h.telegram.say(place, 502, "Tuesday suits me");
  await h.run(1, ["turn"]);
  await Bun.write(go, JSON.stringify([{ call: { server: "hub", tool: "ask", arguments: { question: "Which day should the plumber come?", choices: ["Monday", "Friday"] } } }]));
  let q: any;
  for (let i = 0; i < 1500 && !(q = (await h.sql`select * from questions`)[0]); i++) { await h.run(1, ["turn"]); await Bun.sleep(10); }
  expect(q).toMatchObject({ chat: String(group.id), person: mara.id, kind: "ask", state: "open" });
  // Sam's own message is answered after Mara's.
  h.script({ steps: [{ text: "Noted." }] });
  await h.run(1, ["turn"]);
  const choice = await shown(h, Number(q.id));
  expect(choice.text).toBe("Which day should the plumber come?");
  // A choice question can be taken back too (AP16).
  expect(choice.buttons.map((b) => b.label)).toEqual(["Monday", "Friday", line("buttonWithdraw")]);
  h.telegram.press(place, Number(choice.id), 502, choice.buttons[1]!.id);
  await h.run(1, ["turn"]);
  h.telegram.press(place, Number(choice.id), 501, choice.buttons[1]!.id);
  for (let i = 0; i < 600 && !(await h.message(String(sam.message_id))).delivered_at; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  expect(await h.said("telegram", place)).toEqual([
    "Friday, chosen by Mara Lind, 2026-11-30 09:00.\nWhich day should the plumber come?",
    `${line("agentAskChose", { choice: "Friday" })}\n{"question":${q.id},"answer":"chosen","choice":"Friday"}`,
    "Noted.",
  ]);
  // An action that needs a yes is asked as its flow's own action: the setting's flow shows it, and runs it on the press.
  h.script({ steps: [{ call: { server: "hub", tool: "ask", arguments: { action: { kind: "setting", name: "retryStart", to: "60" } } } }] });
  const change = h.telegram.say(place, 501, "Retry sooner, please");
  let yes: any;
  for (let i = 0; i < 1500 && !(yes = (await h.sql`select * from questions where id <> ${q.id}`)[0]); i++) { await h.run(1, ["turn"]); await Bun.sleep(10); }
  expect(yes).toMatchObject({ kind: "setting", shows: line("questionSetting", { setting: line("settingRetryStart"), from: "30", to: "60" }), snapshot: "30" });
  await h.run(1, ["turn"]);
  expect(readSettings(h.t.home.settings).settings.retryStart).toBe(30);
  const asked = await shown(h, Number(yes.id));
  expect(asked.buttons.map((b) => b.label)).toEqual([line("buttonApprove"), line("buttonWithdraw")]);
  h.telegram.press(place, Number(asked.id), 501, asked.buttons[0]!.id);
  for (let i = 0; i < 600 && !(await h.message(String(change.message_id))).delivered_at; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  expect(readSettings(h.t.home.settings).settings.retryStart).toBe(60);
  expect((await h.said("telegram", place)).at(-1)).toBe(`${line("agentAskApproved")}\n{"question":${yes.id},"answer":"approved"}`);
  // Work no person's message started, such as background work, asks the last person who wrote in the chat.
  h.script({ steps: [{ text: "Fine." }] });
  const thanks = h.telegram.say(place, 502, "Thanks");
  for (let i = 0; i < 600 && !(await h.message(String(thanks.message_id)))?.delivered_at; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  h.script({ steps: [{ call: { server: "hub", tool: "ask", arguments: { question: "Water the plants now?" } } }] });
  await storeBackground(h.sql, group.id, "The daily check", h.t.clock.now());
  let own: any;
  for (let i = 0; i < 1500 && !(own = (await h.sql`select * from questions where id > ${yes.id}`)[0]); i++) { await h.run(1, ["turn"]); await Bun.sleep(10); }
  expect(own).toMatchObject({ shows: "Water the plants now?", person: (await h.sql`select person from accounts where account = '502'`)[0].person });
  // The tool takes no yes from the agent: it has no field for one.
  expect(HUB_TOOLS.map((t) => t.name)).toEqual(["ask", "sync", "send_file"]);
  expect((HUB_TOOLS[0]!.inputSchema as any).additionalProperties).toBe(false);
  expect(Object.keys((HUB_TOOLS[0]!.inputSchema as any).properties)).toEqual(["question", "details", "choices", "action"]);
  expect(await answer({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask", arguments: { question: "Approve yourself?" } } })).toMatchObject({ result: { content: [{ text: line("mcpNoChat") }, { text: line("mcpRefusedNext") }], isError: true } });
}, SLOW);

test("[AP21][AP12][AP19] an action asked for with the Ask tool runs only through its own flow, on its own approved question: a free question's yes authorises nothing, a stale one runs nothing, the matching one runs once, also under two claims at once", async () => {
  const { h, mara } = await household();
  // A test flow that deletes a note: its subject is the note, its snapshot the note's last commit, and its executor
  // claims the approved row by its id and deletes only what that row names.
  const commits = new Map([["Old recipes", "c1"], ["Garden", "g1"]]);
  const deleted: string[] = [];
  const execute = async (sql: typeof h.sql, id: number) => {
    const mine = await claim(sql, id, "test-delete", h.t.clock.now());
    if (mine) deleted.push(String(mine.subject!.note));
  };
  registerKind("test-delete", {
    build: (_deps, p) => ({ shows: `Delete the note ${String(p.note)}?`, subject: { what: `the note ${String(p.note)}`, note: String(p.note) }, snapshot: commits.get(String(p.note)) ?? "" }),
    current: (_deps, subject) => commits.get(String(subject.note)) ?? "",
    run: (deps, row) => execute(deps.sql, row.id),
  });
  const ctx = { home: h.t.home, chat: mara.discord!.id, person: mara.id, clock: h.t.clock };
  const tool = (args: Record<string, unknown>) => answer({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask", arguments: args } }, ctx) as Promise<any>;
  /** The tool's answer: it reads the press at the clock's next second, so the clock moves until it has. */
  const told = async (call: Promise<any>) => {
    let done = false;
    void call.then(() => { done = true; });
    for (let i = 0; i < 100 && !done; i++) { await h.run(1); await Bun.sleep(10); }
    return (await call).result.structuredContent;
  };
  /** Waits for the newest question, posted, and presses one of its buttons as Mara. */
  const press = async (button: number) => {
    let row: any;
    for (let i = 0; i < 500 && !(row = (await h.sql`select * from questions where state = 'open' and platform_id is not null order by id desc limit 1`)[0]); i++) { await h.run(1); await Bun.sleep(10); }
    const q = await shown(h, Number(row.id));
    await h.discord.press(q.id, "111", q.buttons[button]!.id);
    await h.run(2);
    return Number(row.id);
  };
  // A free question approved: no flow's executor gets a yes from it, by its id or as its kind.
  const free = tool({ question: "Delete the note Old recipes?" });
  const f = await press(0);
  expect(await told(free)).toEqual({ question: f, answer: "approved" });
  await execute(h.sql, f);
  expect(await claim(h.sql, f, "ask", h.t.clock.now())).toBeNull();
  expect(deleted).toEqual([]);
  // A question about the note Garden, whose note changes before the press: nothing runs, and the agent is told so.
  const garden = tool({ action: { kind: "test-delete", note: "Garden" } });
  for (let i = 0; i < 500 && !(await h.sql`select 1 from questions where kind = 'test-delete'`).length; i++) await Bun.sleep(10);
  commits.set("Garden", "g2");
  const g = await press(0);
  expect(await told(garden)).toEqual({ question: g, answer: "changed" });
  await execute(h.sql, g);
  expect(deleted).toEqual([]);
  // Asked again, the question keeps the note as it is now.
  const again = tool({ action: { kind: "test-delete", note: "Garden" } });
  for (let i = 0; i < 500 && !(await h.sql`select 1 from questions where kind = 'test-delete' and id > ${g}`).length; i++) await Bun.sleep(10);
  expect((await h.sql`select shows, snapshot from questions where id > ${g}`)[0]).toEqual({ shows: "Delete the note Garden?", snapshot: "g2" });
  const a = await press(1);
  expect(await told(again)).toEqual({ question: a, answer: "withdrawn" });
  // The matching question: approved, it runs once, on the note it names, and the agent hears once it ran.
  const recipes = tool({ action: { kind: "test-delete", note: "Old recipes" } });
  for (let i = 0; i < 500 && !(await h.sql`select 1 from questions where kind = 'test-delete' and id > ${a}`).length; i++) await Bun.sleep(10);
  const r = await press(0);
  expect(await told(recipes)).toEqual({ question: r, answer: "approved" });
  expect(deleted).toEqual(["Old recipes"]);
  await execute(h.sql, r);
  expect(deleted).toEqual(["Old recipes"]);
  // Two claims at once, from two processes, on an approved question no executor has run yet: it runs once.
  const both = await ask(kinds(h), { chat: mara.discord!.id, person: mara.id, kind: "test-delete", proposal: { note: "Garden" } }, h.t.clock.now());
  expect(await decide(kinds(h), both, 1, 0, mara.id, h.t.clock.now())).toMatchObject({ decided: true, approve: true });
  const one = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  const two = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  onDone(async () => { await one.close(); await two.close(); });
  await Promise.all([execute(one, both), execute(two, both)]);
  expect(deleted).toEqual(["Old recipes", "Garden"]);
  // A setting asked for, approved while another process holds the settings, and saved first by another writer: the
  // agent hears it changed once the setting's flow found so, never approved before it ran.
  const retry = tool({ action: { kind: "setting", name: "retryMost", to: "20" } });
  let row: any;
  for (let i = 0; i < 500 && !(row = (await h.sql`select * from questions where kind = 'setting' and platform_id is not null`)[0]); i++) { await h.run(1); await Bun.sleep(10); }
  const q = await shown(h, Number(row.id));
  const lock = await holdSettings(h);
  await h.discord.press(q.id, "111", q.buttons[0]!.id);
  await lock.waiting(1);
  // Read on a connection of its own: the chats' pool has its settings save waiting in it.
  const own = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  onDone(() => own.close());
  expect((await own`select state from questions where id = ${row.id}`)[0].state).toBe("approved");
  for (let i = 0; i < 3; i++) { h.t.clock.advance(1000); await Bun.sleep(50); }
  expect(saveSettings(h.t.home.settings, { retryMost: "25" }, readSettings(h.t.home.settings).version).ok).toBe(true);
  await lock.release();
  expect(await told(retry)).toEqual({ question: Number(row.id), answer: "changed" });
  expect(readSettings(h.t.home.settings).settings.retryMost).toBe(25);
}, SLOW);

test("[AP01][AP17] a gateway connection whose heartbeat gets no ACK is closed and opened again, and the buttons work on the new one; a stop while the gateway's address is looked up opens nothing", async () => {
  const h = await chatHome();
  const mara = await h.person("Mara Lind", { discord: "111" });
  h.discord.heartbeatMs = 2000;
  h.discord.ackHeartbeats = false;
  await h.start();
  await gateway(h);
  const first = h.discord.gateway[0]!.ws;
  // A heartbeat goes unanswered: at the next one the connection is closed, and the next connection resumes the same session.
  await h.run(4);
  h.discord.ackHeartbeats = true;
  for (let i = 0; i < 20 && h.discord.resumes < 1; i++) { await h.run(1); await Bun.sleep(50); }
  expect(h.discord.identifies).toBe(1);
  expect(h.discord.resumes).toBe(1);
  expect(h.discord.gateway.map((g) => g.ws)).not.toContain(first);
  const id = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  await h.run(1);
  const q = await shown(h, id);
  expect(await h.discord.press(q.id, "111", q.buttons[0]!.id)).toMatchObject({ answered: true, response: { type: 7 } });
  await h.run(1);
  expect(retryStart(h)).toBe(60);
  // The chats stop while the gateway's address is on its way: once it comes, no connection opens.
  await h.stop();
  let answer!: () => void;
  h.discord.holdGateway = new Promise<void>((r) => { answer = r; });
  const asked = h.discord.requests.length;
  await h.start();
  for (let i = 0; i < 500 && !h.discord.requests.slice(asked).some((r) => r.path.endsWith("/gateway/bot")); i++) await Bun.sleep(10);
  await h.stop();
  answer();
  await Bun.sleep(300);
  expect(h.discord.gateway).toEqual([]);
  expect(h.discord.identifies).toBe(1);
  expect(h.discord.resumes).toBe(1);
}, SLOW);

test("[AP05][AP20][AP21] a flow asked for, as the Ask tool asks for it, brings its own buttons and its own time limit, Withdraw beside them", async () => {
  const h = await chatHome();
  const mara = await h.person("Mara Lind", { discord: "111" });
  const hour = new Date(h.t.clock.now().getTime() + 3_600_000);
  registerKind("test-handoff", {
    build: () => ({ shows: "Hand the chat garden over to the laptop?", subject: { what: "the chat garden" }, snapshot: "v1", buttons: [{ label: "Hand over", role: "approve" }], expiresAt: hour, expiredLine: "questionExpired" }),
    current: () => "v1",
  });
  // The Ask tool hands an action over as its kind and proposal, nothing else (server.ts).
  const id = await ask(kinds(h), { chat: mara.discord!.id, person: mara.id, kind: "test-handoff", proposal: { chat: "garden" } }, h.t.clock.now());
  const q = (await h.sql`select * from questions where id = ${id}`)[0];
  expect(q).toMatchObject({ kind: "test-handoff", shows: "Hand the chat garden over to the laptop?", expired_line: "questionExpired" });
  expect(q.buttons).toEqual([{ label: "Hand over", role: "approve" }, { label: line("buttonWithdraw"), role: "withdraw" }]);
  expect(new Date(q.expires_at).getTime()).toBe(hour.getTime());
}, SLOW);


test("[AP17] an expired approval replayed by Resume leaves the question open until a fresh press", async () => {
  const { h, mara } = await household();
  const id = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  await h.run(1);
  const q = await shown(h, id);
  h.discord.gateway[0]!.ws.close(4000);
  for (let i = 0; i < 100 && h.discord.gateway.length; i++) await Bun.sleep(10);
  await Bun.sleep(20);
  const press = h.discord.press(q.id, "111", q.buttons[0]!.id);
  h.t.clock.advance(3000);
  expect(await press).toEqual({ answered: false });
  await h.run(2);
  await gateway(h);
  // Wait for the replay's rejected callback, then its handler, before checking the effect.
  for (let i = 0; i < 100 && !h.discord.requests.some((r) => r.path.includes("/interactions/")); i++) await Bun.sleep(10);
  await h.chats!.idle();
  expect(h.discord.resumes).toBe(1);
  expect(h.discord.requests.filter((r) => r.path.includes("/interactions/"))).toHaveLength(1);
  expect(h.discord.interactions.size).toBe(0);
  expect(await stateOf(h, id)).toBe("open");
  expect(retryStart(h)).toBe(30);
  expect((await shown(h, id)).buttons).toEqual(q.buttons);
  expect((await h.discord.press(q.id, "111", q.buttons[0]!.id)).answered).toBe(true);
  await h.run(1);
  expect(await stateOf(h, id)).toBe("approved");
  expect(retryStart(h)).toBe(60);
}, SLOW);


test("[SE14][AP01] replacing a rejected Discord token restores the gateway and working buttons", async () => {
  const { h, mara } = await household();
  const id = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  await h.run(1);
  const q = await shown(h, id);
  // Discord invalidates the old token; the listener must stop retrying those credentials.
  h.discord.token = "discord-replacement-test-token";
  h.discord.gateway[0]!.ws.close(4004);
  for (let i = 0; i < 100 && h.discord.gateway.length; i++) await Bun.sleep(10);
  await Bun.sleep(20);
  await h.run(10);
  expect(h.discord.gateway).toHaveLength(0);
  expect(h.discord.identifies).toBe(1);
  // The same write the Board makes, while the existing runtime stays up.
  writeValue(h.t.home, "bots/discord", h.discord.token);
  await h.run(1);
  await gateway(h);
  expect(h.discord.gateway).toHaveLength(1);
  expect(h.discord.identifies).toBe(2);
  expect(h.discord.resumes).toBe(0);
  expect(h.discord.gateway[0]!.identify.token).toBe(h.discord.token);
  expect((await h.discord.press(q.id, "111", q.buttons[0]!.id)).answered).toBe(true);
  await h.run(1);
  expect(retryStart(h)).toBe(60);
  const message = h.discord.say(mara.discord!.place, "111", "The connection works");
  await h.run(6);
  expect((await h.message(message.id)).text).toBe("The connection works");
}, SLOW);

test("[AP17][PC30] Discord acknowledges Stop before its database connection becomes free", async () => {
  const { h, mara } = await household();
  const id = await ask(kinds(h), settingQuestion(mara.discord!.id, mara.id, "retryStart", "60"), h.t.clock.now());
  await h.run(1);
  const q = await shown(h, id);
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const ready = new Promise<void>((r) => { entered = r; });
  const busy = h.sql.begin(async (tx) => { await tx`select 1`; entered(); await held; });
  await ready;
  try {
    expect(await h.discord.press(q.id, "111", "stop:999999", { waitMs: 500 })).toEqual({ answered: true, response: { type: 6 } });
    expect(await h.discord.press(q.id, "111", q.buttons[0]!.id, { waitMs: 500 })).toMatchObject({ answered: true, response: { type: 7 } });
    expect(retryStart(h)).toBe(30);
  } finally { release(); await busy; }
  await h.run(2);
  expect(retryStart(h)).toBe(60);
}, SLOW);

test("[AP17] a press shows at once that it was taken, before the store is asked; one that decides nothing gets its buttons back, and so does one that failed", async () => {
  const { h, mara } = await household();
  await ask(kinds(h), { chat: mara.discord!.id, person: mara.id, kind: "test", shows: "Go on?" }, h.t.clock.now());
  await h.run(2);
  const q = h.discord.messages.find((m) => m.content.startsWith("Go on?"))!;
  const before = h.discord.buttons(q.id);
  // Someone else's press.
  expect(await h.discord.press(q.id, "999", before[0]!.id)).toMatchObject({ answered: true, response: { type: 7, data: { components: [{ components: [{ label: line("buttonPressed"), disabled: true }, { disabled: true }] }] } } });
  for (let i = 0; i < 20 && h.discord.buttons(q.id)[0]!.label !== before[0]!.label; i++) { await h.run(1); await Bun.sleep(20); }
  expect(h.discord.buttons(q.id)).toEqual(before);
  expect((await h.sql`select state from questions`)[0].state).toBe("open");
}, 180_000);
