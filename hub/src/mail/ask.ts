import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import { line } from "../text/catalog.ts";

// A chat's side of what it asks of its person's mailboxes; the main machine's is asked.ts.

export interface Asked { action: string; [more: string]: unknown }
/** What came of it: words for the agent, a stranger's marked, and a file it asked for. `why` when it could not be done. */
export type Got = { text: string; file?: { name: string; base64: string } } | { why: string };

/** Asks the main machine and waits on the Hub's clock; what it does not answer in time is said to be out of reach. */
export async function askMail(d: { sql: SQL; clock: Clock }, who: { person: number; chat: number }, asked: Asked, seconds: number, signal?: AbortSignal): Promise<Got> {
  const id = Number((await d.sql`insert into mail_requests (person, chat, asked, asked_at) values (${who.person}, ${who.chat}, ${asked}, ${d.clock.now()}) returning id` as { id: number }[])[0]!.id);
  const until = d.clock.now().getTime() + seconds * 1000;
  try {
    for (;;) {
      const got = (await d.sql`select got from mail_requests where id = ${id}` as { got: Got | null }[])[0]?.got;
      if (got) return got;
      if (signal?.aborted || d.clock.now().getTime() >= until) return { why: line("mailAskLate") };
      await new Promise<void>((resolve) => { const stop = d.clock.every(1000, () => { stop(); resolve(); }); });
    }
  } finally { await d.sql`delete from mail_requests where id = ${id}`; }
}
