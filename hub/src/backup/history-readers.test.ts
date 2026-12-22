import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { coveredTalk, talkOf } from "../chat/harvest.ts";
import { intake } from "../chat/intake.ts";
import type { IncomingFile } from "../chat/app.ts";
import { writeInHome } from "../home.ts";
import { copyNow } from "./copy.ts";
import { archivedHistory } from "./restore.ts";
import { backupRig } from "./test-backup.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);
const SLOW = 240_000;
const DAY = 86_400_000;
const WORDS = "Use two cups of flour";

async function setup() {
  const r = await backupRig();
  const { id: person, discord: chat } = await r.h.person("Mara Lind", { discord: "4242" });
  setting(r.h, { backupFull: "off", historyMessages: 0, historyHours: 0, oldHistory: "on" });
  const at = new Date(r.h.t.clock.now().getTime() - 92 * DAY);
  const old = async (text: string) => Number((await r.h.sql`insert into messages
    (chat, person, platform_id, text, answer, taken, received_at, acked_at, started_at, answered_at, delivered_at)
    values (${chat!.id}, ${person}, ${crypto.randomUUID()}, ${text}, 'Recipe saved', true, ${at}, ${at}, ${at}, ${at}, ${at}) returning id`)[0].id);
  const talk = async () => talkOf(r.h.sql, (await r.h.sql`select id, harvested_to from chats where id = ${chat!.id}`)[0]);
  // The successful-harvest transaction: advance the message cursor and mark exactly the event versions it read.
  const covered = async () => {
    const read = await talk();
    await r.h.sql.begin(async (tx) => {
      await tx`update chats set harvested_to = (select max(id) from messages where chat = ${chat!.id}) where id = ${chat!.id}`;
      await coveredTalk(tx, read);
    });
  };
  const voice = async (message: number, words = WORDS) => {
    const path = join(r.h.t.home.root, `note-${message}.ogg`);
    const wordsPath = join(r.h.t.home.root, `note-${message}.txt`);
    writeInHome(r.h.t.home, path, "audio", { fresh: true });
    writeInHome(r.h.t.home, wordsPath, words, { fresh: true });
    const file = (await r.h.sql`insert into files (message, ref, kind, name, path, saved_at, next_try_at, came_at)
      values (${message}, ${String(message)}, 'voice', 'note.ogg', ${path}, ${at}, ${at}, ${at}) returning id`)[0].id;
    await r.h.sql`insert into voices (file, state, words, words_path, next_try_at) values (${file}, 'done', ${words}, ${wordsPath}, ${at})`;
    return file;
  };
  const incoming = async (id: string, original: string, text = "", files: IncomingFile[] = []) => {
    await intake({ ...r.deps, log: r.h.t.log, apps: {} }, "discord", { cursor: null, messages: [{
      id, place: chat!.place!, account: "4242", name: "Mara Lind", own: false, edit: false, text: id,
      sentAt: r.h.t.clock.now(), replyTo: original, files: [],
      replied: { id: original, account: "4242", own: false, text, sentAt: at, files },
    }] }, chat!.id);
    return Number((await r.h.message(id)).id);
  };
  const copy = async () => { expect(await copyNow(r.deps)).toMatchObject({ daily: "ok" }); };
  const moved = async (id: number) => (await r.h.sql`select moved_at from messages where id = ${id}`)[0].moved_at !== null;
  return { r, chat: chat!, person, at, old, talk, covered, voice, incoming, copy, moved };
}

releaseTest("[X25][HV07][HV36] backups preserve unharvested messages, attached and standalone Hub results and the exact question version", async () => {
  const s = await setup();
  const attached = await s.old("Already harvested request");
  await s.covered();
  const message = await s.old("An unsaved recipe");
  await s.voice(message);
  const postIds: number[] = [];
  for (const owner of [attached, null]) postIds.push(Number((await s.r.h.sql`insert into posts
    (message, chat, kind, text, stored_at, next_try_at, delivered_at)
    values (${owner}, ${s.chat.id}, 'result', ${owner ? 'Attached Hub result' : 'Standalone Hub result'}, ${s.at}, ${s.at}, ${s.at}) returning id`)[0].id));
  const q = Number((await s.r.h.sql`insert into questions (chat, person, kind, shows, buttons, state, asked_at, done_at, harvested, shown)
    values (${s.chat.id}, ${s.person}, 'delete', 'Approved recipe decision', '[]', 'approved', ${s.at}, ${s.at}, 'open:0', 'approved:1') returning id`)[0].id);
  const before = await s.talk();
  expect(before.map((t) => t.text).join("\n")).toContain(WORDS);
  expect(before).toHaveLength(4);
  // A failed or skipped harvest leaves these markers untouched; backup must leave the same retry input.
  await s.copy();
  expect(await s.talk()).toEqual(before);
  expect(await s.moved(message)).toBe(false);
  expect(await s.moved(attached)).toBe(false);
  await s.covered();
  expect(await s.talk()).toEqual([]);
  // A question edited after the snapshot is due again, even though its previous version was harvested.
  expect(await copyNow({ ...s.r.deps, between: async () => {
    await s.r.h.sql`update questions set version = version + 1, shown = state || ':' || (version + 1), details = 'Use the smaller pan' where id = ${q}`;
  } })).toMatchObject({ daily: "ok" });
  expect(await s.moved(message)).toBe(true);
  expect(await s.moved(attached)).toBe(true);
  for (const id of postIds) expect(await s.r.h.sql`select id from posts where id = ${id}`).toHaveLength(0);
  expect((await s.talk())[0]!.text).toContain("Use the smaller pan");
  await s.covered();
  await s.copy();
  expect(await s.r.h.sql`select id from questions where id = ${q}`).toHaveLength(0);
}, SLOW);

releaseTest("[X25][HV07][VN34][CT03] deferred voice words stay until the receiving recovered turn is harvested and archived", async () => {
  const s = await setup();
  const original = await s.old("Voice that arrived late");
  const file = await s.voice(original);
  await s.covered();
  const receiver = await s.old("Did the words arrive?");
  await s.r.h.sql`update chats set harvested_to = ${receiver} where id = ${s.chat.id}`;
  const carry = await s.old("");
  await s.r.h.sql`update messages set kind = 'carry-on', carry_of = ${receiver} where id = ${carry}`;
  await s.r.h.sql`update voices set went_on = ${original}, went_with = ${receiver} where file = ${file}`;
  const before = await s.talk();
  expect(before).toHaveLength(1);
  expect(before[0]!.text).toContain(WORDS);
  await s.copy();
  expect(await s.talk()).toEqual(before);
  expect(await s.moved(original)).toBe(false);
  await s.covered();
  await s.copy();
  expect(await s.moved(original)).toBe(false);
  expect(await s.moved(carry)).toBe(true);
  const copy = Number((await s.r.h.sql`select id from backup_copies where archive = 'chats' order by id desc limit 1`)[0].id);
  expect((await archivedHistory(s.r.deps, copy))!.some((entry) => entry.text.includes(WORDS))).toBe(true);
  await s.copy(); // The recovered original can now move too.
  await s.copy(); // No live reader remains for the late words.
  expect(await s.moved(original)).toBe(true);
}, SLOW);

test("[X25][MS31] quoted-only originals move after their last reply is harvested and archived", async () => {
  const s = await setup();
  await s.incoming("A reply", "quoted-original", "A recipe from before the Hub");
  const original = Number((await s.r.h.message("quoted-original")).id);
  s.r.h.script({ steps: [{ text: "Quoted recipe understood." }] });
  await s.r.h.start();
  await s.r.h.run(5);
  expect(s.r.h.t.engines.calls().map((c) => c.stdin).join("\n")).toContain("A recipe from before the Hub");
  expect((await s.r.h.message("A reply")).delivered_at).not.toBeNull();
  await s.r.h.stop({ endTurns: true });
  s.r.h.t.clock.advance(93 * DAY);
  await s.covered();
  await s.copy();
  expect(await s.moved(original)).toBe(false); // The referring reply was still live in this snapshot.
  await s.copy();
  expect(await s.moved(original)).toBe(true);
  expect((await s.r.h.message("quoted-original")).text).toBe("");
}, SLOW);

releaseTest("[X25][MS31][VN02] replying to an archived voice reloads its retained words and releases them again after the reply", async () => {
  const s = await setup();
  const original = await s.old("");
  const file = await s.voice(original);
  const receiver = await s.old("The words arrived later");
  await s.r.h.sql`update voices set went_on = ${original}, went_with = ${receiver} where file = ${file}`;
  const platform = (await s.r.h.sql`select platform_id from messages where id = ${original}`)[0].platform_id;
  await s.covered();
  await s.copy();
  await s.copy();
  expect(await s.moved(original)).toBe(true);
  expect((await s.r.h.sql`select words from voices where file = ${file}`)[0].words).toBeNull();
  await s.incoming("How much flour?", platform);
  // Another backup cannot erase the restored words while the new reply waits.
  await s.copy();
  const quotedCopy = Number((await s.r.h.sql`select id from backup_copies where archive = 'chats' order by id desc limit 1`)[0].id);
  s.r.h.script({ steps: [{ text: "Two cups." }] });
  await s.r.h.start();
  await s.r.h.run(5);
  expect((await s.r.h.message("How much flour?")).answer).toContain("Two cups.");
  expect(s.r.h.t.engines.calls().map((c) => c.stdin).join("\n")).toContain(WORDS);
  expect((await archivedHistory(s.r.deps, quotedCopy))!.find((entry) => entry.text.startsWith("How much flour?"))!.text).toContain(WORDS);
  await s.r.h.stop({ endTurns: true });
  s.r.h.t.clock.advance(93 * DAY);
  await s.covered();
  await s.copy();
  await s.copy();
  expect((await s.r.h.sql`select words from voices where file = ${file}`)[0].words).toBeNull();
}, SLOW);

test("[X25][VN02][VN34][CT03] Read chat history includes ready, deferred and recovered voice words with their carrying messages", async () => {
  const s = await setup();
  const ready = await s.old("Ready voice");
  await s.voice(ready, "Bake for forty minutes");
  const late = await s.old("Late voice");
  const lateFile = await s.voice(late, "Use the smaller pan");
  const receiver = await s.old("Here are the late words");
  await s.r.h.sql`update voices set went_on = ${late}, went_with = ${receiver} where file = ${lateFile}`;
  const recovered = await s.old("Recovered voice");
  await s.voice(recovered, WORDS);
  const carry = await s.old("");
  await s.r.h.sql`update messages set kind = 'carry-on', carry_of = ${recovered} where id = ${carry}`;
  await s.covered();
  await s.copy();
  expect(await s.moved(ready)).toBe(true);
  const copy = Number((await s.r.h.sql`select id from backup_copies where archive = 'chats' order by id desc limit 1`)[0].id);
  const transcript = (await archivedHistory(s.r.deps, copy))!;
  for (const [label, words] of [["Ready voice", "Bake for forty minutes"], ["Here are the late words", "Use the smaller pan"], ["Recovered voice", WORDS]]) {
    const spoken = transcript.filter((entry) => entry.text.includes(words!));
    expect(spoken).toHaveLength(1);
    expect(spoken[0]!.text).toContain(label!);
    expect(spoken[0]!.text).toMatch(lineLike("agentVoiceWords"));
    expect(spoken[0]!.answer).toBe("Recipe saved");
  }
  const page = await s.r.board.get(`/backup?copy=${copy}&history=1`);
  expect(page.text).toContain(WORDS);
  expect(page.text).toContain("Use the smaller pan");
  expect(page.text).toContain("Bake for forty minutes");
}, SLOW);
