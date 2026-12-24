import type { SQL } from "bun";
import { ln } from "../board/api/parts.ts";
import { time, type Page } from "../board/html.ts";
import { inQuiet } from "../chat/posts.ts";
import { when } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import { settleWarnings, type Finding, type Said } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import { boxName, subjectOf, mailboxes, type MailDeps, type Mailbox } from "./boxes.ts";
import type { Imap } from "./imap.ts";
import { envelope, printOf } from "./parse.ts";
import { landed } from "./tell.ts";

// What shows that no mail is missed (ML43 to ML46): once a day each mailbox is counted afresh at its host against the
// mails reported, and Status warns while a mail is not told or its host will not move it, a mailbox is out of reach, or no chat lists the mail.

const DAY_MS = 86_400_000;
/** How long a mailbox may be out of reach, and a mail untold, before Status warns (ML44 ML45). */
const AWAY_MS = 3_600_000, UNTOLD_MS = 2 * 3_600_000;
export const countDue = (box: Mailbox, now: Date): boolean => box.counted_at === null || now.getTime() - new Date(box.counted_at).getTime() >= DAY_MS;

/**
 * The daily count (ML43): every mail its host's search names as received since the mailbox was connected, by its own
 * header, against those whose report landed. One whose header is not given counts too, by where it lies. Its folders are the host's, listed now, never the records'.
 */
export async function count(d: MailDeps, box: Mailbox, imap: Imap): Promise<void> {
  const { sql } = d;
  const since = new Date(box.connected_at);
  const there = new Map<string, { path: string; who: string }>();
  for (const f of (await imap.folders()).filter((f) => f.opens && !["sent", "drafts", "view"].includes(f.role ?? ""))) {
    const { at, uids } = await imap.since(f.path, new Date(since.getTime() - DAY_MS));
    await imap.heads(at, uids, async (heads) => {
      for (const h of heads) {
        if (!h.head || !h.at) {
          const [m] = await sql`select m.print, m.sender, m.arrived_at, m.state from mail_places p join mails m on m.id = p.mail where p.mailbox = ${box.id} and p.path = ${f.path} and p.uid = ${h.uid}` as { print: string; sender: string; arrived_at: Date; state: string }[];
          if (!m || (m.state !== "old" && new Date(m.arrived_at) >= since)) there.set(m?.print ?? `${f.path} ${at.validity} ${h.uid}`, { path: f.path, who: m?.sender || line("mailNoSender") });
          continue;
        }
        const e = envelope(h.head, box.addresses, box.host);
        if (e.received && h.at >= since) there.set(printOf(h.head), { path: f.path, who: e.sender.address.slice(0, 120) || line("mailNoSender") });
      }
    });
  }
  await landed(sql, d.clock.now());
  const known = new Map((await sql`select m.print, m.state, m.reported_at is not null as told from mails m where m.mailbox = ${box.id} and m.print = any(${sql.array([...there.keys()], "text")})` as { print: string; state: string; told: boolean }[]).map((r) => [r.print, r]));
  const never = [...there].filter(([print]) => { const k = known.get(print); return !k || (!k.told && !["new", "unread", "judged", "told"].includes(k.state) && k.state !== "own"); }).map(([, m]) => m);
  const own = [...there.keys()].filter((p) => known.get(p)?.state === "own").length;
  const told = [...known.values()].filter((k) => k.told).length;
  const at = d.clock.now();
  const received = there.size - own;
  await sql`update mailboxes set counted_at = ${at}, received = ${received}, reported = ${told}, waiting = ${received - told - never.length} where id = ${box.id}`;
  // The next look reads their folders again, whatever the host says of them, and finds them.
  for (const path of new Set(never.map((m) => m.path))) await sql`update mail_folders set messages = -1 where mailbox = ${box.id} and path = ${path}`;
  await settleWarnings(sql, d.machine, ["mail-missed"], never.length ? [{ kind: "mail-missed", subject: subjectOf(box),
    what: { key: "mailMissedWhat", slots: { mailbox: boxName(box), n: never.length, mails: [...never.slice(0, 5).map((m) => m.who), ...(never.length > 5 ? ["..."] : [])].join(", ") } }, todo: { key: "mailMissedTodo" }, facts: [] }] : [], at, subjectOf(box));
}

/** Whether a mail has waited this long while its person could be told of it: quiet hours do not count (ML44). */
function late(from: Date, to: Date, limit: number, quiet: string | null, zone: string): boolean {
  const STEP = 5 * 60_000;
  let left = limit;
  for (let at = from.getTime(); at < to.getTime() && left > 0; at += STEP) if (!quiet || !inQuiet(quiet, new Date(at), zone)) left -= Math.min(STEP, to.getTime() - at);
  return left <= 0;
}

/** Brings Status to how the mail is now (ML44 ML45 ML46). `held` is why a person's reader waits, if it does. */
export async function mailWarnings(d: MailDeps, held: (person: number) => Said | null): Promise<void> {
  const { sql } = d;
  const now = d.clock.now();
  const s = readSettings(d.home.settings).settings;
  const findings: Finding[] = [];
  for (const box of (await mailboxes(sql)).filter((b) => b.state === "on")) {
    const mailbox = boxName(box);
    if (box.away_since && now.getTime() - new Date(box.away_since).getTime() >= AWAY_MS) findings.push({ kind: "mail-away", subject: subjectOf(box),
      what: { key: "mailAwayWhat", slots: { mailbox, time: when(new Date(box.away_since), s.timeZone), reason: box.away_why ?? "" } }, todo: { key: box.refused ? "mailRefusedTodo" : "mailAwayTodo" }, facts: [] });
    const chat = (await sql`select 1 from mail_people p join chats c on c.id = p.chat where p.person = ${box.person} and c.gone_at is null
      and (c.state = 'open' or (c.state = 'making' and not exists (select 1 from chat_steps s where s.chat = c.id and s.state in ('failed', 'unknown'))))`).length > 0;
    if (!chat) findings.push({ kind: "mail-chat", subject: subjectOf(box), what: { key: "mailNoChatWhat", slots: { mailbox } }, todo: { key: "mailNoChatTodo" }, facts: [] });
    const rows = await sql`select m.state, coalesce(m.backlog_at, m.found_at) as found_at, p.quiet from mails m join people p on p.id = ${box.person} where m.mailbox = ${box.id} and m.state in ('new', 'unread', 'judged', 'told') and m.reported_at is null
                             and m.gone_at is null and coalesce(m.backlog_at, m.found_at) <= ${new Date(now.getTime() - UNTOLD_MS)}` as { state: string; found_at: Date; quiet: string | null }[];
    const why = new Map<string, { n: number; reason: Said }>();
    for (const m of rows) {
      if (!late(new Date(m.found_at), now, UNTOLD_MS, m.quiet, s.timeZone)) continue;
      const reason: Said = m.state === "new" ? held(box.person) ?? { key: "mailWhyUnread" } : { key: "mailWhyUnposted" };
      why.set(reason.key, { n: (why.get(reason.key)?.n ?? 0) + 1, reason });
    }
    for (const [key, { n, reason }] of why) findings.push({ kind: "mail-untold", subject: `${subjectOf(box)}:${key}`, what: { key: "mailUntoldWhat", slots: { mailbox, n, time: { key: "mailHours", slots: { n: UNTOLD_MS / 3_600_000 } }, reason } }, todo: { key: "mailUntoldTodo" }, facts: [] });
    for (const f of await sql`select path, name, shut from mail_folders where mailbox = ${box.id} and shut is not null order by path` as { path: string; name: string; shut: string }[]) findings.push({ kind: "mail-folder", subject: `${subjectOf(box)}:${f.path}`,
      what: { key: "mailFolderWhat", slots: { mailbox, folder: f.name, reason: f.shut } }, todo: { key: "mailFolderTodo" }, facts: [] });
    const [stuck] = await sql`select count(*)::int as n, max(left_why) as why from mails where mailbox = ${box.id} and (state = 'told' or kept) and live is null and filed_at is null and left_why is not null and gone_at is null` as { n: number; why: string | null }[];
    if (stuck!.n) findings.push({ kind: "mail-unfiled", subject: subjectOf(box), what: { key: "mailUnfiledWhat", slots: { mailbox, n: stuck!.n, reason: stuck!.why! } }, todo: { key: "mailUnfiledTodo" }, facts: [] });
  }
  await settleWarnings(sql, d.machine, ["mail-away", "mail-chat", "mail-untold", "mail-unfiled", "mail-folder"], findings, now);
}

export interface MailStatus { id: number; mailbox: string; paused: boolean; received: number; reported: number; waiting: number; looked: Date | null }
/** Each mailbox as Status shows it: the numbers of its last count, and its last look (ML43). */
export const statusOf = (b: Mailbox): MailStatus => ({ id: b.id, mailbox: boxName(b), paused: b.state === "paused", received: b.received, reported: b.reported, waiting: b.waiting, looked: b.looked_at ? new Date(b.looked_at) : null });
export const mailStatus = async (sql: SQL): Promise<MailStatus[]> => (await mailboxes(sql)).map(statusOf);
export const mailLine = (page: Page, m: MailStatus): string => m.paused ? ln(page, "mailStatusPaused", { mailbox: m.mailbox })
  : ln(page, "mailStatusLine", { mailbox: m.mailbox, received: m.received, reported: m.reported, waiting: m.waiting, time: m.looked ? time(page, m.looked) : line("mailNever") });
