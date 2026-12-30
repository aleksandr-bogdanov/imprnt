import { afterEach, expect, test } from "bun:test";
import { testBoard } from "../board/test-board.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setting, type ChatHome } from "../chat/test-chats.ts";
import { shownTime } from "../chat/turns.ts";
import { readSettings } from "../settings/settings.ts";
import { markSeen } from "../store/store.ts";
import { doneAll, onDone, testHome } from "../test-home.ts";
import { said } from "../text/said.ts";
import { closeChat } from "../chat/jobs.ts";
import { Deepgram, Parakeet, PARAKEET_MODEL, recognizerFor, voiceDir } from "./recognizer.ts";
import { cuts, decode, RATE } from "./audio.ts";
import { holdRows, makeNote, prompts, voiceHome } from "./test-voice.ts";
import { writeWords } from "./media.ts";
import { personFolder } from "../home.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

const SLOW = 120_000;

test("[VN02] a voice note reaches the agent only once its words exist: the audio's place, then its words marked as a voice note's", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { words: "buy oat milk and eggs" };
  await start();
  const m = h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(4) });
  await h.run(4);
  const [f] = await h.sql`select path from files`;
  const p = prompts(h);
  expect(p.length).toBe(1);
  expect(p[0]).toContain(`[voice note voice-${m.message_id}.ogg: ${f.path}]\n${line("agentVoiceWords", { words: "buy oat milk and eggs" })}`);
  expect(rec.pieces.length).toBe(1);
}, SLOW);

test("[VN05] a note longer than the piece length is cut into pieces at the quietest moment near each boundary; a piece length of 0 sends the whole note in one piece", async () => {
  const { h, rec, start } = await voiceHome({ pieceLength: 20 });
  await h.person("Mara Lind", { telegram: 501 });
  rec.plan = [{ words: "one" }, { words: "two" }];
  await start();
  // A 30 s note with a short silence at 17.5 s, inside the stretch around the 20 s boundary.
  const note = makeNote(30, [[17.4, 17.8]]);
  h.telegram.say(501, 501, "", { voice: true, bytes: note });
  await h.run(6);
  expect(rec.pieces.length).toBe(2);
  const first = (rec.pieces[0]!.length - 44) / 2 / RATE;
  expect(first).toBeGreaterThan(17.4);
  expect(first).toBeLessThan(17.8);
  expect(prompts(h)[0]).toContain("one two");
  // Piece length 0: one piece, the whole note.
  const pcm = await decode(Bun.which("ffmpeg")!, (await h.sql`select path from files`)[0].path, h.t.programs);
  expect(cuts(pcm, 0)).toEqual([0, pcm.length]);
  expect(Math.abs(pcm.length / RATE - 30)).toBeLessThan(0.2);
}, SLOW);

test("[VN31] voice notes are kept in each person's own folder, named by their time and chat, with their words beside them in a text file of the same name", async () => {
  const { h, rec, start } = await voiceHome();
  const mara = await h.person("Mara Lind", { telegram: 501 });
  const jon = await h.person("Jon Lind", { telegram: 502 });
  rec.then = { words: "hello there" };
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  h.telegram.say(502, 502, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  const rows = await h.sql`select f.path, m.person from files f join messages m on m.id = f.message order by f.id` as { path: string; person: number }[];
  expect(rows[0]!.path).toStartWith(`${h.t.home.people}/${mara.id}/voice/`);
  expect(rows[1]!.path).toStartWith(`${h.t.home.people}/${jon.id}/voice/`);
  expect(rows[0]!.path).toMatch(new RegExp(`/voice/\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d\\.\\d{3}Z-chat-${mara.telegram!.id}\\.ogg$`));
  for (const r of rows) expect(readFileSync(r.path.replace(/\.ogg$/, ".txt"), "utf8")).toBe("hello there\n");
  expect(existsSync(`${h.t.home.people}/${mara.id}/vault/voice`)).toBe(false);
}, SLOW);

const warningsOf = async (h: ChatHome, kind: string) => (await h.sql`select * from warnings where kind = ${kind}`) as any[];
const historyOf = async (h: ChatHome): Promise<string[]> => (await h.sql`select what from history order by id`).map((r: any) => String(said(r.what)));
/** The Hub's own lines in Mara's chat, without the agent's answers. */
const lines = async (h: ChatHome) => (await h.said("telegram", 501)).filter((x) => !x.startsWith("answered on"));
const FAILED = line("lineRecognizerFailed", { wait: "300" });

test("[VN07][VN09][VN36][VN08][VN34] the recognizer stops: the person is told at once, the Board warns, the note goes on with its words coming and a text after it is answered without waiting; it starts again with no button: 1 line, and the words go with the next message", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { fail: "connection refused" };
  await start();
  const sentAt = h.t.clock.now();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(3), at: sentAt });
  h.telegram.say(501, 501, "and the shopping list?");
  await h.run(4);
  expect(await lines(h)).toEqual([FAILED]);
  const [w] = await warningsOf(h, "recognizer-failed");
  expect(String(said(w.what))).toBe(line("recognizerFailedWhat", { age: "0s" }));
  expect(w.facts.map(said)).toEqual(["Last answer: connection refused"]);
  const board = await testBoard(h.t);
  h.t.clock.advance(new Date(w.raised_at).getTime() + 90_000 - h.t.clock.now().getTime());
  expect((await board.get("/")).text).toContain(line("voiceFailedValue", { age: "1m 30s" }));
  // The note went on with its words coming, and the text was answered after it, well within the window.
  expect(prompts(h).length).toBe(2);
  expect(prompts(h)[0]).toMatch(lineLike("agentWordsComing"));
  expect(prompts(h)[1]).toContain("and the shopping list?");
  // A Retry wait later it is tried again by itself, and still fails: no second line, the warning's age grows.
  h.t.clock.advance(212_000);
  await h.run(2);
  expect(rec.pieces.length).toBe(2);
  expect(await lines(h)).toEqual([FAILED]);
  expect(String(said((await warningsOf(h, "recognizer-failed"))[0].what))).toMatch(/^Voice transcription has been failing for 5m \ds\.$/);
  // The recognizer works again: one line with the count, one line that the words are ready, the warning goes with history.
  rec.then = { words: "oat milk and eggs" };
  h.t.clock.advance(300_000);
  await h.run(2);
  expect((await lines(h)).slice(1)).toEqual([line("lineRecognizerBack", { notes: "1" }), line("lineLateWords", { time: shownTime(sentAt, "UTC") })]);
  expect(await warningsOf(h, "recognizer-failed")).toEqual([]);
  expect(await historyOf(h)).toContain(line("historyGone", { what: line("recognizerFailedWhat", { age: "10m" }) }));
  expect(prompts(h).length).toBe(2);
  h.telegram.say(501, 501, "did you get it?");
  await h.run(3);
  expect(prompts(h)[2]).toContain(`[the words of ${line("kindVoice")} voice-`);
  expect(prompts(h)[2]).toContain(`from ${shownTime(sentAt, "UTC")}, transcribed late, recognized from speech so they may hold mistakes] oat milk and eggs`);
  h.telegram.say(501, 501, "again?");
  await h.run(3);
  expect(prompts(h)[3]).not.toContain("oat milk");
}, SLOW);

test("[VN36] a working recognizer keeps the note's turn past the file wait, later messages waiting for its words; a note whose transcription has not started a file wait after its audio arrived goes on with its words coming", async () => {
  // One piece, whose own limit (its length, 90 s) is past the file wait, so the recognizer that has not answered yet is
  // still working normally however soon its transcription starts on the clock.
  const { h, rec, start } = await voiceHome({ pieceLength: 120 });
  await h.person("Mara Lind", { telegram: 501 });
  let open = () => {};
  rec.gate = new Promise<void>((r) => { open = r; });
  rec.then = { words: "slow but sure" };
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(90) });
  h.telegram.say(501, 501, "after it");
  await h.run(70, ["voice"]);
  expect(h.t.engines.calls()).toEqual([]);
  open();
  await h.run(4);
  expect(prompts(h)[0]).toContain("slow but sure");
  expect(prompts(h)[1]).toContain("after it");

  // A note whose transcription never starts: ffmpeg here hangs before the recognizer is reached.
  const other = await voiceHome();
  await other.h.person("Jon Lind", { telegram: 502 });
  rmSync(join(other.h.t.bin, "ffmpeg"));
  writeFileSync(join(other.h.t.bin, "ffmpeg"), "#!/bin/sh\nexec /bin/sleep 600\n");
  chmodSync(join(other.h.t.bin, "ffmpeg"), 0o755);
  await other.start();
  other.h.telegram.say(502, 502, "", { voice: true, bytes: makeNote(2) });
  other.h.telegram.say(502, 502, "and this");
  await other.h.run(58, ["voice"]);
  expect(other.h.t.engines.calls()).toEqual([]);
  await other.h.run(5, ["voice"]);
  expect(prompts(other.h)[0]).toMatch(lineLike("agentWordsComing"));
  expect(prompts(other.h)[1]).toContain("and this");
  expect(other.rec.pieces).toEqual([]);
}, SLOW);

test("[VN10] a note with no words asks the person at once to type it, with no retry", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = "nothing";
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2, [[0, 2]]) });
  await h.run(3);
  expect(await lines(h)).toEqual([line("lineNoWords")]);
  expect(prompts(h)[0]).toContain(line("agentNoWords"));
  h.t.clock.advance(3_600_000);
  await h.run(2);
  expect(rec.pieces.length).toBe(1);
  expect((await h.sql`select state from voices`)[0].state).toBe("empty");
}, SLOW);

test("[VN11][VN18][VN19] past the retry window the person is told once and the tries go on; the Board shows a lost message, which Seen hides until the next failed try and only its words end; then the words go with the next message", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { fail: "503 unavailable" };
  // The night's harvest is no part of this: it would read the same chat with the same engine.
  setting(h, { harvestMode: "never" });
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(3);
  expect(await warningsOf(h, "lost-message")).toEqual([]);
  h.t.clock.advance(24 * 3_600_000);
  await h.run(2);
  const window = line("lineVoiceWindow", { hours: "24" });
  expect(await lines(h)).toEqual([FAILED, window]);
  let [lost] = await warningsOf(h, "lost-message");
  expect(String(said(lost.what))).toBe(line("lostWhat", { kind: "the voice note", person: "Mara Lind", chat: "General Mara Lind", how: "not transcribed" }));
  expect(String(said(lost.todo))).toBe(line("lostTodo"));
  expect(await markSeen(h.sql, lost.key, h.t.clock.now())).toBe(true);
  expect(await warningsOf(h, "lost-message")).toEqual([]);
  // Time alone brings nothing back; the next failed try does.
  h.t.clock.advance(290_000);
  await h.run(1);
  expect(await warningsOf(h, "lost-message")).toEqual([]);
  h.t.clock.advance(15_000);
  await h.run(1);
  [lost] = await warningsOf(h, "lost-message");
  expect(lost).toBeTruthy();
  expect(await lines(h)).toEqual([FAILED, window]);
  // It works again: the lost message ends, with history, the words arrive with 1 line and go with the next message.
  rec.then = { words: "call the plumber" };
  h.t.clock.advance(300_000);
  await h.run(2);
  expect(await warningsOf(h, "lost-message")).toEqual([]);
  expect((await historyOf(h)).filter((x) => x.startsWith("Resolved: Missed message")).length).toBe(1);
  expect((await lines(h)).filter((x) => lineLike("lineLateWords").test(x)).length).toBe(1);
  h.telegram.say(501, 501, "so?");
  await h.run(3);
  expect(prompts(h).at(-1)).toContain("call the plumber");
}, SLOW);

test("[VN23] with no recognizer set a voice note gets a line asking the person to type it, and goes on with its audio", async () => {
  const { h, rec, start } = await voiceHome({}, { recognizer: false });
  await h.person("Mara Lind", { telegram: 501 });
  await start();
  const m = h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(3);
  expect(await lines(h)).toEqual([line("lineNoRecognizer")]);
  const [f] = await h.sql`select path from files`;
  expect(prompts(h)[0]).toContain(`[voice note voice-${m.message_id}.ogg: ${f.path}]\n${line("agentNotTranscribed")}`);
  expect(rec.pieces).toEqual([]);
}, SLOW);

test("[VN24] when a note's words are ready the Hub writes a stamp of that time, once, beside the message's own stamps", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  rec.plan = [{ fail: "down" }];
  rec.then = { words: "stamped" };
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(3);
  expect((await h.sql`select transcribed_at from voices`)[0].transcribed_at).toBeNull();
  h.t.clock.advance(300_000);
  await h.run(1);
  const ready = h.t.clock.now().getTime();
  await h.run(2);
  const at = new Date((await h.sql`select transcribed_at from voices`)[0].transcribed_at).getTime();
  expect(at).toBeGreaterThanOrEqual(ready - 1000);
  expect(at).toBeLessThanOrEqual(ready + 1000);
  const cols = await h.sql`select column_name from information_schema.columns where table_name = 'voices'` as { column_name: string }[];
  expect(cols.map((c) => c.column_name).filter((c) => /duration|took|elapsed|_ms$|_seconds$/.test(c))).toEqual([]);
}, SLOW);

test("[VN30] only a voice note recorded in the app is transcribed: an audio file sent as a file, on Telegram or Discord, is a file like any other", async () => {
  const { h, rec, start } = await voiceHome();
  const { discord: dc } = await h.person("Mara Lind", { telegram: 501, discord: "111" });
  await start();
  h.telegram.say(501, 501, "this song", { audio: "song.mp3", bytes: makeNote(2) });
  h.discord.say(dc!.place, "111", "", { files: [{ name: "memo.ogg", type: "audio/ogg" }] });
  h.discord.say(dc!.place, "111", "", { voice: true, files: [{ name: "voice-message.ogg", type: "audio/ogg" }] });
  await h.run(6);
  const files = await h.sql`select f.kind, f.name, v.file is not null as voice from files f left join voices v on v.file = f.id order by f.id` as any[];
  expect(files.map((f) => `${f.kind} ${f.name} ${f.voice}`)).toEqual(["file song.mp3 false", "file memo.ogg false", "voice voice-message.ogg true"]);
  expect(prompts(h).join("\n")).toContain("[file song.mp3: ");
}, SLOW);

test("[VN03] one recognizer serves the whole household, as the setting chooses it, and nobody is asked for consent", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  await h.person("Jon Lind", { telegram: 502 });
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  h.telegram.say(502, 502, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  expect(rec.pieces.length).toBe(2);
  expect(await h.sql`select * from questions`).toEqual([]);
  expect(prompts(h).every((p) => p.includes(`[${line("kindVoice")}'s words`))).toBe(true);
  const base = readSettings(h.t.home.settings).settings;
  expect(recognizerFor(h.t.home, h.t.programs, { ...base, recognizer: "none" }, h.t.work)).toBeNull();
  expect(recognizerFor(h.t.home, h.t.programs, { ...base, recognizer: "deepgram" }, h.t.work)).toBeInstanceOf(Deepgram);
  expect(recognizerFor(h.t.home, h.t.programs, { ...base, recognizer: "parakeet" }, h.t.work)).toBeInstanceOf(Parakeet);
  // Deepgram picked before its key is set: Parakeet, where installed, goes on transcribing until the key is there.
  const program = join(voiceDir(h.t.home), "sherpa-onnx-v1", "bin", "sherpa-onnx-offline");
  mkdirSync(dirname(program), { recursive: true });
  writeFileSync(program, "");
  mkdirSync(join(voiceDir(h.t.home), PARAKEET_MODEL));
  expect(recognizerFor(h.t.home, h.t.programs, { ...base, recognizer: "deepgram" }, h.t.work)).toBeInstanceOf(Parakeet);
  mkdirSync(h.t.home.keys, { recursive: true });
  writeFileSync(join(h.t.home.keys, "deepgram"), "dg-test-key\n");
  expect(recognizerFor(h.t.home, h.t.programs, { ...base, recognizer: "deepgram" }, h.t.work)).toBeInstanceOf(Deepgram);
}, SLOW);

test("[VN21] while it downloads the card says downloading what you sent; while it transcribes, once the person's transcribe limit passes, transcribing your voice note", async () => {
  const { h, rec, start } = await voiceHome();
  const { id, discord: dc } = await h.person("Mara Lind", { telegram: 501, discord: "111" });
  await h.sql`update people set transcribe_limit = 30 where id = ${id}`;
  let open = () => {};
  rec.gate = new Promise<void>((r) => { open = r; });
  rec.then = { words: "two minutes of news" };
  await start();
  const photo = h.discord.say(dc!.place, "111", "", { files: [{ name: "plant.jpg", type: "image/jpeg" }] });
  let release = () => {};
  h.discord.holdFile(photo.attachments[0]!.id, new Promise<void>((r) => { release = r; }));
  const note = h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(120) });
  await h.run(20, ["voice", "file"]);
  expect(await h.card(String(note.message_id))).toBeNull();
  await h.run(12, ["voice", "file"]);
  expect((await h.card(photo.id))?.text).toMatch(/^-# downloading attachment · 3\ds$/);
  expect((await h.card(String(note.message_id)))?.text).toMatch(/^transcribing voice message · 3\ds$/);
  release();
  open();
  await h.run(4);
  expect(prompts(h).join("\n")).toContain("two minutes of news two minutes of news");
}, SLOW);

test("[VN11][VN36] words missing in the middle: the words so far go on, a piece with none said as the seconds it leaves out", async () => {
  const { h, rec, start } = await voiceHome({ pieceLength: 20 });
  await h.person("Mara Lind", { telegram: 501 });
  rec.plan = [{ words: "first part" }, { fail: "timeout" }];
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(30, [[19.8, 20.2]]) });
  await h.run(4);
  expect(prompts(h)[0]).toContain(line("agentWordsComing", { words: "first part [... 10 s not transcribed]" }));
}, SLOW);

test("[CH17] a voice note's transcription and a file's download are jobs of their chat: closing the chat stops them and waits for them, and a closed chat admits neither again", async () => {
  const { h, rec, start } = await voiceHome();
  const { telegram: tg } = await h.person("Mara Lind", { telegram: 501 });
  rec.then = "hang";
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(30) });
  h.telegram.say(501, 501, "", { photo: true, failFile: 100_000 });
  await h.run(3, ["voice"]);
  for (let i = 0; i < 200 && rec.hanging === 0; i++) await Bun.sleep(20);
  expect(rec.hanging).toBe(1);
  expect((await h.sql`select kind from jobs where chat = ${tg!.id} and stopped_at is null order by kind`).map((j: any) => j.kind)).toContain("voice");
  await closeChat(h.sql, tg!.id, "archiving");
  await h.run(3);
  expect([rec.stopped, rec.hanging]).toEqual([1, 0]);
  expect(await h.sql`select kind from jobs where chat = ${tg!.id} and stopped_at is null`).toEqual([]);
  expect((await h.sql`select state, words from voices`)[0]).toEqual({ state: "waiting", words: null });
  const tries = h.telegram.requests.filter((r) => r.method === "getFile").length;
  h.t.clock.advance(600_000);
  await h.run(3);
  expect(h.telegram.requests.filter((r) => r.method === "getFile").length).toBe(tries);
  expect(rec.pieces).toHaveLength(1);
  expect((await h.sql`select count(*)::int as n from jobs where chat = ${tg!.id} and kind = 'voice'`)[0].n).toBe(1);
}, SLOW);

test("[VN07] a short note allows a slow start and one prompt retry before the outage notice and the next turn", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = "hang";
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  h.telegram.say(501, 501, "and then?");
  await h.run(2, ["voice"]);
  for (let i = 0; i < 200 && rec.hanging === 0; i++) await Bun.sleep(20);
  expect(rec.hanging).toBe(1);
  expect(await lines(h)).toEqual([]);
  expect(h.t.engines.calls()).toEqual([]);
  await h.run(14, ["voice"]);
  expect(rec.stopped).toBe(0);
  await h.run(8, ["voice"]);
  expect(rec.stopped).toBe(1);
  expect(rec.hanging).toBe(1);
  expect(await lines(h)).toEqual([]);
  expect(prompts(h)).toEqual([]);
  await h.run(18, ["voice"]);
  await h.run(3);
  expect(rec.stopped).toBe(2);
  expect(rec.hanging).toBe(0);
  expect(await lines(h)).toEqual([FAILED]);
  expect(prompts(h)[0]).toMatch(lineLike("agentWordsComing"));
  expect(prompts(h)[1]).toContain("and then?");
}, SLOW);

test("[CH17][VN07] a transcription's job ends only once its recognizer has stopped and cleaned up after itself", async () => {
  const { h, rec, start } = await voiceHome();
  const { telegram: tg } = await h.person("Mara Lind", { telegram: 501 });
  rec.then = "hang";
  let release = () => {};
  rec.cleanup = new Promise<void>((r) => { release = r; });
  // Let go before the chats stop, also when an assertion below fails, so the runtime's stop never waits on it.
  onDone(async () => release());
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(30) });
  await h.run(2, ["voice", "turn"]);
  for (let i = 0; i < 200 && rec.hanging === 0; i++) await Bun.sleep(20);
  expect(rec.hanging).toBe(1);
  await closeChat(h.sql, tg!.id, "archiving");
  await h.run(3, ["voice", "turn"]);
  await Bun.sleep(100);
  expect(rec.stopped).toBe(1);
  expect((await h.sql`select kind from jobs where chat = ${tg!.id} and stopped_at is null`).map((j: any) => j.kind)).toEqual(["voice"]);
  release();
  await h.run(3);
  expect(await h.sql`select kind from jobs where chat = ${tg!.id} and stopped_at is null`).toEqual([]);
}, SLOW);

test("[VN05] a stop asked before ffmpeg or the recognizer starts is kept: neither program is started", async () => {
  const t = testHome();
  const marker = join(t.root, "started");
  for (const name of ["ffmpeg", "sherpa-onnx-offline"]) {
    writeFileSync(join(t.bin, name), `#!/bin/sh\ntouch ${marker}\n`);
    chmodSync(join(t.bin, name), 0o755);
  }
  await expect(decode(join(t.bin, "ffmpeg"), join(t.root, "note.ogg"), t.programs, AbortSignal.abort())).rejects.toThrow(line("causeStopped"));
  const heard = await new Parakeet(join(t.bin, "sherpa-onnx-offline"), join(t.root, "model"), join(t.root, "tmp"), t.programs.path).transcribe(new Uint8Array(44), AbortSignal.abort());
  expect(heard).toEqual({ ok: false, cause: line("causeStopped") });
  expect(existsSync(marker)).toBe(false);
});

test("[VN08] when the recognizer works again one line alone tells it, with the count of waiting notes, however many notes finish at once", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { fail: "down" };
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  expect(rec.pieces.length).toBe(2);
  let open = () => {};
  rec.gate = new Promise<void>((r) => { open = r; });
  rec.then = { words: "it works" };
  h.t.clock.advance(300_000);
  await h.run(2, ["voice"]);
  for (let i = 0; i < 100 && rec.pieces.length < 4; i++) await Bun.sleep(20);
  expect(rec.pieces.length).toBe(4);
  open();
  await h.run(3);
  expect((await lines(h)).filter((x) => x.startsWith("Transcription works again"))).toEqual([line("lineRecognizerBack", { notes: "2" })]);
  expect((await h.sql`select state from voices order by file`).map((v: any) => v.state)).toEqual(["done", "done"]);
}, SLOW);

test("[VN34] late words go with the next message only once its engine takes the prompt: a turn that ends before it leaves them for the message after", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { fail: "down" };
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  rec.then = { words: "oat milk and eggs" };
  h.t.clock.advance(300_000);
  await h.run(2);
  expect((await h.sql`select state from voices`)[0].state).toBe("done");
  // The engine ends without taking the prompt.
  h.script({ steps: [{ silent: true }] });
  const lost = h.telegram.say(501, 501, "did you get it?");
  await h.run(3);
  expect(prompts(h)[1]).toContain("oat milk and eggs");
  // A silent end may have read the message, so it is a cut-off turn, never sent again (CT03).
  expect((await h.message(String(lost.message_id))).outcome).toBe("cut");
  h.script({ steps: [{ text: "got it" }] });
  h.telegram.say(501, 501, "again?");
  await h.run(3);
  expect(prompts(h)[2]).toContain("oat milk and eggs");
  h.telegram.say(501, 501, "once more");
  await h.run(3);
  expect(prompts(h)[3]).not.toContain("oat milk and eggs");
}, SLOW);

test("[VN34][MS25] late words taken by a turn its login refused stay that message's: its retry once the login works brings them again", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { fail: "down" };
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  rec.then = { words: "oat milk and eggs" };
  h.t.clock.advance(300_000);
  await h.run(2);
  expect((await h.sql`select state from voices`)[0].state).toBe("done");
  // The engine takes the prompt, then its login is refused: the message waits for the login (MS25).
  h.script({ steps: [{ refuse: { claude: "authentication_failed" } }] });
  const held = h.telegram.say(501, 501, "did you get it?");
  await h.run(4);
  expect((await h.message(String(held.message_id))).held).toBe("login");
  expect(prompts(h)[1]).toContain("oat milk and eggs");
  // Logged in again: the retry of the same message still carries the words.
  h.script({});
  await h.run(5 * 60);
  expect((await h.message(String(held.message_id))).delivered_at).not.toBeNull();
  expect(prompts(h).at(-1)).toContain("oat milk and eggs");
}, SLOW);

test("[VN34] words that are ready after their message went on while they were being made still get their line: the note is read as its words are stored", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  // ffmpeg is held until the test lets it go, so the message goes on while the note is being decoded.
  const go = join(h.t.root, "go");
  const real = realpathSync(Bun.which("ffmpeg")!);
  rmSync(join(h.t.bin, "ffmpeg"));
  writeFileSync(join(h.t.bin, "ffmpeg"), `#!/bin/sh\nwhile [ ! -f ${go} ]; do /bin/sleep 0.05; done\nexec ${real} "$@"\n`);
  chmodSync(join(h.t.bin, "ffmpeg"), 0o755);
  rec.then = { words: "slow words" };
  await start();
  const sentAt = h.t.clock.now();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2), at: sentAt });
  await h.run(63, ["voice"]);
  expect(prompts(h)[0]).toMatch(lineLike("agentWordsComing"));
  writeFileSync(go, "");
  for (let i = 0; i < 30 && (await h.sql`select state from voices`)[0].state !== "done"; i++) { await h.run(1, ["voice"]); await Bun.sleep(50); }
  await h.run(2);
  expect(await lines(h)).toEqual([line("lineLateWords", { time: shownTime(sentAt, "UTC") })]);
}, SLOW);

test("[VN11] the retry window is watched on the clock: when it passes between two tries the person is told then, once, and the Board shows the lost message", async () => {
  const { h, rec, start } = await voiceHome({ retryWait: 120, retryWindow: 1 });
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { fail: "down" };
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(3);
  expect((await lines(h)).length).toBe(1);
  h.t.clock.advance(3_600_000);
  await h.run(2);
  expect(rec.pieces.length).toBe(1);
  expect((await lines(h)).slice(1)).toEqual([line("lineVoiceWindow", { hours: "1" })]);
  expect((await warningsOf(h, "lost-message")).length).toBe(1);
  h.t.clock.advance(600_000);
  await h.run(2);
  expect((await lines(h)).length).toBe(2);
}, SLOW);

test("[VN33] a voice note's audio and words are deleted the set days after its answer; one whose words came after its message went on is kept until the answer that carried them", async () => {
  const { h, rec, start } = await voiceHome({ deleteAfter: 1 });
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { words: "first note" };
  // The night's harvest is no part of this: it would read the same chat with the same engine.
  setting(h, { harvestMode: "never" });
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  const [a] = await h.sql`select f.path, v.words_path from files f join voices v on v.file = f.id`;
  expect(existsSync(a.path) && existsSync(a.words_path)).toBe(true);
  h.t.clock.advance(86_400_000 + 10_000);
  await h.run(2);
  expect(existsSync(a.path) || existsSync(a.words_path)).toBe(false);
  // The second note's words do not come before its message goes on.
  rec.then = { fail: "down" };
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  const [b] = await h.sql`select f.id, f.path from files f order by f.id desc limit 1`;
  expect(prompts(h)[1]).toMatch(lineLike("agentWordsComing"));
  h.t.clock.advance(2 * 86_400_000);
  await h.run(2);
  expect(existsSync(b.path)).toBe(true);
  rec.then = { words: "second note" };
  h.t.clock.advance(300_000);
  await h.run(2);
  const words = (await h.sql`select words_path from voices where file = ${b.id}`)[0].words_path;
  h.t.clock.advance(2 * 86_400_000);
  await h.run(2);
  expect(existsSync(b.path) && existsSync(words)).toBe(true);
  h.telegram.say(501, 501, "next");
  await h.run(3);
  expect(prompts(h).at(-1)).toContain("second note");
  h.t.clock.advance(86_400_000 - 10_000);
  await h.run(2);
  expect(existsSync(b.path) && existsSync(words)).toBe(true);
  h.t.clock.advance(20_000);
  await h.run(2);
  expect(existsSync(b.path) || existsSync(words)).toBe(false);
}, SLOW);

test("[VN31] a voice note's words are written beside it only inside the Hub's home: a words file that is a link, or a voice folder that is one, is never written through", () => {
  const t = testHome();
  const outside = join(t.root, "elsewhere");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "kept.txt"), "keep\n");
  const voice = join(personFolder(t.home, 1), "voice");
  mkdirSync(voice, { recursive: true });
  symlinkSync(join(outside, "kept.txt"), join(voice, "note.txt"));
  expect(() => writeWords(t.home, join(voice, "note.txt"), "words\n")).toThrow();
  const linked = join(personFolder(t.home, 2), "voice");
  mkdirSync(join(linked, ".."), { recursive: true });
  symlinkSync(outside, linked);
  expect(() => writeWords(t.home, join(linked, "kept.txt"), "words\n")).toThrow(lineLike("causeBehindLink"));
  expect(readFileSync(join(outside, "kept.txt"), "utf8")).toBe("keep\n");
  // Inside, a words file is written, and one written before is written anew.
  writeWords(t.home, join(voice, "other.txt"), "first\n");
  writeWords(t.home, join(voice, "other.txt"), "second\n");
  expect(readFileSync(join(voice, "other.txt"), "utf8")).toBe("second\n");
});

test("[VN31] a stored voice note whose audio became a link is never read: ffmpeg never decodes what the link leads to, nothing of it reaches the recognizer, and the try fails as any failed try", async () => {
  const { h, rec, start } = await voiceHome();
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { fail: "down" };
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  expect(rec.pieces.length).toBe(1);
  // Before the next try its audio is a link to a note outside the Hub's home, one ffmpeg could decode.
  const [f] = await h.sql`select path from files`;
  const outside = join(h.t.root, "elsewhere");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, basename(f.path)), makeNote(2));
  rmSync(f.path);
  symlinkSync(join(outside, basename(f.path)), f.path);
  rec.then = { words: "words from outside" };
  h.t.clock.advance(300_000);
  await h.run(3);
  expect(rec.pieces.length).toBe(1);
  expect((await h.sql`select state, cause from voices`)[0]).toEqual({ state: "failed", cause: line("causeReadBehindLink", { path: f.path }) });
  expect(prompts(h).join("\n")).not.toContain("words from outside");
}, SLOW);

test("[VN33] when a voice note expires its words go with it: the store keeps none, and a reply to it brings the agent no words", async () => {
  const { h, rec, start } = await voiceHome({ deleteAfter: 1 });
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { words: "the door code is 4711" };
  // The night's harvest is no part of this: it would read the same chat with the same engine.
  setting(h, { harvestMode: "never" });
  await start();
  const note = h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  expect(prompts(h)[0]).toContain("the door code is 4711");
  h.t.clock.advance(86_400_000 + 10_000);
  await h.run(2);
  const [v] = await h.sql`select v.words, v.pieces, f.deleted_at from voices v join files f on f.id = v.file`;
  expect(v.deleted_at).not.toBeNull();
  expect([v.words, v.pieces]).toEqual([null, null]);
  h.telegram.say(501, 501, "what did I say?", { replyTo: note.message_id });
  await h.run(3);
  expect(prompts(h)[1]).toContain(line("agentFileDeleted", { kind: "voice", name: `note voice-${note.message_id}.ogg` }));
  expect(prompts(h)[1]).not.toContain("4711");
}, SLOW);

test("[VN18][VN19] the clock raises a lost message only for a note that still fails: words stored while the window is checked raise nothing and say nothing", async () => {
  const { h, rec, start } = await voiceHome({ retryWait: 120, retryWindow: 1 });
  await h.person("Mara Lind", { telegram: 501 });
  rec.then = { fail: "down" };
  await start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(3);
  expect(await lines(h)).toEqual([line("lineRecognizerFailed", { wait: "7200" })]);
  // Its words are being stored, by another transaction, as the clock passes the retry window and the note is read as failing.
  const [f] = await h.sql`select file from voices`;
  const words = await holdRows(h, (q) => q`update voices set state = 'done', words = 'kept' where file = ${f.file}`);
  h.t.clock.advance(3_600_000);
  await words.waiting();
  await words.release();
  await h.run(2);
  expect(await warningsOf(h, "lost-message")).toEqual([]);
  expect((await lines(h)).length).toBe(1);
}, SLOW);
