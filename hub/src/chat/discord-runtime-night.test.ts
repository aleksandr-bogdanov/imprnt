import { afterEach, expect, test } from "bun:test";
import { doneAll, onDone } from "../test-home.ts";
import { Discord } from "./discord.ts";
import { keepCards } from "./cards.ts";
import { startJob } from "./jobs.ts";
import { request } from "./lifecycle.ts";
import { postChat } from "./posts.ts";
import { chatHome, runUntil, setting } from "./test-chats.ts";
import { household } from "./test-lifecycle.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

// A regression must fail on the stored effect, even when the broken adapter leaves the pass waiting on a reset.
const bounded = (work: Promise<unknown>) => Promise.race([work, Bun.sleep(1000)]);

for (const global of [false, true]) test(`[CH10][CH17][CH23] a ${global ? "global" : "channel-list"} Discord limit cannot hold archive, delete or job stopping`, async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5, slowRead: 600 });
  const archive = await h.chat(mara.id, "discord", "Recipes");
  const remove = await h.chat(mara.id, "discord", "Garden");
  // Finish the new chats' initial reads before the list becomes rate limited.
  await h.run(1);
  const stopped: number[] = [];
  for (const chat of [archive, remove]) await startJob(h.sql, {
    chat: chat.id, kind: "worker", label: "the worker Plan meals", machine: h.t.machine, at: h.t.clock.now(),
  }, () => { stopped.push(Number(chat.id)); });
  const path = `/guilds/${h.discord.guild.id}/channels`;
  const before = h.discord.requests.length;
  const reset = h.t.clock.now().getTime() + 35_000;
  h.discord.limits.push({ method: "GET", path, until: reset, remaining: 0, bucket: "channels", global });
  await bounded(h.run(5));
  expect(h.discord.requests.slice(before).filter((r) => r.path.endsWith(path))).toHaveLength(1);
  for (const [chat, kind] of [[archive, "archive"], [remove, "delete"]] as const) {
    await request(h.sql, { chat: chat.id, kind, person: mara.id, at: h.t.clock.now() });
  }
  // The next pass closes both chats. The following machine pass must stop their jobs before any reset.
  for (let i = 0; i < 3; i++) { h.t.clock.advance(1000); await bounded(h.chats!.idle()); }
  expect((await h.sql`select state from chats where id = ${archive.id}`)[0].state).not.toBe("open");
  expect((await h.sql`select state from chats where id = ${remove.id}`)[0]?.state).not.toBe("open");
  expect(stopped.sort()).toEqual([Number(archive.id), Number(remove.id)].sort());
  expect(await h.sql`select id from jobs where chat in (${archive.id}, ${remove.id}) and stopped_at is null`).toEqual([]);
  await h.run(20);
  expect(h.t.clock.now().getTime()).toBeLessThan(reset);
  if (global) expect((await h.sql`select text from posts where kind = 'lineArchiveNotDone'`)[0].text).toContain(line("causeDiscordRateLimited"));
  expect(h.discord.requests.slice(before).filter((r) => r.path.endsWith(path))).toHaveLength(1);
  // Once Discord permits work, the deferred platform steps finish too.
  await h.run(15);
  expect((await h.sql`select state from chats where id = ${archive.id}`)[0].state).toBe("archived");
  expect(await h.sql`select id from chats where id = ${remove.id}`).toEqual([]);
  expect(h.discord.requests.slice(before).filter((r) => r.path.endsWith(path)).length).toBeGreaterThan(1);
}, SLOW);

test("[MS20][MS21][PC16] five Discord 429 deliveries count, notify once and show the undelivered card while reset deferrals count nothing", async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await h.start({ parts: { post: false } });
  const message = h.discord.say(chat.place, "111", "Plan dinner");
  expect((await runUntil(h, message.id, (r) => r.answered_at !== null)).answer).toBe("answered on opus");
  await h.stop();
  const app = new Discord(h.discord.url, h.discord.token, h.t.clock);
  let posting: Promise<void> | undefined;
  onDone(async () => { app.close(); await posting; });
  const deps = { sql: h.sql, clock: h.t.clock, log: h.t.log, settingsFile: h.t.home.settings, machine: h.t.machine, apps: { discord: app } };
  const path = `/channels/${chat.place}/messages`;
  const attempts = () => h.discord.requests.filter((r) => r.method === "POST" && r.path.endsWith(path));
  const answer = async () => (await h.sql`select * from posts where chat = ${chat.id} and kind = 'answer'`)[0];
  // Posting the card consumes the last permitted request. Deferring the answer is not a failed delivery.
  h.discord.limits.push({ method: "POST", path, until: h.t.clock.now().getTime() + 1250, remaining: 1, bucket: "posts" });
  await keepCards(deps, chat.id);
  await postChat(deps, chat.id);
  expect(await answer()).toMatchObject({ tries: 0, told: false, cause: null });
  expect(attempts()).toHaveLength(1);
  h.t.clock.advance(1250);
  for (let i = 1; i <= 5; i++) {
    const reset = h.t.clock.now().getTime() + 1250;
    h.discord.limits.push({ method: "POST", path, until: reset, remaining: 0, bucket: "posts" });
    await bounded(posting = postChat(deps, chat.id));
    const row = await answer();
    expect(row.tries).toBe(i);
    expect(new Date(row.next_try_at).getTime()).toBe(reset);
    expect(row.told).toBe(i === 5);
    expect(row.unsure).toBe(false);
    h.t.clock.advance(1249);
    await postChat(deps, chat.id);
    expect(attempts()).toHaveLength(i + 1);
    expect((await answer()).tries).toBe(i);
    await keepCards(deps, chat.id);
    if (i === 5) expect((await h.card(message.id))!.text).toContain(`**${line("leadNotDelivered")}**`);
    h.t.clock.advance(1);
  }
  await postChat(deps, mara.discord!.id);
  expect(h.discord.posts(mara.discord!.place)).toEqual([`-# ${line("lineNotDelivered", { chat: "Recipes", cause: "429 You are being rate limited." })}`]);
  await postChat(deps, chat.id);
  await keepCards(deps, chat.id);
  expect((await h.message(message.id)).delivered_at).not.toBeNull();
  expect(h.discord.posts(chat.place).filter((p) => p === "answered on opus")).toHaveLength(1);
  expect(await h.sql`select id from posts where kind = 'lineNotDelivered'`).toHaveLength(1);
}, SLOW);
