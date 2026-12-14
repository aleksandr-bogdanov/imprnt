import { FileChannel, fileSockets } from "./transfer.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone } from "../test-home.ts";
import { twoMachines } from "../machines/test-machines.ts";
import { joinedTo, writeJoined } from "../machines/joined.ts";
import { pulls } from "./files.ts";

afterEach(doneAll, 60_000);

releaseTest("[WK32][WK35][X25] a progressing worker file streams to disk beyond one minute and releases its report", async () => {
  const x = await twoMachines();
  await x.joined();
  // Stop the in-process services, not the underlying fake service flags: otherwise advancing
  // the clock starts a second pull that takes over the fixture's response controller.
  await x.services.stop("chats");
  await x.atticServices.stop("chats");
  expect(x.mainRuntime()).toBeNull();
  expect(x.attic.chats).toBeNull();
  const chat = await x.h.chat(x.mara.id, "discord", "Recipes");
  await x.h.sql`update chats set machine = 'attic' where id = ${chat.id}`;
  const [w] = await x.h.sql`insert into workers (chat, name, task, preset, model, machine, state, report, asked_at, ended_at)
    values (${chat.id}, 'recipes-moss', 'Make a file', 'test', 'test', ${x.h.t.machine}, 'done', 'Made it.', ${x.h.t.clock.now()}, ${x.h.t.clock.now()}) returning id`;
  await x.h.sql`insert into worker_files (worker, name, at_main) values (${w.id}, 'scan.bin', '/invented-source')`;
  let channel!: FileChannel;
  const server = Bun.serve<FileChannel>({ hostname: "127.0.0.1", port: 0,
    fetch(req, server) { if (server.upgrade(req, { data: new FileChannel(x.h.t.clock) })) return; return new Response(null, { status: 404 }); },
    websocket: { ...fileSockets,
      open(ws) { fileSockets.open!(ws); channel = ws.data; void channel.next().then(() => { channel.send(new Uint8Array([1])); }).catch(() => {}); },
    },
  });
  onDone(async () => { channel?.close(); server.stop(true); });
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: server.port! });
  const stop = new AbortController();
  const running = pulls({ signal: stop.signal, sql: x.h.sql, home: x.a.home, clock: x.h.t.clock, machine: "attic", work: x.a.work, apps: {} });
  const dir = join(x.a.home.files, String(chat.id));
  const written = (size = 1) => existsSync(dir) && readdirSync(dir, { recursive: true }).map(String).some((n) => n.endsWith("scan.bin") && readFileSync(join(dir, n)).length >= size);
  try {
    for (let i = 0; i < 200 && !written(); i++) await Bun.sleep(10);
    expect(written()).toBe(true);
    await Bun.sleep(15_000);
    for (const n of [2, 3, 4]) {
      x.h.t.clock.advance(40_000); await channel.next(); channel.send(new Uint8Array([n]));
      for (let i = 0; i < 200 && !written(n); i++) await Bun.sleep(10);
      expect(written(n)).toBe(true);
    }
    await channel.next(); channel.send("end");
    await running;
    const [f] = await x.h.sql`select placed, cause from worker_files where worker = ${w.id}`;
    expect(f.cause).toBeNull();
    expect([...readFileSync(f.placed)]).toEqual([1, 2, 3, 4]);
    expect((await x.h.sql`select reported from workers where id = ${w.id}`)[0].reported).toBe(true);
  } finally { stop.abort(); channel?.close(); await running; }
}, 60_000);
