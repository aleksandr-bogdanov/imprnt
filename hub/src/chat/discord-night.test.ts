import { afterEach, expect, test } from "bun:test";
import { PinnedClock } from "../clock.ts";
import { Discord } from "./discord.ts";
import { FakeDiscord } from "./test-discord.ts";

const clean: (() => void)[] = [];
afterEach(() => { while (clean.length) clean.pop()!(); });
const flush = () => Bun.sleep(20);
function setup() {
  const clock = new PinnedClock("2026-11-30T09:00:00Z");
  const fake = new FakeDiscord(clock);
  fake.now = () => clock.now();
  const app = new Discord(fake.url, fake.token, clock);
  clean.push(() => { app.close(); fake.stop(); });
  return { clock, fake, app };
}

for (const mode of ["bodyOnly", "headerOnly", "both"] as const) test(`[MS20][MS29] Discord ${mode} rate limit waits the fractional retry time, and another channel remains usable`, async () => {
  const { clock, fake, app } = setup();
  const channel = fake.channel("garden");
  const other = fake.channel("recipes");
  const path = `/channels/${channel.id}/messages`;
  fake.limits.push({ method: "POST", path, until: clock.now().getTime() + 5250, remaining: 0, bucket: "posts", ...(mode === "both" ? {} : { [mode]: true }) });
  const first = await app.post(channel.id, "hello");
  expect(first).toMatchObject({ ok: false, retryAt: new Date(clock.now().getTime() + 5250), unsure: false });
  expect(fake.requests.filter((r) => r.path.endsWith(path))).toHaveLength(1);
  expect((await app.post(other.id, "another chat")).ok).toBe(true);
  clock.advance(5249);
  expect(await app.post(channel.id, "hello")).toMatchObject({ ok: false, deferred: true });
  expect(fake.requests.filter((r) => r.path.endsWith(path))).toHaveLength(1);
  clock.advance(1);
  expect((await app.post(channel.id, "hello")).ok).toBe(true);
  expect(fake.posts(channel.id)).toEqual(["hello"]);
  expect(fake.requests.filter((r) => r.path.endsWith(path)).map((r) => r.at)).toEqual([Date.parse("2026-11-30T09:00:00Z"), clock.now().getTime()]);
});

test("[MS29] a limited message read waits instead of polling every five seconds and can be aborted", async () => {
  const { clock, fake, app } = setup();
  const channel = fake.channel("garden");
  const path = `/channels/${channel.id}/messages`;
  fake.limits.push({ method: "GET", path, until: clock.now().getTime() + 35000, remaining: 0, bucket: "reads" });
  const abort = new AbortController();
  const pending = app.read(channel.id, "0", { signal: abort.signal }).catch((e) => e);
  await flush();
  for (let i = 0; i < 6; i++) { clock.advance(5000); await flush(); }
  expect(fake.requests.filter((r) => r.path.endsWith(path))).toHaveLength(1);
  abort.abort();
  expect((await pending).name).toBe("AbortError");
  clock.advance(35000); await flush();
  expect(fake.requests.filter((r) => r.path.endsWith(path))).toHaveLength(1);
});

test("[MS20][MS29] a global 429 also holds unrelated routes until Discord's reset", async () => {
  const { clock, fake, app } = setup();
  fake.limits.push({ method: "GET", path: `/guilds/${fake.guild.id}/channels`, until: clock.now().getTime() + 7000, remaining: 0, bucket: "channels", global: true });
  const list = app.channels(fake.guild.id);
  await flush();
  const me = app.me();
  await flush();
  expect(fake.requests).toHaveLength(1);
  // Interaction callbacks are exempt from the bot's global limit; their three-second deadline still applies.
  await expect(app.answerPress({ id: "123", token: "fake", place: "", message: "", account: "111", data: "yes" })).rejects.toMatchObject({ code: 10062 });
  expect(fake.requests.at(-1)!.path).toBe("/api/v10/interactions/123/fake/callback");
  clock.advance(6999); await flush();
  expect(fake.requests).toHaveLength(2);
  clock.advance(1);
  expect(await list).toEqual([]);
  expect(await me).toEqual({ id: fake.bot.id });
});

for (const absolute of [false, true]) test(`[MS29] Remaining zero delays the next channel-list read using ${absolute ? "Reset" : "Reset-After"} without first receiving a 429`, async () => {
  const { clock, fake, app } = setup();
  fake.limits.push({ method: "GET", path: `/guilds/${fake.guild.id}/channels`, until: clock.now().getTime() + 6250, remaining: 1, bucket: "channels", absolute });
  expect(await app.channels(fake.guild.id)).toEqual([]);
  const next = app.channels(fake.guild.id);
  await flush();
  clock.advance(6249); await flush();
  expect(fake.requests).toHaveLength(1);
  clock.advance(1);
  expect(await next).toEqual([]);
  expect(fake.requests).toHaveLength(2);
});

test("[MS20] known shared buckets delay other routes in the same channel, but not another channel", async () => {
  const { clock, fake, app } = setup();
  const channel = fake.channel("garden");
  const other = fake.channel("recipes");
  const posted = await app.post(channel.id, "first");
  if (!posted.ok) throw new Error("post failed");
  const path = `/channels/${channel.id}/messages`;
  fake.limits.push({ method: "PATCH", path: `${path}/${posted.id}`, until: clock.now().getTime() + 10000, remaining: 2, bucket: "shared" });
  await app.edit(channel.id, posted.id, "edited");
  fake.limits.push({ method: "POST", path, until: clock.now().getTime() + 10000, remaining: 1, bucket: "shared" });
  await app.post(channel.id, "second");
  const requests = fake.requests.length;
  expect(await app.edit(channel.id, posted.id, "third")).toMatchObject({ ok: false, deferred: true });
  expect(fake.requests).toHaveLength(requests);
  expect((await app.post(other.id, "free")).ok).toBe(true);
  clock.advance(10000);
  expect((await app.edit(channel.id, posted.id, "third")).ok).toBe(true);
});

async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(5);
  expect(ok()).toBe(true);
}

test("[AP01][AP17] gateway resumes with its session, sequence and resume URL, replaying a press sent during the drop once", async () => {
  const { clock, fake, app } = setup();
  const channel = fake.channel("garden");
  const post = await app.post(channel.id, "Choose", { buttons: [{ label: "Approve", id: "yes" }] });
  if (!post.ok) throw new Error("post failed");
  const presses: string[] = [];
  const listener = app.listen(clock, async (p) => { presses.push(p.id); await app.answerPress(p); });
  clean.push(() => listener.stop());
  await until(() => fake.identifies === 1);
  await flush();
  const session = fake.gateway[0]!.session;
  fake.gateway[0]!.ws.close(4000);
  await until(() => fake.gateway.length === 0); await flush();
  // The press arrives near the end of the drop and is still valid when Resume replays it.
  clock.advance(4000);
  const press = fake.press(post.id, "111", "yes");
  await flush();
  clock.advance(1000);
  expect((await press).answered).toBe(true);
  await until(() => fake.resumes === 1);
  expect(fake.identifies).toBe(1);
  expect(fake.gateway[0]).toMatchObject({ path: "/resume", resume: { session_id: session, seq: 1, token: fake.token } });
  expect(presses).toHaveLength(1);
  // Repeated reconnects use the last replayed sequence, so the press does not run twice.
  fake.gateway[0]!.ws.send(JSON.stringify({ op: 7 }));
  await until(() => fake.resumes === 2);
  expect(presses).toHaveLength(1);
  expect(fake.identifies).toBe(1);
});

test("[AP17] explicit reconnect preserves the session; Invalid Session true resumes and false identifies afresh", async () => {
  const { clock, fake, app } = setup();
  let listener = app.listen(clock, async () => {});
  clean.push(() => listener.stop());
  await until(() => fake.identifies === 1); await flush();
  listener.stop();
  await until(() => fake.gateway.length === 0); await flush();
  listener = app.listen(clock, async () => {});
  await until(() => fake.resumes === 1); await flush();
  fake.gateway[0]!.ws.send(JSON.stringify({ op: 9, d: true }));
  await until(() => fake.gateway.length === 0); await flush();
  clock.advance(5000);
  await until(() => fake.resumes === 2); await flush();
  fake.sessions.clear();
  fake.gateway[0]!.ws.send(JSON.stringify({ op: 9, d: false }));
  await until(() => fake.gateway.length === 0); await flush();
  clock.advance(5000);
  await until(() => fake.identifies === 2);
  expect(fake.gateway[0]!.path).toBe("/gateway");
  expect(fake.resumes).toBe(2);
});

for (const code of [4007, 4009, 4004]) test(`[AP17] gateway close ${code} ${code === 4004 ? "stops reconnecting" : "starts a fresh session"}`, async () => {
  const { clock, fake, app } = setup();
  const listener = app.listen(clock, async () => {});
  clean.push(() => listener.stop());
  await until(() => fake.identifies === 1); await flush();
  fake.gateway[0]!.ws.close(code);
  await until(() => fake.gateway.length === 0); await flush();
  clock.advance(5000); await flush();
  if (code === 4004) expect(fake.gateway).toHaveLength(0);
  else await until(() => fake.identifies === 2);
  expect(fake.resumes).toBe(0);
});
