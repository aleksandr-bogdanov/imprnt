import type { SQL } from "bun";
import { LIMITS, type Platform } from "../chat/app.ts";
import { ask, correct, registerKind, YES_OR_WITHDRAW, type KindDeps, type QuestionRow, type Subject } from "../chat/questions.ts";
import { listed, type ChatRow } from "../chat/posts.ts";
import type { Admitted } from "../logins/state.ts";
import type { Preset } from "../engines/presets.ts";
import { priceOn } from "../logins/cost.ts";
import { readSettings } from "../settings/settings.ts";
import type { Said } from "../store/store.ts";
import { line, type Line } from "../text/catalog.ts";
import { boxName, look, mailbox, type Mailbox, type MailDeps, type MailRow } from "./boxes.ts";
import { contentOf, maskOf, MOST_TEXT, placeOf, sizeWords } from "./content.ts";
import { MailError, type Imap } from "./imap.ts";
import { contextOf, keyOut, outcomeOf, rowOf } from "./judge.ts";
import { endBatch, oldOf, tellOld, type Came } from "./debug.ts";
import { answerIn, asked, mailChat, promptOf, readerOf, type Answer, type Open, type ReadDeps } from "./reader.ts";
import { unlinked } from "./parse.ts";
import { dayIn, type Place } from "./rules.ts";
import { noSave, saveSome, sizeOf } from "./save.ts";
import { COMMON, folderOf, matterOf, mattersOf } from "./takes.ts";
import { addWish } from "./words.ts";

// The trial run that starts a mailbox (ML06 to ML09): the reader judges the last mails that were there before, as if they
// came today, and nothing is moved or told. One question shows what that came to. Only its Approve lets the Hub file mail,
// and what is there already stays where it is.

/** How many of the last mails a trial is about. */
const TRIAL = 200;
/** About what 1 mail takes: its text, its share of the task, and the answer. */
const TOKENS = { in: 3_500, out: 250 };

export interface Trial { answer: Answer | null; line: string; place: Place | null; live: boolean; until: string | null; pings: number; item: number | null }

const TRIED = (sql: SQL, box: number) => sql`select m.id from mails m where m.mailbox = ${box} and m.state = 'old' and m.gone_at is null
  and exists (select 1 from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = m.id and (f.role is null or f.role not in ('spam', 'trash', 'sent'))) order by m.arrived_at desc, m.id desc limit ${TRIAL}`;

/** How many mails a trial reads and about what that costs: in dollars on a key, in tokens on a plan (ML07). */
export async function trialCost(d: Pick<MailDeps, "sql" | "home" | "clock">, box: Mailbox, preset: Preset | null): Promise<{ mails: number; cost: Line }> {
  const mails = ((await TRIED(d.sql, box.id)) as unknown[]).length;
  const price = preset?.pays === "key" ? priceOn(readSettings(d.home.settings).agents.prices, preset.model, d.clock.now()) : null;
  return { mails, cost: price ? line("mailCostMoney", { dollars: Math.max(0.01, mails * (TOKENS.in * price.input + TOKENS.out * price.output) / 1e6).toFixed(2) }) : line("mailCostTokens", { tokens: Math.max(1, Math.round(mails * (TOKENS.in + TOKENS.out) / 1000)) }) };
}

/** Starts a trial (ML07), once at a time, for a mailbox whose mails were all recorded by a first look. */
export async function startTrial(sql: SQL, box: Mailbox): Promise<boolean> {
  return await sql.begin(async (tx) => {
    if (!(await tx`update mailboxes set trial = 'asked' where id = ${box.id} and trial in ('none', 'withdrawn') and looked_at is not null returning id`).length) return false;
    await tx`update mails set trial = null where mailbox = ${box.id}`;
    return true;
  });
}

/** Whether a mailbox's trial, or the copy its answer asked for, has a step to take now. */
export async function trialDue(sql: SQL, box: Mailbox, now: Date): Promise<boolean> {
  if (box.wait_until !== null && new Date(box.wait_until) > now) return false;
  return box.trial === "asked" || (box.trial === "proposed" && (await sql`select 1 from questions where id = ${box.question} and state = 'open'`).length === 0);
}

/** One step of a mailbox's trial; whether there is more to do now, or why its reader waits. */
export async function trialStep(d: ReadDeps, box: Mailbox, imap: Imap): Promise<boolean | { waits: Said | null }> {
  return box.trial === "asked" ? await readOld(d, box, imap) : await carryOut(d, box, imap);
}

/** Judges the next old mail, the oldest first, with those of the trial that would be open then. */
async function readOld(d: ReadDeps, box: Mailbox, imap: Imap): Promise<boolean | { waits: Said | null }> {
  const { sql } = d;
  const chat = await mailChat(sql, box.person);
  const setup = await readerOf(d, box.person);
  if (!chat || !setup) return false;
  const [m] = await sql`select * from mails where id in (${TRIED(sql, box.id)}) and trial is null order by arrived_at, id limit 1` as MailRow[];
  if (!m) { await propose(d, box, Number(chat.id), await sizeIfFirst(box, imap)); return true; }
  return await judgeOld(d, box, imap, chat, setup, m);
}

/** Judges the next mail of a batch the person asked for into the Mail chat (ML65). */
export async function batchStep(d: ReadDeps, box: Mailbox, imap: Imap): Promise<boolean | { waits: Said | null }> {
  const m = await oldOf(d.sql, box.id), chat = await mailChat(d.sql, box.person), setup = await readerOf(d, box.person);
  if (!m || !chat || !setup) return false;
  return await judgeOld(d, box, imap, chat, setup, m, async (tx, row, came) => {
    // Kept with the mail, so an agent opens it later without a second reading.
    if (came.answer) await tx`update mails set answer = ${came.answer}, line = ${came.line} where id = ${m.id}`;
    await tellOld(d, tx, chat, box.person, row, came);
    await endBatch(d, tx, chat, box.person);
  });
}

/** Judges 1 old mail as on its own day, and stores what it came to with what `also` does. */
async function judgeOld(d: ReadDeps, box: Mailbox, imap: Imap, chat: ChatRow, setup: Admitted, m: MailRow, also: (tx: SQL, m: MailRow, came: Came) => Promise<void> = async () => {}): Promise<true | { waits: Said | null }> {
  const { sql } = d;
  const s = readSettings(d.home.settings).settings;
  const keep = (t: Trial) => sql.begin(async (tx) => {
    await tx`update mails set trial = ${t} where id = ${m.id}`;
    await also(tx, m, { answer: null, line: "", place: null, live: null, until: null, ping: null });
  });
  const none: Trial = { answer: null, line: "", place: null, live: false, until: null, pings: 0, item: null };
  const place = await placeOf(sql, m.id);
  const c = place && await contentOf(imap, place, MOST_TEXT, d.sees ?? null).catch(async (e) => {
    if (!(e instanceof MailError)) return null;
    // The line broke on this one: the trial goes on without it, once the mailbox answers again.
    if (e.trouble !== "no") { await keep(none); throw e; }
    return null;
  });
  if (!c) { await keep(none); return true; }
  const at = new Date(m.arrived_at);
  const before = await sql`select * from mails where mailbox = ${box.id} and trial->>'live' = 'true' and trial->>'until' > ${at.toISOString()} and arrived_at <= ${at} order by arrived_at desc limit 40` as MailRow[];
  const open: Open[] = before.map((b) => ({ id: Number(b.id), line: b.trial!.line, arrived: dayIn(new Date(b.arrived_at), s.timeZone), by: b.trial!.answer!.by, matter: null }));
  const x = { ...await contextOf(d, box, m, c, null, open), today: dayIn(at, s.timeZone) };
  const got = await asked(d, chat, setup, promptOf(x, m, c), (a) => answerIn(a, x, keyOut));
  if ("waits" in got) return got;
  if (!("is" in got)) { await keep(none); return true; }
  const o = await outcomeOf(d, box, m, c, x, got.is.answer, async (id) => { const b = before.find((y) => Number(y.id) === id); return b ? { ...b, answer: b.trial!.answer, live: "act", place: b.trial!.place } : null; });
  const r = rowOf(o, at, at, s.timeZone, 0);
  await sql.begin(async (tx) => {
    const t: Trial = { answer: o.answer, line: o.line, place: r.place, live: r.live !== null, until: r.until?.toISOString() ?? null, pings: r.pings.length, item: r.item };
    await tx`update mails set trial = ${t}, mask = ${got.is.keys.length ? maskOf(c, got.is.keys) : null}, subject = ${keyOut(m.subject, got.is.keys)} where id = ${m.id}`;
    await also(tx, { ...m, subject: keyOut(m.subject, got.is.keys) }, { answer: o.answer, line: o.line, place: r.place, live: r.live, until: r.until, ping: r.pings[0] ?? null });
    if (o.lead && o.answer.effect !== "adds") await tx`update mails set trial = trial || '{"live":false}'::jsonb where id = ${o.lead.id}`;
  });
  return true;
}

/** What a proposal says of the copy made first (ML52): whether, how much it is, and why the last one is not whole. */
interface Save { save?: boolean; mails?: number; /** Null when its host does not say. */ bytes?: number | null; why?: string }
const saveOf = (s: Subject | null): Save => { const { save, mails, bytes, why } = (s ?? {}) as Save; return { ...(save === undefined ? {} : { save, mails: mails!, bytes: bytes! }), ...(why ? { why } : {}) }; };
const sizeIfFirst = async (box: Mailbox, imap: Imap): Promise<Save> => box.saves === "first" ? { save: true, ...await sizeOf(imap) } : {};

async function propose(d: MailDeps, box: Mailbox, chat: number, save: Save, before?: QuestionRow): Promise<void> {
  await d.sql.begin(async (tx) => {
    if (before) await tx`update questions set state = 'failed', done_at = ${d.clock.now()}, subject = subject || ${JSON.stringify({ failed: save.why })}::text::jsonb where id = ${before.id}`;
    const id = await ask({ sql: tx, settingsFile: d.home.settings, clock: d.clock }, { chat, person: box.person, kind: "mail-trial", proposal: { box: box.id, ...save } }, d.clock.now());
    await tx`update mailboxes set trial = 'proposed', question = ${id} where id = ${box.id}`;
  });
}

/** The senders whose lists the person opened every time, as the mailbox's own read marks say. */
const readers = async (sql: SQL, box: number): Promise<string[]> => (await sql`select max(sender_name) as name, sender from mails where mailbox = ${box} and trial->'answer'->>'asks' = 'nothing' and trial->'answer'->>'kind' in ('advert', 'reading') group by sender having count(*) >= 3 and bool_and(seen) order by count(*) desc limit 5` as { name: string; sender: string }[]).map((r) => unlinked(r.name) || r.sender);

/** What the trial came to, as its question shows it. */
async function shown(sql: SQL, box: Mailbox, platform: Platform, save: Save): Promise<string> {
  const all = await sql`select id, trial from mails where mailbox = ${box.id} and trial is not null and trial->'answer' <> 'null'::jsonb order by arrived_at desc` as { id: number; trial: Trial }[];
  const some = (of: typeof all) => of.slice(0, 3).map((m) => line("mailTrialSuch", { line: m.trial.line.slice(0, 160) }));
  const loud = all.filter((m) => m.trial.pings > 0), doubt = all.filter((m) => m.trial.answer!.sure !== "yes");
  const out: string[] = [line("mailTrial", { mailbox: boxName(box), n: all.length })];
  for (const c of await mattersOf(sql, box.person)) { const n = all.filter((m) => matterOf([c], m.trial.answer!)).length; if (n) out.push(c.chat !== null ? line("mailTrialChat", { chat: c.name, n }) : line("mailTrialFolder", { folder: c.name, n })); }
  out.push(line("mailTrialPings", { n: loud.length }), ...some(loud));
  if (doubt.length) out.push(line("mailTrialDoubt", { n: doubt.length }), ...some(doubt));
  const names = await readers(sql, box.id);
  if (names.length) out.push(line("mailTrialReads", { names: listed(names) }));
  const items = new Map<number, number>();
  for (const m of all) if (m.trial.answer!.chat === null && m.trial.answer!.matter === null && m.trial.answer!.kind === "letter") { const of = m.trial.item ?? Number(m.id); items.set(of, (items.get(of) ?? 0) + 1); }
  for (const [id, n] of [...items].filter(([, n]) => n >= 3).slice(0, 3)) { const of = all.find((m) => Number(m.id) === id); if (of) out.push(line("mailTrialMatter", { n, line: of.trial.line.slice(0, 160) })); }
  const end = ["", line("mailTrialPlaces"), ...(save.why ? ["", line("mailSaveFailed", { reason: save.why })] : []), ...(save.save === undefined ? [] : ["", save.save ? line("mailSaveOn", { n: save.mails!, size: save.bytes === null || save.bytes === undefined ? line("mailSizeUnknown") : sizeWords(save.bytes) }) : line("mailSaveOff")])].join("\n");
  while (out.length > 1 && out.join("\n").length + end.length > LIMITS[platform].text - 300) out.pop();
  return `${out.join("\n")}\n${end}`;
}

registerKind("mail-trial", {
  ownTool: true,
  leads: { pending: "leadApproved", done: "leadApproved", failed: "leadMailSaveFailed" },
  async build(deps: KindDeps, p, person) {
    const box = (await mailbox(deps.sql, Number(p.box)))!;
    const [c] = await deps.sql`select c.platform from mail_people p join chats c on c.id = p.chat where p.person = ${person}` as { platform: Platform }[];
    const save = saveOf(p as Subject);
    const subject: Subject & Save = { what: boxName(box), box: box.id, silent: true, ...save };
    const [approve, withdraw] = YES_OR_WITHDRAW();
    return { shows: await shown(deps.sql, box, c!.platform, save), subject, snapshot: "", ...(save.save === undefined ? {} : { buttons: [approve!, { label: line("buttonMailSave"), role: "look" as const }, withdraw!] }) };
  },
  // The one choice beside Approve: a press turns the copy off or on, and the message says which (ML52).
  async look(deps, row) { await correct(deps, Number(row.id), { proposal: { box: Number(row.subject!.box), ...saveOf(row.subject), save: !row.subject!.save } }); },
  // The mail loop, which alone enters a mailbox, finds the answered question.
  async run() {},
});

/** Once the proposal is answered: the copy, then the places, and from then on mail is filed (ML08 ML52). */
async function carryOut(d: ReadDeps, box: Mailbox, imap: Imap): Promise<boolean> {
  const { sql } = d;
  const [q] = await sql`select * from questions where id = ${box.question}` as QuestionRow[];
  if (q?.state === "open") return false;
  if (q?.state !== "approved") { await sql`update mailboxes set trial = 'withdrawn', approved_at = null, question = null where id = ${box.id}`; return true; }
  // From the first Approve on, however long the copy takes.
  await sql`update mailboxes set approved_at = coalesce(approved_at, ${q.decided_at}) where id = ${box.id}`;
  if (box.saves === "first") {
    if (q.subject?.save === false) { await noSave(d, box); return true; }
    const why = await saveSome(d, box, imap);
    if (why === null) return true;
    const chat = await mailChat(sql, box.person);
    if (chat) await propose(d, box, Number(chat.id), { ...saveOf(q.subject), save: true, why }, q);
    return chat !== null;
  }
  for (const place of COMMON) {
    const f = (await folderOf(sql, box, place, null))!;
    // One its host will not make is tried again with its first mail, and Status says so then (ML44).
    if (f.missing) await imap.create(f.path).catch((e) => { if (!(e instanceof MailError) || e.trouble !== "no") throw e; d.log.write("error", "logMailFailed", { reason: e.message }); });
  }
  await look(d, box, imap);
  const reads = await readers(sql, box.id);
  await sql.begin(async (tx) => {
    for (const name of reads) await addWish(tx, box.person, line("mailWishReads", { name }), d.clock.now());
    await tx`update questions set done_at = ${d.clock.now()}, version = version + 1 where id = ${q.id}`;
    await tx`update mailboxes set trial = 'answered', wait_until = null, question = null where id = ${box.id}`;
    await tx`update mails set trial = null where mailbox = ${box.id}`;
  });
  return true;
}
