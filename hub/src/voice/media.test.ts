import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { testBoard } from "../board/test-board.ts";
import { chatHome, setting, type ChatHome } from "../chat/test-chats.ts";
import { markSeen } from "../store/store.ts";
import { doneAll, onDone } from "../test-home.ts";
import { said } from "../text/said.ts";
import { closeChat } from "../chat/jobs.ts";
import { presetId } from "../engines/presets.ts";
import { ALBUM_SETTLE_MS } from "../chat/turns.ts";
import { intake } from "../chat/intake.ts";
import { holdRows, prompts } from "./test-voice.ts";
import { fileCause } from "./media.ts";
import { PlatformError } from "../chat/app.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";

afterEach(doneAll);

const SLOW = 120_000;
const warningsOf = async (h: ChatHome, kind: string) => (await h.sql`select * from warnings where kind = ${kind}`) as any[];
const hubLines = async (h: ChatHome, platform: "discord" | "telegram", place: string | number) => (await h.said(platform, place)).filter((x) => !x.startsWith("answered on"));

/** A preset whose model sees no images, so its photos go through the image reader. */
const blind = <P extends object>(p: P) => ({ ...p, images: false });

test("[VN01] what a person sends is saved with its message before anything else, and a file that does not download never holds up the chat past the file wait", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  await h.start();
  const photo = h.discord.say(dc!.place, "111", "look", { files: [{ name: "plant.jpg", type: "image/jpeg", fail: 1000 }] });
  h.discord.say(dc!.place, "111", "and?");
  await h.run(2);
  // Stored with its message, in the read that took it, before any download landed.
  const [f] = await h.sql`select f.*, m.platform_id from files f join messages m on m.id = f.message`;
  expect(f.platform_id).toBe(photo.id);
  expect(f.saved_at).toBeNull();
  expect(h.t.engines.calls()).toEqual([]);
  await h.run(61);
  expect(prompts(h).length).toBe(2);
  expect(prompts(h)[0]).toContain("[photo plant.jpg not downloaded yet. It comes with a later message.]");
  expect(prompts(h)[1]).toContain("and?");
  // The platform's own words are logged, never stored as the cause people see (X03).
  expect((await h.sql`select cause from files`)[0].cause).toBe("Discord did not hand over the file");
}, SLOW);

test("[VN13] a photo, a file, a video or a sticker reaches the agent as a file on its own machine, and its message names the file", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  await h.start();
  h.telegram.say(501, 501, "the lease", { document: "lease.pdf" });
  h.telegram.say(501, 501, "the garden", { photo: true });
  h.telegram.say(501, 501, "", { sticker: true });
  await h.run(6);
  const files = await h.sql`select kind, name, path from files order by id` as { kind: string; name: string; path: string }[];
  expect(files.length).toBe(3);
  for (const f of files) {
    expect(readFileSync(f.path, "utf8")).toStartWith("bytes of ");
    expect(prompts(h).join("\n")).toContain(`[${f.kind} ${f.name}: ${f.path}]`);
  }
}, SLOW);

test("[VN32] a received file keeps its original name byte for byte, in a folder named by the time it arrived; two files of one name are kept apart by their folders, never renamed", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  await h.start();
  const name = "Lease 2026, final (1) ünïcode.pdf";
  h.discord.say(dc!.place, "111", "two of a kind", { files: [{ name: "image.png", type: "image/png", bytes: "first" }, { name: "image.png", type: "image/png", bytes: "second" }, { name, type: "application/pdf" }] });
  await h.run(4);
  const files = await h.sql`select f.path, m.received_at, m.chat from files f join messages m on m.id = f.message order by f.id` as { path: string; received_at: Date; chat: number }[];
  const folder = `${h.t.home.files}/${files[0]!.chat}/${new Date(files[0]!.received_at).toISOString().replace(/:/g, "-")}`;
  expect(files.map((f) => f.path)).toEqual([`${folder}/image.png`, `${folder}-2/image.png`, `${folder}/${name}`]);
  expect(files.map((f) => readFileSync(f.path, "utf8"))).toEqual(["first", "second", `bytes of ${name}`]);
}, SLOW);

releaseTest("[VN16][VN18][VN19][VN35] a failed download is tried with no end, at most one retry wait apart; past the retry window the person is told once and the Board shows a lost message, Seen hiding it until the next failed try; the chat's Board page shows the download until it arrives", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { fileWait: 600, retryWait: 1 });
  await h.start();
  const photo = h.discord.say(dc!.place, "111", "", { files: [{ name: "plant.jpg", type: "image/jpeg", fail: 100_000 }] });
  const tries = () => h.discord.requests.filter((r) => r.path.includes(`/attachments/`) && r.path.includes(photo.attachments[0]!.id)).length;
  await h.run(2);
  expect(tries()).toBe(1);
  await h.run(59);
  expect(tries()).toBe(1);
  await h.run(2);
  expect(tries()).toBe(2);
  // The message went on after the file wait; the Board shows the download under its chat.
  await h.run(600);
  const b = await testBoard(h.t);
  const page = (await b.get(`/chats/${dc!.id}`)).text;
  expect(page).toMatch(/Still downloading: the photo from 30 Nov 2026 at 09:00, 1\d tries, last: Discord did not hand over the file\./);
  expect(await warningsOf(h, "lost-message")).toEqual([]);
  h.t.clock.advance(24 * 3_600_000);
  await h.run(2);
  const slow = "-# I cannot download the photo yet (Discord did not hand over the file). Still trying.";
  expect((await hubLines(h, "discord", dc!.place)).filter((x) => x === slow).length).toBe(1);
  let [lost] = await warningsOf(h, "lost-message");
  expect(String(said(lost.what))).toBe("A lost message: the photo from Mara Lind in General never reached the agent: it was not downloaded.");
  expect(await markSeen(h.sql, lost.key, h.t.clock.now())).toBe(true);
  await h.run(1);
  expect(await warningsOf(h, "lost-message")).toEqual([]);
  h.t.clock.advance(61_000);
  await h.run(1);
  [lost] = await warningsOf(h, "lost-message");
  expect(lost).toBeTruthy();
  expect((await hubLines(h, "discord", dc!.place)).filter((x) => x === slow).length).toBe(1);
  // It downloads at last: the line says so, the lost message ends, the Board shows no download.
  h.discord.fileFails(photo.attachments[0]!.id, 0);
  h.t.clock.advance(61_000);
  await h.run(2);
  expect(await warningsOf(h, "lost-message")).toEqual([]);
  expect((await hubLines(h, "discord", dc!.place)).at(-1)).toBe("-# the photo has arrived. It goes with your next message.");
  expect((await b.get(`/chats/${dc!.id}`)).text).not.toContain("Still downloading:");
}, SLOW);

test("[VN17] a file over a platform's limit for a bot gets a line at once that names the limit, is never fetched, and holds up nothing; the Hub sets no limit of its own", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { telegram: 501, discord: "111" });
  await h.start();
  const big = h.telegram.say(501, 501, "the film", { document: "film.mp4", size: 25 * 1024 * 1024 });
  await h.run(3);
  expect(await hubLines(h, "telegram", 501)).toEqual(["the file is over 20 MB, too big for a bot on Telegram. Send a smaller one or a link."]);
  expect(h.telegram.requests.filter((r) => r.method === "getFile")).toEqual([]);
  expect(prompts(h)[0]).toContain("[file film.mp4 is too big for Telegram to let the bot fetch it]");
  expect((await h.message(String(big.message_id))).files_missing).toBe(false);
  h.t.clock.advance(3_600_000);
  await h.run(2);
  expect(h.telegram.requests.filter((r) => r.method === "getFile")).toEqual([]);
  // Discord lets a bot fetch any attachment: a file of 21 MB there is saved.
  h.discord.say(dc!.place, "111", "", { files: [{ name: "scan.tiff", type: "image/tiff", bytes: "x".repeat(21 * 1024 * 1024) }] });
  await h.run(8);
  const [scan] = await h.sql`select path, too_big from files where name = 'scan.tiff'`;
  expect(scan.too_big).toBe(false);
  expect(readFileSync(scan.path).length).toBe(21 * 1024 * 1024);
}, SLOW);

test("[VN22] a Telegram album is one message with every photo in it", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  await h.start();
  h.telegram.say(501, 501, "our trip", { photo: true, album: "13579" });
  h.telegram.say(501, 501, "", { photo: true, album: "13579" });
  h.telegram.say(501, 501, "", { photo: true, album: "13579" });
  await h.run(5);
  expect((await h.sql`select count(*)::int as n from messages`)[0].n).toBe(1);
  expect((await h.sql`select count(*)::int as n from files where path is not null`)[0].n).toBe(3);
  expect(prompts(h).length).toBe(1);
  expect(prompts(h)[0]).toContain("our trip");
  expect(prompts(h)[0]!.match(/\[photo photo-\d+\.jpg: /g)?.length).toBe(3);
}, SLOW);

test("[VN33] stored files are deleted only by the setting, never by default, counted from when the chat has read them: a chat asleep for 2 days still gets its photo", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  await h.start();
  h.telegram.say(501, 501, "first", { photo: true });
  await h.run(4);
  const [a] = await h.sql`select path from files`;
  h.t.clock.advance(30 * 86_400_000);
  await h.run(2);
  expect(existsSync(a.path)).toBe(true);
  // Delete after 1 day; the chat's machine is asleep: its turns do not run.
  setting(h, { deleteAfter: 1 });
  await h.stop();
  await h.start({ parts: { read: true, post: true, turns: false } });
  h.telegram.say(501, 501, "second", { photo: true });
  await h.run(3);
  const [b] = await h.sql`select path from files where path <> ${a.path}`;
  h.t.clock.advance(2 * 86_400_000);
  await h.run(2);
  expect(existsSync(a.path)).toBe(false);
  expect(existsSync(b.path)).toBe(true);
  // It wakes 2 days later: the chat gets the photo, and only a day after its answer is it deleted.
  await h.stop();
  await h.start();
  await h.run(3);
  expect(prompts(h).at(-1)).toContain(`: ${b.path}]`);
  expect(existsSync(b.path)).toBe(true);
  h.t.clock.advance(86_400_000 - 10_000);
  await h.run(2);
  expect(existsSync(b.path)).toBe(true);
  h.t.clock.advance(20_000);
  await h.run(2);
  expect(existsSync(b.path)).toBe(false);
  expect(existsSync(dirname(b.path))).toBe(true);
}, SLOW);

test("[VN20] a photo is read by the chat's own model when it sees images; for a model that cannot, the image reader reads it in a turn of its own and the agent gets its description beside the photo", async () => {
  const READER = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "high", pays: "plan", images: true };
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  const s = JSON.parse(readFileSync(h.t.home.settings, "utf8"));
  setting(h, { presets: [...s.presets.map(blind), READER] });
  h.script({ steps: [{ text: "a fern in a blue pot" }] });
  await h.start();
  h.telegram.say(501, 501, "what is on it?", { photo: true });
  await h.run(4);
  const calls = h.t.engines.calls();
  expect(calls.map((c) => c.engine)).toEqual(["codex", "claude-code"]);
  const [f] = await h.sql`select path from files`;
  expect(calls[0]!.stdin).toContain(`Describe what this photo shows, in plain words, for someone who cannot see it. Answer with the description only. The photo: ${f.path}`);
  expect(calls[1]!.stdin).toContain(`: ${f.path}]\n[what the photo shows, as the image reader described it] a fern in a blue pot`);
  expect(await h.said("telegram", 501)).toEqual(["a fern in a blue pot"]);

  // The chat's own model sees images: it gets the photo as a file, and no reader runs.
  setting(h, { presets: [{ ...s.presets[0], images: true }, READER] });
  h.telegram.say(501, 501, "and this one?", { photo: true });
  await h.run(4);
  const after = h.t.engines.calls().slice(2);
  expect(after.map((c) => c.engine)).toEqual(["claude-code"]);
  expect(after[0]!.stdin).not.toContain("[what the photo shows");
}, SLOW);

test("[VN33] a file that came late counts from the answer of the message it went with, never before it went with one", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  setting(h, { deleteAfter: 1 });
  await h.start();
  const photo = h.telegram.say(501, 501, "late one", { photo: true, failFile: 2 });
  await h.run(63);
  expect((await h.message(String(photo.message_id))).files_missing).toBe(true);
  expect((await h.message(String(photo.message_id))).answered_at).not.toBeNull();
  await h.run(62);
  const [f] = await h.sql`select path from files where path is not null`;
  expect(f).toBeTruthy();
  h.t.clock.advance(2 * 86_400_000);
  await h.run(2);
  expect(existsSync(f.path)).toBe(true);
  h.telegram.say(501, 501, "now?");
  await h.run(3);
  expect(prompts(h).at(-1)).toContain(`downloaded late: ${f.path}]`);
  h.t.clock.advance(86_400_000 + 10_000);
  await h.run(2);
  expect(existsSync(f.path)).toBe(false);
}, SLOW);

test("[VN32][X03] a file is saved only inside the Hub's home with no link on the way: a chat's folder that is a link is never written through, and the save is a failed try, tried again like a failed download", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { retryWait: 1 });
  const outside = mkdtempSync(join(h.t.root, "outside-"));
  mkdirSync(h.t.home.files, { recursive: true });
  const folder = join(h.t.home.files, String(dc!.id));
  symlinkSync(outside, folder);
  await h.start();
  h.discord.say(dc!.place, "111", "look", { files: [{ name: "plant.jpg", type: "image/jpeg", bytes: "the plant" }] });
  await h.run(3);
  expect(readdirSync(outside)).toEqual([]);
  const [f] = await h.sql`select path, tries, cause from files`;
  expect(f.path).toBeNull();
  expect(f.tries).toBe(1);
  expect(f.cause).toBe("the destination is a link, so the file was not saved");
  // The link gone, the next try saves it in the chat's own folder.
  rmSync(folder);
  await h.run(62);
  const [saved] = await h.sql`select path from files`;
  expect(saved.path).toStartWith(`${folder}/`);
  expect(readFileSync(saved.path, "utf8")).toBe("the plant");
  expect(readdirSync(outside)).toEqual([]);
}, SLOW);

test("[VN32] a name the file system refuses, one too long for it, is kept as file; nothing else is renamed", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  await h.start();
  const long = `${"a".repeat(300)}.pdf`;
  h.discord.say(dc!.place, "111", "", { files: [{ name: long, type: "application/pdf", bytes: "long one" }] });
  await h.run(3);
  const [f] = await h.sql`select name, path from files`;
  expect(f.name).toBe(long);
  expect(f.path).toEndWith("/file");
  expect(readFileSync(f.path, "utf8")).toBe("long one");
  expect(prompts(h)[0]).toContain(`[file ${long}: ${f.path}]`);
}, SLOW);

test("[VN33] the delete setting never deletes through a link: a stored file whose folder became a link stays where the link leads", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  setting(h, { deleteAfter: 1 });
  await h.start();
  h.telegram.say(501, 501, "first", { photo: true });
  await h.run(4);
  const [f] = await h.sql`select path from files`;
  const moved = join(mkdtempSync(join(h.t.root, "outside-")), "kept");
  renameSync(dirname(f.path), moved);
  symlinkSync(moved, dirname(f.path));
  h.t.clock.advance(2 * 86_400_000);
  await h.run(2);
  expect(existsSync(join(moved, f.path.split("/").at(-1)))).toBe(true);
  expect((await h.sql`select deleted_at from files`)[0].deleted_at).toBeNull();
}, SLOW);

test("[VN01] a file that downloads is on disk with its exact bytes, saved with its message, before the engine takes the message", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  await h.start();
  const bytes = "%PDF-1.7 the lease, exactly as sent \u00e9\n";
  h.discord.say(dc!.place, "111", "the lease", { files: [{ name: "lease.pdf", type: "application/pdf", bytes }] });
  await h.run(4);
  const [f] = await h.sql`select f.path, f.saved_at, m.acked_at from files f join messages m on m.id = f.message`;
  expect(readFileSync(f.path, "utf8")).toBe(bytes);
  expect(new Date(f.saved_at).getTime()).toBeLessThanOrEqual(new Date(f.acked_at).getTime());
  expect(prompts(h)[0]).toContain(`[file lease.pdf: ${f.path}]`);
}, SLOW);

const READER = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "high", pays: "plan", images: true };

/** A chat home whose chat model cannot see images, with an image reader beside it. */
async function readerHome(reader: Record<string, unknown> = READER, more: Record<string, unknown> = {}): Promise<ChatHome> {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  const s = JSON.parse(readFileSync(h.t.home.settings, "utf8"));
  setting(h, { presets: [...s.presets.map(blind), reader], ...more });
  return h;
}
const engines = (h: ChatHome) => h.t.engines.calls().map((c) => c.engine);
const SEEN = "[what the photo shows, as the image reader described it] a fern in a blue pot";

test("[VN20][GF18] a photo that came late and a photo a reply answers go through the image reader too; its turn is the chat's, with no chat tool and never its answer; a description once made is reused", async () => {
  const h = await readerHome();
  h.script({ steps: [{ text: "a fern in a blue pot" }] });
  await h.start();
  const photo = h.telegram.say(501, 501, "look", { photo: true, failFile: 2 });
  await h.run(63);
  expect(prompts(h)[0]).toContain("not downloaded yet");
  await h.run(62);
  h.telegram.say(501, 501, "and now?");
  await h.run(3);
  const [f] = await h.sql`select path from files where path is not null`;
  expect(engines(h)).toEqual(["claude-code", "codex", "claude-code"]);
  expect(prompts(h)[2]).toContain(`downloaded late: ${f.path}]\n${SEEN}`);
  // The reader's turn is recorded under the chat, so a delete finds it, and never counts as its answer.
  const [tg] = await h.sql`select id from chats where platform = 'telegram'`;
  expect(await h.sql`select chat, handover from turns where engine = 'codex'`).toEqual([{ chat: tg.id, handover: true }]);
  const [reader, chat] = [h.t.engines.calls()[1]!, h.t.engines.calls()[2]!];
  expect(JSON.stringify(chat)).toContain('"--chat"');
  expect(JSON.stringify(reader)).not.toContain('"--chat"');
  // Its chart numbers follow the message it read for (GF18), which still gives its server no message to send with.
  expect(await h.sql`select 1 from turns t join messages m on m.id = t.message and m.chat = t.chat where t.engine = 'codex'`).toHaveLength(1);
  expect(JSON.stringify(reader)).not.toContain('"--message"');
  // A reply to the photo: its description is reused, no reader runs again.
  h.telegram.say(501, 501, "what was that?", { replyTo: photo.message_id });
  await h.run(3);
  expect(engines(h)).toEqual(["claude-code", "codex", "claude-code", "claude-code"]);
  expect(prompts(h)[3]).toContain(`: ${f.path}]\n${SEEN}`);
}, SLOW);

test("[VN20] an image reader that fails or says nothing fails the turn with a line: the photo never goes bare to a model that cannot see it", async () => {
  const h = await readerHome();
  h.script({ steps: [{ fail: "the model refused the request" }] });
  await h.start();
  const one = h.telegram.say(501, 501, "what is it?", { photo: true });
  await h.run(4);
  expect(engines(h)).toEqual(["codex"]);
  expect((await h.message(String(one.message_id))).outcome).toBe("failed");
  expect(await hubLines(h, "telegram", 501)).toEqual(["No answer: the image reader could not read the photo: the model provider had an error: “the model refused the request”"]);
  h.script({ steps: [] });
  h.telegram.say(501, 501, "and this?", { photo: true });
  await h.run(4);
  expect(engines(h)).toEqual(["codex", "codex"]);
  expect((await hubLines(h, "telegram", 501)).at(-1)).toBe("No answer: the image reader could not read the photo: it said nothing");
}, SLOW);

test("[VN20] an image reader named that is no setup, or one whose model does not see images, is shown as not valid on the Board, and a photo's turn fails with its line", async () => {
  const blind = { ...READER, images: false };
  const h = await readerHome(blind, { imageReader: "nope" });
  await h.start();
  h.telegram.say(501, 501, "what is it?", { photo: true });
  await h.run(4);
  expect(engines(h)).toEqual([]);
  expect(await hubLines(h, "telegram", 501)).toEqual(["No answer: the image reader nope is not one of the presets"]);
  const b = await testBoard(h.t);
  expect((await b.settings()).text).toContain("Not valid: the image reader nope is not one of the presets. Until this is fixed, photos in chats whose model cannot see images get no answer");
  const id = presetId(blind as never);
  setting(h, { imageReader: id });
  h.telegram.say(501, 501, "and this?", { photo: true });
  await h.run(4);
  expect(engines(h)).toEqual([]);
  expect((await hubLines(h, "telegram", 501)).at(-1)).toBe(`No answer: the image reader ${id} is a preset whose model does not see images`);
}, SLOW);

test("[CH17][VN20] an archive stops an image reader that is reading: its engine ends at once and the turn ends as stopped", async () => {
  const h = await readerHome();
  h.script({ steps: [{ hang: true }] });
  await h.start();
  const m = h.telegram.say(501, 501, "what is it?", { photo: true });
  for (let i = 0; i < 30 && !engines(h).includes("codex"); i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  expect(engines(h)).toEqual(["codex"]);
  const [tg] = await h.sql`select id from chats where platform = 'telegram'`;
  await closeChat(h.sql, tg.id, "archiving");
  for (let i = 0; i < 10 && (await h.sql`select 1 from jobs where chat = ${tg.id} and stopped_at is null`).length; i++) { await h.run(1, ["turn"]); await Bun.sleep(50); }
  expect(await h.sql`select kind from jobs where chat = ${tg.id} and stopped_at is null`).toEqual([]);
  expect((await h.message(String(m.message_id))).outcome).toBe("stopped");
  expect(engines(h)).toEqual(["codex"]);
}, SLOW);

test("[VN22] an album's turn waits until no photo of it has come for a while; a photo that comes after its turn was taken goes with the next message as a late file", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  await h.start();
  // The photos come a second or two apart, each in a read of its own.
  h.telegram.say(501, 501, "our trip", { photo: true, album: "24680" });
  await h.run(2);
  h.telegram.say(501, 501, "", { photo: true, album: "24680" });
  await h.run(2);
  h.telegram.say(501, 501, "", { photo: true, album: "24680" });
  await h.run(1);
  expect(h.t.engines.calls()).toEqual([]);
  await h.run(ALBUM_SETTLE_MS / 1000 + 2);
  expect(prompts(h).length).toBe(1);
  expect(prompts(h)[0]!.match(/\[photo photo-\d+\.jpg: /g)?.length).toBe(3);
  // One more, after the turn was taken: no message of its own, and it goes with the next one.
  h.telegram.say(501, 501, "", { photo: true, album: "24680" });
  await h.run(3);
  expect((await h.sql`select count(*)::int as n from messages where kind = 'person'`)[0].n).toBe(1);
  expect(prompts(h).length).toBe(1);
  expect((await hubLines(h, "telegram", 501)).at(-1)).toBe("the photo has arrived. It goes with your next message.");
  h.telegram.say(501, 501, "and?");
  await h.run(3);
  const [late] = await h.sql`select path from files order by id desc limit 1`;
  expect(prompts(h)[1]).toContain(`downloaded late: ${late.path}]`);
}, SLOW);

test("[VN33] a file kept only for a reply counts from the answer to the reply that carried it", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  setting(h, { deleteAfter: 1 });
  await h.start();
  // A photo sent before the Hub read the chat, which a reply now answers.
  const old = h.telegram.old(501, 501, "the old one", { photo: true });
  h.telegram.say(501, 501, "what is in it?", { replyTo: old.message_id });
  await h.run(4);
  const [f] = await h.sql`select f.path from files f join messages m on m.id = f.message where m.kind = 'replied'`;
  expect(prompts(h)[0]).toContain(`: ${f.path}]`);
  h.t.clock.advance(86_400_000 - 10_000);
  await h.run(2);
  expect(existsSync(f.path)).toBe(true);
  h.t.clock.advance(20_000);
  await h.run(2);
  expect(existsSync(f.path)).toBe(false);
}, SLOW);

test("[VN22] an album is taken in one step with what it holds then: a photo that joins with the album's words while its turn is being admitted holds the turn until the album settles again, and goes with it, words and all", async () => {
  const h = await chatHome();
  const { telegram: tg } = await h.person("Mara Lind", { telegram: 501 });
  await h.start();
  for (let i = 0; i < 3; i++) h.telegram.say(501, 501, "", { photo: true, album: "97531" });
  await h.run(1);
  // The chat's row is held, so the turn that finds the album settled waits to be admitted, after it has read the album.
  const chat = await holdRows(h, (q) => q`select 1 from chats where id = ${tg!.id} for update`);
  h.t.clock.advance(ALBUM_SETTLE_MS + 1000);
  await chat.waiting();
  // Meanwhile the album's last photo comes, with its words, and is stored as any read stores it.
  const last = h.telegram.old(501, 501, "our trip", { photo: true });
  const own = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  onDone(() => own.close());
  const [{ cursor }] = await own`select cursor from bots where platform = 'telegram'`;
  await intake({ sql: own, clock: h.t.clock, home: h.t.home, machine: h.t.machine, log: h.t.log, apps: {} }, "telegram", {
    cursor, messages: [{ id: String(last.message_id), place: "501", account: "501", name: "Mara", own: false, text: "our trip", sentAt: h.t.clock.now(), replyTo: null, replied: null,
      files: [{ ref: last.photo[1].file_id, kind: "photo", name: `photo-${last.message_id}.jpg` }], edit: false, album: "97531" }],
  }, null);
  await chat.release();
  await h.run(1);
  expect(h.t.engines.calls()).toEqual([]);
  await h.run(ALBUM_SETTLE_MS / 1000 + 2);
  expect(prompts(h).length).toBe(1);
  expect(prompts(h)[0]).toContain("our trip");
  expect(prompts(h)[0]!.match(/\[photo photo-\d+\.jpg: /g)?.length).toBe(4);
  expect((await h.sql`select count(*)::int as n from files where missed_by is not null`)[0].n).toBe(0);
}, SLOW);

test("[VN32] a stored photo that became a link is never handed to the agent or the image reader: the turn fails with a line and no engine starts", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  await h.start();
  const photo = h.telegram.say(501, 501, "the garden", { photo: true });
  await h.run(4);
  expect(prompts(h).length).toBe(1);
  // The stored photo is now a link to a file of the same name outside the Hub's home.
  const [f] = await h.sql`select path, name from files`;
  const outside = mkdtempSync(join(h.t.root, "elsewhere-"));
  writeFileSync(join(outside, f.name), "not the Hub's");
  rmSync(f.path);
  symlinkSync(join(outside, f.name), f.path);
  const ask = h.telegram.say(501, 501, "what is in it?", { replyTo: photo.message_id });
  await h.run(4);
  expect(prompts(h).length).toBe(1);
  expect((await h.message(String(ask.message_id))).outcome).toBe("failed");
  expect((await hubLines(h, "telegram", 501)).at(-1)).toBe(`No answer: ${f.path} is behind a link, so it was not read`);
}, SLOW);

test("[VN16][VN18] the download's retry window is watched on the clock: when it passes while a try hangs the person is told once and the Board shows the lost message; a file saved as the window is checked raises nothing", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { fileWait: 3600, retryWait: 120, retryWindow: 1 });
  await h.start();
  const m = h.discord.say(dc!.place, "111", "", { files: [{ name: "a.jpg", type: "image/jpeg", fail: 1 }, { name: "b.jpg", type: "image/jpeg", fail: 1 }] });
  await h.run(2);
  const [a, b] = await h.sql`select id, tries from files order by id` as { id: number; tries: number }[];
  expect([a!.tries, b!.tries]).toEqual([1, 1]);
  // The next tries hang, each until the test lets it go, and the first file is being saved by another transaction.
  let free = () => {};
  const hold = new Promise<void>((r) => { free = r; });
  onDone(async () => free());
  for (const x of m.attachments) h.discord.holdFile(x.id, hold);
  const saving = await holdRows(h, (q) => q`update files set saved_at = now(), path = ${join(h.t.root, "a.jpg")} where id = ${a!.id}`);
  h.t.clock.advance(3_600_000);
  await saving.waiting();
  await saving.release();
  await h.run(1, ["file"]);
  const slow = "-# I cannot download the photo yet (Discord did not hand over the file). Still trying.";
  expect((await hubLines(h, "discord", dc!.place)).filter((x) => x === slow).length).toBe(1);
  expect((await warningsOf(h, "lost-message")).map((w) => w.key.split(":").at(-1))).toEqual([`file-${b!.id}`]);
  free();
  await h.run(2);
}, SLOW);

test("[AM08][X43][LG02][LG16][MS25][VN20] the bare image reader uses the person's login and keeps a held message for retry", async () => {
  const h = await readerHome();
  const person = (await h.sql`select id from people`)[0].id;
  const login = `person-${person}`;
  setting(h, { logins: [{ engine: "codex", person: String(person) }] });
  // The fake login has its ordinary per-login marker, as the real login selection expects.
  const { engineHome } = await import("../engines/driver.ts");
  mkdirSync(engineHome(h.t.home, "codex", login), { recursive: true });
  writeFileSync(join(engineHome(h.t.home, "codex", login), "auth.json"), "{}");
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('codex', ${login}, 'five_hour', 100, ${new Date(h.t.clock.now().getTime() + 3600000)}, ${h.t.clock.now()})`;
  h.script({ cases: [{ when: "Describe what this photo shows", steps: [{ text: "a fern in a blue pot" }] }], steps: [{ text: "A fern." }] });
  await h.start();
  const photo = h.telegram.say(501, 501, "look", { photo: true });
  await h.run(4);
  expect(engines(h)).toEqual([]);
  expect((await h.message(String(photo.message_id))).outcome).toBeNull();
  expect((await hubLines(h, "telegram", 501)).join("\n")).toContain("The image reader is waiting");
  await h.sql`delete from windows where engine = 'codex' and login = ${login}`;
  await h.run(4);
  expect((h.t.engines.calls()[0]?.config as any).mcp_servers ?? {}).toEqual({});
  expect(h.t.engines.calls()[0]?.env.CODEX_HOME).toBe(engineHome(h.t.home, "codex", login));
  expect((await h.message(String(photo.message_id))).answer).toBe("A fern.");
  expect((await h.sql`select count(*)::int as n from turns where engine = 'codex'`)[0].n).toBe(1);
}, SLOW);

test("[SL08][SL17][VN20] a kept chat image reader waits for a shared slot and records its own login", async () => {
  const { startJob, endJob } = await import("../chat/jobs.ts");
  const h = await readerHome();
  const person = (await h.sql`select id from people`)[0].id;
  const chat = (await h.sql`select * from chats where platform = 'telegram'`)[0];
  setting(h, { machines: { [h.t.machine]: { maxWorking: 2 } }, logins: [{ engine: "codex", person: String(person) }] });
  const { engineHome } = await import("../engines/driver.ts");
  mkdirSync(engineHome(h.t.home, "codex", `person-${person}`), { recursive: true });
  writeFileSync(join(engineHome(h.t.home, "codex", `person-${person}`), "auth.json"), "{}");
  await h.sql`update chats set kept = true where id = ${chat.id}`;
  await h.start();
  h.script({ steps: [{ text: "Ready." }] });
  const first = h.telegram.say(501, 501, "hello");
  await h.run(4);
  expect((await h.message(String(first.message_id))).answer).toBe("Ready.");
  const holder = await startJob(h.sql, { chat: chat.id, kind: "worker", label: "a worker", machine: h.t.machine, at: h.t.clock.now() }, () => {});
  expect(holder).not.toBeNull();
  h.script({ cases: [{ when: "Describe what this photo shows", steps: [{ text: "a fern" }] }], steps: [{ text: "Seen." }] });
  const before = h.t.engines.calls().length;
  const photo = h.telegram.say(501, 501, "look", { photo: true });
  await h.run(4);
  expect(h.t.engines.calls().length).toBe(before);
  expect((await h.message(String(photo.message_id))).answer).toBeNull();
  await endJob(h.sql, holder!, h.t.clock.now());
  await h.run(4);
  expect((await h.message(String(photo.message_id))).answer).toBe("Seen.");
  const jobs = await h.sql`select engine, login, slot from jobs where kind = 'image'`;
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toEqual({ engine: "codex", login: `person-${person}`, slot: "shared" });
}, SLOW);

test("[VN20] the default image reader excludes models dearer on both token prices", async () => {
  const expensive = { ...READER, model: "gpt-expensive", pays: "key", key: "openai" };
  const cheap = { ...expensive, model: "gpt-cheap" };
  const h = await readerHome(expensive);
  const settings = JSON.parse(readFileSync(h.t.home.settings, "utf8"));
  writeFileSync(join(h.t.home.keys, "openai"), "invented-key");
  setting(h, { presets: [...settings.presets, cheap], prices: [
    { model: expensive.model, input: 10, output: 30, from: "2026-01-01" },
    { model: cheap.model, input: 1, output: 3, from: "2026-01-01" },
    { model: cheap.model, input: 100, output: 300, from: "2099-01-01" },
  ] });
  h.script({ cases: [{ when: "Describe what this photo shows", steps: [{ text: "a fern" }] }], steps: [{ text: "Seen." }] });
  await h.start();
  const photo = h.telegram.say(501, 501, "look", { photo: true });
  await h.run(4);
  expect((await h.message(String(photo.message_id))).answer).toBe("Seen.");
  expect((await h.sql`select model from turns where engine = 'codex'`)[0].model).toBe("gpt-cheap");
}, SLOW);

test("[LG28][LG40][MS25] a shared-key image reader claims the due retry before the main chat and recovers", async () => {
  const reader = { engine: "codex", provider: "openai", model: "gpt-5.5", effort: "high", pays: "key", key: "openai", images: true };
  const main = { ...reader, model: "gpt-5.4", images: false };
  const h = await readerHome(reader, { presets: [main, reader], household: presetId(main as any) });
  writeFileSync(join(h.t.home.keys, "openai"), "invented-key");
  h.script({ cases: [{ when: "Describe what this photo shows", steps: [{ refuse: { codex: "unexpected status 503 Service Unavailable" } }] }], steps: [{ text: "Seen." }] });
  await h.start();
  const photo = h.telegram.say(501, 501, "look", { photo: true });
  await h.run(4);
  expect((await h.message(String(photo.message_id))).answer).toBeNull();
  const starts = h.t.engines.calls().length;
  expect(starts).toBe(1);
  h.script({ cases: [{ when: "Describe what this photo shows", steps: [{ text: "a fern" }] }], steps: [{ text: "Seen." }] });
  const [state] = await h.sql`select retry_at from logins where provider = 'key:openai' and login = 'key'`;
  expect(state?.retry_at).toBeTruthy();
  h.t.clock.advance(new Date(state.retry_at).getTime() - h.t.clock.now().getTime() + 1000);
  await h.run(5);
  expect((await h.message(String(photo.message_id))).answer).toBe("Seen.");
  expect(h.t.engines.calls().length).toBe(starts + 2);
  expect((await h.sql`select state from logins where provider = 'key:openai' and login = 'key'`)[0].state).toBe("works");
}, SLOW);

test("[VN20] default readers rank available plans as free, weighted prices next, and unpriced models last", async () => {
  const unpriced = { ...READER, model: "gpt-unpriced", pays: "key", key: "openai" };
  const inputCheap = { ...unpriced, model: "gpt-input-cheap" };
  const outputCheap = { ...unpriced, model: "gpt-output-cheap" };
  const plan = { ...READER, model: "gpt-plan" };
  const h = await readerHome(unpriced);
  const saved = JSON.parse(readFileSync(h.t.home.settings, "utf8"));
  writeFileSync(join(h.t.home.keys, "openai"), "invented-key");
  setting(h, { presets: [...saved.presets, outputCheap, inputCheap, plan], prices: [
    { model: inputCheap.model, input: 1, output: 10, from: "2026-01-01" },
    { model: outputCheap.model, input: 4, output: 2, from: "2026-01-01" },
  ] });
  h.script({ cases: [{ when: "Describe what this photo shows", steps: [{ text: "a fern" }] }], steps: [{ text: "Seen." }] });
  await h.start();
  const send = async () => {
    const photo = h.telegram.say(501, 501, "look", { photo: true });
    await h.run(5);
    expect((await h.message(String(photo.message_id))).answer).toBe("Seen.");
    return (await h.sql`select model from turns where engine = 'codex' order by id desc`)[0].model;
  };
  expect(await send()).toBe("gpt-plan");
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('codex', 'household', 'five_hour', 100, ${new Date(h.t.clock.now().getTime() + 3600000)}, ${h.t.clock.now()})`;
  expect(await send()).toBe("gpt-input-cheap");
  setting(h, { presets: [...saved.presets], prices: [] });
  expect(await send()).toBe("gpt-unpriced");
}, SLOW);

test("[EN25][MS25][VN20] an image reader's refused effort holds every photo with its fix, starts no engine again, and releases once the reader's setup changes (review L1)", async () => {
  const reader = { engine: "opencode", model: "qwen/qwen3-vl", provider: "openrouter", effort: "high", pays: "key", key: "openrouter", images: true };
  const h = await readerHome(reader);
  h.script({ efforts: ["default"], cases: [{ when: "Describe what this photo shows", steps: [{ text: "a fern in a blue pot" }] }], steps: [{ text: "A fern." }] });
  await h.start();
  const first = h.telegram.say(501, 501, "look", { photo: true });
  await h.run(6);
  // Another chat's photo on the same reader is held the same way, without starting the reader again.
  const other = await h.chat((await h.sql`select id from people`)[0].id, "telegram", "Garden");
  const second = h.telegram.say(Number(other.place), 501, "and this one", { photo: true });
  await h.run(6);
  await h.run(301);
  expect(engines(h)).toEqual(["opencode"]);
  for (const photo of [first, second]) {
    const m = await h.message(String(photo.message_id));
    expect({ held: m.held, outcome: m.outcome }).toEqual({ held: "setup", outcome: null });
    const card = await h.card(String(photo.message_id));
    expect(card?.text).toContain("its engine does not take the effort high for model qwen/qwen3-vl. Choose default (no effort) on the Board.");
    expect(card?.buttons.some((b) => b.label === "Stop")).toBe(false);
  }
  for (const place of [501, other.place]) expect((await hubLines(h, "telegram", place)).join("\n")).not.toContain("The image reader is waiting");
  const warned = await warningsOf(h, "effort-refused");
  // The Board marks the reader's setup with its fix for each chat it holds, as it does a chat's own setup.
  expect(warned.map((w) => said(w.what))).toEqual(Array(2).fill("OpenCode qwen/qwen3-vl: its engine does not take the effort high for model qwen/qwen3-vl. Choose default (no effort) on the Board. Your message is kept."));
  expect((await (await testBoard(h.t)).get("/")).text).toContain("OpenCode qwen/qwen3-vl: its engine does not take the effort high for model qwen/qwen3-vl. Choose default (no effort) on the Board.");
  const s = JSON.parse(readFileSync(h.t.home.settings, "utf8"));
  setting(h, { presets: s.presets.map((p: { images?: boolean }) => (p.images ? { ...reader, effort: "default" } : p)) });
  await h.run(10);
  for (const photo of [first, second]) expect((await h.message(String(photo.message_id))).answer).toBe("A fern.");
  expect(await warningsOf(h, "effort-refused")).toEqual([]);
}, SLOW);

test("[X03][VN35] a failed download or save is stored as a fixed cause, never the platform's or the file system's own words", () => {
  const disk = (code: string) => Object.assign(new Error(`${code}: failed, open '/home/hub/files/12/2026-12-18/plant.jpg'`), { code });
  expect([disk("ENOSPC"), disk("EACCES"), disk("EIO")].map((e) => fileCause(e, "save", "discord"))).toEqual(
    ["the destination has no free space", "the destination does not allow writing", "the Hub could not save the file"]);
  expect([new PlatformError(404, "<html>This content is no longer available.</html>"), new PlatformError(503, "upstream failed"),
    new PlatformError(0, "fetch failed"), new TypeError("fetch failed")].map((e) => fileCause(e, "download", "telegram"))).toEqual(
    ["Telegram refused the download", "Telegram did not hand over the file", "Telegram could not be reached", "Telegram could not be reached"]);
});
