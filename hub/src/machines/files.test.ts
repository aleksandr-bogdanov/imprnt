import { line } from "../text/catalog.ts";
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { request } from "../chat/lifecycle.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { doneAll, onDone } from "../test-home.ts";
import { timeName } from "../voice/media.ts";
import { joinedTo, writeJoined } from "./joined.ts";
import { twoMachines, type Household } from "./test-machines.ts";

afterEach(doneAll, 60_000);

const SLOW = 180_000;

/** A chat of Mara's that runs on the attic. */
async function loftOnAttic(x: Household): Promise<{ id: number; place: string }> {
  const c = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${c.id}`;
  return { id: c.id, place: c.place };
}

/** Sends the attic's file requests to another server than the main machine's Board, as a Board restarting would answer. */
function boardFor(x: Household, port: number): void {
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: port });
}

/** A Board whose file answers fail, or never come. */
function fakeBoard(how: "fail" | "stall"): { port: number } {
  const waiting = new Set<() => void>();
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => how === "fail" ? new Response("down", { status: 500 }) : new Promise<Response>((resolve) => {
    waiting.add(() => resolve(new Response("down", { status: 503 })));
  }) });
  // End the held handlers too: closing their sockets alone does not settle Bun's pending fetch promises.
  onDone(async () => { for (const release of waiting) release(); await server.stop(true); });
  return { port: server.port! };
}

const delivered = (x: Household, id: string) => x.until(async () => (await x.h.message(id))?.delivered_at != null, 90);
const said = (x: Household, place: string) => x.h.discord.messages.filter((m) => m.channel_id === place).map((m) => m.content).join("\n");

test("[IH10][VN32] a file copied to the added machine keeps its own name there, in a folder of its chat, and Send a file sends it back under that name", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await loftOnAttic(x);
  x.a.engines.script({ steps: [{ text: "A fine plant." }] });
  const m = x.h.discord.say(loft.place, "111", "look", { files: [{ name: "plant.jpg", type: "image/jpeg", bytes: "the plant" }] });
  expect(await delivered(x, m.id)).toBe(true);
  const [f] = await x.h.sql`select copy_path from files`;
  expect(basename(f.copy_path)).toBe("plant.jpg");
  expect(dirname(dirname(f.copy_path))).toBe(join(x.a.home.files, String(loft.id)));
  expect(readFileSync(f.copy_path, "utf8")).toBe("the plant");
  x.a.engines.script({ steps: [{ call: { server: "hub", tool: "send_file", arguments: { path: f.copy_path } } }, { text: "Here it is." }] });
  const ask = x.h.discord.say(loft.place, "111", "send it back");
  expect(await delivered(x, ask.id)).toBe(true);
  expect(await x.until(() => x.h.discord.postedFiles(loft.place).length > 0)).toBe(true);
  expect(x.h.discord.postedFiles(loft.place).map((p) => p.name)).toEqual(["plant.jpg"]);
}, SLOW);

test("[IH10][VN32] the added machine writes a copy only inside its home: a files folder that is a link gets nothing, and a link at the copy's place is never followed", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await loftOnAttic(x);
  const outside = mkdtempSync(join(x.h.t.root, "outside-"));
  // The attic's files folder is a link to a folder outside its home: the copy is refused, and the message goes on.
  symlinkSync(outside, x.a.home.files);
  x.a.engines.script({ steps: [{ text: "Seen." }] });
  const m = x.h.discord.say(loft.place, "111", "look", { files: [{ name: "plant.jpg", type: "image/jpeg", bytes: "the plant" }] });
  expect(await x.until(async () => { const r = await x.h.message(m.id); return r?.delivered_at != null || r?.outcome != null; }, 90)).toBe(true);
  expect(readdirSync(outside)).toEqual([]);
  expect(await delivered(x, m.id)).toBe(true);
  expect(x.a.engines.calls()[0]!.stdin).toContain("[photo plant.jpg not downloaded yet. It comes with a later message.]");
  expect((await x.h.sql`select copy_path, told_missing from files`)[0]).toEqual({ copy_path: null, told_missing: true });
  // With a files folder of its own, every place the next copy could go holds a link to outside: none is followed.
  rmSync(x.a.home.files);
  const chat = join(x.a.home.files, String(loft.id));
  const now = x.h.t.clock.now().getTime();
  for (let s = 0; s < 120; s++) {
    mkdirSync(join(chat, timeName(new Date(now + s * 1000))), { recursive: true });
    symlinkSync(join(outside, `fern-${s}`), join(chat, timeName(new Date(now + s * 1000)), "fern.jpg"));
  }
  x.a.engines.script({ steps: [{ text: "A fern." }] });
  const fern = x.h.discord.say(loft.place, "111", "and this", { files: [{ name: "fern.jpg", type: "image/jpeg", bytes: "the fern" }] });
  expect(await delivered(x, fern.id)).toBe(true);
  expect(readdirSync(outside)).toEqual([]);
  const [f] = await x.h.sql`select copy_path from files where name = 'fern.jpg'`;
  expect(f.copy_path).toMatch(/-2\/fern\.jpg$/);
  expect(readFileSync(f.copy_path, "utf8")).toBe("the fern");
}, SLOW);

test("[IH10][PC30][MS30] Stop ends a turn whose copy stalls, and the turn ends stopped; a copy not made within the File wait lets its message go on, marked", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await loftOnAttic(x);
  boardFor(x, fakeBoard("stall").port);
  x.a.engines.script({ steps: [{ text: "A fine plant." }] });
  const m = x.h.discord.say(loft.place, "111", "look", { files: [{ name: "plant.jpg", type: "image/jpeg", bytes: "the plant" }] });
  expect(await x.until(async () => (await x.h.sql`select 1 from jobs where chat = ${loft.id} and kind = 'file' and stopped_at is null`).length > 0, 10)).toBe(true);
  expect((await x.board.post(`/chats/${loft.id}/stop`, {})).text).toContain("Stop was sent to the running turn.");
  expect(await x.until(async () => (await x.h.message(m.id))?.outcome === "stopped", 5)).toBe(true);
  expect((await x.h.sql`select count(*)::int as n from jobs where chat = ${loft.id} and stopped_at is null`)[0].n).toBe(0);
  expect(x.a.engines.calls()).toEqual([]);
  // Still stalled, the next message waits the File wait for its copy, then goes on without it, with one line.
  const next = x.h.discord.say(loft.place, "111", "and now?", { files: [{ name: "fern.jpg", type: "image/jpeg", bytes: "the fern" }] });
  expect(await x.until(async () => (await x.h.sql`select 1 from jobs where chat = ${loft.id} and kind = 'file' and stopped_at is null`).length > 0, 10)).toBe(true);
  expect(await x.until(async () => (await x.h.sql`select 1 from jobs where chat = ${loft.id} and kind = 'file' and stopped_at is null`).length === 0, 70)).toBe(true);
  expect(await delivered(x, next.id)).toBe(true);
  expect(x.a.engines.calls().at(-1)!.stdin).toContain("[photo fern.jpg not downloaded yet. It comes with a later message.]");
  expect(said(x, loft.place)).toContain("the photo has not downloaded yet, so your message went on without it. I keep trying.");
}, SLOW);

test("[IH10][MS30][VN16] a copy that failed is tried again in the background, and once here goes with the person's next message", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await loftOnAttic(x);
  const real = joinedTo(x.a.home)!.board;
  boardFor(x, fakeBoard("fail").port);
  x.a.engines.script({ steps: [{ text: "Not seen yet." }] });
  const m = x.h.discord.say(loft.place, "111", "look", { files: [{ name: "plant.jpg", type: "image/jpeg", bytes: "the plant" }] });
  expect(await delivered(x, m.id)).toBe(true);
  expect(x.a.engines.calls()[0]!.stdin).toContain("[photo plant.jpg not downloaded yet. It comes with a later message.]");
  const row = (await x.h.sql`select f.told_missing, f.copy_path, f.copy_cause, f.copy_next_try_at, w.platform_id from files f join messages w on w.id = f.missed_by`)[0];
  expect(row).toMatchObject({ told_missing: true, copy_path: null, platform_id: m.id });
  // The shown cause is the fixed line for a refusing machine, never the Board's own words (X03).
  expect(row.copy_cause).toBe(line("copyUnavailable"));
  expect(row.copy_next_try_at).not.toBeNull();
  expect(said(x, loft.place)).toContain("the photo has not downloaded yet, so your message went on without it. I keep trying.");
  // The Board answers again: the copy comes at its next try, and the person is told it goes with their next message.
  boardFor(x, real);
  expect(await x.until(async () => (await x.h.sql`select copy_path from files`)[0].copy_path !== null, 70)).toBe(true);
  expect(await x.until(() => said(x, loft.place).includes("the photo has arrived now. It goes to the chat with your next message."), 5)).toBe(true);
  const [f] = await x.h.sql`select id, copy_path from files`;
  x.a.engines.script({ steps: [{ text: "Now I see it." }] });
  const next = x.h.discord.say(loft.place, "111", "and now?");
  expect(await delivered(x, next.id)).toBe(true);
  expect(x.a.engines.calls().at(-1)!.stdin).toContain(`[photo plant.jpg from an earlier message, downloaded late: ${f.copy_path}]`);
  expect((await x.h.sql`select w.platform_id from files f join messages w on w.id = f.went_with where f.id = ${f.id}`)[0].platform_id).toBe(next.id);
}, SLOW);

test("[IH10][VN33][CH23] the delete setting removes the added machine's copy before the file counts as deleted, and a chat's delete removes its copies there", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await loftOnAttic(x);
  const saved = saveSettings(x.h.t.home.settings, { deleteAfter: "1" }, readSettings(x.h.t.home.settings).version);
  expect(saved.ok).toBe(true);
  expect(await x.until(() => readSettings(x.a.home.settings).settings.deleteAfter === 1, 5)).toBe(true);
  x.a.engines.script({ steps: [{ text: "A fine plant." }] });
  const m = x.h.discord.say(loft.place, "111", "look", { files: [{ name: "plant.jpg", type: "image/jpeg", bytes: "the plant" }] });
  expect(await delivered(x, m.id)).toBe(true);
  const [f] = await x.h.sql`select path, copy_path from files`;
  // While the attic is down its copy stays, and so the main machine keeps the file as not deleted.
  await x.atticServices.stop("chats");
  x.h.t.clock.advance(2 * 86_400_000);
  await x.run(3);
  expect((await x.h.sql`select deleted_at from files`)[0].deleted_at).toBeNull();
  expect(existsSync(f.path)).toBe(true);
  await x.atticServices.start("chats");
  expect(await x.until(async () => (await x.h.sql`select deleted_at from files`)[0].deleted_at !== null, 5)).toBe(true);
  expect(existsSync(f.copy_path)).toBe(false);
  expect(existsSync(f.path)).toBe(false);
  // A chat's delete removes its copies on the attic too, before it counts as done.
  x.a.engines.script({ steps: [{ text: "A fern." }] });
  const fern = x.h.discord.say(loft.place, "111", "and this", { files: [{ name: "fern.jpg", type: "image/jpeg", bytes: "the fern" }] });
  expect(await delivered(x, fern.id)).toBe(true);
  const [c] = await x.h.sql`select copy_path from files where name = 'fern.jpg'`;
  expect(existsSync(c.copy_path)).toBe(true);
  await request(x.h.sql, { chat: loft.id, kind: "delete", person: x.mara.id, at: x.h.t.clock.now() });
  expect(await x.until(async () => (await x.h.sql`select 1 from chats where id = ${loft.id}`).length === 0, 30)).toBe(true);
  expect(existsSync(join(x.a.home.files, String(loft.id)))).toBe(false);
}, SLOW);

test("[IH10][MS30] a file the main machine saves late, for a chat on the added machine, is copied there by itself: one line says it arrived, and it goes with the next message", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await loftOnAttic(x);
  x.a.engines.script({ steps: [{ text: "Not here yet." }] });
  const m = x.h.discord.say(loft.place, "111", "look", { files: [{ name: "plant.jpg", type: "image/jpeg", bytes: "the plant" }] });
  let release = () => {};
  x.h.discord.holdFile(m.attachments[0]!.id, new Promise<void>((r) => { release = r; }));
  onDone(async () => release());
  // The main machine's download is held past the File wait: the message goes on without it, on the attic.
  for (let i = 0; i < 70 && (await x.h.message(m.id))?.acked_at == null; i++) {
    await x.h.run(1, ["turn", "file"]);
    await x.attic.chats?.idle(["turn"]);
    await Bun.sleep(20);
  }
  expect(x.a.engines.calls()[0]!.stdin).toContain("[photo plant.jpg not downloaded yet. It comes with a later message.]");
  release();
  expect(await x.until(async () => (await x.h.sql`select copy_path from files`)[0].copy_path !== null, 10)).toBe(true);
  const arrived = "the photo has arrived now. It goes to the chat with your next message.";
  expect(await x.until(() => said(x, loft.place).includes(arrived), 5)).toBe(true);
  await x.run(3);
  expect(said(x, loft.place).split(arrived).length - 1).toBe(1);
  const [f] = await x.h.sql`select copy_path from files`;
  x.a.engines.script({ steps: [{ text: "Now I see it." }] });
  const next = x.h.discord.say(loft.place, "111", "and now?");
  expect(await delivered(x, next.id)).toBe(true);
  expect(x.a.engines.calls().at(-1)!.stdin).toContain(`[photo plant.jpg from an earlier message, downloaded late: ${f.copy_path}]`);
}, SLOW);
