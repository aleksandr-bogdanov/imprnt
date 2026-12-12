import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homeAt } from "../home.ts";
import { apiOf, FAKE_PLATFORMS } from "./runtime.ts";
import { Discord } from "./discord.ts";
import { Telegram } from "./telegram.ts";
import { FakeDiscord } from "./test-discord.ts";
import { FakeTelegram } from "./test-telegram.ts";
import { madeUp } from "../secrets/test-secrets.ts";

// The adapters against the fake platforms alone: no Hub home and no database.

const stops: (() => void)[] = [];
afterEach(() => { while (stops.length) stops.pop()!(); });

test("[MS27] on Discord none is lost after a long time away: a chat with more messages than one page holds is read page by page, oldest first, from where it stopped", async () => {
  const fake = new FakeDiscord();
  stops.push(() => fake.stop());
  const channel = fake.channel("general").id;
  const first = fake.say(channel, "111", "before");
  const app = new Discord(fake.url, fake.token);
  const sent = Array.from({ length: 250 }, (_, i) => fake.say(channel, "111", `while away ${i}`));
  const r = await app.read(channel, first.id);
  expect(r.messages.map((m) => m.text)).toEqual(sent.map((m) => m.content));
  expect(r.cursor).toBe(sent.at(-1)!.id);
  // Three pages of at most 100, each asked for after the newest of the one before.
  const pages = fake.requests.filter((q) => q.path.endsWith(`/channels/${channel}/messages`));
  expect(pages.map((q) => q.query.limit)).toEqual(["100", "100", "100"]);
  expect(pages.map((q) => q.query.after)).toEqual([first.id, sent[99]!.id, sent[199]!.id]);
  expect((await app.read(channel, r.cursor)).messages).toEqual([]);
});

test("[MS21] a post that fails says why in the platform's words, and the Telegram bot's token, which its address holds, is never in what the Hub keeps or shows", async () => {
  const fake = new FakeTelegram();
  const app = new Telegram(fake.url, fake.token);
  fake.failing = { code: 502, times: 1 };
  expect(await app.post("501", "hello")).toEqual({ ok: false, cause: "502 Bad Gateway", unsure: true });
  fake.stop();
  const down = await app.post("501", "hello");
  expect(down.ok).toBe(false);
  const secret = fake.token.split(":")[1]!;
  expect(JSON.stringify(down).includes(secret)).toBe(false);
  let read = "";
  try { await app.read(null, null); } catch (e) { read = String((e as Error).message); }
  expect(read).not.toBe("");
  expect(read.includes(secret)).toBe(false);
});

/**
 * The network, holding each request whose address `held` matches open until `go`, then failing it with an error that
 * names the address it was sent to. Bun's own errors carry the address beside their message (`path`), never in it, so
 * this stands for a runtime whose message names it, the case the Hub's redaction is there for.
 */
function holdingNetwork(held: RegExp): { open: () => boolean; go: () => void } {
  const real = globalThis.fetch;
  let waiting = false;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!held.test(url)) return real(input, init);
    waiting = true;
    await gate;
    throw new Error(`The socket connection was closed unexpectedly: ${url}`);
  }) as typeof fetch;
  stops.push(() => { globalThis.fetch = real; });
  return { open: () => waiting, go: () => release() };
}

test("[SE04][MS21] a bot token changed on the Board while a Telegram request is on its way: the error that request gives holds neither the token it was sent with nor the new one, a post's and a file's download alike", async () => {
  const fake = new FakeTelegram();
  stops.push(() => fake.stop());
  for (const [what, held] of [["post", /\/sendMessage$/], ["download", /\/file\/bot/]] as const) {
    let token = fake.token;
    const next = madeUp("424243:");
    const app = new Telegram(fake.url, () => token);
    const net = holdingNetwork(held);
    const file = String(fake.say(501, 502, "", { voice: true }).voice.file_id);
    const going = what === "post" ? app.post("501", "hello").then((r) => JSON.stringify(r)) : app.download({ ref: file, kind: "voice", name: "v.ogg" }).then(() => "", (e) => String((e as Error).message));
    for (let i = 0; i < 100 && !net.open(); i++) await Bun.sleep(10);
    expect([what, net.open()]).toEqual([what, true]);
    token = next;
    net.go();
    const said = await going;
    // It failed, saying so, with neither token in it.
    expect([what, said !== "", said.includes(fake.token.split(":")[1]!), said.includes(next.split(":")[1]!)]).toEqual([what, true, false, false]);
    stops.pop()!();
  }
});

test("a bot's token goes only to its own platform: no setting names another address, and only with IMPRNT_HUB_FAKES=1 may a fake on this machine stand in", () => {
  const root = mkdtempSync("/tmp/imprnt-hub-api-");
  stops.push(() => rmSync(root, { recursive: true, force: true }));
  const home = homeAt(root);
  const was = process.env.IMPRNT_HUB_FAKES;
  stops.push(() => { if (was === undefined) delete process.env.IMPRNT_HUB_FAKES; else process.env.IMPRNT_HUB_FAKES = was; });
  writeFileSync(join(root, FAKE_PLATFORMS), JSON.stringify({ discord: "http://127.0.0.1:4242/api/v10", telegram: "https://elsewhere.example" }));
  delete process.env.IMPRNT_HUB_FAKES;
  expect([apiOf(home, "discord"), apiOf(home, "telegram")]).toEqual(["https://discord.com/api/v10", "https://api.telegram.org"]);
  process.env.IMPRNT_HUB_FAKES = "1";
  expect([apiOf(home, "discord"), apiOf(home, "telegram")]).toEqual(["http://127.0.0.1:4242/api/v10", "https://api.telegram.org"]);
});
