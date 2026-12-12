import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeChat } from "../chat/jobs.ts";
import { chatHome, setting, type ChatHome } from "../chat/test-chats.ts";
import { doneAll } from "../test-home.ts";
import { imageSize, partsOf, sendFileTool } from "./send.ts";
import { makeImage } from "./test-voice.ts";

afterEach(doneAll);

const SLOW = 120_000;
const sendFile = (path: string) => ({ call: { server: "hub", tool: "send_file", arguments: { path } } });

/** The start of a PNG file of this size: its signature and its IHDR chunk, which is where its size is read. */
function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const v = new DataView(b.buffer);
  v.setUint32(16, width);
  v.setUint32(20, height);
  return b;
}

test("[VN26] ask a chat to send a photo you sent it earlier: the file is stored with its answer before it is posted, tried again like any answer, and arrives as a picture attached to the answer", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  h.script({ steps: [{ text: "a nice fern" }] });
  await h.start();
  h.telegram.say(501, 501, "my fern", { photo: true, bytes: png(1280, 960) });
  await h.run(4);
  const [f] = await h.sql`select path from files`;
  h.script({ steps: [sendFile(f.path), { text: "here it is" }] });
  h.telegram.failMethods.add("sendPhoto");
  const ask = h.telegram.say(501, 501, "send me the fern photo again");
  await h.run(5);
  // Stored with the answer, before any post of it landed.
  const [up] = await h.sql`select u.*, m.platform_id from uploads u join messages m on m.id = u.message`;
  expect(up.platform_id).toBe(String(ask.message_id));
  expect(up.photo).toBe(true);
  expect(h.telegram.sent.some((x) => x.photo)).toBe(false);
  expect((await h.message(String(ask.message_id))).delivered_at).toBeNull();
  h.telegram.failMethods.delete("sendPhoto");
  await h.run(40);
  const photo = h.telegram.sent.find((x) => x.photo)!;
  expect(photo.photo!.name).toBe(f.path.split("/").at(-1));
  expect(Buffer.from((photo.photo as any).bytes).equals(readFileSync(f.path))).toBe(true);
  // The status cards post beside the answers on their own schedule (PC09): the answer's own parts are what is in order.
  const cards = new Set((await h.sql`select platform_id from cards where platform_id is not null`).map((c: { platform_id: string }) => String(c.platform_id)));
  const texts = h.telegram.sent.filter((x) => x.chat === "501" && !cards.has(String(x.message_id))).map((x) => (x.photo ? "[photo]" : x.text));
  expect(texts.slice(-2)).toEqual(["here it is", "[photo]"]);
  expect((await h.message(String(ask.message_id))).delivered_at).not.toBeNull();
}, SLOW);

test("[VN26] a file the agent made in its own folder goes out as an attachment; a path outside the chat's own folders is refused with its error and nothing is sent", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ write: "report.pdf" }, sendFile("report.pdf"), sendFile("/etc/hosts"), { text: "done" }] });
  await h.start();
  h.discord.say(dc!.place, "111", "make me the report");
  await h.run(5);
  expect(h.discord.postedFiles(dc!.place).map((x) => [x.name, x.text])).toEqual([["report.pdf", "written by the engine\n"]]);
  expect((await h.sql`select name from uploads`).map((r: any) => r.name)).toEqual(["report.pdf"]);
  // What the tool told the agent, as the engine reported it.
  const told = JSON.stringify((await h.sql`select reported from cards`)[0].reported);
  expect(told).toContain("report.pdf is stored and goes out with your answer.");
  expect(told).toContain("That file is not in this chat's own folders, so it was not sent [SEND_OUTSIDE].");
}, SLOW);

test("[VN28] a file too big for the platform is sent as an archive in parts, each under the limit, with a line that says how to join them", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const folder = join(h.t.home.files, String(dc!.id), "kept");
  mkdirSync(folder, { recursive: true });
  const big = new Uint8Array(41 * 1024 * 1024).map((_, i) => (i * 31) % 251);
  writeFileSync(join(folder, "holiday.mov"), big);
  h.script({ steps: [sendFile(join(folder, "holiday.mov")), { text: "the film" }] });
  await h.start();
  h.discord.say(dc!.place, "111", "send the holiday film");
  await h.run(8);
  const parts = h.discord.messages.filter((m) => m.channel_id === dc!.place && m.posted).flatMap((m) => m.posted!.map((p) => ({ ...p, caption: m.content, bytes: (p as any).bytes as Uint8Array })));
  expect(parts.map((p) => p.name)).toEqual(["holiday.mov.zip.001", "holiday.mov.zip.002", "holiday.mov.zip.003"]);
  for (const p of parts) expect(p.bytes.length).toBeLessThanOrEqual(20 * 1024 * 1024);
  expect(parts.map((p) => p.caption)).toEqual(["-# holiday.mov is 41 MB, more than Discord takes, so it comes in 3 parts. Open the first part to join them.", "", ""]);
  // Joined in order, the parts are a ZIP that holds the file as it was.
  const dir = mkdtempSync("/tmp/imprnt-zip-");
  try {
    writeFileSync(join(dir, "joined.zip"), Buffer.concat(parts.map((p) => p.bytes)));
    const r = Bun.spawnSync(["/usr/bin/unzip", "-p", join(dir, "joined.zip"), "holiday.mov"], { stdout: "pipe", stderr: "pipe" });
    expect(r.exitCode).toBe(0);
    expect(Buffer.from(r.stdout).equals(Buffer.from(big))).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, SLOW);

test("[VN26] only the chat's own folders as the Hub made them: a chat folder that is a link to another chat's, and a stored file that became a link, are refused and nothing is stored", async () => {
  const h = await chatHome();
  const { telegram: mara } = await h.person("Mara Lind", { telegram: 501 });
  const { telegram: jon } = await h.person("Jon Lind", { telegram: 502 });
  // Jon's chat holds a file; Mara's chat folder is a link to it.
  const jons = join(h.t.home.files, String(jon!.id), "kept");
  mkdirSync(jons, { recursive: true });
  writeFileSync(join(jons, "secret.txt"), "jon's");
  symlinkSync(join(h.t.home.files, String(jon!.id)), join(h.t.home.files, String(mara!.id)));
  const [m] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at) values (${mara!.id}, 'ask-1', ${mara!.id}, 'person', 'send it', ${h.t.clock.now()}) returning id`;
  const ctx = { home: h.t.home, chat: mara!.id, message: m.id, folder: null, clock: h.t.clock };
  const text = (r: Record<string, unknown>) => (r.content as { text: string }[])[0]!.text;
  expect(text(await sendFileTool(ctx, { path: join(h.t.home.files, String(mara!.id), "kept", "secret.txt") }))).toBe("That file is not in this chat's own folders, so it was not sent [SEND_OUTSIDE].");
  // A voice note Mara sent, stored in her own folder, whose file is now a link to Jon's.
  const voice = join(h.t.home.people, String(mara!.id), "voice", "note.ogg");
  mkdirSync(join(voice, ".."), { recursive: true });
  writeFileSync(voice, "audio");
  await h.sql`insert into files (message, ref, kind, name, path, saved_at) values (${m.id}, 'r1', 'voice', 'note.ogg', ${voice}, ${h.t.clock.now()})`;
  expect(text(await sendFileTool(ctx, { path: voice }))).toBe("note.ogg is stored and goes out with your answer.");
  rmSync(voice);
  symlinkSync(join(jons, "secret.txt"), voice);
  expect(text(await sendFileTool(ctx, { path: voice }))).toBe("That file is not in this chat's own folders, so it was not sent [SEND_OUTSIDE].");
  expect((await h.sql`select name from uploads`).map((r: any) => r.name)).toEqual(["note.ogg"]);
}, SLOW);

test("[VN26] a Telegram picture outside sendPhoto's limits, its width and height over 10000 together or one over 20 times the other, or one whose size cannot be read, goes as a document with its bytes as they are", () => {
  const at = new Date("2026-11-30T09:00:00Z");
  const one = (platform: "telegram" | "discord", name: string, bytes: Uint8Array) => partsOf(platform, name, bytes, at)[0]!;
  expect(one("telegram", "fern.png", png(1280, 960)).photo).toBe(true);
  for (const [w, h] of [[9000, 1001], [2100, 100], [100, 2100]] as const) {
    const bytes = png(w, h);
    const part = one("telegram", "wide.png", bytes);
    expect([part.photo, part.name, part.bytes]).toEqual([false, "wide.png", bytes]);
  }
  expect(one("telegram", "fern.jpg", new TextEncoder().encode("no header")).photo).toBe(false);
  // The size is read from real pictures, as ffmpeg makes them.
  for (const ext of ["jpg", "png", "gif"] as const) expect(imageSize(makeImage(300, 120, ext))).toEqual({ width: 300, height: 120 });
  expect(one("telegram", "tall.jpg", makeImage(64, 1300, "jpg")).photo).toBe(false);
  expect(one("telegram", "fern.jpg", makeImage(640, 480, "jpg")).photo).toBe(true);
  // Discord shows any picture attachment as the picture: its limits are its upload's.
  expect(one("discord", "wide.png", png(2100, 100)).photo).toBe(true);
});

test("[MS31][VN26] a reply to a file the chat sent carries that file: the agent gets the reply's words and the file's place, with its bytes as they were sent", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ write: "report.pdf" }, sendFile("report.pdf"), { text: "here" }] });
  await h.start();
  h.discord.say(dc!.place, "111", "make me the report");
  await h.run(5);
  const posted = h.discord.messages.find((m) => m.channel_id === dc!.place && m.posted)!;
  h.script({ steps: [{ text: "it is the report" }] });
  h.discord.say(dc!.place, "111", "what is in this one?", { replyTo: posted.id });
  await h.run(4);
  const [f] = await h.sql`select f.path, f.name from files f join messages m on m.id = f.message where m.kind = 'replied'`;
  expect(f.name).toBe("report.pdf");
  expect(readFileSync(f.path, "utf8")).toBe("written by the engine\n");
  const prompt = h.t.engines.calls().at(-1)!.stdin;
  expect(prompt).toContain(`[file report.pdf: ${f.path}]`);
  expect(prompt).toContain("what is in this one?");
}, SLOW);

/**
 * A Discord chat whose agent sent report.pdf, with the chat's folder for received files a link out of the Hub's home,
 * and a reply to that post read: its file's first save has failed.
 */
async function replyFailsOnce(): Promise<{ h: ChatHome; chat: number; outside: string; files: string }> {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { fileWait: 600, retryWait: 1 });
  h.script({ steps: [{ write: "report.pdf" }, sendFile("report.pdf"), { text: "here" }] });
  await h.start();
  h.discord.say(dc!.place, "111", "make me the report");
  await h.run(5);
  const posted = h.discord.messages.find((m) => m.channel_id === dc!.place && m.posted)!;
  const outside = mkdtempSync(join(h.t.root, "elsewhere-"));
  const files = join(h.t.home.files, String(dc!.id));
  mkdirSync(h.t.home.files, { recursive: true });
  symlinkSync(outside, files);
  h.script({ steps: [{ text: "it is the report" }] });
  h.discord.say(dc!.place, "111", "what is in this one?", { replyTo: posted.id });
  await h.run(2);
  const [f] = await h.sql`select f.saved_at, f.tries, f.cause from files f join messages m on m.id = f.message where m.kind = 'replied'`;
  expect([f.saved_at, f.tries]).toEqual([null, 1]);
  expect(f.cause).toEndWith("is behind a link, so nothing was saved there");
  expect(readdirSync(outside)).toEqual([]);
  return { h, chat: dc!.id, outside, files };
}

test("[MS31] a reply to a file the chat sent saves it as any download: a save that fails is tried again, and the agent gets the file", async () => {
  const { h, files } = await replyFailsOnce();
  rmSync(files);
  await h.run(62);
  const [f] = await h.sql`select f.path, f.saved_at from files f join messages m on m.id = f.message where m.kind = 'replied'`;
  expect(f.path).toStartWith(`${files}/`);
  expect(readFileSync(f.path, "utf8")).toBe("written by the engine\n");
  expect(h.t.engines.calls().at(-1)!.stdin).toContain(`[file report.pdf: ${f.path}]`);
}, SLOW);

test("[CH17][CH23] a chat closed while a reply's sent file waits to be saved admits no job to save it: nothing is written for it", async () => {
  const { h, chat, files } = await replyFailsOnce();
  const before = (await h.sql`select count(*)::int as n from jobs where chat = ${chat} and kind = 'file'`)[0].n;
  await closeChat(h.sql, chat, "deleting");
  rmSync(files);
  await h.run(62);
  expect(existsSync(files)).toBe(false);
  expect((await h.sql`select count(*)::int as n from jobs where chat = ${chat} and kind = 'file'`)[0].n).toBe(before);
  expect((await h.sql`select f.saved_at from files f join messages m on m.id = f.message where m.kind = 'replied'`)[0].saved_at).toBeNull();
}, SLOW);
