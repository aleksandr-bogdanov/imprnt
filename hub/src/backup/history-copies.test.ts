import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { ADMIN_LOGIN, machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { textOf } from "../board/test-board.ts";
import { copyNow } from "./copy.ts";
import { backupTick } from "./loop.ts";
import { parseRecovery, readRecovery } from "./keys.ts";
import { archivedHistory, restoreWhole } from "./restore.ts";
import { backupRig, localRemote } from "./test-backup.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);
const SLOW = 240_000;
const CLOSE = { connection: "close" };

// Daily only: a whole restore from full copies is proven in restore.test.ts, and what this test adds is the same for both kinds.
for (const kind of ["daily"] as ("daily" | "full")[]) releaseTest(`[X25][BK16][BK35][BD57] select an older ${kind} copy for reading and whole restore after switching destinations`, async () => {
  const r = await backupRig();
  const { id: person, discord: chat } = await r.h.person("Mara Lind", { discord: "4242" });
  setting(r.h, { backupDaily: kind === "daily" ? "on" : "off", backupFull: kind === "full" ? "on" : "off", historyMessages: 1, oldHistory: "on" });
  const at = new Date(r.h.t.clock.now().getTime() - 91 * 86_400_000);
  const original = Number((await r.h.sql`insert into messages
    (chat, person, platform_id, text, answer, taken, received_at, acked_at, started_at, answered_at, delivered_at)
    values (${chat!.id}, ${person}, 'recipe', 'The old apple recipe', 'Bake it slowly', true, ${at}, ${at}, ${at}, ${at}, ${at}) returning id`)[0].id);
  await r.h.sql`insert into messages (chat, person, platform_id, text, received_at, outcome)
    values (${chat!.id}, ${person}, 'context', 'Later context', ${r.h.t.clock.now()}, 'stopped')`;
  await r.h.sql`update chats set harvested_to = ${original} where id = ${chat!.id}`;
  const copy = () => copyNow(r.deps, { manual: true });
  expect(await copy()).toMatchObject({ [kind]: "ok" });
  const first = (await r.h.sql`select * from backup_copies where archive = 'chats' and kind = ${kind} order by id desc limit 1`)[0];
  expect((await r.h.sql`select text from messages where id = ${original}`)[0].text).toBe("");
  r.h.t.clock.advance(86_400_000);
  expect(await copy()).toMatchObject({ [kind]: "ok" });
  const second = (await r.h.sql`select id from backup_copies where archive = 'chats' and kind = ${kind} order by id desc limit 1`)[0].id;
  expect((await archivedHistory(r.deps, Number(second)))!.some((x) => x.text === "The old apple recipe")).toBe(false);

  localRemote(r.h.t, "newdest", join(r.h.t.root, "new-destination"));
  expect((await r.board.post("/backup/setup", { destination: "newdest" }, CLOSE)).text).toContain(line("chatsSwitchingTo", { setup: "newdest" }));
  r.h.t.clock.advance(86_400_000);
  expect(await copy()).toMatchObject({ [kind]: "ok" });
  await backupTick(r.deps, { lastProbe: 0 });
  expect((await r.active()).name).toBe("newdest");
  const general = parseRecovery(readRecovery(r.h.t.home)!)!;
  expect(general.destinations).toContain("testdest:imprnt-hub-backup");
  expect(general.config).toContain("[testdest]");
  const page = await r.board.get("/backup", CLOSE);
  expect(page.html).toContain(`href="/backup?copy=${first.id}#restore"`);
  expect(page.text).toContain("at testdest");
  const selected = await r.board.get(`/backup?copy=${first.id}`, CLOSE);
  expect(selected.text).toContain(line("backupCopyRecovery"));
  expect((await r.board.get(`/backup?copy=${first.id}&history=1`, CLOSE)).text).toContain("The old apple recipe");
  expect((await r.board.post("/backup/recovery", { copy: "invalid" }, CLOSE)).text).toContain(line("backupRestoreGone"));
  const shown = await r.board.post("/backup/recovery", { copy: String(first.id) }, CLOSE);
  const encoded = shown.html.match(/<textarea[^>]*>([\s\S]*?)<\/textarea>/)?.[1];
  expect(encoded).toBeDefined();
  // Decode the textarea without flattening its significant newlines.
  const recovery = encoded!.split("\n").map(textOf).join("\n");
  expect(parseRecovery(recovery)?.copy).toMatchObject({ run: first.run, kind, remote: "testdest:imprnt-hub-backup" });
  expect(parseRecovery(recovery.replace(/^restore copy:.*$/m, "restore copy: invalid"))).toBeNull();
  // The generic recovery file still defaults to the newest copy, not this selection.
  expect(parseRecovery(readRecovery(r.h.t.home)!)!.copy).toBeUndefined();
  await r.board.stop();
  const whole = { home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" };
  if (kind === "daily") {
    // An unavailable explicit choice must fail rather than restore a newer copy with empty history.
    expect(await restoreWhole({ ...whole, copy: { ...parseRecovery(recovery)!.copy!, run: "missing-nc" } })).toMatchObject({ ok: false });
    expect(await restoreWhole(whole)).toMatchObject({ ok: true, at: new Date(first.made_at) });
  } else {
    const file = join(r.h.t.root, "selected-recovery.txt");
    writeFileSync(file, recovery);
    const result = await r.h.t.cliBeside(["restore", "--recovery", file]);
    expect(result.code).toBe(0);
  }
  const sql = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
  try {
    expect((await sql`select text, answer, moved_at from messages where id = ${original}`)[0])
      .toEqual({ text: "The old apple recipe", answer: "Bake it slowly", moved_at: null });
  } finally { await sql.close(); }
}, SLOW);

test("[X25] a backup stopped while it moves old history stops between batches and leaves the rest live", async () => {
  const r = await backupRig();
  const { id: person, discord: chat } = await r.h.person("Mara Lind", { discord: "4242" });
  setting(r.h, { historyMessages: 1, oldHistory: "on" });
  const at = new Date(r.h.t.clock.now().getTime() - 400 * 86_400_000);
  await r.h.sql`insert into messages (chat, person, platform_id, text, answer, received_at, acked_at, started_at, answered_at, delivered_at)
    select ${chat!.id}, ${person}, 'recipe-' || n, 'Recipe ' || n, 'Saved', ${at}, ${at}, ${at}, ${at}, ${at} from generate_series(1, 3001) n`;
  await r.h.sql`update chats set harvested_to = (select max(id) from messages)`;
  const admin = connect(r.h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    // Each batch's update of messages takes a while, so the move is still running when the stop comes.
    await admin.unsafe(`create function slow_history_batch() returns trigger language plpgsql as $$ begin perform pg_sleep(0.05); return null; end $$`);
    await admin.unsafe(`create trigger slow_history_batch before update on messages for each statement execute function slow_history_batch()`);
  } finally { await admin.close(); }
  const stop = new AbortController();
  const copying = copyNow(r.deps, { manual: true, signal: stop.signal });
  const watcher = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
  try {
    while ((await watcher`select count(*)::int as n from messages where moved_at is not null`)[0].n === 0) await Bun.sleep(5);
    stop.abort();
    const stopped = performance.now();
    await copying;
    expect(performance.now() - stopped).toBeLessThan(400);
    const moved = (await watcher`select count(*)::int as n from messages where moved_at is not null`)[0].n;
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThan(3_000);
  } finally { await watcher.close(); }
}, SLOW);
