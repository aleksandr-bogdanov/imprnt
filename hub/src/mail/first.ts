import type { SQL } from "bun";
import { LIMITS, type Platform } from "../chat/app.ts";
import { ask as askQuestion, claim, correct, registerKind, type KindDeps, type QuestionRow, type Subject } from "../chat/questions.ts";
import { listed, storeAnswer, type ChatRow } from "../chat/posts.ts";
import type { Preset } from "../engines/presets.ts";
import { priceOn } from "../logins/cost.ts";
import { readSettings } from "../settings/settings.ts";
import type { Said } from "../store/store.ts";
import { line, type Line } from "../text/catalog.ts";
import { boxName, look, mailbox, type Mailbox, type MailDeps, type MailRow } from "./boxes.ts";
import { contentOf, marked, placeOf } from "./content.ts";
import { moveMail } from "./file.ts";
import { MailError, type Imap } from "./imap.ts";
import { entryWords, FOLDER_NAME, foldersOf, matterChats, mayHold } from "./map.ts";
import { answerOf, mailChat, readerOf, type ReadDeps } from "./reader.ts";
import { safe } from "./report.ts";

// The mail that was there before (ML06 to ML10): on a person's word every old mail is read, a part at a time, and
// given a folder; the folders are proposed as one question, now and suggested; after Approve they are made and the mails
// moved, and an Undo takes it all back. A mail's suggested folder stands on its own record, so each step goes on where
// it stopped.

/** How many mails one part holds: by their first lines, and those read whole. */
const PART = 40, PART_WHOLE = 8;
const FIRST_LINES = 200, WHOLE = 3_000;
/** How many mails are moved before the loop looks for new mail again. */
const MOVES = 50;
/** The old mails a first read is about: not spam, not trash. */
const OLD = (sql: SQL, box: number) => sql`select m.id from mails m where m.mailbox = ${box} and m.state = 'old' and m.gone_at is null
  and exists (select 1 from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = m.id and (f.role is null or f.role not in ('spam', 'trash')))`;

/** How many mails a first read is about, and what it costs on a preset, as the Board says before it starts (ML07). */
export async function firstReadCost(d: Pick<MailDeps, "sql" | "home" | "clock">, box: Mailbox, preset: Preset | null): Promise<{ mails: number; cost: Line }> {
  const mails = ((await OLD(d.sql, box.id)) as unknown[]).length;
  // What a mail takes: its sender, subject and first lines, its share of the form, and a whole text for 1 in 5.
  const input = mails * 350, output = mails * 15;
  const price = preset?.pays === "key" ? priceOn(readSettings(d.home.settings).agents.prices, preset.model, d.clock.now()) : null;
  return { mails, cost: price ? line("mailCostMoney", { dollars: Math.max(0.01, (input * price.input + output * price.output) / 1e6).toFixed(2) }) : line("mailCostTokens", { tokens: Math.max(1, Math.round((input + output) / 1000)) }) };
}

const folderNames = async (sql: SQL, box: number): Promise<{ path: string; name: string; role: string | null }[]> => await sql`select path, name, role from mail_folders where mailbox = ${box} order by path` as { path: string; name: string; role: string | null }[];

/** One step of a mailbox's first read; whether there is more to do now, or why its reader waits. */
export async function firstRead(d: ReadDeps, box: Mailbox, imap: Imap): Promise<boolean | { waits: Said | null }> {
  if (box.read_state === "asked") return await readPart(d, box, imap);
  if (box.read_state === "proposed") return await carryOut(d, box, imap);
  return await undoPart(d, box, imap);
}

/** Reads the next part of the old mails; once none is left, evens out the folders and proposes them. */
async function readPart(d: ReadDeps, box: Mailbox, imap: Imap): Promise<boolean | { waits: Said | null }> {
  const { sql } = d;
  const chat = await mailChat(sql, box.person);
  const setup = await readerOf(d, box.person);
  if (!chat || !setup) return false;
  const [next] = await sql`select plan_state from mails where id in (${OLD(sql, box.id)}) and plan_state is distinct from 'read' order by plan_state nulls first limit 1` as { plan_state: "open" | null }[];
  if (!next) return await propose(d, box, chat);
  const whole = next.plan_state === "open";
  const mails = await sql`select * from mails where id in (${OLD(sql, box.id)}) and plan_state is not distinct from ${next.plan_state} order by arrived_at desc, id desc limit ${whole ? PART_WHOLE : PART}` as MailRow[];
  const there = await folderNames(sql, box.id);
  // With a map of the person's own, its folders and those already there are all there is to choose from (ML48).
  const places = (await foldersOf(sql, box)).filter((f) => mayHold(f.role));
  const map = places.filter((f) => f.entry);
  const names = map.length ? places.map((f) => f.name) : [...new Set([...there.filter((f) => mayHold(f.role)).map((f) => f.name), ...(await sql`select distinct plan from mails where mailbox = ${box.id} and plan is not null order by plan` as { plan: string }[]).map((p) => p.plan)])];
  const shown: string[] = [], from = new Map<number, string>();
  for (const [i, m] of mails.entries()) {
    const place = (await placeOf(sql, m.id))!;
    from.set(Number(m.id), place.path);
    const c = await contentOf(imap, place, whole ? WHOLE : FIRST_LINES, whole);
    shown.push(marked([line("mailSortMail", { number: i + 1, sender: m.sender_name, address: m.sender, subject: m.subject, date: new Date(m.arrived_at).toISOString().slice(0, 10), folder: there.find((f) => f.path === place.path)?.name ?? "" }), c?.text ?? ""].join("\n")));
  }
  const chats = await matterChats(sql, box.person);
  const words = (name: string): string => { const e = map.find((f) => f.name === name)?.entry ?? null; return [name, ...(e ? entryWords(e, chats.find((c) => c.id === e.chat)?.name ?? null) : [])].join(". "); };
  const prompt = [line(map.length ? "mailSortTaskMap" : "mailSortTask"), "", line(whole ? "mailSortFormWhole" : "mailSortForm"), ...(map.length ? [] : [line("mailSortNew")]), "", line("mailReaderFolders"), ...(names.length ? names.map((n) => marked(words(n))) : [line("mailReaderNone")]), "", line("mailSortMails"), ...shown, "", line("mailReaderEnd")].join("\n");
  const taken = there.filter((f) => !mayHold(f.role)).map((f) => f.name.toLowerCase());
  const sorted = (v: Record<string, unknown>): Map<number, string | null> | null => {
    const out = new Map<number, string | null>();
    for (const [i, m] of mails.entries()) {
      const said = v[String(i + 1)];
      if (said !== null && (typeof said !== "string" || taken.includes(said.trim().toLowerCase()) || (said !== "?" && !names.includes(named(names, said)) && (map.length > 0 || !FOLDER_NAME.test(said))))) return null;
      // Kept by the name its host has for it, as the archive of a map is All Mail on Gmail.
      const place = typeof said === "string" ? map.find((f) => f.name === named(names, said)) : undefined;
      out.set(Number(m.id), said === null ? null : there.find((f) => f.path === place?.path)?.name ?? named(names, said));
    }
    return out;
  };
  const got = await answerOf(d, chat, setup, prompt, sorted);
  if ("waits" in got) return got;
  await sql.begin(async (tx) => {
    for (const m of mails) {
      const plan = "none" in got ? null : got.is.get(Number(m.id)) ?? null;
      const open = plan === "?" && !whole;
      await tx`update mails set plan = ${plan === "?" ? null : plan}, plan_from = ${from.get(Number(m.id))!}, plan_state = ${open ? "open" : "read"} where id = ${m.id}`;
    }
  });
  return true;
}

/** A folder's name as one that is there already is written, whatever its case. */
const named = (names: string[], said: string): string => names.find((n) => n.toLowerCase() === said.trim().toLowerCase()) ?? said.trim();

export interface PlanLine { now: string; suggested: string | null; mails: number; example: string }

/** What is proposed, 1 line for each folder now and the one suggested, the largest first; null means it stays. */
export async function planLines(sql: SQL, box: number): Promise<PlanLine[]> {
  return (await sql`select f.name as now, case when m.plan = f.name then null else m.plan end as suggested, count(*)::int as mails, (array_agg(m.subject order by m.arrived_at desc))[1] as example
                    from mails m join mail_folders f on f.mailbox = m.mailbox and f.path = m.plan_from where m.id in (${OLD(sql, box)}) and m.plan_state = 'read' group by 1, 2 order by 3 desc, 1, 2` as PlanLine[]);
}

type FolderSubject = Subject & { box: number; silent: true };

/** The proposal as its question shows it: the largest changes first, as many as a message holds, and the rest by their number. */
async function shownPlan(sql: SQL, box: Mailbox, platform: Platform): Promise<string> {
  const all = await planLines(sql, box.id);
  const room = LIMITS[platform].text - 500;
  const out: string[] = [line("mailFolders", { mailbox: boxName(box) })];
  const moves = all.filter((l) => l.suggested !== null);
  for (const [i, l] of moves.entries()) {
    const said = line("mailFoldersLine", { now: safe(l.now), suggested: safe(l.suggested!), mails: l.mails, example: safe(l.example).slice(0, 60) || line("mailNoSubject") });
    if (out.join("\n").length + said.length > room) { out.push(line("mailFoldersMore", { n: moves.length - i })); break; }
    out.push(said);
  }
  const stay = all.filter((l) => l.suggested === null).reduce((n, l) => n + l.mails, 0);
  if (stay) out.push(line("mailFoldersStay", { n: stay }));
  return out.join("\n");
}

/** Evens out the names the parts gave, once, unless they are the person's own, and asks the one question (ML08). Nothing to move is no question. */
async function propose(d: ReadDeps, box: Mailbox, chat: ChatRow): Promise<boolean | { waits: Said | null }> {
  const { sql } = d;
  const setup = (await readerOf(d, box.person))!;
  const moves = (await planLines(sql, box.id)).filter((l) => l.suggested !== null);
  const drafts = [...new Set(moves.map((l) => l.suggested!))];
  if (drafts.length > 1 && !(await foldersOf(sql, box)).some((f) => f.entry)) {
    const all = await folderNames(sql, box.id);
    const there = all.filter((f) => mayHold(f.role)).map((f) => f.name);
    const taken = all.filter((f) => !mayHold(f.role)).map((f) => f.name.toLowerCase());
    const prompt = [line("mailEvenTask"), "", line("mailReaderFolders"), ...there.map(marked), "", line("mailEvenDrafts"),
      ...drafts.map((n) => marked(line("mailEvenDraft", { folder: n, mails: moves.filter((l) => l.suggested === n).reduce((s, l) => s + l.mails, 0), example: moves.find((l) => l.suggested === n)!.example }))), "", line("mailReaderEnd")].join("\n");
    const got = await answerOf(d, chat, setup, prompt, (v) => Object.entries(v).every(([a, b]) => drafts.includes(a) && typeof b === "string" && (there.includes(b) || (FOLDER_NAME.test(b) && !taken.includes(b.trim().toLowerCase())))) ? new Map(Object.entries(v) as [string, string][]) : null);
    if ("waits" in got) return got;
    if ("is" in got) await sql.begin(async (tx) => { for (const [a, b] of got.is) if (a !== b) await tx`update mails set plan = ${named(there, b)} where mailbox = ${box.id} and plan = ${a} and state = 'old'`; });
  }
  await sql.begin(async (tx) => {
    if (!moves.length) {
      await tx`update mailboxes set read_state = 'answered' where id = ${box.id}`;
      await storeAnswer(tx, chat, null, line("mailFoldersFine", { mailbox: boxName(box) }), LIMITS[chat.platform].text, d.clock.now(), "mailFoldersFine");
      return;
    }
    const id = await askQuestion({ sql: tx, settingsFile: d.home.settings, clock: d.clock }, { chat: chat.id, person: box.person, kind: "mail-folders", proposal: { box: box.id } }, d.clock.now());
    await tx`update mailboxes set read_state = 'proposed', question = ${id} where id = ${box.id}`;
  });
  return true;
}

/** Corrects the open proposal in words (ML08): the same message, a new version, so a press on the older one moves nothing. */
export async function replan(d: MailDeps, box: Mailbox, a: { now?: string; suggested?: string; mail?: number; to: string }): Promise<Line | null> {
  const { sql } = d;
  const there = await folderNames(sql, box.id);
  const to = a.to.toLowerCase() === line("mailStays") ? null : named(there.filter((f) => mayHold(f.role)).map((f) => f.name), a.to);
  if (to !== null && (there.some((f) => !mayHold(f.role) && f.name.toLowerCase() === to.toLowerCase()) || (!there.some((f) => f.name === to) && !FOLDER_NAME.test(to)))) return line("mailBadFolder");
  return await sql.begin(async (tx) => {
    const [open] = await tx`select q.id from questions q where q.id = ${box.question} and q.state = 'open' for update` as { id: number }[];
    if (!open) return line("mailNoPlan");
    const changed = await tx`update mails m set plan = ${to} from mail_folders f where f.mailbox = m.mailbox and f.path = m.plan_from and m.mailbox = ${box.id} and m.state = 'old' and m.plan_state = 'read'
                 and (${a.mail ?? null}::bigint is null or m.id = ${a.mail ?? null}) and (${a.now ?? null}::text is null or lower(f.name) = lower(${a.now ?? null}))
                 and (${a.suggested ?? null}::text is null or lower(coalesce(m.plan, f.name)) = lower(${a.suggested ?? null})) returning m.id`;
    if (!changed.length) return line("mailNoPlanned");
    await correct({ sql: tx, settingsFile: d.home.settings, clock: d.clock }, Number(open.id), { proposal: { box: box.id } });
    return null;
  });
}

async function built(deps: KindDeps, id: number, person: number): Promise<{ box: Mailbox; platform: Platform }> {
  const box = (await mailbox(deps.sql, id))!;
  const [c] = await deps.sql`select c.platform from mail_people p join chats c on c.id = p.chat where p.person = ${person}` as { platform: Platform }[];
  return { box, platform: c!.platform };
}

registerKind("mail-folders", {
  ownTool: true,
  async build(deps, p, person) {
    const { box, platform } = await built(deps, Number(p.box), person);
    const subject: FolderSubject = { what: boxName(box), box: box.id, silent: true };
    return { shows: await shownPlan(deps.sql, box, platform), subject, snapshot: "" };
  },
  // The mail loop, which alone enters a mailbox, finds the approved question and claims it once the mails are moved.
  async run() {},
});

registerKind("mail-folders-undo", {
  ownTool: true,
  leads: { pending: "leadUndoing", done: "leadUndone", failed: "leadUndoFailed" },
  build(_deps, p) {
    const subject: FolderSubject & { of: number } = { what: String(p.shows), box: Number(p.box), of: Number(p.of), silent: true };
    return { shows: String(p.shows), subject, snapshot: "", buttons: [{ label: line("buttonUndo"), role: "approve" }] };
  },
  async run() {},
});

const settled = async (tx: SQL, q: QuestionRow, at: Date): Promise<boolean> => {
  if (!(await claim(tx, q.id, q.kind, at))) return false;
  // Its message says it is done from here on.
  await tx`update questions set version = version + 1 where id = ${q.id}`;
  return true;
};

/** Once the proposal is answered: makes its folders and moves its mails, a part at a time (ML08 ML09). */
async function carryOut(d: ReadDeps, box: Mailbox, imap: Imap): Promise<boolean> {
  const { sql } = d;
  const [q] = await sql`select * from questions where id = ${box.question}` as QuestionRow[];
  if (q?.state === "open") return false;
  if (q?.state !== "approved") {
    // Withdrawn, or gone with its chat: the folders stay as they are and are used that way.
    await sql`update mailboxes set read_state = 'answered', question = null where id = ${box.id}`;
    return true;
  }
  const [before] = await sql`select id from mail_moves where proposal = ${q.id} limit 1` as { id: number }[];
  const wanted = await sql`select distinct m.plan from mails m join mail_folders f on f.mailbox = m.mailbox and f.path = m.plan_from where m.mailbox = ${box.id} and m.state = 'old' and m.plan <> f.name` as { plan: string }[];
  const missing = async () => { const has = new Set((await folderNames(sql, box.id)).map((f) => f.name)); return wanted.filter((w) => !has.has(w.plan)); };
  if (!before && (await missing()).length) {
    const there = new Set((await imap.folders()).map((f) => f.name));
    for (const { plan } of await missing()) if (!there.has(plan)) await imap.create(plan);
    await look(d, box, imap);
  }
  const mails = await sql`select m.id, m.plan_from, t.path as to_path, p.uid from mails m join mail_folders f on f.mailbox = m.mailbox and f.path = m.plan_from
                            join mail_folders t on t.mailbox = m.mailbox and t.name = m.plan and t.path <> m.plan_from left join mail_places p on p.mail = m.id and p.path = m.plan_from
                          where m.mailbox = ${box.id} and m.state = 'old' and m.gone_at is null order by m.id limit ${MOVES}` as { id: number; plan_from: string; to_path: string; uid: number | null }[];
  for (const m of mails) {
    if (d.signal?.aborted) return false;
    // One that is no longer where the proposal saw it stays where it is now (ML09); so does one its host will not move.
    if (m.uid !== null) {
      try { await moveMail(d, box, imap, Number(m.id), { path: m.plan_from, uid: Number(m.uid) }, m.to_path, Number(q.id)); } catch (e) {
        if (!(e instanceof MailError) || e.trouble !== "no") throw e;
        await sql`update mails set left_why = ${e.message} where id = ${m.id}`;
      }
    }
    await sql`update mails set plan = null where id = ${m.id}`;
  }
  if (mails.length) return true;
  await look(d, box, imap);
  await sql.begin(async (tx) => {
    // A new mail that waited for this answer goes where most mails of the folder it was meant for went.
    await tx`update mails m set folder = (select v.to_path from mail_moves v join mails o on o.id = v.mail where v.proposal = ${q.id} and v.from_path = m.folder and v.done_at is not null group by 1 order by count(*) desc limit 1)
             where m.mailbox = ${box.id} and m.state = 'reported' and not m.told and exists (select 1 from mail_moves v where v.proposal = ${q.id} and v.from_path = m.folder and v.done_at is not null)
               and not exists (select 1 from mail_places p where p.mailbox = ${box.id} and p.path = m.folder)`;
    if (!(await settled(tx, q, d.clock.now()))) return;
    await tx`update mailboxes set read_state = 'answered', question = null where id = ${box.id}`;
    await tx`update mails set plan = null, plan_from = null where mailbox = ${box.id}`;
    const moved = Number((await tx`select count(*) as n from mail_moves where proposal = ${q.id} and done_at is not null` as { n: number }[])[0]!.n);
    const empty = await tx`select distinct f.name from mail_moves v join mail_folders f on f.mailbox = ${box.id} and f.path = v.from_path and f.role is null where v.proposal = ${q.id} and f.messages = 0 order by f.name` as { name: string }[];
    const shows = [line("mailFoldersDone", { n: moved, mailbox: boxName(box) }), ...(empty.length ? [line("mailFoldersEmpty", { folders: listed(empty.slice(0, 20).map((f) => safe(f.name))) })] : [])].join(" ");
    await askQuestion({ sql: tx, settingsFile: d.home.settings, clock: d.clock }, { chat: q.chat, person: box.person, kind: "mail-folders-undo", proposal: { box: box.id, of: Number(q.id), shows } }, d.clock.now());
  });
  return true;
}

/** An approved Undo of a whole proposal (ML34): each mail it moved, and that is still there, back to where it was. */
async function undoPart(d: ReadDeps, box: Mailbox, imap: Imap): Promise<boolean> {
  const { sql } = d;
  const [q] = await sql`select * from questions where kind = 'mail-folders-undo' and state = 'approved' and done_at is null and (subject->>'box')::bigint = ${box.id} order by id limit 1` as QuestionRow[];
  if (!q) return false;
  const moves = await sql`select v.id, v.mail, v.from_path, v.to_path, v.was_there, p.uid from mail_moves v left join mail_places p on p.mail = v.mail and p.path = v.to_path
                          where v.proposal = ${Number(q.subject!.of)} and v.done_at is not null and v.undone_at is null order by v.id desc limit ${MOVES}` as { id: number; mail: number; from_path: string; to_path: string; was_there: boolean; uid: number | null }[];
  for (const m of moves) {
    if (d.signal?.aborted) return false;
    if (m.uid !== null) {
      try { await moveMail(d, box, imap, Number(m.mail), { path: m.to_path, uid: Number(m.uid) }, m.from_path, null, m.was_there); } catch (e) {
        if (!(e instanceof MailError) || e.trouble !== "no") throw e;
        await sql`update mails set left_why = ${e.message} where id = ${m.mail}`;
      }
    }
    await sql`update mail_moves set undone_at = ${d.clock.now()} where mail = ${m.mail} and id >= ${m.id} and undone_at is null`;
  }
  if (moves.length) return true;
  await sql.begin(async (tx) => { await settled(tx, q, d.clock.now()); });
  return true;
}

/** Whether a mailbox's first read has a step to take now. */
export async function firstReadDue(sql: SQL, box: Mailbox): Promise<boolean> {
  if (box.read_state === "asked") return true;
  if (box.read_state === "proposed") return (await sql`select 1 from questions where id = ${box.question} and state = 'open'`).length === 0;
  return (await sql`select 1 from questions where kind = 'mail-folders-undo' and state = 'approved' and done_at is null and (subject->>'box')::bigint = ${box.id} limit 1`).length > 0;
}

/** Starts the first read (ML07), once, for a mailbox whose mails were all recorded by a first look. */
export async function startFirstRead(sql: SQL, box: Mailbox): Promise<boolean> {
  return await sql.begin(async (tx) => {
    if (!(await tx`update mailboxes set read_state = 'asked' where id = ${box.id} and read_state in ('none', 'answered') and looked_at is not null returning id`).length) return false;
    await tx`update mails set plan = null, plan_from = null, plan_state = null where mailbox = ${box.id}`;
    return true;
  });
}
