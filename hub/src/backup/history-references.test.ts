import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { chatOf } from "../chat/lifecycle.ts";
import { intake } from "../chat/intake.ts";
import { history } from "../chat/turns.ts";
import type { Replied } from "../chat/app.ts";
import { readSettings } from "../settings/settings.ts";
import { lateWords } from "../voice/words.ts";
import { writeInHome } from "../home.ts";
import { copyNow } from "./copy.ts";
import { backupRig } from "./test-backup.ts";

afterEach(doneAll);
const SLOW = 240_000;
async function setup() {
  const r = await backupRig();
  const { id: person, discord: chat } = await r.h.person("Mara Lind", { discord: "4242" });
  setting(r.h, { backupFull: "off", historyMessages: 1, oldHistory: "on" });
  const at = new Date(r.h.t.clock.now().getTime() - 91 * 86_400_000);
  const old = async (text: string) => {
    const id = Number((await r.h.sql`insert into messages
    (chat, person, platform_id, text, answer, taken, received_at, acked_at, started_at, answered_at, delivered_at)
    values (${chat!.id}, ${person}, ${text}, ${text}, ${`answer ${text}`}, true, ${at}, ${at}, ${at}, ${at}, ${at}) returning id`)[0].id);
    await r.h.sql`update chats set harvested_to = ${id} where id = ${chat!.id}`;
    return id;
  };
  const incoming = async (id: string, replyTo: string | null = null, replied: Replied | null = null) => {
    await intake({ ...r.deps, log: r.h.t.log, apps: {} }, "discord", { cursor: null, messages: [{
      id, place: chat!.place!, account: "4242", name: "Mara Lind", own: false, edit: false, text: id, sentAt: r.h.t.clock.now(), replyTo, replied, files: [],
    }] }, chat!.id);
    return Number((await r.h.message(id)).id);
  };
  const words = async (id: number) => (await r.h.sql`select text from messages where id = ${id}`)[0].text;
  const context = async (before: number) => (await history(r.deps, (await chatOf(r.h.sql, chat!.id))!, before, "UTC", readSettings(r.h.t.home.settings).settings, 200_000)).join("\n");
  const answer = async () => { r.h.script({ steps: [{ text: "Answered safely." }] }); await r.h.start(); await r.h.run(5); };
  const prompts = () => r.h.t.engines.calls().map((c) => c.stdin).join("\n");
  return { r, person, chat: chat!, at, old, incoming, words, context, answer, prompts };
}

test("[X25][MS11] queued turns preserve the history window before the first resumed turn", async () => {
  const s = await setup();
  const obsolete = await s.old("obsolete exchange");
  const needed = await s.old("context before the queue");
  const first = await s.incoming("first queued question");
  await s.incoming("second queued question");
  const before = await s.context(first);
  expect(before).toContain("context before the queue");
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await s.words(obsolete)).toBe("");
  expect(await s.context(first)).toBe(before);
  expect(await s.words(needed)).toBe("context before the queue");
  await s.answer();
  expect(s.prompts()).toContain("context before the queue");
  expect((await s.r.h.message("first queued question")).answer).toContain("Answered safely.");
}, SLOW);

test("[X25][MS31] queued replies keep bot answers and standalone posts live through backup", async () => {
  const s = await setup();
  const original = await s.old("recipe request");
  await s.old("newer context");
  for (const [message, platform, text] of [[original, "answer-post", "Bake for forty minutes"], [null, "standalone-post", "The timer is ready"]] as const) {
    await s.r.h.sql`insert into posts (message, chat, platform_id, kind, text, stored_at, next_try_at, delivered_at)
      values (${message}, ${s.chat.id}, ${platform}, 'answer', ${text}, ${s.at}, ${s.at}, ${s.at})`;
    await s.incoming(`reply to ${platform}`, platform, { id: platform, account: "bot", own: true, text, sentAt: s.at, files: [] });
  }
  expect((await s.r.h.sql`select 1 from messages where kind = 'replied'`).length).toBe(0);
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await s.words(original)).toBe("recipe request");
  await s.answer();
  expect(s.prompts()).toContain("Bake for forty minutes");
  expect(s.prompts()).toContain("The timer is ready");
}, SLOW);

test("[X25][MS31] a reply after archival quotes the original supplied by the platform", async () => {
  const s = await setup();
  const original = await s.old("Grandma's pie recipe");
  await s.old("newer context");
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await s.words(original)).toBe("");
  await s.incoming("How many apples?", "Grandma's pie recipe", { id: "Grandma's pie recipe", account: "4242", own: false, text: "Grandma's pie recipe", sentAt: s.at, files: [] });
  // The missing answer remains archived; rehydrating a quotation does not make an empty exchange fresh history.
  expect(await s.context(Number.MAX_SAFE_INTEGER)).not.toContain("Grandma's pie recipe");
  await s.answer();
  expect(s.prompts()).toContain(": Grandma's pie recipe]");
  expect((await s.r.h.message("How many apples?")).answer).toContain("Answered safely.");
}, SLOW);

releaseTest("[X25][VN34][MS30] completed voice words and downloaded files stay live until deferred delivery", async () => {
  const s = await setup();
  const voice = await s.old("old voice message");
  const photo = await s.old("old photo message");
  await s.old("newer context");
  const path = join(s.r.h.t.home.root, "note.ogg");
  writeInHome(s.r.h.t.home, path, "audio", { fresh: true });
  const file = (await s.r.h.sql`insert into files (message, ref, kind, name, path, saved_at, next_try_at, came_at)
    values (${voice}, 'voice-ref', 'voice', 'note.ogg', ${path}, ${s.at}, ${s.at}, ${s.at}) returning id`)[0].id;
  await s.r.h.sql`insert into voices (file, state, words, went_on, next_try_at) values (${file}, 'done', 'Use two cups of flour', ${voice}, ${s.at})`;
  await s.r.h.sql`insert into files (message, ref, kind, name, path, description, missed_by, saved_at, next_try_at, came_at)
    values (${photo}, 'photo-ref', 'photo', 'recipe.jpg', ${path}, 'A recipe card', ${photo}, ${s.at}, ${s.at}, ${s.at})`;
  const deferred = () => lateWords(s.r.h.sql, s.chat.id, s.person, Number.MAX_SAFE_INTEGER, () => "earlier");
  expect((await deferred()).lines.join("\n")).toContain("Use two cups of flour");
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect((await deferred()).lines.join("\n")).toContain("Use two cups of flour");
  expect(await s.words(photo)).toBe("old photo message");
  await s.incoming("Use the recipe");
  await s.answer();
  expect(s.prompts()).toContain("Use two cups of flour");
  expect((await s.r.h.sql`select went_with from voices where file = ${file}`)[0].went_with).not.toBeNull();
  await s.r.h.stop({ endTurns: true });
  await s.r.h.sql`update chats set harvested_to = (select max(id) from messages where chat = ${s.chat.id}) where id = ${s.chat.id}`;
  await s.r.h.sql`update posts set harvested = true`;
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await s.words(voice)).toBe("old voice message");
  expect(await s.words(photo)).toBe("old photo message");
  // Its receiving turn still needs the media for its own readable archival copy.
  s.r.h.t.clock.advance(93 * 86_400_000);
  setting(s.r.h, { historyMessages: 0 });
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await s.words(voice)).toBe("");
  expect(await s.words(photo)).toBe("");
}, SLOW);
