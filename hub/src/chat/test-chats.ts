// Test-only: an installed Hub with the fake Discord and the fake Telegram, its people and chats in its store, and its
// chats running on the pinned clock with the fake engine. Every step is awaited through `settle`, never slept on.
import type { SQL } from "bun";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { presetId, type Preset } from "../engines/presets.ts";
import { fakeLogin, type Script } from "../engines/test-engine.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { FAKE_PLATFORMS } from "./runtime.ts";
import { CLI, onDone, testHome, type TestHome } from "../test-home.ts";
import type { Platform } from "./app.ts";
import type { ChatRow } from "./posts.ts";
import { openApps, startChats, type Chats, type ChatsDeps, type TaskKind } from "./runtime.ts";
import { FakeDiscord } from "./test-discord.ts";
import { FakeTelegram } from "./test-telegram.ts";
import { discordGeneral, discordGeneralChannel, freeName, generalName, nameKey } from "./names.ts";
import { FakeProbe } from "../slots/probe.ts";

export const OPUS: Preset = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan" };

export interface ChatHome {
  t: TestHome;
  sql: SQL;
  discord: FakeDiscord;
  telegram: FakeTelegram;
  chats: Chats | null;
  /** The memory every start of the chats measures by, as the system would report it (SL15 SL27). */
  probe: FakeProbe;
  /** The Discord folders Chats and Archive, once `folders()` made them as the install does (IH28). */
  folders: { chats: string; archive: string } | null;
  /** Starts the chats, with only some parts when asked (the main machine reads and posts; a chat's machine runs turns). */
  start(opts?: Partial<Pick<ChatsDeps, "parts" | "telegramWaitSeconds" | "harvester" | "recognizer" | "probe">>): Promise<Chats>;
  /** Stops the chats; `endTurns` ends every turn they run, as teardown does. */
  stop(opts?: { endTurns?: boolean }): Promise<void>;
  /** Moves the clock a second at a time and awaits every step each second started, Telegram's read included; `but` leaves those kinds running. */
  run(seconds?: number, but?: TaskKind[]): Promise<void>;
  script(s: Script): void;
  /**
   * Adds a person with their accounts, and a General chat on each platform named (Discord: a #general channel of its
   * own, called General); `id` is the store's. Every Discord person here shares the one fake server, as a household
   * from before each had their own still may.
   */
  person(name: string, accounts: { discord?: string; telegram?: number }): Promise<{ id: number; discord?: ChatRow; telegram?: ChatRow }>;
  chat(person: number, platform: Platform, name: string): Promise<ChatRow>;
  message(platformId: string): Promise<any>;
  /** The bot's posts in a place, oldest first, without its status cards and their ⏳: what the answers and lines are. */
  said(platform: Platform, place: string | number): Promise<string[]>;
  /** A message's card post as the platform shows it now, or null. */
  card(platformId: string): Promise<{ text: string; buttons: { label: string; id: string }[]; id: string } | null>;
}

/** Waits until the fake Telegram holds a read that has nothing to return: the Hub has taken every update. */
async function telegramCaughtUp(tg: FakeTelegram, on: boolean): Promise<void> {
  if (!on) return;
  for (let i = 0; i < 1000 && !tg.caughtUp(); i++) await Bun.sleep(5);
}

/** Points a home at the fake platforms: honoured only with IMPRNT_HUB_FAKES=1, which every test process has. */
export function fakePlatforms(t: TestHome, discord: FakeDiscord, telegram: FakeTelegram): void {
  process.env.IMPRNT_HUB_FAKES = "1";
  mkdirSync(t.home.root, { recursive: true });
  writeFileSync(join(t.home.root, FAKE_PLATFORMS), JSON.stringify({ discord: discord.url, telegram: telegram.url }));
}

export async function chatHome(opts: { start?: string; preset?: Preset; telegram?: boolean; pool?: number; listen?: string; inside?: string } = {}): Promise<ChatHome> {
  const t = testHome({ ...(opts.start ? { start: opts.start } : {}), ...(opts.listen ? { listen: opts.listen } : {}), ...(opts.inside ? { inside: opts.inside } : {}) });
  const r = await t.installed();
  if (r.code !== 0) throw new Error(r.said.join("\n"));
  const preset = opts.preset ?? OPUS;
  writeFileSync(t.home.settings, JSON.stringify({ presets: [preset], household: presetId(preset) }));
  fakeLogin(engineHome(t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  fakeLogin(engineHome(t.home, "codex", HOUSEHOLD_LOGIN), "codex");
  mkdirSync(t.home.keys, { recursive: true });
  writeFileSync(join(t.home.keys, "openrouter"), "sk-or-v1-test-0123456789abcdef\n");
  const sql = connect(t.home, machineLogin(t.machine), undefined, opts.pool ?? 4);
  const discord = new FakeDiscord(t.clock);
  discord.now = () => t.clock.now();
  const telegram = new FakeTelegram();
  telegram.now = () => t.clock.now();
  mkdirSync(t.home.bots, { recursive: true });
  writeFileSync(join(t.home.bots, "discord"), discord.token);
  writeFileSync(join(t.home.bots, "telegram"), telegram.token);
  const settings = JSON.parse(await Bun.file(t.home.settings).text());
  // A test's Generals stop after each reply unless it keeps them running, so only the chats a test means to keep hold
  // a slot and an agent of their own; the shipped default keeps them running (SL02).
  writeFileSync(t.home.settings, JSON.stringify({ ...settings, timeZone: "UTC", keptRunningGeneral: "per-message" }));
  fakePlatforms(t, discord, telegram);
  await sql`insert into bots (platform, me) values ('discord', ${discord.bot.id})`;
  if (opts.telegram !== false) await sql`insert into bots (platform, me) values ('telegram', ${String(telegram.bot.id)})`;
  const h: ChatHome = {
    t, sql, discord, telegram, chats: null, folders: null, probe: new FakeProbe(),
    async start(o = {}) {
      const apps = await openApps(t.home, sql);
      h.chats = startChats({
        home: t.home, sql, clock: t.clock, machine: t.machine, log: t.log, apps,
        turn: { home: t.home, programs: t.programs, sql, clock: t.clock, hub: { bun: process.execPath, cli: CLI }, work: t.work },
        telegramWaitSeconds: 25, probe: h.probe, ...o,
      });
      return h.chats;
    },
    async stop(o = {}) { if (h.chats) { const c = h.chats; h.chats = null; await c.stop(o); } },
    async run(seconds = 1, but: TaskKind[] = []) {
      // Without its token the Telegram app is stopped (SE14) and never reads, so there is nothing to wait for.
      const tg = (await sql`select 1 from bots where platform = 'telegram'`).length > 0 && h.chats !== null && existsSync(join(t.home.bots, "telegram"));
      for (let i = 0; i < seconds; i++) {
        await telegramCaughtUp(telegram, tg);
        t.clock.advance(1000);
        await h.chats?.idle(but);
        await telegramCaughtUp(telegram, tg);
        await h.chats?.idle(but);
      }
    },
    script: (s) => t.engines.script(s),
    async person(name, accounts) {
      const at = t.clock.now();
      const [{ id }] = await sql`insert into people (name, added_at) values (${name}, ${at}) returning id`;
      const out: { id: number; discord?: ChatRow; telegram?: ChatRow } = { id };
      if (accounts.discord) {
        discord.person(accounts.discord, name);
        await sql`insert into accounts (platform, account, person, server) values ('discord', ${accounts.discord}, ${id}, ${discord.guild.id})`;
        const general = discordGeneral();
        const c = discord.channel(discordGeneralChannel(), 0, h.folders?.chats ?? null);
        out.discord = (await sql`insert into chats (person, platform, place, server, name, name_key, general, machine, added_at) values (${id}, 'discord', ${c.id}, ${discord.guild.id}, ${general}, ${nameKey(general)}, true, ${t.machine}, ${at}) returning *`)[0];
      }
      if (accounts.telegram) {
        telegram.person(accounts.telegram, name.split(" ")[0]!, name.split(" ")[1]);
        await sql`insert into accounts (platform, account, person) values ('telegram', ${String(accounts.telegram)}, ${id})`;
        const general = await freeName(sql, generalName(name));
        out.telegram = (await sql`insert into chats (person, platform, place, name, name_key, general, machine, added_at) values (${id}, 'telegram', ${String(accounts.telegram)}, ${general}, ${nameKey(general)}, true, ${t.machine}, ${at}) returning *`)[0];
      }
      return out;
    },
    async chat(person, platform, name) {
      const place = platform === "discord" ? discord.channel(name, 0, h.folders?.chats ?? null).id : String(-Math.floor(Math.random() * 1e9));
      return (await sql`insert into chats (person, platform, place, server, name, name_key, machine, added_at) values (${person}, ${platform}, ${place}, ${platform === "discord" ? discord.guild.id : null}, ${name}, ${nameKey(name)}, ${t.machine}, ${t.clock.now()}) returning *`)[0];
    },
    async message(platformId) {
      return (await sql`select * from messages where platform_id = ${platformId}`)[0];
    },
    async said(platform, place) {
      const cards = new Set((await sql`select platform_id, hourglass from cards` as { platform_id: string | null; hourglass: string | null }[]).flatMap((r) => [r.platform_id, r.hourglass]).filter(Boolean) as string[]);
      if (platform === "discord") return discord.messages.filter((m) => m.channel_id === String(place) && m.author.id === discord.bot.id && !cards.has(m.id)).map((m) => m.content);
      return telegram.sent.filter((m) => m.chat === String(place) && !cards.has(String(m.message_id))).map((m) => m.text);
    },
    async card(platformId) {
      const row = (await sql`select k.platform_id, c.platform from cards k join messages m on m.id = k.message join chats c on c.id = k.chat where m.platform_id = ${platformId}` as { platform_id: string | null; platform: Platform }[])[0];
      if (!row?.platform_id) return null;
      if (row.platform === "discord") {
        const m = discord.messages.find((x) => x.id === row.platform_id);
        return m ? { text: m.content, buttons: discord.buttons(m.id), id: m.id } : null;
      }
      const m = telegram.sent.find((x) => String(x.message_id) === row.platform_id);
      return m ? { text: m.text, buttons: telegram.buttons(m.message_id), id: String(m.message_id) } : null;
    },
  };
  // A failed test may leave a turn waiting on its engine: the chats let no turn in and end every one they run, then stop.
  onDone(async () => { await h.stop({ endTurns: true }); discord.stop(); telegram.stop(); await sql.close(); });
  return h;
}

/** Changes settings in the file as a person's earlier save left them, outside any page. */
export function setting(h: ChatHome, changes: Record<string, unknown>): void {
  const now = JSON.parse(readFileSync(h.t.home.settings, "utf8"));
  writeFileSync(h.t.home.settings, JSON.stringify({ ...now, ...changes }));
}

/** A turn the test drives: the engine does `first`, then waits for the test to hand it the rest. */
export function driven(h: ChatHome, first: object[]): (rest: object[]) => void {
  const file = join(h.t.root, `next-${Math.random().toString(36).slice(2)}.json`);
  h.script({ steps: [...first, { wait: file }] as never });
  return (rest) => writeFileSync(file, JSON.stringify(rest));
}

/**
 * Moves the clock a second at a time, letting turns run on, until `ok` holds, and whether it does. An engine takes real
 * time, more of it on a busy machine than a second of the clock is given: past `most` seconds each is given a quarter
 * of a real one, so a slow start is no failure.
 */
export async function clockUntil(h: ChatHome, ok: () => boolean | Promise<boolean>, most = 60, but: TaskKind[] = ["turn"]): Promise<boolean> {
  for (let i = 0; i < most + 40; i++) {
    if (await ok()) return true;
    await h.run(1, but);
    await Bun.sleep(i < most ? 20 : 250);
  }
  return await ok();
}

/** Moves the clock while the turn runs, until the message's row meets `ok`. */
export async function runUntil(h: ChatHome, id: string, ok: (row: any) => boolean, most = 60): Promise<any> {
  let row: any;
  await clockUntil(h, async () => { row = await h.message(id); return !!row && ok(row); }, most);
  return row;
}

/** Runs until the card shows something `ok` holds for, moving the clock a second at a time. */
export async function cardUntil(h: ChatHome, id: string, ok: (text: string) => boolean, most = 60): Promise<string> {
  let text = "";
  await clockUntil(h, async () => { text = (await h.card(id))?.text ?? ""; return !!text && ok(text); }, most);
  return text;
}

/** Waits in real time until the message's card holds a tool step from the engine. */
export async function stepIn(h: ChatHome, id: string): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if ((await h.sql`select 1 from cards k join messages m on m.id = k.message where m.platform_id = ${id} and k.events @> '[{"kind": "tool"}]'::jsonb`).length) return;
    await Bun.sleep(10);
  }
}
