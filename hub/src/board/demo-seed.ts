// Dev seed for the demo Board and the API's fixtures, never imported by the Hub: a made-up household (Sam and Robin) so
// every page has something in it, a few things wrong included. Every name, id and value here is invented.
import type { SQL } from "bun";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { onDone, type TestHome } from "../test-home.ts";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { fakeLogin } from "../engines/test-engine.ts";
import { fakePlatforms } from "../chat/test-chats.ts";
import { startBoard, type Board } from "./server.ts";
import { DEFAULT_PRICE, presetFor, presetId, type Preset } from "../engines/presets.ts";
import { markSeen, raiseWarning, warningKey, type Finding } from "../store/store.ts";
import { FakeDiscord } from "../chat/test-discord.ts";
import { FakeTelegram } from "../chat/test-telegram.ts";
import { CATEGORY } from "../chat/discord.ts";
import { onlyBotWrites } from "../chat/people.ts";
import { openApps } from "../chat/runtime.ts";
import { discordGeneral, freeName, generalName, nameKey } from "../chat/names.ts";
import { ask } from "../chat/questions.ts";
import "../chat/cutoff-kind.ts";
import { lostFinding, type MediaRow } from "../voice/media.ts";
import { setSecret, writeValue } from "../secrets/store.ts";
import { runName, workFailed } from "../backup/copy.ts";
import { providerName } from "../logins/state.ts";
import { askToJoin } from "../machines/join.ts";
import { scramVerifier } from "../machines/verifier.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { deflateSync } from "node:zlib";
import { saveBytes } from "../voice/media.ts";

/** A Saturday evening in December: every time on the pages counts back from here. */
export const NOW = "2026-12-12T18:40:00Z";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// The demo's words, kept apart from the code that places them.
export const D = {
  sam: "Sam", robin: "Robin", server: "Home", stranger: "Jordan",
  loginWhy: "the sign-in expired", lostCause: "the platform answered 404 for the file",
  macName: "mac", opencode: "OpenCode", syncWhy: "the main machine did not answer in time.",
};

const CLAUDE: Preset = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan", models: ["opus", "sonnet"] };
const OPENCODE: Preset = { engine: "opencode", model: "deepseek/deepseek-v4.1-flash", provider: "openrouter", effort: "default", pays: "key", key: "openrouter", description: "Everyday helper (OpenRouter, pay as you go)" };
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan", compaction: "share 80", madeAt: "2026-11-02T09:00:00.000Z" };
const PROVIDER: Record<string, string> = { "claude-code": "claude-code", codex: "codex", opencode: "key:openrouter" };
/** Dollars per million tokens, input and output, as the turns below are priced. */
const RATE: Record<string, [number, number]> = { "claude-code": [5, 25], codex: [1.25, 10], opencode: [0.05, 0.48] };

export async function seed(t: TestHome, sql: SQL, discord: FakeDiscord, telegram: FakeTelegram): Promise<void> {
  const now = t.clock.now().getTime();
  const at = (ago: number) => new Date(now - ago);

  // ---- Secrets: the bots' tokens and the OpenRouter key, as the install and the Board set them ----
  const secret = (name: string, value: string, by: "install" | "board", ago: number) =>
    setSecret(sql, t.home, t.machine, name, () => writeValue(t.home, name, value), by, at(ago));
  await secret("bots/discord", discord.token, "install", 60 * DAY);
  await secret("bots/telegram", telegram.token, "install", 60 * DAY);
  await secret("keys/openrouter", "sk-or-v1-demo-0123456789abcdef", "board", 20 * DAY);

  // ---- Bots, the Discord server and its two folders, as the install leaves them ----
  discord.guild.name = D.server;
  await sql`insert into bots (platform, me) values ('discord', ${discord.bot.id}), ('telegram', ${String(telegram.bot.id)})`;
  const chatsFolder = discord.channel("Chats", CATEGORY);
  const archiveFolder = discord.channel("Archive", CATEGORY);
  const apps = await openApps(t.home, sql);
  await onlyBotWrites(apps.discord!, discord.guild.id, archiveFolder, discord.bot.id);
  await sql`insert into discord_servers (id, name, chats_folder, archive_folder) values (${discord.guild.id}, ${discord.guild.name}, ${chatsFolder.id}, ${archiveFolder.id})`;

  // ---- The second machine: a Mac that joined a month ago ----
  // The efforts Claude Code listed for its models, as a check reads them, so Add a setup offers them all.
  await sql`insert into model_efforts (engine, provider, model, efforts, version) values
    ('claude-code', 'anthropic', 'opus', ${["low", "medium", "high", "xhigh", "max"]}::jsonb, ''),
    ('claude-code', 'anthropic', 'sonnet', ${["low", "medium", "high", "max"]}::jsonb, '')`;
  await sql`insert into machines (machine, name, kind, state, asked_at, joined_at, version) values ('mac', ${D.macName}, 'added', 'joined', ${at(30 * DAY)}, ${at(30 * DAY)}, '0.2.0-beta.3')`;
  await sql`insert into in_touch (machine, at, logins) values (${t.machine}, ${at(0)}, ${sql.array(["claude-code", "codex", "opencode"], "text")}), ('mac', ${at(2 * MIN)}, ${sql.array(["claude-code", "codex"], "text")})
            on conflict (machine) do update set at = excluded.at, logins = excluded.logins`;
  await sql`insert into machine_reports (machine, at, health) values ('mac', ${at(4 * MIN)}, ${{
    runner: null, memoryUsedGb: 14.6, memoryFreeGb: 1.4, memoryTotalGb: 16, chatsLoaded: 3, load: 5.8,
    diskUsedGb: 471, diskFreeGb: 29, diskTotalGb: 500, temperature: 71, swapUsedGb: 3.2, cpuPercent: 88,
  }})`;

  // ---- People, their accounts and their Generals ----
  const person = async (name: string, discordId: string, telegramId: number) => {
    const id = Number((await sql`insert into people (name, added_at) values (${name}, ${at(60 * DAY)}) returning id` as { id: number }[])[0]!.id);
    discord.person(discordId, name);
    telegram.person(telegramId, name);
    await sql`insert into accounts (platform, account, person, server) values ('discord', ${discordId}, ${id}, ${discord.guild.id}), ('telegram', ${String(telegramId)}, ${id}, null)`;
    return id;
  };
  const sam = await person(D.sam, "100000000000000101", 7001);
  const robin = await person(D.robin, "100000000000000102", 7002);

  // ---- Settings: three presets, the household's default, each person's setup, instructions, tools, councils, logins, prices ----
  const settings = JSON.parse(await Bun.file(t.home.settings).text());
  writeFileSync(t.home.settings, JSON.stringify({
    ...settings, timeZone: "Europe/Berlin",
    // The Codex preset is one a chat of Sam's asked for as a copy (EN34).
    presets: [CLAUDE, OPENCODE, { ...CODEX, madeBy: String(sam) }], household: presetId(CLAUDE),
    people: {
      [String(sam)]: {
        instructions: [
          { name: "Plain answers", kind: "persona", text: "Answer briefly, in plain British English. Lead with the answer.", on: true },
          { name: "Metric units", kind: "instructions", text: "Use metric units and 24-hour times.", on: true },
          { name: "Read aloud", kind: "voice", text: "Keep spoken answers under a minute.", on: false },
        ],
        mcp: { calendar: { url: "https://calendar.example.test/mcp", login: "sign-in", clientId: "demo-client", scopes: ["calendar.read"] } },
        council: [{ setup: presetId(CLAUDE), angle: "the cautious view" }, { setup: presetId(CODEX), angle: "the cheapest way" }, { setup: presetId(OPENCODE) }],
        councils: { money: [{ setup: presetId(CLAUDE), angle: "risk" }, { setup: presetId(CODEX), angle: "cost" }] },
      },
      [String(robin)]: {
        preset: presetId(OPENCODE), fallback: presetId(OPENCODE),
        instructions: [{ name: "Practice coach", kind: "instructions", text: "When I log piano practice, keep a weekly tally.", on: true }],
        mcp: { recipes: { url: "https://recipes.example.test/mcp", login: "key" } },
        seats: 2,
      },
    },
    logins: [{ engine: "claude-code" }, { engine: "codex", person: String(robin), machines: ["mac"] }],
    prices: [{ ...DEFAULT_PRICE }, { model: "opus", input: 5, output: 25, cached: 0.5, from: "2026-01-01" }, { model: "gpt-5.5", input: 1.25, output: 10, cached: 0.125, from: "2026-06-01" }],
  }));
  const read = readSettings(t.home.settings);
  if (read.problem) throw new Error(`the demo settings are refused: ${read.problem}`);

  // ---- Chats: Generals and named chats on both platforms, in every state ----
  const chat = async (owner: number, platform: "discord" | "telegram", name: string, p: Preset | null, o: { general?: boolean; place?: string; state?: string; paused?: boolean; machine?: string; ago?: number; folder?: string; runs?: Preset } = {}) => {
    const place = o.place ?? (platform === "discord" ? discord.channel(name, 0, o.folder ?? chatsFolder.id).id : String(-1_000_000_000 - Math.floor(Math.random() * 1e8)));
    // A chat runs its preset whole: it has no model or effort of its own (EN03). One on its person's default follows it (EN37).
    const follows = !p || presetId(p) === presetId(presetFor(read.agents, String(owner))!.preset);
    const rows = await sql`insert into chats (person, platform, place, server, name, name_key, general, machine, added_at, state, paused, preset, preset_follows, engine)
      values (${owner}, ${platform}, ${place}, ${platform === "discord" ? discord.guild.id : null}, ${name}, ${nameKey(name)}, ${o.general ?? false}, ${o.machine ?? t.machine},
              ${at(o.ago ?? 30 * DAY)}, ${o.state ?? "open"}, ${o.paused ?? false}, ${p ? presetId(p) : null}, ${follows}, ${p?.engine ?? null}) returning id, name` as { id: number; name: string }[];
    return { id: Number(rows[0]!.id), name: rows[0]!.name, person: owner, preset: p ?? o.runs ?? CLAUDE, platform };
  };
  // A General follows its person's setup: the household's for Sam, OpenCode for Robin.
  const general = async (owner: number, name: string, platform: "discord" | "telegram", runs: Preset, place?: string) =>
    chat(owner, platform, platform === "discord" ? discordGeneral() : await freeName(sql, generalName(name)), null, { general: true, ago: 60 * DAY, runs, ...(place ? { place } : {}) });

  const samGeneral = await general(sam, D.sam, "discord", CLAUDE);
  const samTelegram = await general(sam, D.sam, "telegram", CLAUDE, "7001");
  const robinGeneral = await general(robin, D.robin, "discord", OPENCODE);
  const robinTelegram = await general(robin, D.robin, "telegram", OPENCODE, "7002");
  const recipes = await chat(sam, "discord", "Recipes", CLAUDE, { ago: 40 * DAY });
  const garden = await chat(sam, "discord", "Garden plans", CODEX, { ago: 25 * DAY });
  const tax = await chat(sam, "telegram", "Tax return 2026", OPENCODE, { ago: 12 * DAY });
  const lisbon = await chat(sam, "telegram", "Lisbon trip", CLAUDE, { paused: true, ago: 9 * DAY });
  const bike = await chat(sam, "discord", "Bike repair", CODEX, { state: "archived", ago: 80 * DAY, folder: archiveFolder.id });
  const piano = await chat(robin, "discord", "Piano practice", OPENCODE, { ago: 33 * DAY, machine: "mac" });
  const flat = await chat(robin, "discord", "Flat move", CLAUDE, { state: "archived", ago: 90 * DAY, folder: archiveFolder.id });
  const reading = await chat(robin, "telegram", "reading-list", CODEX, { ago: 15 * DAY });
  const birthday = await chat(robin, "discord", "Birthday ideas", CLAUDE, { ago: 0 });

  // ---- History and spend: messages with every stamp, an answer, and a turn with its tokens and cost ----
  type Chat = Awaited<ReturnType<typeof chat>>;
  const exchange = async (c: Chat, text: string, answer: string | null, ago: number, o: { took?: number; tokens?: [number, number]; outcome?: string; model?: string } = {}) => {
    const took = o.took ?? 40_000;
    const received = at(ago);
    const rows = await sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, started_at, answered_at, delivered_at, answer, outcome, taken)
      values (${c.id}, ${`demo-${crypto.randomUUID()}`}, ${c.person}, 'person', ${text}, ${received}, ${new Date(received.getTime() + 1_500)}, ${new Date(received.getTime() + 4_000)},
              ${answer === null ? null : new Date(received.getTime() + took)}, ${answer === null ? null : new Date(received.getTime() + took + 900)}, ${answer}, ${o.outcome ?? null}, true) returning id` as { id: number }[];
    const id = Number(rows[0]!.id);
    if (answer !== null || o.outcome === "failed") {
      const [input, output] = o.tokens ?? [9_000 + Math.floor(text.length * 37), 400 + answer!.length * 2];
      const rate = RATE[c.preset.engine]!;
      const cost = (input * rate[0] + output * rate[1]) / 1e6;
      await sql`insert into turns (at, preset_id, engine, model, reported_model, input_tokens, output_tokens, cached_tokens, ended, chat, message, cost, pays, provider)
        values (${new Date(received.getTime() + took)}, ${presetId(c.preset)}, ${c.preset.engine}, ${c.preset.model}, ${o.model ?? (c.preset.engine === "claude-code" ? "claude-opus-4-7" : c.preset.model)},
                ${input}, ${output}, ${Math.floor(input * 0.6)}, ${answer === null ? "failed" : "answered"}, ${c.id}, ${id}, ${cost}, ${c.preset.pays}, ${PROVIDER[c.preset.engine]!})`;
    }
    await sql`update chats set last_message_at = greatest(last_message_at, ${received}) where id = ${c.id}`;
    return id;
  };

  // Recipes: a lot of history, so its page has Older, and some slow answers.
  const dishes = ["leek and potato soup", "a quick dal", "focaccia", "risotto with squash", "lemon drizzle cake", "shakshuka", "a chickpea curry", "mushroom stroganoff",
    "banana bread", "a Sunday roast for six", "pesto from the basil glut", "overnight oats", "a vegetable lasagne", "fish pie", "ramen broth", "apple crumble",
    "a bean chilli", "pancakes", "tomato tart", "carrot and ginger soup", "a weeknight stir fry", "minestrone"];
  for (const [i, dish] of dishes.entries()) {
    await exchange(recipes, `What do I need for ${dish}?`, `For ${dish} you need the usual store-cupboard basics plus a few fresh things. I have put the full list in your notes under Recipes.`,
      (dishes.length - i) * 7 * HOUR + 2 * HOUR, { took: i % 7 === 3 ? 6 * MIN + i * 1000 : 25_000 + i * 3_000 });
  }
  await exchange(samGeneral, "Remind me what the bin days are this month.", "Black bin on Tuesdays, recycling every other Thursday: next on 17 December.", 26 * HOUR);
  await exchange(samGeneral, "Make a new chat for the Lisbon trip.", "Done: Lisbon trip is open on Telegram.", 9 * DAY);
  await exchange(samTelegram, "Did the boiler engineer confirm Monday?", "Yes, Monday between 8:00 and 12:00. It is in your calendar.", 3 * HOUR);
  await exchange(garden, "Which vegetables can I still sow in December?", "Broad beans and garlic outdoors; microgreens and herbs on the windowsill.", 2 * DAY);
  await exchange(tax, "Which receipts do I still need for the home office claim?", "The internet bill for March and April, and the desk receipt from May.", 4 * DAY, { took: 3 * MIN });
  await exchange(tax, "Total the train tickets for work trips.", "Eleven tickets, 486.20 euros in total. The list is in your notes.", 30 * HOUR);
  await exchange(tax, "Is the new laptop deductible in full this year?", null, 6 * HOUR, { outcome: "failed", tokens: [12_000, 0] });
  await exchange(lisbon, "Find three restaurants near Alfama for Friday.", "Three picks with booking links are in your notes under Lisbon.", 8 * DAY);
  await exchange(bike, "How do I true a wheel without a stand?", "Use the frame as a gauge: zip-tie a pointer to the stay and spin slowly.", 70 * DAY);
  await exchange(robinGeneral, "What is on this weekend?", "The market on Saturday morning and Sam's dinner on Sunday.", 20 * HOUR);
  await exchange(robinTelegram, "Add oat milk to the shopping list.", "Added.", 50 * MIN, { took: 9_000 });
  await exchange(piano, "Log 40 minutes of scales and the Chopin nocturne.", "Logged. That makes 3 hours 10 this week.", 5 * HOUR);
  await exchange(piano, "What should I focus on next week?", "The left hand in bars 12 to 20, slowly, with the metronome at 60.", 2 * HOUR, { took: 2 * MIN });
  await exchange(reading, "Add The Overstory and Piranesi to the list.", "Both added. The list has 14 books now.", 3 * DAY);
  await exchange(flat, "Which utilities do I need to move over?", "Electricity, internet and the council tax. Water moves with the address.", 85 * DAY);

  // Recipes is answering right now: its turn's job runs on this machine, with the agent started.
  const running = await sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, started_at, taken)
    values (${recipes.id}, ${`demo-${crypto.randomUUID()}`}, ${sam}, 'person', 'Plan the meals for next week from what is in the fridge.', ${at(90_000)}, ${at(88_000)}, ${at(85_000)}, true) returning id` as { id: number }[];
  await sql`insert into jobs (chat, kind, label, machine, started_at, held_by, engine, pid) values (${recipes.id}, 'session', ${recipes.name}, ${t.machine}, ${at(3 * HOUR)}, 'chats', 'claude-code', 41001)`;
  const [turnJob] = await sql`insert into jobs (chat, kind, label, machine, started_at, held_by, engine) values (${recipes.id}, 'turn', ${recipes.name}, ${t.machine}, ${at(86_000)}, 'chats', 'claude-code') returning id` as { id: number }[];
  await sql`insert into turn_records (owner, message, chat, job, machine, started_at, preset, preset_id, model, handed, events)
    values ('message', ${running[0]!.id}, ${recipes.id}, ${turnJob!.id}, ${t.machine}, ${at(86_000)}, ${CLAUDE}, ${presetId(CLAUDE)}, ${CLAUDE.model}, true,
            ${JSON.stringify([{ kind: "tool", name: "Read", input: { file_path: "notes/fridge.md" } }, { kind: "tool", name: "search", input: { query: "meal plan" } }])}::text::jsonb)`;
  await sql`update chats set last_message_at = ${at(90_000)} where id = ${recipes.id}`;

  // Garden plans: a turn cut off when its engine broke, and the question about it waiting for Sam.
  const [cut] = await sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, started_at, taken, outcome)
    values (${garden.id}, ${`demo-${crypto.randomUUID()}`}, ${sam}, 'person', 'Draw up a planting calendar for the raised beds and save it.', ${at(40 * MIN)}, ${at(40 * MIN - 2_000)}, ${at(40 * MIN - 5_000)}, true, 'cut') returning id` as { id: number }[];
  const [rec] = await sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, handed, ended, broke, complete, events)
    values ('message', ${cut!.id}, ${garden.id}, ${t.machine}, ${at(40 * MIN - 5_000)}, ${CODEX}, ${presetId(CODEX)}, ${CODEX.model}, true, 'cut', 'brokeEngine', false,
            ${JSON.stringify([{ kind: "tool", name: "shell", input: { command: "ls notes/garden" } }, { kind: "tool", name: "apply_patch", input: { file: "notes/garden/calendar.md" } }])}::text::jsonb) returning id` as { id: number }[];
  const question = await ask({ sql, settingsFile: t.home.settings, clock: t.clock }, { chat: garden.id, person: sam, kind: "cut-off", proposal: { record: Number(rec!.id), mode: "ask" } }, at(38 * MIN));
  await sql`update turn_records set question = ${question}, question_asked = true, decided = 'asked' where id = ${rec!.id}`;

  // Birthday ideas: being made, its channel there, its agent's step still to do.
  await sql`update chats set state = 'making' where id = ${birthday.id}`;

  // ---- Logins and plan windows ----
  await sql`insert into logins (provider, login, machine, state, worked, since, checked_at) values
    ('claude-code', ${HOUSEHOLD_LOGIN}, ${t.machine}, 'works', true, ${at(20 * DAY)}, ${at(10 * MIN)}),
    ('claude-code', ${HOUSEHOLD_LOGIN}, 'mac', 'broken', true, ${at(5 * HOUR)}, ${at(20 * MIN)}),
    ('codex', ${`person-${robin}`}, 'mac', 'works', true, ${at(9 * DAY)}, ${at(30 * MIN)}),
    ('codex', ${HOUSEHOLD_LOGIN}, ${t.machine}, 'works', true, ${at(15 * DAY)}, ${at(12 * MIN)}),
    ('key:openrouter', 'key', '', 'works', true, ${at(20 * DAY)}, ${at(1 * HOUR)})`;
  await sql`update logins set why = ${D.loginWhy} where provider = 'claude-code' and machine = 'mac'`;
  await sql`insert into windows (engine, login, name, used, resets_at, read_at) values
    ('claude-code', ${HOUSEHOLD_LOGIN}, 'five_hour', 72, ${at(-2 * HOUR)}, ${at(5 * MIN)}),
    ('claude-code', ${HOUSEHOLD_LOGIN}, 'seven_day', 41, ${at(-3 * DAY)}, ${at(5 * MIN)}),
    ('codex', ${HOUSEHOLD_LOGIN}, 'five_hour', 12, ${at(-4 * HOUR)}, ${at(12 * MIN)}),
    ('codex', ${HOUSEHOLD_LOGIN}, 'seven_day', 96, ${at(-1 * DAY)}, ${at(12 * MIN)})`;

  // ---- Workers: one working, one waiting on the mac, one done, two failed or stopped ----
  const worker = async (c: Chat, name: string, task: string, p: Preset, state: string, o: { machine?: string; ago: number; /** How long it ran. */ ran?: number; result?: string; reason?: string; events?: object[]; cost?: [number, number] }) => {
    const started = state === "waiting" ? null : at(o.ago - 5_000);
    const ended = ["done", "failed", "stopped"].includes(state) ? at(o.ago - (o.ran ?? 4 * MIN)) : null;
    let job: number | null = null, record: number | null = null;
    if (state === "working") {
      job = Number((await sql`insert into jobs (chat, kind, label, machine, started_at, held_by, engine) values (${c.id}, 'worker', ${name}, ${o.machine ?? t.machine}, ${started}, 'chats', ${p.engine}) returning id` as { id: number }[])[0]!.id);
    }
    if (o.events) {
      record = Number((await sql`insert into turn_records (owner, chat, job, machine, started_at, preset, preset_id, model, handed, events, ended)
        values ('worker', ${c.id}, ${job}, ${o.machine ?? t.machine}, ${started ?? at(o.ago)}, ${p}, ${presetId(p)}, ${p.model}, true, ${JSON.stringify(o.events)}::text::jsonb, ${ended ? (state === "done" ? "answered" : "failed") : null}) returning id` as { id: number }[])[0]!.id);
    }
    const rows = await sql`insert into workers (chat, name, task, preset, model, effort, machine, asker, state, job, record, result, reason, asked_at, started_at, ended_at, output_at)
      values (${c.id}, ${name}, ${task}, ${presetId(p)}, ${p.model}, ${p.effort}, ${o.machine ?? t.machine}, ${c.person}, ${state}, ${job}, ${record}, ${o.result ?? null}, ${o.reason ?? null},
              ${at(o.ago)}, ${started}, ${ended}, ${started ? at(Math.max(o.ago - 60_000, 30_000)) : null}) returning id` as { id: number }[];
    const id = Number(rows[0]!.id);
    if (o.cost) {
      const rate = RATE[p.engine]!;
      await sql`insert into turns (at, preset_id, engine, model, reported_model, input_tokens, output_tokens, ended, chat, worker, cost, pays, provider)
        values (${ended ?? at(60_000)}, ${presetId(p)}, ${p.engine}, ${p.model}, ${p.model}, ${o.cost[0]}, ${o.cost[1]}, ${state === "done" ? "answered" : "failed"}, ${c.id}, ${id},
                ${(o.cost[0] * rate[0] + o.cost[1] * rate[1]) / 1e6}, ${p.pays}, ${PROVIDER[p.engine]!})`;
    }
    return id;
  };
  await worker(recipes, "recipes-saffron", "Compare supermarket prices for next week's meal plan", CLAUDE, "working", { ago: 12 * MIN, cost: [48_000, 2_100],
    events: [{ kind: "tool", name: "WebSearch", input: { query: "supermarket price chickpeas 400g" } }, { kind: "tool", name: "Read", input: { file_path: "notes/meal-plan.md" } }] });
  await worker(piano, "piano-allegro", "Find beginner arrangements of the Chopin nocturne in E-flat", OPENCODE, "waiting", { machine: "mac", ago: 3 * MIN });
  await worker(tax, "tax-ledger", "Sort the 2026 receipts into the five claim categories", OPENCODE, "done", { ago: 2 * DAY, ran: 9 * MIN, cost: [310_000, 18_000],
    result: "Sorted 64 receipts: 21 travel, 18 home office, 12 equipment, 9 training, 4 other. The table is in notes/tax/receipts-2026.md.",
    events: [{ kind: "tool", name: "bash", input: { command: "ls receipts | wc -l" } }, { kind: "toolEnd" }, { kind: "tool", name: "write", input: { file_path: "notes/tax/receipts-2026.md" } }, { kind: "text", text: "Sorted 64 receipts." }] });
  await worker(garden, "garden-compost", "Work out how much compost the three raised beds need", CODEX, "failed", { ago: 26 * HOUR, ran: 2 * MIN, cost: [22_000, 600],
    reason: "The engine stopped with an error: the model refused the request.", events: [{ kind: "tool", name: "shell", input: { command: "cat notes/garden/beds.md" } }, { kind: "end", ok: false, error: "the model refused the request" }] });
  await worker(reading, "reading-shelf", "Check which books on the list the library has", CODEX, "stopped", { ago: 5 * DAY, ran: 30_000 });

  // ---- Councils: one sitting now with three seats, one finished ----
  const council = async (c: Chat, label: string, q: string, state: string, ago: number, answer: string | null) => {
    const [k] = await sql`insert into councils (chat, asker, label, question, brief, state, round, started_at, checkpoint_at, answer, done_at, agree, disputed)
      values (${c.id}, ${c.person}, ${label}, ${q}, ${q}, ${state}, ${state === "done" ? 2 : 1}, ${at(ago)}, ${at(ago - 20 * MIN)}, ${answer}, ${answer ? at(ago - 15 * MIN) : null},
              ${answer ? "Fix the rate for two years." : null}, ${answer ? "Whether to overpay now or keep a cash buffer." : null}) returning id` as { id: number }[];
    const seats: [Preset, string, string][] = [[CLAUDE, "risk", state === "done" ? "done" : "working"], [CODEX, "cost", "done"], [OPENCODE, "plain view", state === "done" ? "done" : "waiting"]];
    for (const [i, [p, angle, s]] of seats.entries()) {
      const [w] = await sql`insert into workers (chat, name, task, preset, model, effort, machine, asker, state, asked_at, started_at, ended_at, council, seat, angle, seat_round, seat_revision)
        values (${c.id}, ${`${nameKey(label).replace(/[^a-z0-9]+/g, "-")}-seat-${i + 1}-${Number(k!.id)}`}, ${q}, ${presetId(p)}, ${p.model}, ${p.effort}, ${t.machine}, ${c.person}, ${s},
                ${at(ago)}, ${s === "waiting" ? null : at(ago - 5_000)}, ${s === "done" ? at(ago - 10 * MIN) : null}, ${k!.id}, ${i + 1}, ${angle}, 1, 1) returning id` as { id: number }[];
      if (s === "done") await sql`insert into council_answers (council, seat, round, revision, text, at) values (${k!.id}, ${w!.id}, 1, 1, ${`From the ${angle} side: fix for two years, then review.`}, ${at(ago - 10 * MIN)})`;
    }
  };
  await council(samGeneral, "Mortgage renewal", "Fix the mortgage for two years or five, given the offers in my notes?", "running", 25 * MIN, null);
  await council(samGeneral, "Heat pump", "Is a heat pump worth it for our flat this winter?", "done", 6 * DAY, "Not this winter: the flat's insulation comes first. Revisit in spring.");

  // ---- Backup: a destination with good copies of both machines, and the mac's daily copy failing ----
  const [dest] = await sql`insert into backup_destinations (remote, name, state, picked_at) values ('nas:imprnt-hub-backup', 'Home NAS', 'active', ${at(45 * DAY)}) returning id` as { id: number }[];
  await sql`insert into backup_checks (destination, archive, at, ok) values (${dest!.id}, 'notes', ${at(20 * HOUR)}, true), (${dest!.id}, 'chats', ${at(20 * HOUR)}, true)`;
  for (const m of [t.machine, "mac"]) {
    for (const [kind, ago] of [["daily", 2 * DAY + 15 * HOUR], ["daily", DAY + 15 * HOUR], ["full", 6 * DAY + 15 * HOUR]] as const) {
      if (m === "mac" && ago === DAY + 15 * HOUR) continue;
      const run = runName(at(ago), ["notes", "chats"]);
      for (const archive of ["notes", "chats"]) {
        await sql`insert into backup_copies (destination, machine, archive, kind, run, made_at, ref, size) values (${dest!.id}, ${m}, ${archive}, ${kind}, ${run}, ${at(ago)}, ${`${kind}-${run}-${archive}`}, ${archive === "notes" ? 182_000_000 : 41_000_000})`;
      }
    }
  }
  await workFailed(sql, read.settings, "mac", "daily", { key: "backupReasonUnreachable" }, at(3 * HOUR), { unreachable: true });
  await workFailed(sql, read.settings, "mac", "daily", { key: "backupReasonUnreachable" }, at(40 * MIN), { unreachable: true });

  // ---- Warnings of the kinds no check of this machine owns, so the Board's own check keeps them ----
  const raise = (machine: string, f: Finding, ago: number) => raiseWarning(sql, machine, f, at(ago));
  const media = (id: number, c: Chat, who: string, kind: "voice" | "photo"): MediaRow => ({
    id, message: id, kind, name: kind === "voice" ? "voice-note.ogg" : "photo.jpg", chat: c.id, chat_name: c.name, platform: c.platform, person: c.person,
    person_name: who, received_at: at(2 * HOUR), cause: D.lostCause, told_window: true,
  });
  await raise(t.machine, lostFinding(media(9001, samTelegram, D.sam, "voice"), "lostNotTranscribed", D.lostCause), 2 * HOUR);
  await raise(t.machine, lostFinding(media(9002, robinGeneral, D.robin, "photo"), "lostNotDownloaded", D.lostCause), 9 * DAY);
  // That older one was marked Seen, which history keeps.
  await markSeen(sql, warningKey(t.machine, "lost-message", "file-9002"), at(8 * DAY));
  await raise(t.machine, { kind: "slots-above", subject: "", what: { key: "slotsAboveWhat", slots: { machine: t.machine, set: 6, fits: 4 } }, todo: { key: "slotsAboveTodo" }, facts: [] }, 3 * DAY);
  await raise("mac", { kind: "slots-above", subject: "", what: { key: "slotsAboveWhat", slots: { machine: D.macName, set: 4, fits: 2 } }, todo: { key: "slotsAboveTodo" }, facts: [] }, 3 * DAY);
  await raise(t.machine, { kind: "stranger", subject: "telegram:8123", what: { key: "strangerWhat", slots: { platform: { key: "platformTelegram" }, name: D.stranger } }, todo: { key: "strangerTodo" }, facts: [] }, 7 * HOUR);
  await raise(t.machine, { kind: "message-twice", subject: `discord:${recipes.id}:demo`, what: { key: "twiceWhat", slots: { platform: { key: "platformDiscord" }, chat: recipes.name } }, todo: { key: "twiceTodo" }, facts: [] }, 30 * HOUR);
  await raise(t.machine, { kind: "late-message", subject: String(cut!.id), what: { key: "lateWhat", slots: { chat: garden.name, stamp: { key: "stampDelivered" } } }, todo: { key: "lateTodo" }, facts: [] }, 35 * MIN);
  await raise("mac", { kind: "login-broken", subject: `claude-code/${HOUSEHOLD_LOGIN}/mac`, what: { key: "loginBrokenWhat", slots: { provider: String(providerName(read.agents, CLAUDE.engine)), machine: D.macName, why: D.loginWhy } }, todo: { key: "loginBrokenTodo" }, facts: [] }, 5 * HOUR);
  await raise("mac", { kind: "engine-missing", subject: "opencode", what: { key: "engineMissingWhat", slots: { program: D.opencode, machine: D.macName } }, todo: { key: "engineMissingTodo", slots: { program: D.opencode, machine: D.macName } }, facts: [] }, 2 * DAY);

  // A few older history entries beyond the ones the warnings above wrote.
  for (const [ago, level, what] of [
    [11 * DAY, "warning", { key: "historyRaised", slots: { what: { key: "slotsAboveWhat", slots: { machine: D.macName, set: 3, fits: 2 } } } }],
    [10 * DAY, "info", { key: "historyGone", slots: { what: { key: "slotsAboveWhat", slots: { machine: D.macName, set: 3, fits: 2 } } } }],
    [4 * DAY, "debug", { key: "historyCheckRan", slots: { count: 2 } }],
    [2 * DAY, "debug", { key: "historyCheckRan", slots: { count: 4 } }],
  ] as const) await sql`insert into history (at, level, what) values (${at(ago)}, ${level}, ${what})`;
}

/**
 * What the API's answers need beyond the pages' seed: a machine asking to join, a chat whose channel and its person's
 * General are gone, so the Board offers Reconnect, and a value a chat revealed, whose post has a negative id in history.
 */
export async function seedApiExtras(t: TestHome, sql: SQL): Promise<void> {
  const now = t.clock.now();
  await askToJoin(sql, { machine: "studio", key: "5".repeat(64), verifier: scramVerifier("demo-studio-password"), address: "100.64.0.21" }, new Date(now.getTime() - 3 * MIN));
  const robin = Number((await sql`select id from people where name = ${D.robin}` as { id: number }[])[0]!.id);
  await sql`update chats set gone_at = ${new Date(now.getTime() - 6 * HOUR)} where person = ${robin} and platform = 'discord' and (general or name = 'Piano practice')`;
  const recipes = Number((await sql`select id from chats where name = 'Recipes'` as { id: number }[])[0]!.id);
  // A sync that keeps failing, which offers Fix with an agent (SR20).
  await raiseWarning(sql, "mac", { kind: "sync-failed", subject: "notes", what: { key: "syncFailedWhat", slots: { vault: { key: "syncVaultName", slots: { person: D.sam } }, machine: D.macName } },
    todo: { key: "syncFailedTodo", slots: { reason: D.syncWhy } }, facts: [] }, new Date(now.getTime() - 50 * MIN));
  // A chat named in lower case behind on its harvest, whose name its warning keeps as written (BD21), and a vault with
  // problems that need judgement.
  const reading = (await sql`select id, name from chats where name = 'reading-list'` as { id: number; name: string }[])[0]!;
  await raiseWarning(sql, t.machine, { kind: "harvest-behind", subject: String(reading.id), what: { key: "harvestBehindWarning", slots: { chat: reading.name, age: "4 days" } },
    todo: { key: "harvestBehindTodo", slots: { chat: reading.name } }, facts: [] }, new Date(now.getTime() - 2 * HOUR));
  await raiseWarning(sql, t.machine, { kind: "vault-broken", subject: `vault:${robin}`, what: { key: "repairVaultBroken", slots: { vault: { key: "repairVaultOf", slots: { person: D.robin } }, n: 12 } },
    todo: { key: "repairNoTodo" }, facts: [] }, new Date(now.getTime() - 26 * HOUR));
  // History an older Hub stored with a wording that had no chat, and a line from a newer Hub this catalog lacks (BD25).
  await sql`insert into history (at, level, what) values (${new Date(now.getTime() - 5 * DAY)}, 'warning', ${{ key: "historyRaised", slots: { what: { key: "harvestBehindWarning", slots: { age: "3 days" } } } }})`;
  await sql`insert into history (at, level, what) values (${new Date(now.getTime() - 6 * DAY)}, 'info', ${{ key: "lineFromANewerHub", slots: { chat: "reading-list" } }})`;
  await sql`insert into posts (chat, kind, text, stored_at, next_try_at, delivered_at) values (${recipes}, 'secretShown', 'The OpenRouter key was shown here, as Sam asked.', ${new Date(now.getTime() - 4 * DAY)}, ${new Date(now.getTime() - 4 * DAY)}, ${new Date(now.getTime() - 4 * DAY)})`;
  await seedAttachments(t, sql, recipes);
}

/** A PNG of the given size, each pixel's colour from `paint`: the demo's pictures, drawn rather than kept as files. */
function png(width: number, height: number, paint: (x: number, y: number) => [number, number, number]): Uint8Array {
  const rows = new Uint8Array(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(paint(x, y), y * (width * 3 + 1) + 1 + x * 3);
  const chunk = (kind: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(new TextEncoder().encode(kind), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, Bun.hash.crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const head = new Uint8Array(13), hv = new DataView(head.buffer);
  hv.setUint32(0, width); hv.setUint32(4, height); head[8] = 8; head[9] = 2;
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
}

/** What Sam picked at the allotment: a basket's worth of tomatoes and courgettes on a table under the sky. */
const pickedPhoto = () => png(640, 420, (x, y) => {
  const round = (cx: number, cy: number, r: number) => (x - cx) ** 2 + ((y - cy) * 1.15) ** 2 <= r * r;
  for (const [cx, cy] of [[200, 270], [262, 300], [320, 262], [236, 334], [300, 344]] as const) if (round(cx, cy, 34)) return [206 - (y - cy), 48, 38];
  for (const [cx, cy] of [[430, 300], [470, 330]] as const) if (Math.abs((y - cy) - (x - cx) * 0.3) < 22 && Math.abs(x - cx) < 70) return [62, 120 - (y - cy), 52];
  if (y > 230) return [150 - (y - 230) / 6, 110 - (y - 230) / 8, 78];
  return [120 + y / 3, 170 + y / 4, 220];
});

/** The chat's week of meals as a picture: a column a day, a block a meal. */
const planPicture = () => png(560, 300, (x, y) => {
  const day = Math.floor((x - 20) / 76), meal = Math.floor((y - 50) / 80);
  const inside = x >= 20 && (x - 20) % 76 < 68 && y >= 50 && (y - 50) % 80 < 70 && day < 7 && meal < 3;
  if (y < 36 && x >= 20 && (x - 20) % 76 < 68 && day < 7) return [70, 90, 120];
  return inside ? [[236, 186, 92], [140, 190, 120], [214, 120, 96]][meal]! as [number, number, number] : [248, 246, 240];
});

/**
 * Recipes' newest answered exchange carries attachments (BD73): Sam's photo and voice note, saved as a download saves
 * them, and the chat's picture and PDF sent back with its answer, stored as Send a file stores them.
 */
async function seedAttachments(t: TestHome, sql: SQL, recipes: number): Promise<void> {
  const sam = Number((await sql`select person from chats where id = ${recipes}` as { person: number }[])[0]!.person);
  const at = new Date(t.clock.now().getTime() - HOUR);
  const later = (ms: number) => new Date(at.getTime() + ms);
  const [m] = await sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, started_at, answered_at, delivered_at, answer, taken)
    values (${recipes}, 'demo-picked', ${sam}, 'person', 'This is what I picked at the allotment today. What can I cook with it this week?', ${at}, ${later(1_500)}, ${later(4_000)},
            ${later(48_000)}, ${later(49_000)}, 'Plenty: a tomato and courgette gratin, a soup and a frittata. The week is in the picture, the shopping list in the PDF.', true) returning id` as { id: number }[];
  const message = Number(m!.id);
  const keep = async (kind: "photo" | "voice", name: string, bytes: Uint8Array) => {
    const path = saveBytes(t.home, { kind, name, chat: recipes, person: sam, received_at: at, sent_at: at }, bytes);
    await sql`insert into files (message, ref, kind, name, path, saved_at, size) values (${message}, ${`demo-${name}`}, ${kind}, ${name}, ${path}, ${at}, ${bytes.length})`;
  };
  await keep("photo", "allotment.png", pickedPhoto());
  const voice = new Uint8Array(46_200);
  voice.set(new TextEncoder().encode("OggS"));
  await keep("voice", "voice-message.ogg", voice);
  const pdf = new TextEncoder().encode("%PDF-1.4\n" + "% shopping list\n".repeat(5_000));
  for (const [name, photo, bytes] of [["week-of-meals.png", true, planPicture()], ["shopping-list.pdf", false, pdf]] as const) {
    const [u] = await sql`insert into uploads (chat, message, name, photo, bytes, stored_at) values (${recipes}, ${message}, ${name}, ${photo}, ${bytes}, ${later(47_000)}) returning id` as { id: number }[];
    await sql`insert into posts (chat, message, kind, text, upload, stored_at, next_try_at, delivered_at) values (${recipes}, ${message}, 'answer', '', ${u!.id}, ${later(47_000)}, ${later(47_000)}, ${later(49_000)})`;
  }
}

/**
 * After the Board's first check: the check reported this computer's own health as the main machine's, so a Raspberry
 * Pi's takes its place until the next check; and the efforts seeded for no version are copied to each version the check
 * read, as its own list.
 */
export async function afterFirstCheck(t: TestHome): Promise<void> {
  const after = connect(t.home, machineLogin(t.machine), undefined, 1);
  try {
    await after`update machine_reports set health = ${{
      runner: null, memoryUsedGb: 5.1, memoryFreeGb: 2.9, memoryTotalGb: 8, chatsLoaded: 2, load: 1.3,
      diskUsedGb: 38.2, diskFreeGb: 19.8, diskTotalGb: 58, temperature: 54, swapUsedGb: 0.2, cpuPercent: 31,
    }} where machine = ${t.machine}`;
    await after`insert into model_efforts (engine, provider, model, efforts, version)
      select l.engine, l.provider, l.model, l.efforts, e.version from model_efforts l
      join (select distinct engine, version from engine_programs where version is not null) e on e.engine = l.engine
      where l.version = '' on conflict do nothing`;
  } finally { await after.close(); }
}

/**
 * The real Board of an installed test home, seeded, on a port of the machine itself: the chats stay off, so the seeded
 * state is what the pages show and nothing settles it away. The first Status starts the Board's check, which is let
 * finish, so what it keeps and adds is in place before anyone looks.
 */
export async function startDemo(t: TestHome, port: number): Promise<{ board: Board; base: string }> {
  const installed = await t.installed();
  if (installed.code !== 0) throw new Error(installed.said.join("\n"));
  await t.services.stop("chats");
  fakeLogin(engineHome(t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  fakeLogin(engineHome(t.home, "codex", HOUSEHOLD_LOGIN), "codex");
  mkdirSync(t.home.keys, { recursive: true });
  const discord = new FakeDiscord(t.clock);
  discord.now = () => t.clock.now();
  const telegram = new FakeTelegram();
  telegram.now = () => t.clock.now();
  onDone(async () => { discord.stop(); telegram.stop(); });
  fakePlatforms(t, discord, telegram);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  try { await seed(t, sql, discord, telegram); await seedApiExtras(t, sql); } finally { await sql.close(); }
  writeFileSync(join(t.home.keys, "openrouter"), "sk-or-v1-demo-0123456789abcdef\n");
  const r = readSettings(t.home.settings);
  const saved = saveSettings(t.home.settings, { port: String(port) }, r.version);
  if (!saved.ok) throw new Error(saved.line);
  const board = await startBoard({ home: t.home, tailscale: t.tailscale, clock: t.clock, machine: t.machine, log: t.log, programs: t.programs });
  onDone(() => board.stop());
  const base = `http://127.0.0.1:${port}`;
  await fetch(base + "/", { headers: { "sec-fetch-site": "none" } });
  await board.pending();
  const shown = await (await fetch(base + "/", { headers: { "sec-fetch-site": "none" } })).text();
  if (!shown.includes(D.stranger)) throw new Error("the Board's check removed the seeded warnings");
  await afterFirstCheck(t);
  return { board, base };
}
