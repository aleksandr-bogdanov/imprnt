import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { mkdirSync, readFileSync, writeFileSync, ftruncateSync, openSync, closeSync, statSync } from "node:fs";
import { join } from "node:path";
import { deliver, pulls } from "./files.ts";
import { FILE_PIECE, type FileIO } from "./transfer.ts";
import type { WorkerRow } from "./workers.ts";
import { startJob, endJob } from "../chat/jobs.ts";
import { household, ownTurn, tool, until } from "../chat/test-lifecycle.ts";
import { testBoard } from "../board/test-board.ts";
import { doneAll, onDone } from "../test-home.ts";
import { twoMachines } from "../machines/test-machines.ts";
import { joinedTo, writeJoined } from "../machines/joined.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll, 60_000);

test("[WK22][WK33][BD52] a late job Stop reaches a worker back in Waiting and a second Stop reports that Stop was not sent", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Plants");
  const go = join(h.t.root, "refuse-now");
  h.script({ cases: [{ when: "You are worker", steps: [{ wait: go }] }], steps: [{ text: "ok" }] });
  await tool(await ownTurn(h, chat.id, mara.id), "hub_worker", { action: "start", task: "Refused" });
  const worker = async () => (await h.sql`select * from workers order by id`)[0];
  expect(await until(h, async () => (await worker())?.state === "working", 60)).toBe(true);
  const running = await worker();
  writeFileSync(go, JSON.stringify([{ refuse: { claude: "authentication_failed" } }]));
  expect(await until(h, async () => (await worker()).state === "waiting", 60)).toBe(true);
  const b = await testBoard(h.t);
  expect((await b.post(`/jobs/${running.job}/stop`, {})).text).toContain("Stopping now");
  expect((await worker()).state).toBe("stopped");
  const other = await startJob(h.sql, { chat: chat.id, kind: "file", label: "a file", machine: h.t.machine, at: h.t.clock.now() }, () => {});
  expect(other).not.toBeNull();
  const again = (await b.post(`/jobs/${running.job}/stop`, {})).text;
  expect(again).not.toContain("Stopping now");
  expect(again).toContain(line("jobStopNotSent"));
  expect(again).not.toContain(line("chatNothingRuns"));
  expect((await h.sql`select stopped_at from jobs where id = ${other!}`)[0].stopped_at).toBeNull();
  // Restart with no turn to end says so, never that the chat is idle while the file job runs.
  const restarted = (await b.post(`/chats/${chat.id}/restart`, {})).text;
  expect(restarted).toContain(line("chatNoTurn"));
  expect(restarted).not.toContain(line("chatNothingRuns"));
  await endJob(h.sql, other!, h.t.clock.now());
  expect((await h.sql`select text from messages where platform_id = ${`worker-${running.id}`}`)[0].text).toMatch(lineLike("workerStoppedBoard"));
}, 120_000);

releaseTest.each([16 * 1024 ** 2, 4 * 1024 ** 3 + 1])("[WK32][WK35][VN17] deliver and pulls bound bytes held behind a slow disk for %s bytes", async size => {
  const x = await twoMachines(); await x.joined();
  await x.services.stop("chats"); await x.atticServices.stop("chats");
  const chat = await x.h.chat(x.mara.id, "discord", "Plants");
  const [w] = await x.h.sql`insert into workers (chat, name, task, preset, model, machine, state, folder, report, asked_at, ended_at)
    values (${chat.id}, 'plants-moss', 'Make a file', 'test', 'test', 'attic', 'done', 'plants-moss', 'Made it.', ${x.h.t.clock.now()}, ${x.h.t.clock.now()}) returning *` as WorkerRow[];
  await x.h.sql`insert into worker_files (worker, name) values (${w!.id}, 'large.bin')`;
  const folder = join(x.a.work, "plants-moss", "output");
  mkdirSync(folder, { recursive: true });
  const source = join(folder, "large.bin");
  const fd = openSync(source, "wx"); ftruncateSync(fd, size); closeSync(fd);
  let read = 0, written = 0, peak = 0, writes = 0;
  class MeasuredFile extends Blob {
    constructor(private file: Blob) { super([]); }
    override get size() { return this.file.size; }
    override slice(start = 0, end = this.size) {
      read += Math.min(end, this.size) - start;
      peak = Math.max(peak, read - written);
      return this.file.slice(start, end);
    }
  }
  const io: FileIO = {
    open: path => new MeasuredFile(Bun.file(path)),
    async write(fd, bytes) {
      writes++;
      // A deliberately slow fake disk. Sparse writes let the real sender exercise >4 GiB without that disk space.
      if (size < 1024 ** 3 || writes % 128 === 0) await Bun.sleep(5);
      expect(bytes.byteLength).toBeLessThanOrEqual(FILE_PIECE);
      expect(read - written).toBeLessThanOrEqual(FILE_PIECE);
      expect(bytes[0]).toBe(0);
      written += bytes.length;
      ftruncateSync(fd, written);
    },
  };
  const board = await testBoard(x.h.t, { fileIO: io });
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: board.port });
  const d = { sql: x.h.sql, home: x.a.home, clock: x.h.t.clock, machine: "attic", work: x.a.work, apps: {}, fileIO: io };
  await deliver(d, w!);
  let [f] = await x.h.sql`select * from worker_files where worker = ${w!.id}`;
  expect(f.cause).toBeNull();
  expect(statSync(f.placed).size).toBe(size);
  expect(written).toBe(size); expect(read).toBe(size); expect(peak).toBeLessThanOrEqual(FILE_PIECE);
  await x.h.sql`update worker_files set at_main = placed, placed = null where id = ${f.id}`;
  await x.h.sql`update chats set machine = 'attic' where id = ${chat.id}`;
  read = written = peak = writes = 0;
  await pulls(d);
  [f] = await x.h.sql`select * from worker_files where worker = ${w!.id}`;
  expect(f.cause).toBeNull();
  expect(statSync(f.placed).size).toBe(size);
  expect(written).toBe(size); expect(read).toBe(size); expect(peak).toBeLessThanOrEqual(FILE_PIECE);
  expect((await x.h.sql`select reported from workers where id = ${w!.id}`)[0].reported).toBe(true);
  await board.stop();
}, 180_000);
