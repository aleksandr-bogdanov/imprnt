import { machineHeaders } from "./request.ts";
import { textOf } from "../board/test-board.ts";
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jobsOn, startJob } from "../chat/jobs.ts";
import { machines as chatMachines } from "../chat/setup.ts";
import { readSettings } from "../settings/settings.ts";
import { raiseWarning, warnings } from "../store/store.ts";
import { doneAll, onDone } from "../test-home.ts";
import { expectedMachines } from "./machines.ts";
import { twoMachines, type Household } from "./test-machines.ts";
import { ask, decide, type QuestionRow } from "../chat/questions.ts";
import { request } from "../chat/lifecycle.ts";
import "../zone/share.ts";

afterEach(doneAll);

const SLOW = 180_000;
const DAY = 86_400_000;

/** The attic's card on Settings, as a person reads it, or "" when the Board shows none. */
async function card(x: Household): Promise<string> {
  // Attic's own row on Machines, up to the next row, without the hints that explain each choice by name.
  const html = (await x.board.get("/settings/machines")).html;
  const at = html.indexOf(`id="machine-attic"`);
  const end = html.indexOf(`<li class="mach-row"`, at);
  return at < 0 ? "" : textOf(html.slice(at, end < 0 ? undefined : end).replace(/<p class="hint">[\s\S]*?<\/p>/g, ""));
}

/** What retiring the attic must have left: the Hub expects it nowhere, and its chats' mark is set (IH31 CT23). */
async function gone(x: Household): Promise<void> {
  const row = (await x.h.sql`select state, login, key_hash from machines where machine = 'attic'`)[0];
  expect(row).toEqual({ state: "retired", login: null, key_hash: null });
  expect((await x.h.sql`select 1 from pg_roles where rolname = 'hub_attic'`).length).toBe(0);
  expect(existsSync(join(x.h.t.home.passwords, "hub_attic"))).toBe(false);
  expect(readFileSync(join(x.h.t.home.data, "pg_hba.conf"), "utf8")).not.toContain("hub_attic");
  expect((await x.h.sql`select retired_gone_at from in_touch where machine = 'attic'`)[0].retired_gone_at).not.toBeNull();
  expect((await expectedMachines(x.h.sql)).map((m) => m.machine)).toEqual([x.h.t.machine]);
  expect((await chatMachines(x.h.sql)).map((m) => m.machine)).not.toContain("attic");
  expect((await x.h.sql`select 1 from machine_reports where machine = 'attic'`).length).toBe(0);
  // Only the warning of what a machine retired as gone held names it, and it stays until Seen (SE20).
  expect(JSON.stringify((await warnings(x.h.sql)).filter((w) => w.kind !== "secrets-gone"))).not.toContain("attic");
  expect(await card(x)).toBe("");
  expect((await x.board.settings()).text).not.toContain("Attic");
}

test("[IH30][BD51] Retire machine with a vault copy not synced changes nothing and names what is left; once it synced, the machine is retired and its chats are marked to be archived with their history", async () => {
  const x = await twoMachines();
  await x.joined();
  await x.run(1);
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  // A turn runs on the attic, writing until it is stopped.
  x.a.engines.script({ steps: [{ text: "On it." }, { hang: true }] });
  x.h.discord.say(loft.place, "111", "A long job");
  expect(await x.until(async () => (await jobsOn(x.h.sql, "attic")) > 0)).toBe(true);
  // What is left unsynced is counted only once the attic writes nothing: no job runs there and none is let in.
  let counted: { running: number; admitted: boolean } | null = null;
  x.copies.unsynced = async (machine) => {
    const probe = await startJob(x.h.sql, { chat: loft.id, kind: "file", label: "probe", machine, at: x.h.t.clock.now() }, () => {});
    counted = { running: await jobsOn(x.h.sql, machine), admitted: probe !== null };
    return x.copies.left.get(machine) ?? 0;
  };
  x.copies.left.set("attic", 1);
  let answer: { text: string } | null = null;
  void x.board.post("/machines/retire", { machine: "attic" }).then((r) => { answer = r; });
  // The attic's chats stop the turn at their next tick, while the press waits.
  for (let i = 0; i < 20 && answer === null; i++) await x.run(1);
  const refused = answer as unknown as { text: string };
  expect(refused.text).toContain("Could not remove Attic: it still has 1 vault copy not synced");
  expect(counted as unknown).toEqual({ running: 0, admitted: false });
  // Refused, the attic takes work again: its next message is answered there.
  x.a.engines.script({ steps: [{ text: "Back to work." }] });
  const next = x.h.discord.say(loft.place, "111", "Still there?");
  expect(await x.until(async () => (await x.h.message(next.id))?.delivered_at != null)).toBe(true);
  expect((await x.h.sql`select state, login from machines where machine = 'attic'`)[0]).toEqual({ state: "joined", login: "hub_attic" });
  expect((await x.h.sql`select 1 from pg_roles where rolname = 'hub_attic'`).length).toBe(1);
  expect((await x.h.sql`select retired_gone_at from in_touch where machine = 'attic'`)[0].retired_gone_at).toBeNull();
  x.copies.left.set("attic", 2);
  expect((await x.board.post("/machines/retire", { machine: "attic" })).text).toContain("Could not remove Attic: it still has 2 vault copies not synced");
  // It syncs, and the press is taken.
  x.copies.left.set("attic", 0);
  const done = await x.board.post("/machines/retire", { machine: "attic" });
  expect(done.text).toContain("Attic has been removed. The Hub will no longer connect to it.");
  await gone(x);
  // The Loft chat it ran carries the mark its archive comes from (CT23); the chat itself and its history stay.
  expect((await x.h.sql`select count(*)::int as n from chats where id = ${loft.id}`)[0].n).toBe(1);
}, SLOW);

test("[IH30] two Retire presses at once run one after the other: the second reads the machine again once the first ends, and never counts while the first does", async () => {
  const x = await twoMachines();
  await x.joined();
  let calls = 0;
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  onDone(async () => release());
  // The first count waits until the test lets it go.
  x.copies.unsynced = async (machine) => {
    calls++;
    if (calls === 1) await held;
    return x.copies.left.get(machine) ?? 0;
  };
  const first = x.board.post("/machines/retire", { machine: "attic" });
  for (let i = 0; i < 300 && calls === 0; i++) await Bun.sleep(10);
  expect(calls).toBe(1);
  let answered = false;
  const second = x.board.post("/machines/retire", { machine: "attic" }).then((r) => { answered = true; return r; });
  await Bun.sleep(500);
  expect({ calls, answered }).toEqual({ calls: 1, answered: false });
  release();
  expect((await first).text).toContain("Attic has been removed. The Hub will no longer connect to it.");
  // The second found the machine retired already, so it counted nothing and changed nothing.
  await second;
  expect(calls).toBe(1);
  await gone(x);
}, SLOW);

test("[IH31] after a retire no warning names the machine, its login and key are gone, and no settings copy or update request goes to it", async () => {
  const x = await twoMachines();
  await x.joined();
  await x.run(1);
  const at = x.h.t.clock.now();
  await raiseWarning(x.h.sql, "attic", { kind: "tailscale-down", subject: "", what: { key: "tailscaleDownWhat", slots: { machine: "attic" } }, todo: { key: "tailscaleDownTodo", slots: { machine: "attic" } }, facts: [] }, at);
  await raiseWarning(x.h.sql, x.h.t.machine, { kind: "machine-gone", subject: "attic", what: { key: "secretGoneWhat", slots: { machine: "attic", secrets: "none" } }, todo: { key: "notRecorded" }, facts: [] }, at);
  await raiseWarning(x.h.sql, x.h.t.machine, { kind: "machine-gone", subject: "other", what: { key: "secretGoneWhat", slots: { machine: "pantry", secrets: "none" } }, todo: { key: "notRecorded" }, facts: [] }, at);
  expect((await warnings(x.h.sql)).length).toBe(3);
  const key = readFileSync(join(x.a.home.root, "key"), "utf8").trim();
  expect((await x.board.post("/machines/retire", { machine: "attic" })).text).toContain("Attic has been removed. The Hub will no longer connect to it.");
  // Only the warning naming another machine stays; the ones gone are in the history.
  expect((await warnings(x.h.sql)).map((w) => w.what.slots?.machine)).toEqual(["pantry"]);
  expect((await x.h.sql`select count(*)::int as n from history where what->>'key' = 'historyGone'`)[0].n).toBe(2);
  // Its key opens nothing any more.
  const status = await fetch(`http://127.0.0.1:${x.board.port}/join/status`, { method: "POST", headers: machineHeaders({ machine: "attic", key }), body: JSON.stringify({ machine: "attic", key }) });
  expect(await status.json()).toEqual({ state: "refused" });
  // A new settings version and an Update reach the main machine only.
  await x.board.post("/settings", { checkEvery: "30", version: readSettings(x.h.t.home.settings).version });
  await x.board.post("/machines/update", { version: "1.1.0" });
  await x.run(3);
  expect(readSettings(x.a.home.settings).settings.checkEvery).toBe(60);
  expect((await x.h.sql`select machine from updates` as { machine: string }[]).map((r) => r.machine)).toEqual([x.h.t.machine]);
  await gone(x);
}, SLOW);

test("[IH32][BD51] the main machine's card has no Retire machine button, and a retire pressed for it changes nothing", async () => {
  const x = await twoMachines();
  await x.joined();
  const page = await x.board.settings();
  const main = page.html.slice(page.html.indexOf(`<h3>${x.h.t.machine}</h3>`), page.html.indexOf("<h3>Attic</h3>"));
  expect(main).toContain("Main machine: runs the database, chat connections and the Board");
  expect(main).not.toContain("/machines/retire");
  expect(main).not.toContain("/machines/gone");
  expect(await card(x)).toContain("Remove machine");
  for (const action of ["retire", "gone", "gone-preview", "retire-gone"]) {
    expect((await x.board.post(`/machines/${action}`, { machine: x.h.t.machine })).status).toBe(404);
  }
  expect((await x.h.sql`select state from machines where machine = ${x.h.t.machine}`)[0].state).toBe("joined");
}, SLOW);

test("[IH33][BD51] a machine not seen for Gone after, or said to be gone, offers Retire as lost; its preview names its last sync; no changes nothing, yes retires it", async () => {
  const x = await twoMachines();
  await x.joined();
  await x.run(1);
  // Switched off for good: its chats stop beating.
  await x.atticServices.stop("chats");
  const now = x.h.t.clock.now().getTime();
  await x.h.sql`update in_touch set at = ${new Date(now - 6 * DAY)} where machine = 'attic'`;
  expect(await card(x)).not.toContain("Remove lost machine");
  expect((await x.board.post("/machines/gone-preview", { machine: "attic" })).status).toBe(404);
  expect((await x.board.post("/machines/retire-gone", { machine: "attic" })).status).toBe(404);
  // Gone after (7 days) has passed.
  const seen = new Date(now - 8 * DAY);
  await x.h.sql`update in_touch set at = ${seen} where machine = 'attic'`;
  x.copies.synced.set("attic", new Date(now - 9 * DAY));
  x.copies.left.set("attic", 3);
  expect(await card(x)).toContain("Remove lost machine");
  const preview = await x.board.post("/machines/gone-preview", { machine: "attic" });
  expect(preview.text).toContain("Attic was last seen 22 Nov 2026 at 09:00. Remove it as a lost machine? Its chats and history will be archived, and new ones can be opened. Changes not synced since 21 Nov 2026 at 09:00 will be lost Remove lost machine");
  // The preview alone changes nothing.
  expect((await x.h.sql`select state from machines where machine = 'attic'`)[0].state).toBe("joined");
  // Yes, though copies were not synced: what it had not synced is lost.
  const done = await x.board.post("/machines/retire-gone", { machine: "attic" });
  expect(done.text).toContain("Attic has been removed. The Hub will no longer connect to it.");
  expect((await x.h.sql`select retired_as from machines where machine = 'attic'`)[0].retired_as).toBe("gone");
  await gone(x);
}, SLOW);

test("[IH33] a person says a machine is gone: its card offers Retire as lost at once; Gone after is a setting of the Board, 7 days unless changed", async () => {
  const x = await twoMachines();
  await x.joined();
  await x.run(1);
  expect(await card(x)).toContain("This machine is lost or broken");
  expect((await x.board.post("/machines/gone", { machine: "attic" })).text).toContain("Attic is marked as lost. Its card offers Remove lost machine");
  expect(await card(x)).toContain("Remove lost machine");
  const preview = await x.board.post("/machines/gone-preview", { machine: "attic" });
  // It never synced: the preview says so, and names no time it did.
  expect(preview.text).toContain("Attic was last seen 30 Nov 2026 at 09:00. Remove it as a lost machine? Its chats and history will be archived, and new ones can be opened. Because it never synced, all data on it will be lost Remove lost machine");
  expect((await x.board.post("/machines/retire-gone", { machine: "attic" })).text).toContain("Attic has been removed. The Hub will no longer connect to it.");
  // Gone after is a setting on the Board, 7 days unless changed.
  expect(readSettings(x.h.t.home.settings).settings.goneAfter).toBe(7);
  expect((await x.board.settings()).text).toContain("Mark machine as lost after Days offline before a machine can use Remove lost machine Default: 7 days");
}, SLOW);

test("[IH31] the usage pass never recreates a retired machine's broken-login warning", async () => {
  const { usageLines } = await import("../logins/lines.ts");
  const x = await twoMachines();
  await x.joined();
  await x.services.stop("chats");
  await x.atticServices.stop("chats");
  await x.h.sql`insert into logins (provider, login, machine, state, failures) values ('claude-code', 'household', 'attic', 'broken', 2)
                on conflict (provider, login, machine) do update set state = 'broken', failures = 2`;
  const d = { sql: x.h.sql, home: x.h.t.home, machine: x.h.t.machine, clock: x.h.t.clock, apps: {} };
  await usageLines(d);
  expect((await warnings(x.h.sql)).some((w) => w.kind === "login-broken" && w.key.includes("attic"))).toBe(true);
  x.copies.left.set("attic", 0);
  await x.board.post("/machines/retire", { machine: "attic" });
  await usageLines(d);
  expect((await warnings(x.h.sql)).some((w) => w.kind === "login-broken" && w.key.includes("attic"))).toBe(false);
}, SLOW);


test("[IH31] retirement racing warning publication leaves no login warning naming the retired machine", async () => {
  const { usageLines } = await import("../logins/lines.ts");
  const { connect } = await import("../store/postgres.ts");
  const { ADMIN_LOGIN, machineLogin } = await import("../home.ts");
  const x = await twoMachines();
  await x.joined();
  await x.services.stop("chats");
  await x.atticServices.stop("chats");
  const admin = connect(x.h.t.home, ADMIN_LOGIN, undefined, 1);
  const publish = connect(x.h.t.home, machineLogin(x.h.t.machine), undefined, 1);
  onDone(async () => { await publish.close(); await admin.close(); });
  await x.h.sql`insert into logins (provider, login, machine, state) values ('claude-code', 'household', 'attic', 'broken')
                on conflict (provider, login, machine) do update set state = 'broken'`;
  // Hold the real warning INSERT, after its machine was read, using a database barrier rather than a code mock.
  await admin.unsafe(`create function hold_login_warning() returns trigger language plpgsql as $$
    begin if new.kind = 'login-broken' then perform pg_advisory_xact_lock(5437005); end if; return new; end $$`);
  await admin.unsafe(`create trigger hold_login_warning before insert on warnings for each row execute function hold_login_warning()`);
  await admin`select pg_advisory_lock(5437005)`;
  let released = false;
  const release = async () => { if (!released) { released = true; await admin`select pg_advisory_unlock(5437005)`; } };
  onDone(release);
  const pass = usageLines({ sql: publish, home: x.h.t.home, machine: x.h.t.machine, clock: x.h.t.clock, apps: {} });
  let held = false;
  for (let i = 0; i < 200 && !held; i++) {
    held = (await x.h.sql`select 1 from pg_locks where locktype = 'advisory' and objid = 5437005 and not granted`).length > 0;
    if (!held) await Bun.sleep(10);
  }
  expect(held).toBe(true);
  x.copies.left.set("attic", 0);
  let retired = false;
  const retirement = x.board.post("/machines/retire", { machine: "attic" }).then((r) => { retired = true; return r; });
  try {
    // Let retirement reach the machine row while the warning is held.
    for (let i = 0; i < 100 && !retired; i++) {
      if ((await x.h.sql`select 1 from pg_locks where not granted and locktype = 'transactionid'`).length) break;
      await Bun.sleep(10);
    }
  } finally { await release(); }
  await pass;
  expect((await retirement).text).toContain("Attic has been removed");
  expect((await x.h.sql`select state from machines where machine = 'attic'`)[0].state).toBe("retired");
  expect((await warnings(x.h.sql)).some((w) => w.kind === "login-broken" && w.key.includes("attic"))).toBe(false);
}, SLOW);

/** The lines each person's General got after post `after`, without Discord's small-text mark. */
async function generalLines(x: Household, after: number): Promise<string[]> {
  return (await x.h.sql`select p.text from posts p join chats c on c.id = p.chat where p.id > ${after} and c.general order by p.id` as { text: string }[]).map((p) => p.text.replace(/^-# /, ""));
}

for (const as of ["retired", "gone"] as const) test(`[IH30][CT23][IH14] Retire ${as === "retired" ? "machine" : "as gone"} on a machine that ran a chat: each person's General gets the line for how it was retired, naming the machine by its Board name`, async () => {
  const x = await twoMachines();
  await x.joined();
  await x.run(1);
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  x.a.engines.script({ steps: [{ text: "Done." }] });
  const m = x.h.discord.say(loft.place, "111", "Plan the garden");
  expect(await x.until(async () => (await x.h.message(m.id))?.delivered_at != null)).toBe(true);
  const before = Number((await x.h.sql`select coalesce(max(id), 0) as n from posts`)[0].n);
  x.copies.left.set("attic", 0);
  if (as === "gone") {
    await x.board.post("/machines/gone", { machine: "attic" });
    await x.board.post("/machines/retire-gone", { machine: "attic" });
  } else expect((await x.board.post("/machines/retire", { machine: "attic" })).text).toContain("Attic has been removed.");
  expect((await x.h.sql`select state from machines where machine = 'attic'`)[0].state).toBe("retired");
  expect(await x.until(async () => (await x.h.sql`select state from chats where id = ${loft.id}`)[0].state === "archived")).toBe(true);
  const lines = (await generalLines(x, before)).filter((l) => l.includes("Archived with history: Loft"));
  expect(lines).toEqual([as === "retired"
    ? "Attic was retired. Archived with history: Loft. You can open a new chat or reopen one."
    : "Attic was retired as lost, so the cut-off answers there count as over. Archived with history: Loft. You can open a new chat."]);
}, SLOW);

for (const reopened of [true, false]) test(`[IH30][AP15][SZ17] Undo of a save made on a machine since retired ends with a plain line, never Undoing... for good${reopened ? ", its chat reopened on the main machine" : ", its chat still archived"}`, async () => {
  const x = await twoMachines();
  await x.joined();
  await x.run(1);
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  const deps = { sql: x.h.sql, settingsFile: x.h.t.home.settings, clock: x.h.t.clock, programs: x.h.t.programs };
  // The save line a turn on the attic left: its Undo runs on the attic, where the save was made.
  const id = await ask(deps, { chat: Number(loft.id), person: x.mara.id, kind: "zone-undo", proposal: { machine: "attic", shows: "Garden saved, new, own notes.", commits: ["0123456789abcdef0123456789abcdef01234567"] } }, x.h.t.clock.now());
  await x.run(2);
  x.copies.left.set("attic", 0);
  expect((await x.board.post("/machines/retire", { machine: "attic" })).text).toContain("Attic has been removed.");
  expect(await x.until(async () => (await x.h.sql`select state from chats where id = ${loft.id}`)[0].state === "archived")).toBe(true);
  if (reopened) {
    await request(x.h.sql, { chat: Number(loft.id), kind: "reopen", person: x.mara.id, at: x.h.t.clock.now() });
    expect(await x.until(async () => (await x.h.sql`select state from chats where id = ${loft.id}`)[0].state === "open")).toBe(true);
  }
  const q = (await x.h.sql`select * from questions where id = ${id}`)[0] as QuestionRow;
  await decide(deps, id, Number(q.version), 0, x.mara.id, x.h.t.clock.now());
  expect(await x.until(async () => (await x.h.sql`select done_at from questions where id = ${id}`)[0].done_at != null)).toBe(true);
  const row = (await x.h.sql`select state, subject from questions where id = ${id}`)[0] as { state: string; subject: { failed?: string } };
  expect(row.state).toBe("failed");
  expect(row.subject.failed).toBe("it was made on Attic, which is retired, so it cannot be taken back");
}, SLOW);
