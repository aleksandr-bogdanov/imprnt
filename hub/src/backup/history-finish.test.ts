import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { ownTurn, tool } from "../chat/test-lifecycle.ts";
import { ask, decide, expire, follow, keepQuestions, registerKind, settingQuestion } from "../chat/questions.ts";
import { coveredTalk, talkOf } from "../chat/harvest.ts";
import { intake } from "../chat/intake.ts";
import { openApps } from "../chat/runtime.ts";
import { copyNow } from "./copy.ts";
import { archivedHistory } from "./restore.ts";
import { backupRig } from "./test-backup.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll, 60_000);
const SLOW = 240_000;
const DAY = 86_400_000;
registerKind("history-choice", {});

async function setup() {
  const r = await backupRig();
  const { id: person, discord: chat } = await r.h.person("Mara Lind", { discord: "4242" });
  setting(r.h, { backupFull: "off", historyMessages: 0, historyHours: 0, oldHistory: "on" });
  const at = new Date(r.h.t.clock.now().getTime() - 92 * DAY);
  const old = async (text: string) => Number((await r.h.sql`insert into messages
    (chat, person, platform_id, text, answer, taken, received_at, acked_at, started_at, answered_at, delivered_at)
    values (${chat!.id}, ${person}, ${crypto.randomUUID()}, ${text}, 'Recipe saved', true, ${at}, ${at}, ${at}, ${at}, ${at}) returning id`)[0].id);
  const covered = async () => {
    const [c] = await r.h.sql`select id, harvested_to from chats where id = ${chat!.id}`;
    const read = await talkOf(r.h.sql, c);
    await r.h.sql.begin(async (tx) => {
      await tx`update chats set harvested_to = (select max(id) from messages where chat = ${chat!.id}) where id = ${chat!.id}`;
      await coveredTalk(tx, read);
    });
  };
  const copy = async () => { expect(await copyNow(r.deps)).toMatchObject({ daily: "ok" }); };
  const moved = async (id: number) => (await r.h.sql`select moved_at from messages where id = ${id}`)[0].moved_at !== null;
  const qdeps = { sql: r.h.sql, settingsFile: r.h.t.home.settings, clock: r.h.t.clock, log: r.h.t.log, apps: await openApps(r.h.t.home, r.h.sql) };
  const incoming = async (id: string, original: string, text: string, own = false) => {
    await intake({ ...r.deps, log: r.h.t.log, apps: qdeps.apps }, "discord", { cursor: null, messages: [{
      id, place: chat!.place!, account: "4242", name: "Mara Lind", own: false, edit: false, text: id,
      sentAt: r.h.t.clock.now(), replyTo: original, files: [],
      replied: { id: original, account: own ? "bot" : "4242", own, text, sentAt: at, files: [] },
    }] }, chat!.id);
    return Number((await r.h.message(id)).id);
  };
  return { r, chat: chat!, person, at, old, covered, copy, moved, qdeps, incoming };
}

releaseTest("[X25][AP16] real terminal question states release history without a claim stamp", async () => {
  const s = await setup();
  const original = await s.old("Finished recipe");
  const ids: number[] = [];
  for (const role of ["choice", "withdraw", "approve", "expired", "stale"] as const) {
    const id = await ask(s.qdeps, role === "stale" ? settingQuestion(s.chat.id, s.person, "retryStart", "60") : {
      chat: s.chat.id, person: s.person, kind: "history-choice", shows: `Recipe decision ${role}`,
      buttons: [{ label: "Use apples", role: role === "expired" ? "choice" : role }],
      ...(role === "expired" ? { expiresAt: s.r.h.t.clock.now() } : {}),
    }, s.r.h.t.clock.now());
    ids.push(id);
    if (role === "expired") await expire(s.r.h.sql, s.r.h.t.clock.now());
    else {
      if (role === "stale") setting(s.r.h, { retryStart: 45 });
      expect((await decide(s.qdeps, id, 1, 0, s.person, s.r.h.t.clock.now())).decided).toBe(true);
    }
  }
  const action = await ask(s.qdeps, settingQuestion(s.chat.id, s.person, "retryMost", "20"), s.r.h.t.clock.now());
  const approved = await decide(s.qdeps, action, 1, 0, s.person, s.r.h.t.clock.now());
  if (!approved.decided) throw new Error("action was not approved");
  await keepQuestions(s.qdeps, s.chat.id);
  expect((await s.r.h.sql`select state from questions where id in ${s.r.h.sql(ids)} order by id`).map((q: { state: string }) => q.state))
    .toEqual(["chosen", "withdrawn", "approved", "expired", "stale"]);
  expect(await s.r.h.sql`select 1 from questions where id in ${s.r.h.sql(ids)} and done_at is not null`).toHaveLength(0);
  await s.covered();
  s.r.h.t.clock.advance(93 * DAY);
  await s.copy();
  expect(await s.moved(original)).toBe(false); // The approved action still needs its claim.
  expect(await s.r.h.sql`select 1 from questions where id = ${action}`).toHaveLength(1);
  await follow(s.qdeps, approved.row);
  s.r.h.t.clock.advance(93 * DAY);
  await s.copy();
  expect(await s.moved(original)).toBe(true);
  expect(await s.r.h.sql`select 1 from questions where id in ${s.r.h.sql(ids)}`).toHaveLength(0);
}, SLOW);

test("[X25][AP15] an approval survives a failed final edit until the current decision is shown", async () => {
  const s = await setup();
  const id = await ask(s.qdeps, settingQuestion(s.chat.id, s.person, "retryStart", "60"), s.r.h.t.clock.now());
  await keepQuestions(s.qdeps, s.chat.id);
  const platform = (await s.r.h.sql`select platform_id from questions where id = ${id}`)[0].platform_id;
  expect(s.r.h.discord.buttons(platform)).toHaveLength(2);
  const decision = await decide(s.qdeps, id, 1, 0, s.person, s.r.h.t.clock.now());
  if (!decision.decided) throw new Error("approval was not decided");
  await follow(s.qdeps, decision.row);
  expect((await s.r.h.sql`select done_at from questions where id = ${id}`)[0].done_at).not.toBeNull();
  s.r.h.discord.failingEdits = 1;
  await keepQuestions(s.qdeps, s.chat.id);
  expect((await s.r.h.sql`select shown, done_at from questions where id = ${id}`)[0]).toMatchObject({ shown: "open:1" });
  await s.covered();
  s.r.h.t.clock.advance(93 * DAY);
  await s.copy();
  expect(await s.r.h.sql`select 1 from questions where id = ${id}`).toHaveLength(1);
  await keepQuestions(s.qdeps, s.chat.id);
  expect(s.r.h.discord.buttons(platform)).toEqual([]);
  expect(s.r.h.discord.messages.find((m) => m.id === platform)!.content).toContain(line("leadApproved"));
  await s.copy();
  expect(await s.r.h.sql`select 1 from questions where id = ${id}`).toHaveLength(0);
}, SLOW);

releaseTest("[X25][MS31] quoted upload references release payloads when their live readers move", async () => {
  const s = await setup();
  const source = await s.old("Send the recipe file");
  const [u] = await s.r.h.sql`insert into uploads (message, chat, name, photo, bytes, stored_at)
    values (${source}, ${s.chat.id}, 'recipe.txt', false, ${new TextEncoder().encode("Use five apples")}, ${s.at}) returning id`;
  await s.r.h.sql`insert into posts (message, chat, platform_id, kind, text, upload, stored_at, next_try_at, delivered_at)
    values (${source}, ${s.chat.id}, 'recipe-upload', 'answer', 'Apple recipe', ${u.id}, ${s.at}, ${s.at}, ${s.at})`;
  const reply = await s.incoming("How many apples?", "recipe-upload", "Apple recipe", true);
  const quote = Number((await s.r.h.message("recipe-upload")).id);
  await s.covered();
  await s.copy();
  const bytes = async () => Number((await s.r.h.sql`select octet_length(bytes) as n from uploads where id = ${u.id}`)[0].n);
  expect(await bytes()).toBeGreaterThan(0);
  s.r.h.script({ steps: [{ text: "Five apples." }] });
  await s.r.h.start();
  await s.r.h.run(8);
  expect((await s.r.h.message("How many apples?")).delivered_at).not.toBeNull();
  await s.r.h.stop({ endTurns: true });
  s.r.h.t.clock.advance(93 * DAY);
  await s.covered();
  await s.copy();
  expect(await s.moved(reply)).toBe(true);
  expect(await bytes()).toBeGreaterThan(0);
  await s.copy();
  expect(await s.moved(quote)).toBe(true);
  await s.copy();
  expect(await s.moved(source)).toBe(true);
  expect(await bytes()).toBe(0);
  // The pointer is retained for deletion bookkeeping; it no longer pins the payload.
  expect(await s.r.h.sql`select 1 from files where message = ${quote} and upload = ${u.id}`).toHaveLength(1);
}, SLOW);

test("[X25][AM23] repeated agent sends keep their receipt and reject changed words after archival", async () => {
  const s = await setup();
  const sender = await s.r.h.chat(s.person, "discord", "Garden");
  const ctx = await ownTurn(s.r.h, sender.id, s.person);
  const receipts = [];
  for (const key of ["recipe", undefined]) {
    const args = { action: "send", target: s.chat.name, text: "Use five apples", ...(key ? { key } : {}) };
    const receipt = await tool(ctx, "hub_message", args);
    expect(receipt.refused).toBe(false);
    expect(await tool(ctx, "hub_message", args)).toEqual(receipt);
    receipts.push({ args, receipt });
  }
  // Receiving turns have finished and their AM10 lines were delivered.
  const rows = await s.r.h.sql`select id from messages where chat = ${s.chat.id}`;
  for (const m of rows) {
    await s.r.h.sql`update messages set taken = true, acked_at = ${s.r.h.t.clock.now()}, started_at = ${s.r.h.t.clock.now()}, answered_at = ${s.r.h.t.clock.now()}, delivered_at = ${s.r.h.t.clock.now()}, answer = 'Understood' where id = ${m.id}`;
    await s.r.h.sql`insert into posts (message, chat, kind, text, stored_at, next_try_at, delivered_at)
      values (${m.id}, ${s.chat.id}, 'lineAgentMessage', 'Use five apples', ${s.at}, ${s.at}, ${s.at})`;
  }
  await s.covered();
  s.r.h.t.clock.advance(93 * DAY);
  await s.copy();
  for (const m of rows) expect(await s.moved(Number(m.id))).toBe(true);
  for (const { args, receipt } of receipts) expect(await tool(ctx, "hub_message", args)).toEqual(receipt);
  expect((await tool(ctx, "hub_message", { ...receipts[0]!.args, text: "Use six apples" })).refused).toBe(true);
  expect(await s.r.h.sql`select id from messages where chat = ${s.chat.id}`).toHaveLength(2);
}, SLOW);

releaseTest("[X25][MS31] moved history reads quoted-only recipe text beside its referring reply", async () => {
  const s = await setup();
  const reply = await s.incoming("How many apples?", "old-recipe", "Use five apples and bake slowly");
  const original = Number((await s.r.h.message("old-recipe")).id);
  s.r.h.script({ steps: [{ text: "Five apples." }] });
  await s.r.h.start();
  await s.r.h.run(5);
  await s.r.h.stop({ endTurns: true });
  s.r.h.t.clock.advance(93 * DAY);
  await s.covered();
  await s.copy();
  const copy = Number((await s.r.h.sql`select id from backup_copies where archive = 'chats' order by id desc limit 1`)[0].id);
  await s.copy();
  expect(await s.moved(reply)).toBe(true);
  expect(await s.moved(original)).toBe(true);
  const entries = (await archivedHistory(s.r.deps, copy))!;
  const entry = entries.find((r) => r.text.startsWith("How many apples?"))!;
  expect(entry.text).toContain("Quoted message: Use five apples and bake slowly");
  expect(entry.answer).toBe("Five apples.");
  const page = await s.r.board.get(`/backup?copy=${copy}&history=1`);
  expect(page.text).toContain("Use five apples and bake slowly");
}, SLOW);
