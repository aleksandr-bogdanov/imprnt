import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PinnedClock } from "../clock.ts";
import { runCheck } from "../check.ts";
import { ADMIN_LOGIN } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { gapCount, raiseWarning } from "../store/store.ts";
import { doneAll, onDone, testHome } from "../test-home.ts";
import { testBoard } from "./test-board.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll, 60_000);

async function ready() {
  const t = testHome();
  await t.installed();
  const b = await testBoard(t);
  await b.get("/"); await b.settle();
  return { t, b };
}

test("[X19] a local warning shows its own checked time beside a newer overall check", async () => {
  const { t, b } = await ready();
  const sql = connect(t.home, ADMIN_LOGIN); onDone(() => sql.close());
  await raiseWarning(sql, t.machine, { kind: "lost-message", subject: "example", what: { key: "lostWhat", slots: { kind: "A voice note", person: "Mara", chat: "kitchen", how: "lost" } }, todo: { key: "causeUnknown" }, facts: [] }, new Date("2026-11-29T08:13:00Z"));
  const text = (await b.get("/")).text;
  expect(text.split(line("warningsHeading"))[1]!.split(line("statusCutOffHeading"))[0]).toContain("29 Nov 2026");
  expect(text).toContain("30 Nov 2026");
}, 60_000);

test("[BD17][X19] a successful CLI check supersedes the Board's failed check", async () => {
  const { t, b } = await ready();
  const write = t.log.write;
  t.log.write = () => { throw new Error("invented log failure"); };
  await b.post("/check", {}); await b.settle();
  t.log.write = write;
  expect((await b.get("/")).text).toContain(line("checkDidNotFinish"));
  const later = await runCheck({ ...t, clock: new PinnedClock("2026-11-30T09:02:00Z") });
  expect(later.recorded).toBe(true);
  expect((await b.get("/")).text).not.toContain(line("checkDidNotFinish"));
}, 60_000);

test("[X03] Board and CLI gaps shown while the database is down are counted after both restart", async () => {
  const { t, b } = await ready();
  let sql = connect(t.home, ADMIN_LOGIN);
  const before = await gapCount(sql); await sql.close();
  await t.services.stop("database");
  // An unreadable setting supplies the same catalogued gap at both surfaces.
  writeFileSync(t.home.settings, "{");
  await b.post("/check", {}); await b.settle();
  const page = await b.get("/");
  expect(page.text).toContain("Board has no button");
  const pending = () => existsSync(join(t.home.root, "gaps")) ? readdirSync(join(t.home.root, "gaps")).reduce((n, file) => n + JSON.parse(readFileSync(join(t.home.root, "gaps", file), "utf8")).length, 0) : 0;
  const boardGaps = pending();
  expect(boardGaps).toBeGreaterThan(0);
  const cli = await t.cli(["check"]);
  expect(cli.code).toBe(1);
  expect(pending()).toBeGreaterThan(boardGaps);
  const expected = before + pending();
  await b.stop();
  await t.services.start("database");
  sql = connect(t.home, ADMIN_LOGIN); onDone(() => sql.close());
  const check = await runCheck(t);
  expect(check.recorded).toBe(true);
  // One settings gap on each surface; other outage gap lines count as well.
  const after = await gapCount(sql);
  expect(after).toBe(expected);
  await runCheck(t);
  expect(await gapCount(sql)).toBe(after);
}, 60_000);


test("[X03][X19][BD17] empty and unreadable gap batches are reported once per check without failing Check or Status", async () => {
  const { t, b } = await ready();
  const folder = join(t.home.root, "gaps");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "0000.json"), "");
  writeFileSync(join(folder, "0001.json"), "[]");
  chmodSync(join(folder, "0001.json"), 0);
  const events: string[] = [];
  const write = t.log.write;
  t.log.write = (level, key, slots) => { events.push(key); write(level, key, slots); };
  try {
    const check = await runCheck(t);
    expect(check.finished).toBe(true);
    expect(check.recorded).toBe(true);
    // Two unreadable batches are one line per check, and opening pages adds none.
    expect(events.filter((e) => e === "logGapUnreadable")).toHaveLength(1);
    const page = (await b.get("/")).text;
    expect(page).not.toMatch(lineLike("logCheckUnrecorded"));
    await b.settings(); await b.get("/"); await b.settle();
    expect(events.filter((e) => e === "logGapUnreadable")).toHaveLength(1);
    const cli = await t.cli(["check"]);
    expect(cli.code).not.toBe(2);
    // Failure to persist a new showing must also leave the page available.
    chmodSync(folder, 0o500);
    writeFileSync(t.home.settings, "{");
    expect((await b.get("/")).text).toMatch(lineLike("gapCount"));
  } finally { chmodSync(folder, 0o700); chmodSync(join(folder, "0001.json"), 0o600); }
}, 60_000);

test("[IH10][BD03][X30] machine routes refuse an unproven caller before any body and ordinary bodies stay bounded", async () => {
  const { t, b } = await ready();
  const { connect: socket } = await import("node:net");
  for (const path of ["/join", "/join/status", "/files", "/secrets/fetch", "/secrets/tool", "/secrets/signin", "/logins/code", "/backup/keys", "/backup/reading", "/backup/rejoin", "/git/zone/git-upload-pack", "/settings"]) {
    const peer = socket({ host: "127.0.0.1", port: b.port });
    const response = new Promise<string>((resolve, reject) => {
      let text = "";
      peer.on("data", bytes => { text += bytes.toString(); if (text.includes("\r\n")) resolve(text); });
      peer.on("error", reject);
    });
    try {
      await new Promise<void>(resolve => peer.once("connect", resolve));
      peer.write(`POST ${path} HTTP/1.1\r\nHost: 127.0.0.1:${b.port}\r\n${path === "/settings" ? "Origin: http://elsewhere.invalid\r\n" : ""}Content-Type: application/json\r\nContent-Length: 100\r\n\r\n`);
      // Deliberately never send the promised body: proof must precede its read.
      const answer = await Promise.race([response, Bun.sleep(2000).then(() => "no response")]);
      expect(answer).toContain(path.startsWith("/join") ? "200" : path.startsWith("/git/") ? "401" : "404");
    } finally { peer.destroy(); }
  }
  const base = `http://127.0.0.1:${b.port}`;
  const oversized = () => new ReadableStream<Uint8Array>({ start(c) { for (let n = 0; n < 20; n++) c.enqueue(new Uint8Array(64 * 1024)); c.close(); } });
  const r = await fetch(`${base}/settings`, { method: "POST", headers: { origin: base, "content-type": "application/x-www-form-urlencoded" }, body: oversized() });
  expect(r.status).toBe(413);
}, 60_000);


test("[X19][CO39] a refused Finish reports that action without claiming Stop or an idle chat", async () => {
  const { b } = await ready();
  const text = (await b.post("/councils/999999/finish", {})).text;
  expect(text).toContain(line("councilFinishNotStarted"));
  expect(text).not.toContain(line("jobStopNotSent"));
  expect(text).not.toContain(line("chatNothingRuns"));
}, 60_000);
