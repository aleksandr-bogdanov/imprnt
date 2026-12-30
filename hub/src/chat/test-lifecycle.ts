// Test-only: a household on the fake Discord with the install's Chats and Archive folders, and the ways a test drives
// page 204 as a person would: a message the chat's turn is answering, the chat's agent calling a Hub tool for it, and
// a press on a question's button. Every wait moves the pinned clock and awaits the chats, never sleeps on time alone.
import { answer } from "../mcp/server.ts";
import { line } from "../text/catalog.ts";
import { CLI, onDone } from "../test-home.ts";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { machineLogin, vaultPath } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { personPress } from "../board/machines.ts";
import type { McpContext } from "../mcp/server.ts";
import { CATEGORY } from "./discord.ts";
import { onlyBotWrites } from "./people.ts";
import type { ChatRow, HarvestFailure } from "./posts.ts";
import { openApps, startChats, type TaskKind } from "./runtime.ts";
import { chatHome, clockUntil, type ChatHome } from "./test-chats.ts";
import type { Harvested, Harvester, Talk } from "./harvest.ts";
import type { Setup } from "./setup.ts";
import type { Preset } from "../engines/presets.ts";
import type { Refusal, Window } from "../engines/driver.ts";

export interface Life { h: ChatHome; mara: { id: number; discord?: ChatRow; telegram?: ChatRow } }

/** The install's two Discord folders: Chats, and Archive where only the bot writes (IH28). */
export async function makeFolders(h: ChatHome): Promise<void> {
  const chats = h.discord.channel("Chats", CATEGORY);
  const archive = h.discord.channel("Archive", CATEGORY);
  const apps = await openApps(h.t.home, h.sql);
  await onlyBotWrites(apps.discord!, h.discord.guild.id, archive, h.discord.bot.id);
  await h.sql`insert into discord_servers (id, name, chats_folder, archive_folder) values (${h.discord.guild.id}, ${h.discord.guild.name}, ${chats.id}, ${archive.id})`;
  h.folders = { chats: chats.id, archive: archive.id };
}

/** A household with nobody added yet, only the folders of its server: the first person added there has the server (IH26). */
export async function nobody(): Promise<ChatHome> {
  const h = await chatHome();
  await makeFolders(h);
  return h;
}

/**
 * Add a person pressed on the Board, with Core's CLI there to make the vault, on a connection of its own as the Board
 * presses it: Add holds its lock on its connection from the first check to the end.
 */
export function board(h: ChatHome) {
  symlinkSync(resolve(import.meta.dir, "../../../src/cli/main.ts"), join(h.t.bin, "imprnt"));
  return async (accounts: string): Promise<string> => {
    const sql = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
    try { return (await personPress({ ...h.t, sql }, { get: (name: string) => name === "accounts" ? accounts : null })).said; } finally { await sql.close(); }
  };
}

/** A household with Mara Lind on Discord (and Telegram when asked), its folders, and its chats running. */
export async function household(opts: { telegram?: boolean; harvester?: Harvester; start?: boolean; preset?: Preset } = {}): Promise<Life> {
  const h = await chatHome(opts.preset ? { preset: opts.preset } : {});
  await makeFolders(h);
  const mara = await h.person("Mara Lind", { discord: "111", ...(opts.telegram ? { telegram: 501 } : {}) });
  if (opts.start !== false) await startLife(h, opts.harvester);
  return { h, mara };
}

export async function startLife(h: ChatHome, harvester?: Harvester): Promise<void> {
  await h.start(harvester ? { harvester } : {});
  for (let i = 0; i < 500 && !h.discord.gateway.some((g) => g.identified); i++) await Bun.sleep(10);
  // One second on: the chats have said what this machine can run, and read the channel list once.
  await h.run(1);
}

/**
 * A person's own message that a turn has taken and not yet answered, with the open record of that turn, as the turn
 * loop has it while it runs: its engine's folder on the record, which the context hands the Hub's tools as a launch
 * does, and by which they read the turn and its asker from the store (CH16 X43). The record names another machine, so no
 * runtime here looks at it as its own.
 */
export async function ownTurn(h: ChatHome, chat: number, person: number, text = "please"): Promise<McpContext> {
  const [m] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, taken)
              values (${chat}, ${`own-${crypto.randomUUID()}`}, ${person}, 'person', ${text}, ${h.t.clock.now()}, ${h.t.clock.now()}, true) returning id`;
  const folder = join(h.t.work, `${chat}-own-${crypto.randomUUID()}`);
  await h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder)
              values ('message', ${m.id}, ${chat}, 'elsewhere', ${h.t.clock.now()}, ${{ engine: "claude-code" }}, 'test', 'test', ${basename(folder)})`;
  return { home: h.t.home, chat, person, clock: h.t.clock, folder };
}

/**
 * The agent calls one of the Hub's tools: its answer's text, and whether the tool refused. The line every refusal
 * carries on what to do next is left out, so a test reads the tool's own words; `CH62` reads it whole.
 */
export async function tool(ctx: McpContext, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; refused: boolean }> {
  const r = await answer({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx) as any;
  return { text: r.result.content.map((c: any) => c.text).filter((t: string) => t !== line("mcpRefusedNext")).join("\n"), refused: !!r.result.isError };
}

/** Moves the clock a second at a time until `ok` holds. */
export const until = (h: ChatHome, ok: () => Promise<boolean> | boolean, most = 60, but: TaskKind[] = ["turn"]): Promise<boolean> => clockUntil(h, ok, most, but);

/** A question's message as Discord shows it now. */
export function questionPost(h: ChatHome, platformId: string): { id: string; text: string; buttons: { label: string; id: string }[] } {
  const m = h.discord.messages.find((x) => x.id === platformId)!;
  return { id: m.id, text: m.content, buttons: h.discord.buttons(m.id) };
}

/** Waits for a question of a kind to be posted, and presses one of its buttons, by its label, as an account. */
export async function press(h: ChatHome, kind: string, label: string, account = "111"): Promise<any> {
  let q: any;
  await until(h, async () => !!(q = (await h.sql`select * from questions where kind = ${kind} and state = 'open' and platform_id is not null order by id desc limit 1`)[0]));
  const shown = questionPost(h, q.platform_id);
  const button = shown.buttons.find((b) => b.label === label)!;
  await h.discord.press(shown.id, account, button.id);
  await h.run(1, ["turn"]);
  return q;
}

export const chatNamed = async (h: ChatHome, name: string): Promise<ChatRow | undefined> => (await h.sql`select * from chats where name = ${name}` as ChatRow[])[0];

/** The bot's words in a channel, without the -# of a Hub line: what a person reads there. */
export const read = (h: ChatHome, place: string): string[] => h.discord.messages.filter((m) => m.channel_id === place && m.author.id === h.discord.bot.id).map((m) => m.content.replace(/^-# /gm, ""));

/** A harvest a test holds, fails, or lets save named notes; `stopping` holds its end after a stop, as a harvest cleaning up. */
export class FakeHarvester implements Harvester {
  runs: { chat: number; stopped: boolean; engine: string; model: string; login: string | null; ended: boolean; talk: Talk[]; quiet: boolean }[] = [];
  hold: Promise<void> | null = null;
  stopping: Promise<void> | null = null;
  fail = false;
  /** The chats whose harvests fail, beside `fail` for every chat's. */
  failFor = new Set<number>();
  /** The reason a failing harvest gives, as the production harvester names one from Core's result. */
  failure: HarvestFailure | undefined = undefined;
  saves: string[] = [];
  /** What the next harvests' engine reports, as a turn's would: a refusal, and plan windows. */
  refused: Refusal | null = null;
  windows: Window[] = [];
  async run(chat: ChatRow, setup: Setup & { login?: string }, signal: AbortSignal, talk: Talk[], _job?: number, quiet = false): Promise<Harvested> {
    const run = { chat: Number(chat.id), stopped: false, engine: setup.preset.engine, model: setup.model, login: setup.login ?? null, ended: false, talk, quiet };
    this.runs.push(run);
    try {
      if (this.hold) await Promise.race([this.hold, new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true }))]);
      // A harvest stopped through its signal saves nothing (CH23).
      if (signal.aborted) { run.stopped = true; await this.stopping; return { ok: false, saved: [] }; }
      if (this.refused) return { ok: false, saved: [], refused: this.refused, windows: this.windows };
      if (this.fail || this.failFor.has(Number(chat.id))) return { ok: false, saved: [], windows: this.windows, ...(this.failure ? { failure: this.failure } : {}) };
      return { ok: true, saved: [...this.saves], windows: this.windows };
    } finally { run.ended = true; }
  }
}

/** Another machine's chats on the same store and home, named for that machine, running only its turns. */
export async function otherMachine(h: ChatHome, machine: string): Promise<{ run(seconds?: number, but?: TaskKind[]): Promise<void>; stop(): Promise<void> }> {
  const apps = await openApps(h.t.home, h.sql);
  const chats = startChats({
    home: h.t.home, sql: h.sql, clock: h.t.clock, machine, log: h.t.log, apps, parts: { read: false, post: false, turns: true },
    turn: { home: h.t.home, programs: h.t.programs, sql: h.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: h.t.work },
  });
  let stopped = false;
  const stop = async () => { if (!stopped) { stopped = true; await chats.stop({ endTurns: true }); } };
  onDone(stop);
  return {
    // `but` as a test's own run takes it: work of those kinds, a turn whose engine waits, is not waited for.
    async run(seconds = 1, but?: TaskKind[]) { for (let i = 0; i < seconds; i++) { await h.run(1, but ?? []); await chats.idle(but); } },
    stop,
  };
}

/** Core from this repo on the person's own vault, made by Core's setup under the machine's fake HOME, as the install makes it. */
export function realVault(h: ChatHome, person: number): string {
  const vault = vaultPath(h.t.home, person);
  // The people's own programs, as Add a person keeps them, which Core's server runs with in a turn (SZ08).
  const bin = join(h.t.home.people, ".bin");
  mkdirSync(bin, { recursive: true });
  if (!existsSync(join(bin, "bun"))) symlinkSync(process.execPath, join(bin, "bun"));
  if (!existsSync(join(bin, "git"))) symlinkSync(Bun.which("git")!, join(bin, "git"));
  const core = join(resolve(import.meta.dir, "..", "..", ".."), "src", "cli", "main.ts");
  const run = (args: string[]) => {
    const r = Bun.spawnSync([process.execPath, core, ...args, "--vault", vault], { env: { PATH: bin, HOME: h.t.fakeHome }, cwd: h.t.root, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString() + r.stdout.toString());
  };
  mkdirSync(dirname(vault), { recursive: true });
  run(["setup"]);
  writeFileSync(join(h.t.root, "note.md"), "---\ntype: note\ntags: [test]\nsummary: A scratch test note.\n---\n# Test note\n\nAbout [[people/unknown]].\n");
  run(["save", "--note", join(h.t.root, "note.md"), "--area", "life"]);
  symlinkSync(core, join(h.t.bin, "imprnt"));
  return vault;
}
