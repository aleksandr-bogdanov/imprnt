import { afterEach, expect, test } from "bun:test";
import { closeSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_LOGIN, writeInHome } from "./home.ts";
import { LOG_BYTES, retainLogs } from "./log-retention.ts";
import { fileLog } from "./log.ts";
import { superPass } from "./repair/runtime.ts";
import { rigOf } from "./repair/test-repair.ts";
import { connect } from "./store/postgres.ts";
import { HISTORY_PAGE, history } from "./store/store.ts";
import { doneAll, onDone, testHome } from "./test-home.ts";
import { testBoard } from "./board/test-board.ts";

const DAY = 86_400_000;
afterEach(doneAll, 60_000);

test("[X25] the supervisor rotates every Hub and service log at 30 days or 100 MB, oldest first, with output handles open", async () => {
  const t = testHome();
  await t.install();
  const now = t.clock.now().getTime();
  const sparse = (file: string, size: number) => {
    writeInHome(t.home, file, "");
    const fd = openSync(file, "r+");
    try { ftruncateSync(fd, size); } finally { closeSync(fd); }
  };
  const descriptors: number[] = [];
  try {
    for (const name of ["hub", "database", "board", "chats", "repair", "update"]) {
      const log = join(t.home.logs, `${name}.log`);
      sparse(log, 20_000_000);
      writeInHome(t.home, `${log}.since`, String(now - DAY));
      sparse(`${log}.${now - 31 * DAY}.old.rotated`, 1_000_000);
      sparse(`${log}.${now - 20 * DAY}.older.rotated`, 40_000_000);
      sparse(`${log}.${now - 10 * DAY}.newer.rotated`, 50_000_000);
      descriptors.push(openSync(log, "a"));
    }
    // Even an unavailable database must not disable local log retention.
    await superPass({ ...t, db: async () => null }, { since: t.clock.now(), checkedAt: t.clock.now(), dbTries: [], slow: null });
    for (const [i, name] of ["hub", "database", "board", "chats", "repair", "update"].entries()) {
      const files = readdirSync(t.home.logs).filter(f => f.startsWith(`${name}.log`) && !f.endsWith(".since"));
      expect(files.some(f => f.includes(".old.rotated"))).toBe(false);
      expect(files.some(f => f.includes(".older.rotated"))).toBe(false);
      expect(files.some(f => f.includes(".newer.rotated"))).toBe(true);
      expect(files.reduce((sum, f) => sum + statSync(join(t.home.logs, f)).size, 0)).toBeLessThanOrEqual(LOG_BYTES);
      const log = join(t.home.logs, `${name}.log`);
      expect(statSync(log).size).toBe(0);
      writeSync(descriptors[i]!, "still writing\n");
      expect(readFileSync(log, "utf8")).toBe("still writing\n");
    }
    // Quiet logs and their oldest pieces expire too, without needing another output line.
    t.clock.advance(31 * DAY);
    await superPass({ ...t, db: async () => null }, { since: t.clock.now(), checkedAt: t.clock.now(), dbTries: [], slow: null });
    expect(readdirSync(t.home.logs).filter(f => f.endsWith(".rotated"))).toEqual([]);
    for (const name of ["hub", "database", "board", "chats", "repair", "update"]) expect(statSync(join(t.home.logs, `${name}.log`)).size).toBe(0);
  } finally { for (const fd of descriptors) closeSync(fd); }
}, 60_000);

test("[X25][X42] log writing and retention refuse linked logs, archives and metadata", () => {
  for (const name of ["hub.log", "hub.log.since", "hub.log.1.old.rotated"]) {
    const t = testHome();
    mkdirSync(t.home.logs, { recursive: true });
    const target = join(t.fakeHome, "untouched");
    writeFileSync(target, "keep this");
    symlinkSync(target, join(t.home.logs, name));
    if (name === "hub.log") expect(() => fileLog(t.home, t.clock).write("info", "logCheckStarted")).toThrow();
    expect(() => retainLogs(t.home, t.clock.now())).toThrow();
    expect(readFileSync(target, "utf8")).toBe("keep this");
  }
});

test("[X25] the supervisor expires Board history at 90 days and Status pages tied timestamps without skips", async () => {
  const t = testHome();
  await t.install();
  const sql = connect(t.home, ADMIN_LOGIN);
  onDone(() => sql.close());
  const b = await testBoard(t);
  await b.get("/"); await b.settle();
  const at = new Date(t.clock.now().getTime() + 60_000);
  await sql`delete from history`;
  for (let n = 1; n <= 126; n++) await sql`insert into history (at, level, what) values (${at}::timestamptz + interval '123 microseconds', 'info', ${{ key: "logStepFailed", slots: { reason: `entry-${n}-end` } }})`;
  const cutoff = new Date(t.clock.now().getTime() - 90 * DAY);
  await sql`insert into history (at, level, what) values (${new Date(cutoff.getTime() - 1)}, 'info', ${{ key: "logStepFailed", slots: { reason: "expired-entry" } }}), (${cutoff}, 'info', ${{ key: "logStepFailed", slots: { reason: "boundary-entry" } }})`;
  expect(await history(sql, t.clock.now())).toHaveLength(HISTORY_PAGE + 1);
  const r = rigOf(t, sql);
  await r.pass();
  expect((await sql`select 1 from history where at < ${cutoff}`).length).toBe(0);
  expect((await sql`select 1 from history where at = ${cutoff}`).length).toBe(1);
  let page = await b.get("/");
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) {
    const entries = page.text.match(/entry-\d+-end/g) ?? [];
    expect(entries.length).toBeLessThanOrEqual(HISTORY_PAGE);
    seen.push(...entries);
    expect(page.text).not.toContain("expired-entry");
    const next = page.html.match(/href="(\/\?history=[^"]+)"/)?.[1];
    if (!next) break;
    // A concurrent insert cannot shift a cursor or repeat the previous page.
    if (i === 0) await sql`insert into history (at, level, what) values (${at}::timestamptz + interval '123 microseconds', 'info', ${{ key: "logStepFailed", slots: { reason: "new-entry" } }})`;
    page = await b.get(next);
  }
  expect(seen).toEqual(Array.from({ length: 126 }, (_, i) => `entry-${126 - i}-end`));
  expect(page.text).toContain("boundary-entry");
}, 60_000);
