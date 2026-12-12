import { afterEach, expect, test } from "bun:test";
import { readFileSync, symlinkSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone } from "../test-home.ts";
import { twoMachines } from "./test-machines.ts";
import { joinedTo, writeJoined } from "./joined.ts";
import { fileHere, copyAgain, dueCopies } from "./files.ts";
import { downloadsOf } from "../voice/media.ts";
import { readSettings } from "../settings/settings.ts";

afterEach(doneAll, 60_000);

async function ready() {
  const x = await twoMachines(); await x.joined();
  await x.services.stop("chats"); await x.atticServices.stop("chats");
  const chat = await x.h.chat(x.mara.id, "discord", "Plants");
  await x.h.sql`update chats set machine = 'attic' where id = ${chat.id}`;
  const [m] = await x.h.sql`insert into messages (chat, platform_id, person, kind, text, received_at) values (${chat.id}, 'plant', ${x.mara.id}, 'person', 'Look', ${x.h.t.clock.now()}) returning id`;
  const [f] = await x.h.sql`insert into files (message, ref, kind, name, path, saved_at) values (${m.id}, 'plant', 'file', 'plant.txt', '/invented/main/plant.txt', ${x.h.t.clock.now()}) returning *`;
  return { x, chat, f, d: { home: x.a.home, sql: x.h.sql, clock: x.h.t.clock, machine: "attic", apps: {} } };
}

const spin = async (ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 300 && !await ok(); i++) await Bun.sleep(10);
  expect(await ok()).toBe(true);
};

test("[MS30] an immediate copy failure retries during File wait and supplies the file to the waiting turn", async () => {
  const { x, chat, f, d } = await ready();
  let calls = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => ++calls === 1 ? new Response("down", { status: 500 }) : new Response("plant") });
  onDone(() => server.stop(true));
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: server.port! });
  const stop = new AbortController();
  let done = false;
  const result = fileHere(d, chat.id, f, stop.signal).finally(() => { done = true; });
  try {
    await spin(() => calls === 1); await Bun.sleep(30);
    expect(done).toBe(false);
    d.clock.advance(1000);
    await spin(() => done);
    const r = await result;
    expect("path" in r).toBe(true);
    if ("path" in r) expect(readFileSync(r.path, "utf8")).toBe("plant");
    expect(calls).toBe(2);
    expect((await d.sql`select copied_at from files where id = ${f.id}`)[0].copied_at).not.toBeNull();
  } finally { stop.abort(); await result; }
}, 60_000);

test("[VN16][VN18][VN19][VN35] a copy has its own download row, timed warning and once-only arrival", async () => {
  const { x, chat, f, d } = await ready();
  let works = false;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => works ? new Response("plant") : new Response("down", { status: 500 }) });
  onDone(() => server.stop(true));
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: server.port! });
  await d.sql`update files set told_missing = true where id = ${f.id}`;
  await copyAgain(d, { ...f, chat: chat.id });
  expect((await downloadsOf(d.sql, chat.id)).map(f => ({ tries: f.tries, cause: f.cause }))).toEqual([{ tries: 1, cause: "the other machine did not supply the file" }]);
  expect((await x.board.get(`/chats/${chat.id}`)).text).toContain("the other machine did not supply the file");
  d.clock.advance(readSettings(x.a.home.settings).settings.retryWindow * 3_600_000);
  await dueCopies(d);
  expect((await d.sql`select * from warnings where kind = 'lost-message'`).length).toBe(1);
  expect((await d.sql`select * from posts where kind = 'lineDownloadSlow'`).length).toBe(1);
  await dueCopies(d);
  expect((await d.sql`select * from posts where kind = 'lineDownloadSlow'`).length).toBe(1);
  await d.sql`delete from warnings where kind = 'lost-message'`;
  await copyAgain(d, { ...f, chat: chat.id });
  expect((await d.sql`select * from warnings where kind = 'lost-message'`).length).toBe(1);
  works = true;
  await copyAgain(d, { ...f, chat: chat.id });
  await copyAgain(d, { ...f, chat: chat.id });
  expect((await d.sql`select * from posts where kind = 'lineFileArrived'`).length).toBe(1);
  expect(await downloadsOf(d.sql, chat.id)).toEqual([]);
  expect((await d.sql`select * from warnings where kind = 'lost-message'`).length).toBe(0);
}, 60_000);

test("[MS30][X35] a main machine posting-only runtime never schedules added-machine arrivals", async () => {
  const { x, chat, f } = await ready();
  await x.h.sql`update chats set machine = ${x.h.t.machine} where id = ${chat.id}`;
  await x.h.sql`update files set told_missing = true where id = ${f.id}`;
  await x.h.start({ parts: { read: false, turns: false, post: true } });
  for (let i = 0; i < 3; i++) { x.h.t.clock.advance(1000); await x.h.chats!.idle(); }
  expect((await x.h.sql`select * from posts where kind = 'lineFileArrived'`).length).toBe(0);
  expect(await dueCopies({ home: x.h.t.home, sql: x.h.sql, clock: x.h.t.clock, machine: x.h.t.machine })).toEqual([]);
}, 60_000);

test("[MS30][CH17] stopping an added runtime ends a stalled background copy and its file job", async () => {
  const { x, f, d } = await ready();
  let release = () => {};
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => new URL(req.url).pathname === "/files" ? new Promise<Response>(resolve => { release = () => resolve(new Response("down", { status: 503 })); }) : new Response("down", { status: 503 }) });
  onDone(async () => { release(); await server.stop(true); });
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: server.port! });
  await d.sql`update messages set taken = true, answer = '' where id = ${f.message}`;
  await d.sql`update files set told_missing = true where id = ${f.id}`;
  await x.atticServices.start("chats");
  d.clock.advance(1000);
  await spin(async () => (await d.sql`select 1 from jobs where machine = 'attic' and kind = 'file' and stopped_at is null`).length > 0);
  let ended = false;
  const stopping = x.atticServices.stop("chats").then(() => { ended = true; });
  try {
    await spin(() => ended);
    expect((await d.sql`select 1 from jobs where machine = 'attic' and kind = 'file' and stopped_at is null`).length).toBe(0);
  } finally { release(); await server.stop(true); await stopping; }
}, 60_000);


test("[X03][VN18][VN35] a copy refused behind a link shows its safe cause on the Board and retry line", async () => {
  const { x, chat, f, d } = await ready();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("plant") });
  onDone(() => server.stop(true));
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: server.port! });
  mkdirSync(x.a.home.files, { recursive: true });
  symlinkSync(x.h.t.root, join(x.a.home.files, String(chat.id)));
  await d.sql`update files set told_missing = true where id = ${f.id}`;
  await copyAgain(d, { ...f, chat: chat.id });
  const page = (await x.board.get(`/chats/${chat.id}`)).text;
  expect(page).toContain("the destination is a link");
  expect(page).not.toContain(x.a.home.root);
  d.clock.advance(readSettings(x.a.home.settings).settings.retryWindow * 3_600_000);
  await dueCopies(d);
  const posts = JSON.stringify(await d.sql`select * from posts where kind = 'lineDownloadSlow'`);
  expect(posts).toContain("the destination is a link");
  expect(posts).not.toContain(x.a.home.root);
}, 60_000);
