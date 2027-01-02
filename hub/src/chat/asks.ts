import { machineShown } from "../sync/copies.ts";
import { personServer } from "./servers.ts";
import { machineName as thisMachineName } from "../home.ts";
import { addPreset, findPreset, presetFor, presetId, presetName, presetNamedBy, type Preset } from "../engines/presets.ts";
import { readSettings, saveAgents, underSettingsLock } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { chatOf, chooseSetup, request, STEPS } from "./lifecycle.ts";
import { AGENT_ID, freeName, nameKey, taken } from "./names.ts";
import type { Platform } from "./app.ts";
import { isTopic } from "./telegram.ts";
import { claim, QuestionRefused, registerKind, type KindDeps } from "./questions.ts";
import { cannotRun, copyEffortUnlisted, machineNamed, machines, resolveChange, type Asked } from "./setup.ts";

// The chat actions that need a person's Approve (CH03 CH04 CH21 CH60 EN15): a new chat, a delete and a setup change
// asked in a chat, each a question of its own kind. The kind builds the preview from one reading, reads its subject
// again at the press, and runs only on the approved row it claims.

const refuse = (reason: Line): never => { throw new QuestionRefused(line("chatNotMade", { reason })); };

/** A time in minutes as a person reads it. */
export function minutesWords(minutes: number): Line {
  if (minutes === 60) return line("timeOneHour");
  return minutes % 60 === 0 ? line("timeHours", { count: minutes / 60 }) : line("timeMinutes", { count: minutes });
}

type NewChat = { what: string; name: string; person: number; from: number; /** The app it was asked in, where it is made (CH02); none on a preview from before Telegram had topics. */ platform?: Platform; machine: string; /** The machine as the preview calls it (IH14). */ machineName?: string; preset: string; follows?: boolean; model: string; engine: string; brief: string };

/**
 * A new chat's preview (CH03): its name, the next free one with a line saying why when another chat uses it (CH55), its
 * machine and its agent setup, the request's own when it names them and else the person's defaults, then the household's (CH06 EN09), a
 * setup its machine can run (EN17), and its starting brief, which says the chat is new and waits when the request gave
 * it no task (CH39).
 */
async function buildNew(deps: KindDeps, p: Record<string, unknown>) {
  const person = Number(p.person);
  const from = await chatOf(deps.sql, Number(p.from));
  if (!from) throw new QuestionRefused(line("mcpNoChat"));
  const agents = readSettings(deps.settingsFile).agents;
  const own = presetFor(agents, String(person));
  const words = typeof p.setup === "string" ? p.setup.trim() : "";
  let preset = own?.preset;
  if (words) {
    const named = presetNamedBy(agents, words);
    if ("refused" in named) refuse(named.refused);
    else preset = named.preset;
  }
  if (!preset) return refuse(line("lineNoPreset"));
  const known = await machines(deps.sql);
  // The main machine as the store names it, also when the ask comes from a chat on an added machine (IH10).
  const main = (await deps.sql`select machine from machines where kind = 'main'` as { machine: string }[])[0]?.machine ?? thisMachineName();
  // The request's machine, else the person's own default, else the household's (CH06).
  const asked = (typeof p.machine === "string" && p.machine.trim()) || own?.machine || agents.householdMachine || main;
  const there = machineNamed(known, asked);
  const machine = there?.machine ?? asked;
  if (!there && machine !== main) refuse(line("chatNoMachine", { machine }));
  const machineName = await machineShown(deps.sql, machine);
  const why = cannotRun(agents, preset, machineName, there?.logins ?? [], String(person));
  if (why) refuse(why);
  const wanted = String(p.name ?? "").trim();
  if (!nameKey(wanted)) throw new QuestionRefused(line("chatNotFound", { chat: wanted }));
  if (AGENT_ID.test(nameKey(wanted))) refuse(line("chatNameIsAgentId", { chat: wanted }));
  // A name another chat uses: the next free number of that chat's own name, "Recipes 2" for a request of "recipes" (CH55).
  const existing = (await deps.sql`select name from chats where name_key = ${nameKey(wanted)}` as { name: string }[])[0]?.name;
  const name = existing === undefined ? wanted : await freeName(deps.sql, existing);
  const brief = (typeof p.brief === "string" && p.brief.trim()) || line("lineBriefOnlyName", { chat: name });
  // A chat whose ask names no preset follows its person's default (EN37).
  const subject: NewChat = { what: name, name, person, from: from.id, platform: from.platform, machine, machineName, preset: presetId(preset), follows: !words, model: preset.model, engine: preset.engine, brief };
  // The brief stands apart as a quote; the empty line closes it, so what follows is not read as part of it.
  const quoted = (text: string) => `${text.split("\n").map((l) => `> ${l}`).join("\n")}\n`;
  const shows = [
    line("lineChatPreview", { name, machine: machineName, setup: presetName(preset), model: subject.model, effort: preset.effort, brief: quoted(brief) }),
    ...(existing !== undefined ? [line("lineNameUsed", { name: existing, other: name })] : []),
    line("lineChatPreviewAsk"),
  ].join("\n");
  return { shows: shownOn(from.platform, shows), subject, snapshot: "free" };
}

/** A preview's words where it is shown: Telegram gets a question as plain text, so the marks Discord draws are left out. */
const shownOn = <T extends string>(platform: Platform | undefined, text: T): T => platform === "telegram" ? text.replace(/^(### |-# |> )/gm, "").replaceAll("**", "") as T : text;

registerKind("new-chat", {
  ownTool: true,
  build: buildNew,
  /** The preview's own message follows the chat: being made, then there to open (CH07). */
  settled(q) {
    const n = q.subject as unknown as NewChat & { place?: string };
    if (q.state === "approved") return shownOn(n.platform, n.place ? line("lineChatMade", { chat: n.platform === "telegram" ? n.name : "<#" + n.place + ">", machine: n.machineName ?? n.machine }) : line("lineChatMaking", { chat: n.name, machine: n.machineName ?? n.machine }));
    return q.state === "withdrawn" ? shownOn(n.platform, line("lineChatNotMade", { chat: n.name })) : null;
  },
  /** Still free, and its setup still there: else the yes is stale and nothing is made (AP19). */
  async current(deps, s) {
    const n = s as unknown as NewChat;
    if (await taken(deps.sql, n.name)) return "taken";
    return findPreset(readSettings(deps.settingsFile).agents, n.preset) ? "free" : "gone";
  },
  /** The chat, being made, and its steps, each to run and record what it gave (CH34); its name is held from here on. */
  async run(deps, row) {
    const mine = await claim(deps.sql, row.id, "new-chat", deps.clock.now());
    if (!mine) return;
    const n = mine.subject as unknown as NewChat;
    const at = deps.clock.now();
    const platform = n.platform ?? "discord";
    const server = platform === "discord" ? await personServer(deps.sql, n.person) : null;
    await deps.sql.begin(async (tx) => {
      const made = await tx`insert into chats (person, platform, place, server, name, name_key, machine, preset, preset_follows, model, engine, state, added_at)
                            values (${n.person}, ${platform}, null, ${server}, ${n.name}, ${nameKey(n.name)}, ${n.machine}, ${n.preset}, ${n.follows ?? false}, null, ${n.engine}, 'making', ${at})
                            on conflict (name_key) where not general do nothing returning id` as { id: number }[];
      if (!made[0]) { await tx`update questions set state = 'stale' where id = ${mine.id}`; return; }
      const chat = Number(made[0].id);
      for (const [i, step] of STEPS.entries()) {
        await tx`insert into chat_steps (chat, step, ordinal, asked_from, result) values (${chat}, ${step}, ${i}, ${n.from}, ${step === "brief" ? { brief: n.brief, question: mine.id } : null})`;
      }
    });
  },
});

/**
 * A delete preview (CH21): what goes, what stays, and which machine holds copies; for a Telegram chat that is no
 * topic, that the chat itself stays (CH25). It works for the Delete preview time and then expires (CH60). Its snapshot is the chat's identity only,
 * so what is written after the preview goes with it.
 */
registerKind("delete", {
  ownTool: true,
  async build(deps, p) {
    const chat = await chatOf(deps.sql, Number(p.chat));
    if (!chat) throw new QuestionRefused(line("chatNotFound", { chat: String(p.chat ?? "") }));
    if (chat.general) throw new QuestionRefused(line("chatGeneralStays", { chat: chat.name }));
    const minutes = readSettings(deps.settingsFile).settings.deletePreviewTime;
    const count = (await deps.sql`select count(*)::int as n from messages where chat = ${chat.id} and kind <> 'replied'` as { n: number }[])[0]!.n;
    return {
      shows: line("lineDeletePreview", { chat: chat.name, count, telegram: chat.platform === "telegram" && !isTopic(chat.place) ? line("lineDeleteTelegram") : "", machines: chat.machine, time: minutesWords(minutes) }),
      subject: { what: chat.name, chat: chat.id }, snapshot: String(chat.id),
      expiresAt: new Date(deps.clock.now().getTime() + minutes * 60_000), expiredLine: "questionDeleteExpired" as const,
    };
  },
  current: async (deps, s) => ((await chatOf(deps.sql, Number(s.chat))) ? String(s.chat) : "gone"),
  async run(deps, row) {
    const mine = await claim(deps.sql, row.id, "delete", deps.clock.now());
    if (mine) await request(deps.sql, { chat: Number(mine.subject!.chat), kind: "delete", person: Number(mine.person), from: Number(mine.chat), at: deps.clock.now() });
  },
});

type SetupChange = { what: string; chat: number; asked: Asked };

/** What a setup question keeps of its chat: the setup it runs on now, its fallback included (AP19). */
const setupNow = (c: { preset: string | null; engine: string | null; fallback: string | null }): string =>
  JSON.stringify([c.preset, c.engine, c.fallback]);

/**
 * A copy asked for, made under the settings' one lock as Approve runs (EN34): the preset with that setup when one was
 * added meanwhile, else the copy, recording who asked and when. Its ID, or null when the settings refused the save.
 */
async function madeCopy(deps: KindDeps, copy: Preset, person: number): Promise<string | null> {
  const id = presetId(copy);
  return await underSettingsLock(deps.sql, () => {
    const read = readSettings(deps.settingsFile);
    if (findPreset(read.agents, id)) return id;
    const saved = saveAgents(deps.settingsFile, read.version, (a) => addPreset(a, { ...copy, madeBy: String(person) }, deps.clock.now()));
    return saved.ok ? id : null;
  });
}

/**
 * A setup change asked in a chat (EN15 EN34 AP13): another preset, or a copy of the chat's preset with another model or
 * effort, worked out against the chat's setup as it is now, refused as the tool would refuse it, and asked with Approve.
 * Until a press the chat runs on its setup as before; Approve makes a copy asked for and asks the chats for the change,
 * which the Board page asks at once.
 */
registerKind("setup-change", {
  ownTool: true,
  async build(deps, p) {
    const chat = await chatOf(deps.sql, Number(p.chat));
    if (!chat) throw new QuestionRefused(line("chatNotFound", { chat: String(p.chat ?? "") }));
    const agents = readSettings(deps.settingsFile).agents;
    const asked = p.asked as Asked;
    const c = resolveChange(agents, chat, asked);
    if ("refused" in c) throw new QuestionRefused(line("lineSetupChangeRefused", { chat: chat.name, reason: c.refused }));
    const unlisted = asked.copy ? await copyEffortUnlisted(deps.sql, asked.copy, chat.machine) : null;
    if (unlisted) throw new QuestionRefused(line("lineSetupChangeRefused", { chat: chat.name, reason: unlisted }));
    const subject: SetupChange = { what: line("questionSetupOf", { chat: chat.name }), chat: chat.id, asked };
    const shows = asked.copy ? line("questionSetupCopy", { chat: chat.name, preset: presetName(asked.copy) }) : line("questionSetupChange", { chat: chat.name, parts: c.parts });
    return { shows, subject, snapshot: setupNow(chat) };
  },
  current: async (deps, s) => { const chat = await chatOf(deps.sql, Number(s.chat)); return chat ? setupNow(chat) : "gone"; },
  async run(deps, row) {
    const mine = await claim(deps.sql, row.id, "setup-change", deps.clock.now());
    if (!mine) return;
    const s = mine.subject as unknown as SetupChange;
    const preset = s.asked.copy ? await madeCopy(deps, s.asked.copy, Number(mine.person)) : s.asked.preset;
    // A copy the settings refused to save changes nothing; the question is spent, as a stale yes is (AP19).
    if (!preset) { await deps.sql`update questions set state = 'stale' where id = ${mine.id}`; return; }
    // A preset approved in the chat is its own from now on (EN37).
    await deps.sql`update chats set preset_follows = false where id = ${Number(s.chat)}`;
    await chooseSetup(deps.sql, { chat: Number(s.chat), person: Number(mine.person), from: Number(mine.chat), args: { preset }, at: deps.clock.now() });
  },
});
