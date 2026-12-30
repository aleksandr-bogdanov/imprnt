import type { SQL } from "bun";
import { turnIn } from "../chat/asker.ts";
import { toGeneral, type ChatRow } from "../chat/posts.ts";
import { ask, QuestionRefused, type KindDeps } from "../chat/questions.ts";
import { systemClock } from "../clock.ts";
import { machineLogin } from "../home.ts";
import { thisMachine } from "../machines/joined.ts";
import type { HubTool, McpContext } from "../mcp/server.ts";
import { chainStops, linkOf, nextLink } from "../messages/messages.ts";
import { readSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { line } from "../text/catalog.ts";
import { words } from "../workers/workers.ts";
import { addCouncil, again, firstTask, freshFor, linkTo, LIVE, liveCouncil, mayGoOn, nextRound, planCouncil, seatAsks, seatsOf, statusOf, stopCouncil, type CouncilRow } from "./councils.ts";

// The Hub's council tool, `hub_council` (page 210, decision 2): a chat's model starts a council, continues it, inspects
// it or stops it, always of the chat whose turn calls it. Start writes the council and its seats and answers at once
// (CO01 CO02); one the person did not ask for is proposed with Approve and Withdraw (CO03). What only the person's own
// words allow, the Hub checks from the turn the store holds, never from the model's word (X43 CO13 CO16 CO33).

const seat = {
  type: "object",
  properties: { setup: { type: "string" }, model: { type: "string" }, machine: { type: "string" }, angle: { type: "string" }, brief: { type: "string" } },
  additionalProperties: false,
};

export const COUNCIL_TOOL: HubTool = {
  name: "hub_council",
  description: line("mcpCouncilAbout"),
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["start", "continue", "inspect", "stop"], description: line("mcpCouncilAction") },
      question: { type: "string", description: line("mcpCouncilQuestion") },
      brief: { type: "string", description: line("mcpCouncilBrief") },
      seats: { type: "array", items: seat, description: line("mcpCouncilSeats") },
      council: { type: "string", description: line("mcpCouncilName") },
      debate: { type: "boolean", description: line("mcpCouncilDebate") },
      proposed: { type: "boolean", description: line("mcpCouncilProposed") },
      round: { type: "boolean", description: line("mcpCouncilRound") },
      rounds: { type: "integer", minimum: 1, description: line("mcpCouncilRounds") },
      minutes: { type: "integer", minimum: 1, description: line("mcpCouncilMinutes") },
      agree: { type: "string", description: line("mcpCouncilAgree") },
      disputed: { type: "string", description: line("mcpCouncilDisputed") },
      redo: { type: "array", items: { type: "integer" }, description: line("mcpCouncilRedo") },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

const said = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });

export async function councilTool(ctx: McpContext | undefined, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  // A seat, as any worker, starts no councils (WK19 decision 1).
  if (ctx?.worker != null) return said(line("mcpWorkerNotHere"), true);
  if (!ctx || ctx.chat === null) return said(line("mcpNoChat"), true);
  const clock = ctx.clock ?? systemClock;
  const here = thisMachine(ctx.home);
  const sql = connect(ctx.home, machineLogin(here), undefined, 1);
  try {
    const chat = (await sql`select * from chats where id = ${ctx.chat}` as ChatRow[])[0];
    if (!chat) return said(line("mcpNoChat"), true);
    // As of this machine's own last beat, the time its runtime keeps in the store, which a server the engine started
    // reads too: the checkpoint counts from the start on the runtime's clock (CO16).
    const beat = (await sql`select at from in_touch where machine = ${here}` as { at: Date }[])[0]?.at;
    const at = beat ? new Date(beat) : clock.now();
    const read = readSettings(ctx.home.settings);
    // The turn of the engine making the call, by its folder, as the store holds it: its message and the person whose own
    // request it answers (X43).
    const turn = await turnIn(sql, chat.id, ctx.folder);
    // The council named, of this chat only; else the one running, a follow-up's reopened earlier council included;
    // else the newest (CO31).
    const name = args.action === "start" ? undefined : words(args.council);
    const named = name ? (await sql`select * from councils where chat = ${chat.id} and lower(label) = lower(${name}) order by id desc limit 1` as CouncilRow[])[0] : undefined;
    if (name && !named) return said(line("mcpCouncilNoSuch", { name }), true);
    const k = args.action === "start" ? undefined : named ?? (await liveCouncil(sql, chat.id)) ?? (await sql`select * from councils where chat = ${chat.id} order by id desc limit 1` as CouncilRow[])[0];
    if (args.action === "inspect") return said(k ? await statusOf(sql, k, read.agents, at) : line("mcpCouncilNone"));
    if (args.action === "stop") {
      if (!k) return said(line("mcpCouncilNone"), true);
      // Only the person stops it, in a turn their own message started: never the chat's turn on news or background work (CO17 CO35).
      if (turn.asker === null) return said(line("mcpCouncilPersonOnly"), true);
      return (await stopCouncil(sql, k.id, "person", at)) ? said(line("mcpCouncilStopAsked", { label: k.label })) : said(line("mcpCouncilEnded", { label: k.label }), true);
    }
    // A council is one link of the chain its turn is in (AM12 AM25): a person's own message starts a new chain.
    const link = nextLink(turn.message === null ? null : await linkOf(sql, turn.message));
    if (args.action === "continue") {
      if (!k) return said(line("mcpCouncilNone"), true);
      return said(...await go({ sql, settingsFile: ctx.home.settings, clock }, k, chat, turn.asker, link, args, at, read, here));
    }
    if (args.action !== "start") return said(line("mcpCouncilBadAction"), true);
    const question = words(args.question);
    if (!question) return said(line("mcpCouncilNoQuestion"), true);
    // One the chain cannot take is not even proposed.
    const stops = await chainStops(sql, link, read.settings, false);
    if (stops) return said(line("mcpCouncilRefused", { reason: stops }), true);
    const live = await liveCouncil(sql, chat.id);
    if (live) return said(line("mcpCouncilRefused", { reason: line("mcpCouncilBusy", { label: live.label }) }), true);
    const asked = { question, brief: words(args.brief), seats: seatAsks(args.seats), council: words(args.council), debate: args.debate === true };
    // Asked for by the person: it starts at once (CO02). Proposed by the chat itself, or in a turn no person's own
    // message started: a question with the whole setup, to the person whose turn it is, else the chat's own, and only
    // Approve starts it (CO03). The council is theirs: their defaults and their setups (CO07).
    const asker = turn.asker ?? Number(chat.person);
    if (args.proposed === true || turn.asker === null) {
      try {
        await ask({ sql, settingsFile: ctx.home.settings, clock }, { chat: chat.id, person: asker, kind: "council", proposal: { chat: chat.id, asker, ...asked, chain: link.chain, hop: link.hop } }, at);
      } catch (e) {
        if (e instanceof QuestionRefused) return said(e.said, true);
        throw e;
      }
      return said(line("mcpCouncilProposedAsked"));
    }
    const plan = await planCouncil(sql, read.agents, read.settings, chat, asker, asked, here, at);
    if ("refused" in plan) return said(line("mcpCouncilRefused", { reason: plan.refused }), true);
    const made = await sql.begin((tx) => addCouncil(tx, chat, plan, turn.asker, at, link, read.settings));
    if (made === null) return said(line("mcpNoChat"), true);
    if ("refused" in made) return said(line("mcpCouncilRefused", { reason: made.refused }), true);
    return said(await startedLine(sql, made.id));
  } finally {
    await sql.close().catch(() => {});
  }
}

type Said = [string, boolean?];

/** What the chat is told of a council that starts: its name and its seats. */
async function startedLine(sql: SQL, id: number): Promise<string> {
  const k = (await sql`select label from councils where id = ${id}` as { label: string }[])[0]!;
  const names = (await seatsOf(sql, id)).map((w) => w.name);
  return line("mcpCouncilStarted", { label: k.label, count: names.length, seats: names.join(", ") });
}

/**
 * Continue: where the seats agree and what is disputed (CO42); debate turned on, and more allowed past the checkpoint,
 * on the person's own word (CO13 CO16); another round when debate is on and the chat finds it useful, which past the
 * checkpoint waits for the person's OK (CO15 CO16); a corrected question while it runs, which stops the outdated seat
 * work and keeps the answers it does not touch (CO33); a follow-up once it is done, to the same seats while they are
 * kept, else the offer of a fresh council (CO31 CO40). Only its asker steers it: another person's follow-up is a fresh
 * council of theirs, and their correction or allowance changes nothing (X43). Each in one transaction that holds the
 * chat's row and then the council's, as a start and an archive do, so an archive that came first leaves nothing to
 * reopen and one that comes after stops what this started (CO35 CO37).
 */
async function go(kd: KindDeps, k0: CouncilRow, chat: ChatRow, asker: number | null, link: { chain: number | null; hop: number }, args: Record<string, unknown>, at: Date,
  read: ReturnType<typeof readSettings>, here: string): Promise<Said> {
  const { sql } = kd;
  const s = read.settings;
  const a = read.agents;
  const question = words(args.question);
  const person = asker !== null;
  if ((args.debate === true || args.rounds !== undefined || args.minutes !== undefined || question) && !person) return [line("mcpCouncilPersonOnly"), true];
  return await sql.begin(async (tx): Promise<Said> => {
    if (!(await tx`select 1 from chats where id = ${chat.id} and state = 'open' for update`).length) return [line("mcpCouncilNotLive", { label: k0.label }), true];
    const k = (await tx`select * from councils where id = ${k0.id} for update` as CouncilRow[])[0]!;
    const theirs = asker === Number(k.asker ?? chat.person);
    if (question && k.state === "done" && !theirs) {
      const made = await freshFor(tx, k, chat, asker!, question, link, read, here, at);
      if (made === null) return [line("mcpCouncilNotLive", { label: k.label }), true];
      if ("refused" in made) return [line("mcpCouncilRefused", { reason: made.refused }), true];
      return [await startedLine(tx, made.id)];
    }
    if ((args.debate === true || args.rounds !== undefined || args.minutes !== undefined || question) && !theirs) return [line("mcpCouncilAskerOnly", { label: k.label }), true];
    const out: string[] = [];
    if (words(args.agree) !== undefined || words(args.disputed) !== undefined) {
      await tx`update councils set agree = coalesce(${words(args.agree) ?? null}, agree), disputed = coalesce(${words(args.disputed) ?? null}, disputed) where id = ${k.id}`;
      out.push(line("mcpCouncilNoted"));
    }
    // A follow-up: the same seats in their same conversations while they are kept, and a new checkpoint period (CO31).
    if (question && k.state === "done") {
      if (k.seats_gone_at) {
        await ask({ ...kd, sql: tx }, { chat: chat.id, person: asker!, kind: "council-fresh", proposal: { label: k.label, council: k.id, hours: s.seatKeep, asker, question, chain: link.chain, hop: link.hop } }, at);
        return [line("mcpCouncilExpired"), true];
      }
      // A chat runs one council at a time, an earlier one reopened too.
      const live = await liveCouncil(tx, chat.id);
      if (live) return [line("mcpCouncilBusy", { label: live.label }), true];
      const count = (await seatsOf(tx, k.id)).filter((w) => !w.left_out).length;
      const stopped = await chainStops(tx, link, s, true, count);
      if (stopped) return [stopped, true];
      // Its time and its checkpoint period count from the follow-up, and it and its seats are links of the chain the
      // person's follow-up started, never the first request's (AM12).
      await tx`update councils set state = 'running', started_at = ${at}, checkpoint_at = ${new Date(at.getTime() + s.checkpoint * 60_000)}, checkpoint_said = false, rounds_ok = 0, ok_until = null,
               done_at = null, answer = null, chain = ${link.chain}, hop = ${link.hop} where id = ${k.id}`;
      await tx`update workers set chain = ${link.chain}, hop = ${link.hop} where council = ${k.id} and not left_out`;
      await nextRound(tx, { ...k, checkpoint_at: new Date(at.getTime() + s.checkpoint * 60_000), rounds_ok: 0, ok_until: null }, a, at, question);
      return [line("mcpCouncilFollowUp")];
    }
    if (!LIVE.includes(k.state)) return [line("mcpCouncilNotLive", { label: k.label }), true];
    // A correction: a new version of the question; the seats it touches stop their outdated work and answer it, in
    // their same conversations; every other answer is kept (CO33).
    if (question) {
      const revision = k.revision + 1;
      const touched = Array.isArray(args.redo) && args.redo.length ? new Set(args.redo.map(Number)) : null;
      const seats = (await seatsOf(tx, k.id)).filter((w) => !w.left_out);
      const redo = seats.filter((w) => touched === null || touched.has(Number(w.seat)));
      await tx`update councils set question = ${question}, revision = ${revision}, state = 'running', news = null where id = ${k.id}`;
      for (const w of seats) {
        const task = firstTask(question, k.brief, w, true);
        if (redo.includes(w) && w.state === "working") {
          // Its outdated work stops; it answers the corrected question once it has ended, as the tick finds it behind.
          await tx`update workers set stop_by = 'council', task = ${task}, asked = null where id = ${w.id}`;
          if (w.job !== null) await tx`update jobs set stop_asked = true, stop_by = 'council' where id = ${w.job} and stopped_at is null`;
        } else if (redo.includes(w)) await again(tx, w, task, k.round, revision);
        // Its answer, or the one it is working on, stands for the new version: kept as it is (CO33).
        else await tx`update workers set seat_revision = ${revision} where id = ${w.id}`;
      }
      return [line("mcpCouncilCorrected", { revision, seats: redo.map((w) => w.name).join(", ") })];
    }
    if (args.debate === true) await tx`update councils set debate = true where id = ${k.id}`;
    if (typeof args.rounds === "number" || typeof args.minutes === "number") {
      const rounds = typeof args.rounds === "number" ? Math.max(0, Math.floor(args.rounds)) : 0;
      const until = typeof args.minutes === "number" ? new Date(at.getTime() + Math.max(0, Math.floor(args.minutes)) * 60_000) : null;
      await tx`update councils set rounds_ok = rounds_ok + ${rounds}, ok_until = coalesce(${until}, ok_until) where id = ${k.id}`;
    }
    const now = (await tx`select * from councils where id = ${k.id}` as CouncilRow[])[0]!;
    // Another round: the chat's to decide once debate is on (CO13 CO15); the person's OK given past the checkpoint
    // starts the round that waited for it (CO16).
    const wants = args.round === true || (now.state === "waiting" && (args.rounds !== undefined || args.minutes !== undefined));
    if (wants) {
      if (!now.debate) return [[...out, line("mcpCouncilDebateOff")].join("\n"), true];
      if (now.state === "running") return [[...out, line("mcpCouncilRoundRunning", { round: now.round })].join("\n"), true];
      if (!mayGoOn(now, at)) {
        // It needs the person now: General gets one line too, once as it starts waiting (CO22 X35).
        const begins = (await tx`update councils set state = 'waiting', news = null where id = ${k.id} and state <> 'waiting' returning id`).length > 0;
        if (begins && !chat.general) await toGeneral(tx, {}, Number(k.asker ?? chat.person), "councilGeneral", { label: k.label, need: line("councilNeedOk"), link: linkTo(chat) }, at);
        return [[...out, line("mcpCouncilWaitsOk")].join("\n")];
      }
      const round = await nextRound(tx, now, a, at);
      return [[...out, line("mcpCouncilRoundStarts", { round })].join("\n")];
    }
    if (args.debate === true || args.rounds !== undefined || args.minutes !== undefined) out.push(line("mcpCouncilNoted"));
    return [out.join("\n") || line("mcpCouncilNoted")];
  });
}
