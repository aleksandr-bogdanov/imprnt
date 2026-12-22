import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { voiceHome, makeNote } from "./test-voice.ts";
import { chatHome, setting } from "../chat/test-chats.ts";
import { personFolder } from "../home.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll, 60_000);

test("[VN31][CH23] a partial audio write is removed when the filesystem refuses the rest", async () => {
  const h = await chatHome();
  const person = await h.person("Mara Lind", { telegram: 501 });
  const program = join(h.t.root, "write.ts");
  writeFileSync(program, `import { saveBytes } from ${JSON.stringify(join(import.meta.dir, "media.ts"))};\nimport { homeAt } from ${JSON.stringify(join(import.meta.dir, "../home.ts"))};\ntry { saveBytes(homeAt(${JSON.stringify(h.t.home.root)}), { kind: "voice", name: "note.ogg", chat: ${person.telegram!.id}, person: ${person.id}, received_at: new Date() }, new Uint8Array(100000)); process.exit(2); } catch { process.exit(0); }`);
  // The OS file-size limit produces a real partial write, then EFBIG, without a full disk or mocked Hub code.
  const child = Bun.spawn(["/usr/bin/python3", "-c", "import os,resource,signal,sys; resource.setrlimit(resource.RLIMIT_FSIZE,(4096,4096)); signal.signal(signal.SIGXFSZ,signal.SIG_IGN); os.execv(sys.argv[1],sys.argv[1:])", process.execPath, program],
    { env: { HOME: h.t.fakeHome, PATH: h.t.bin, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, stdout: "ignore", stderr: "pipe" });
  expect(await child.exited).toBe(0);
  expect(await new Response(child.stderr).text()).toBe("");
  expect(readdirSync(join(personFolder(h.t.home, person.id), "voice"))).toEqual([]);
}, 120_000);

test("[VN33] a late silent transcription expires after the original message was answered", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  setting(h, { deleteAfter: 1 });
  rec.then = { fail: "unavailable" };
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  expect((await h.sql`select went_on from voices`)[0].went_on).not.toBeNull();
  rec.then = "nothing";
  h.t.clock.advance(3600_000);
  await h.run(4);
  const [v] = await h.sql`select v.state, v.went_with, f.path from voices v join files f on f.id = v.file`;
  expect(v.state).toBe("empty");
  expect(v.went_with).toBeNull();
  h.t.clock.advance(2 * 86400_000);
  await h.run(3);
  expect(existsSync(v.path)).toBe(false);
}, 120_000);

test("[VN21][MS17][MS31] a reply names the download and transcription it waits for on its original", async () => {
  const { mediaWait } = await import('./words.ts');
  const h = await chatHome();
  const person = await h.person('Mara Lind', { telegram: 501 });
  const chat = person.telegram!.id;
  const [original] = await h.sql`insert into messages (chat, platform_id, kind, text, received_at) values (${chat}, 'original', 'replied', '', ${h.t.clock.now()}) returning id`;
  const [reply] = await h.sql`insert into messages (chat, platform_id, person, kind, text, reply_to, received_at) values (${chat}, 'reply', ${person.id}, 'person', 'Listen to this', 'original', ${h.t.clock.now()}) returning id`;
  const [file] = await h.sql`insert into files (message, ref, kind, name) values (${original.id}, 'audio', 'voice', 'note.ogg') returning id`;
  expect(await mediaWait(h.sql, reply.id, h.t.clock.now(), 60_000)).toBe('waitDownloading');
  await h.sql`update files set saved_at = ${h.t.clock.now()} where id = ${file.id}`;
  await h.sql`insert into voices (file, state, next_try_at) values (${file.id}, 'waiting', ${h.t.clock.now()})`;
  expect(await mediaWait(h.sql, reply.id, h.t.clock.now(), 60_000)).toBe('waitTranscribing');
  await h.sql`update voices set state = 'done' where file = ${file.id}`;
  expect(await mediaWait(h.sql, reply.id, h.t.clock.now(), 60_000)).toBeNull();
}, 120_000);

test("[VN21][MS15][MS17][MS31] a second reply to media already marked missing names its own File wait", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  setting(h, { fileWait: 60 });
  await h.sql`update people set ack_limit = 1`;
  await h.start();
  const original = h.telegram.old(501, 501, "the old file", { photo: true });
  for (const file of h.telegram.files.values()) file.fail = 1000;
  const first = h.telegram.say(501, 501, "Read this", { replyTo: original.message_id });
  await h.run(63);
  expect((await h.message(String(first.message_id))).answer).not.toBeNull();
  expect((await h.sql`select told_missing from files`)[0].told_missing).toBe(true);
  const second = h.telegram.say(501, 501, "Read it again", { replyTo: original.message_id });
  await h.run(3);
  expect((await h.message(String(second.message_id))).acked_at).toBeNull();
  expect((await h.card(String(second.message_id)))?.text).toMatch(lineLike("waitDownloading"));
  const [card] = await h.sql`select k.reason from cards k join messages m on m.id = k.message where m.platform_id = ${String(second.message_id)}`;
  expect(card.reason.key).toBe("waitDownloading");
}, 120_000);

test("[VN21][MS15][MS17][EN20] a message that went on without its missing photo says downloading only through its own File wait, then the engine missing on its machine", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  setting(h, { fileWait: 60 });
  await h.sql`update people set ack_limit = 1`;
  rmSync(join(h.t.bin, "claude"));
  await h.start();
  const sent = h.telegram.say(501, 501, "What is this?", { photo: true });
  for (const file of h.telegram.files.values()) file.fail = 1000;
  const reason = async () => (await h.sql`select k.reason from cards k join messages m on m.id = k.message where m.platform_id = ${String(sent.message_id)}`)[0]?.reason;
  await h.run(10);
  expect((await reason())?.key).toBe("waitDownloading");
  await h.run(60);
  expect((await h.sql`select told_missing from files`)[0].told_missing).toBe(true);
  expect((await h.message(String(sent.message_id))).acked_at).toBeNull();
  expect((await h.sql`select 1 from warnings where kind = 'engine-missing'`).length).toBe(1);
  expect((await reason())?.key).toBe("engineMissingWhat");
  expect((await h.card(String(sent.message_id)))?.text).toContain(`${line("restoreReasonTool", { tool: "Claude Code" })} on`);
}, 120_000);

// Header fields from the WebP RIFF specification: lossy, lossless and extended canvases.
function webp(kind: string, width: number, height: number): Uint8Array {
  const data = Buffer.alloc(kind === 'VP8L' ? 26 : 30);
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WEBP', 8);
  data.write(kind, 12); data.writeUInt32LE(kind === 'VP8L' ? 5 : 10, 16);
  if (kind === 'VP8 ') { data.set([0x9d, 0x01, 0x2a], 23); data.writeUInt16LE(width, 26); data.writeUInt16LE(height, 28); }
  if (kind === 'VP8L') { data[20] = 0x2f; data.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 21); }
  if (kind === 'VP8X') { data.writeUIntLE(width - 1, 24, 3); data.writeUIntLE(height - 1, 27, 3); }
  return data;
}

for (const kind of ['VP8 ', 'VP8L', 'VP8X']) test(`[VN26] Telegram sends a suitable ${kind} WebP as a picture and oversized dimensions as a document`, async () => {
  const { partsOf, imageSize } = await import('./send.ts');
  const picture = webp(kind, 320, 240);
  expect(imageSize(picture)).toEqual({ width: 320, height: 240 });
  expect(partsOf('telegram', 'picture.webp', picture, new Date(0))[0]!.photo).toBe(true);
  for (const [w, h] of [[6000, 5000], [1000, 1]]) expect(partsOf('telegram', 'picture.webp', webp(kind, w!, h!), new Date(0))[0]!.photo).toBe(false);
  expect(imageSize(picture.subarray(0, 24))).toBeNull();
});
