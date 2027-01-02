import { line, type HubPlugin } from "imprnt-hub/plugin";
import { PROPOSAL } from "./propose.ts";
import { DUE } from "./send.ts";
import { nowWords } from "./when.ts";

/** What an agent needs to turn "on Thursday" into a date: a turn holds neither the day nor the zone by itself (RM02). With a reply to a reminder or a proposal, its number. */
export const bringNow: NonNullable<HubPlugin["bring"]> = async (d, _chat, message, replied) => {
  const now = d.clock.now(), lines: string[] = [line("agentRemindersNow", { time: nowWords(now, d.zone), zone: d.zone })];
  // An engine may show a tool's description only once it looks for the tool, so a paper that arrives says by itself what to do with its dates (RM15).
  if ((await d.sql`select 1 from files where message = ${message.id} and kind <> 'voice' limit 1`).length) lines.push(line("agentRemindersPaper"));
  const [q] = replied?.question ? await d.sql`select id, kind, subject->>'reminder' as reminder from questions where id = ${replied.question} and kind in (${DUE}, ${PROPOSAL})` as { id: number; kind: string; reminder: string | null }[] : [];
  if (q) lines.push(q.kind === DUE ? line("agentRemindersReply", { id: q.reminder! }) : line("agentRemindersProposal", { id: Number(q.id) }));
  return { lines };
};
