import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect as netConnect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { writeJoined } from "../machines/joined.ts";
import { vaultPath } from "../home.ts";
import { keyPairs, syncedCopies } from "./copies.ts";
import { syncRig, type Rig } from "./test-sync.ts";
import { syncRun } from "./run.ts";

// The files sync over a slow line and over time: a transfer longer than a round carries on in the next one (SY17), the
// changes a run reports are the files that changed (SY23), and the main machine's reference keeps older versions for
// a time and the current ones for good (SY26). Each test drives the Hub's own sync through the git-annex fake, or the
// real git-annex when IMPRNT_HUB_REAL_ANNEX names it.

afterEach(doneAll, 60_000);
const SLOW = 300_000;
const DAY = 24 * 60 * 60_000;
const ok = (run: Awaited<ReturnType<typeof syncRun>>) => expect(run.copies.map((c) => [c.copy, c.state, c.unsent])).toEqual(run.copies.map((c) => [c.copy, "ok", false]));
const keyOf = (bytes: string | Uint8Array) => `SHA256-s${typeof bytes === "string" ? Buffer.byteLength(bytes) : bytes.length}--${createHash("sha256").update(bytes).digest("hex")}`;
const authOf = (t: { home: Parameters<typeof keyPairs>[0] }) => ({ authorization: keyPairs(t.home)[0]![1].slice("Authorization: ".length) });
const files = (dir: string): string[] => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort() : [];
const put = (dir: string, path: string, bytes: string | Uint8Array) => { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), bytes); };

/**
 * A line between a machine and the Board that counts the bytes each way and, past a cap, carries no more, as a slow
 * line would at the moment a round ends. The Board answers only requests named for its own address, so each request's
 * Host is the Board's: the line's port is picked with as many digits, so no length changes.
 */
async function slowLine(port: number) {
  const sent = { up: 0, down: 0 }, cap = { up: Infinity, down: Infinity };
  const sockets = new Set<Socket>();
  let host = Buffer.alloc(0);
  const board = Buffer.from(`Host: 127.0.0.1:${port}\r\n`);
  const pass = (from: Socket, to: Socket, way: "up" | "down") => from.on("data", (d: Buffer) => {
    if (way === "up") for (let at = d.indexOf(host); host.length && at >= 0; at = d.indexOf(host, at)) board.copy(d, at);
    // Past the cap the bytes go nowhere, and the line still sees the machine close its end, as a real one does.
    const room = Math.max(0, cap[way] - sent[way]);
    const part = d.length <= room ? d : d.subarray(0, room);
    sent[way] += part.length;
    if (part.length) to.write(part);
  });
  for (;;) {
    const server = createServer((machine) => {
      const board = netConnect({ host: "127.0.0.1", port });
      for (const s of [machine, board]) { sockets.add(s); s.on("error", () => {}); s.on("close", () => { machine.destroy(); board.destroy(); }); }
      pass(machine, board, "up"); pass(board, machine, "down");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const at = (server.address() as AddressInfo).port;
    if (String(at).length !== String(port).length) { server.close(); continue; }
    host = Buffer.from(`Host: 127.0.0.1:${at}\r\n`);
    return { port: at, sent, cap, close: () => { for (const s of sockets) s.destroy(); server.close(); } };
  }
}

/** An added machine that reaches the Board through `port`, with its copies made. */
async function addedVia(r: Rig, name: string, port: number) {
  const m = await r.added(name);
  writeJoined(m.t.home, { machine: name, main: "127.0.0.1", board: port });
  await syncedCopies(m.t.home, m.t.programs, r.h.t.clock, r.h.sql).fetchAll(name);
  return m;
}

/** The keys of `wanted` the main machine's reference of a vault's files does not hold, by its Board. */
async function lacking(r: Rig, t: { home: Parameters<typeof keyPairs>[0] }, person: number, wanted: string[]): Promise<string[]> {
  const reply = await fetch(`http://127.0.0.1:${r.board.port}/git/vault/${person}/annex/missing`, { method: "POST", headers: authOf(t), body: wanted.join("\n") });
  expect(reply.ok).toBe(true);
  return (await reply.text()).split("\n").filter(Boolean);
}

/** Runs a machine's sync until the line has carried `bytes` more one way, then ends the run, as the round's time limit does. */
async function cutOff(deps: Parameters<typeof syncRun>[0], line: Awaited<ReturnType<typeof slowLine>>, way: "up" | "down", bytes: number) {
  line.cap[way] = line.sent[way] + bytes;
  const stop = new AbortController();
  const round = syncRun({ ...deps, signal: stop.signal });
  for (let i = 0; i < 6000 && line.sent[way] < line.cap[way]; i++) await Bun.sleep(10);
  expect(line.sent[way]).toBe(line.cap[way]);
  // What the line carried reaches the other end before the run ends.
  await Bun.sleep(300);
  stop.abort();
  const run = await round;
  line.cap[way] = Infinity;
  return run;
}

releaseTest("[SY21][SY17] a file whose upload a round cuts off carries on where it stopped in the next round, and arrives whole", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const line = await slowLine(r.board.port);
  try {
    const attic = await addedVia(r, "attic", line.port);
    const film = randomBytes(8 << 20);
    put(join(vaultPath(attic.t.home, mara), "files"), "film.mov", film);
    expect((await cutOff(attic.deps, line, "up", 5 << 20)).copies.map((c) => c.state)).toEqual(["failed"]);
    const before = line.sent.up;
    ok(await syncRun(attic.deps));
    // Only what the cut-off round did not carry goes again: about 3 MiB of the 8, never the whole file.
    expect(line.sent.up - before).toBeLessThan(4 << 20);
    expect(await lacking(r, attic.t, mara, [keyOf(film)])).toEqual([]);
    ok(await syncRun(r.main));
    expect(readFileSync(join(r.vault(mara), "files/film.mov")).equals(film)).toBe(true);
  } finally { line.close(); }
}, SLOW);

releaseTest("[SY21][SY17] a file whose download a round cuts off carries on where it stopped in the next round, and arrives whole", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const line = await slowLine(r.board.port);
  try {
    const attic = await addedVia(r, "attic", line.port);
    const film = randomBytes(8 << 20);
    put(join(r.vault(mara), "files"), "film.mov", film);
    ok(await syncRun(r.main));
    expect((await cutOff(attic.deps, line, "down", 5 << 20)).copies.map((c) => c.state)).toEqual(["failed"]);
    const before = line.sent.down;
    ok(await syncRun(attic.deps));
    expect(line.sent.down - before).toBeLessThan(4 << 20);
    expect(readFileSync(join(vaultPath(attic.t.home, mara), "files/film.mov")).equals(film)).toBe(true);
  } finally { line.close(); }
}, SLOW);

releaseTest("[SY21][SY17] bytes a cut-off upload left that are not the key's are dropped when the file completes, and the next round sends it whole", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = [await addedVia(r, "attic", r.board.port)];
  const base = `http://127.0.0.1:${r.board.port}/git/vault/${mara}/annex`;
  const headers = authOf(attic.t);
  const doc = "the real bytes of the document";
  // Half a file of the wrong bytes waits at the main machine, as a machine that sent them and went away left it.
  expect((await fetch(`${base}/content?key=${keyOf(doc)}&from=0`, { method: "PUT", headers, body: "x".repeat(10) + "\u0000" })).status).toBe(409);
  expect(await (await fetch(`${base}/part?key=${keyOf(doc)}`, { headers })).text()).toBe("11");
  // The rest arrives, the whole is not the key's: refused, and nothing of it is kept.
  expect((await fetch(`${base}/content?key=${keyOf(doc)}&from=11`, { method: "PUT", headers, body: doc.slice(11) })).status).toBe(422);
  expect(await (await fetch(`${base}/part?key=${keyOf(doc)}`, { headers })).text()).toBe("0");
  // A send from the wrong place writes nothing and says where the main machine is.
  expect((await fetch(`${base}/content?key=${keyOf(doc)}&from=5`, { method: "PUT", headers, body: doc.slice(5) })).status).toBe(409);
  expect(await (await fetch(`${base}/part?key=${keyOf(doc)}`, { headers })).text()).toBe("0");
  put(join(vaultPath(attic.t.home, mara), "files"), "doc.pdf", doc);
  ok(await syncRun(attic.deps));
  expect(await lacking(r, attic.t, mara, [keyOf(doc)])).toEqual([]);
  // Asked from a byte on, the main machine sends the rest of a file it holds.
  const rest = await fetch(`${base}/content?key=${keyOf(doc)}`, { headers: { ...headers, range: "bytes=4-" } });
  expect([rest.status, await rest.text()]).toEqual([206, doc.slice(4)]);
}, SLOW);

releaseTest("[SY23][SY21] a run reports each file change it sent or took once: a removal and a rename taken count, and a new file sent counts once", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const attic = await addedVia(r, "attic", r.board.port);
  const home = join(r.vault(mara), "files"), away = join(vaultPath(attic.t.home, mara), "files");
  put(home, "a.pdf", "a"); put(home, "b.pdf", "b"); put(home, "c.pdf", "c");
  ok(await syncRun(r.main));
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", sent: 0, taken: 3 });
  rmSync(join(home, "a.pdf")); renameSync(join(home, "b.pdf"), join(home, "bee.pdf"));
  expect((await syncRun(r.main)).copies[0]).toMatchObject({ state: "ok", sent: 2, taken: 0 });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", sent: 0, taken: 2 });
  expect(files(away)).toEqual(["bee.pdf", "c.pdf"]);
  put(away, "d.pdf", "d");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", sent: 1, taken: 0 });
  rmSync(join(away, "c.pdf"));
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", sent: 1, taken: 0 });
  expect((await syncRun(r.main)).copies[0]).toMatchObject({ state: "ok", sent: 0, taken: 2 });
}, SLOW);

releaseTest("[SY26][SY21] the main machine keeps the current version of every file for good and an older one for 90 days from when it stopped being current, then drops it", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const attic = await addedVia(r, "attic", r.board.port);
  const home = join(r.vault(mara), "files");
  put(home, "doc.pdf", "doc v0"); put(home, "gone.pdf", "gone"); put(home, "back.pdf", "back"); put(home, "kept.pdf", "kept for good");
  ok(await syncRun(r.main));
  // Day 0: the document is replaced, two files are removed. Their versions stop being current now.
  rmSync(join(home, "doc.pdf")); put(home, "doc.pdf", "doc v1"); rmSync(join(home, "gone.pdf")); rmSync(join(home, "back.pdf"));
  ok(await syncRun(r.main));
  // The attic takes the changes, so no machine still holds an older version the reference might drop.
  r.h.t.clock.advance(60_000);
  ok(await syncRun(attic.deps));
  const all = ["doc v0", "doc v1", "gone", "back", "kept for good"].map(keyOf);
  r.h.t.clock.advance(89 * DAY);
  ok(await syncRun(r.main));
  expect(await lacking(r, attic.t, mara, all)).toEqual([]);
  // Day 89: a removed file comes back with the same bytes, so its version is current again; bytes arrive that no line
  // names yet, as a machine sends a file's bytes before its name.
  put(home, "back.pdf", "back");
  const base = `http://127.0.0.1:${r.board.port}/git/vault/${mara}/annex`;
  expect((await fetch(`${base}/content?key=${keyOf("early")}`, { method: "PUT", headers: authOf(attic.t), body: "early" })).status).toBe(204);
  ok(await syncRun(r.main));
  r.h.t.clock.advance(60_000);
  ok(await syncRun(attic.deps));
  r.h.t.clock.advance(2 * DAY);
  ok(await syncRun(r.main));
  expect(await lacking(r, attic.t, mara, [...all, keyOf("early")])).toEqual([keyOf("doc v0"), keyOf("gone")]);
  // Day 180: the bytes no line named are dropped 90 days after the main machine first found them, on day 89; the
  // current versions are kept, however old.
  r.h.t.clock.advance(87 * DAY);
  ok(await syncRun(r.main));
  expect(await lacking(r, attic.t, mara, [keyOf("early")])).toEqual([]);
  r.h.t.clock.advance(2 * DAY);
  ok(await syncRun(r.main));
  expect(await lacking(r, attic.t, mara, [...all, keyOf("early")])).toEqual([keyOf("doc v0"), keyOf("gone"), keyOf("early")]);
  ok(await syncRun(attic.deps));
  expect(files(join(vaultPath(attic.t.home, mara), "files"))).toEqual(["back.pdf", "doc.pdf", "kept.pdf"]);
  expect(readFileSync(join(vaultPath(attic.t.home, mara), "files/doc.pdf"), "utf8")).toBe("doc v1");
}, SLOW);

releaseTest("[SY26][SY21] an older version stays at the main machine until every added machine has synced since it stopped being current, so a machine away for longer brings nothing back", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const attic = await addedVia(r, "attic", r.board.port);
  const home = join(r.vault(mara), "files"), away = join(vaultPath(attic.t.home, mara), "files");
  put(home, "doc.pdf", "doc v0"); put(home, "gone.pdf", "gone");
  ok(await syncRun(r.main)); ok(await syncRun(attic.deps));
  // The attic goes away; the document is replaced and a file removed on the main machine.
  r.h.t.clock.advance(60_000);
  rmSync(join(home, "doc.pdf")); put(home, "doc.pdf", "doc v1"); rmSync(join(home, "gone.pdf"));
  ok(await syncRun(r.main));
  r.h.t.clock.advance(91 * DAY);
  ok(await syncRun(r.main));
  // 91 days old, but the attic still holds both and has not synced since: kept.
  expect(await lacking(r, attic.t, mara, ["doc v0", "gone"].map(keyOf))).toEqual([]);
  // The attic saved a new file while away; its first round takes the replacement and the removal and sends the new file.
  put(away, "trip.pdf", "trip");
  ok(await syncRun(attic.deps));
  r.h.t.clock.advance(60_000);
  ok(await syncRun(r.main));
  for (const dir of [home, away]) {
    expect(files(dir)).toEqual(["doc.pdf", "trip.pdf"]);
    expect(readFileSync(join(dir, "doc.pdf"), "utf8")).toBe("doc v1");
  }
  // Every added machine has synced since: the older versions go.
  expect(await lacking(r, attic.t, mara, ["doc v0", "gone", "doc v1", "trip"].map(keyOf))).toEqual(["doc v0", "gone"].map(keyOf));
}, SLOW);

releaseTest("[SY26][SY17] a part of a transfer that has not grown for 90 days is dropped at the main machine, and a part of a file a machine no longer wants is dropped there", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const attic = await addedVia(r, "attic", r.board.port);
  const base = `http://127.0.0.1:${r.board.port}/git/vault/${mara}/annex`, headers = authOf(attic.t);
  const part = async (k: string) => await (await fetch(`${base}/part?key=${k}`, { headers })).text();
  const big = "a file whose transfer never finished", stale = keyOf(big);
  expect((await fetch(`${base}/content?key=${stale}&from=0`, { method: "PUT", headers, body: big.slice(0, 10) })).status).toBe(409);
  put(join(r.vault(mara), "files"), "note.pdf", "note");
  ok(await syncRun(r.main));
  r.h.t.clock.advance(89 * DAY);
  ok(await syncRun(r.main));
  expect(await part(stale)).toBe("10");
  r.h.t.clock.advance(2 * DAY);
  ok(await syncRun(r.main));
  expect(await part(stale)).toBe("0");
  // On a machine, a part of a key no file of the line names any more goes at its next round.
  const parts = join(attic.t.home.root, "sync/annex/parts", `vault-${mara}.git`);
  mkdirSync(parts, { recursive: true }); writeFileSync(join(parts, stale), big.slice(0, 10));
  ok(await syncRun(attic.deps));
  expect(existsSync(join(parts, stale))).toBe(false);
}, SLOW);
