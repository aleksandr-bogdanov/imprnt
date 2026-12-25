import { LIMITS } from "../chat/app.ts";
import type { ChatRow } from "../chat/posts.ts";
import type { QuestionRow } from "../chat/questions.ts";
import { splitAnswer } from "../chat/split.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import type { Asked, Got } from "./ask.ts";
import { boxName, enter, mailbox, mailboxes, type MailDeps, type Mailbox, type MailRow } from "./boxes.ts";
import { attachmentBytes, contentOf, marked, markedMail, masked, maskOf, mayShowKey, MOST_FILE_BYTES, MOST_TEXT, placeOf, type Content } from "./content.ts";
import { publicHost } from "./facts.ts";
import { moveNamed, undoMove } from "./file.ts";
import { MailError, type Imap, type Numbered } from "./imap.ts";
import { contextOf, keyOut, openFor, openMails, outcomeOf, settle } from "./judge.ts";
import { nextOld } from "./debug.ts";
import { envelope, tidy } from "./parse.ts";
import { answerIn, asked, mailChat, promptOf, readerOf, type ReadDeps } from "./reader.ts";
import { asWritten, draftAnswer } from "./send.ts";
import { dropMatter, mattersOf, placeNamed, placeNames, setMatter, takesText } from "./takes.ts";
import { dayWords } from "./rules.ts";
import { endMail, joinMail, post, tellIn } from "./tell.ts";
import { addCase, addWish, dropWords, saidWords, wordsOf } from "./words.ts";

// What a chat asks of its person's mailboxes (ML04 ML26 ML28 ML29 ML34): a row the chat's machine writes, and the main
// machine, which alone signs in to a mailbox, answers. A row goes as soon as its answer is read, since it may hold a
// mail's text (ML18).

/** How long a request waits for a main machine that is away; its chat has long stopped waiting by then. */
const OLD_MS = 10 * 60_000;
/** The most mails one search gives, and the most it has read first because nobody has yet. */
const MOST_FOUND = 20, MOST_READ = 5;

/** Answers what the chats ask, each on its own, so a long read of new mail holds up no person's question. */
export async function answerAsked(d: ReadDeps, once: (key: string, work: () => Promise<unknown>) => void): Promise<void> {
  await d.sql`delete from mail_requests where asked_at < ${new Date(d.clock.now().getTime() - OLD_MS)}`;
  for (const r of await d.sql`select id, person, chat, asked from mail_requests where got is null order by id` as { id: number; person: number; chat: number; asked: Asked }[]) {
    once(`mail-asked:${r.id}`, async () => {
      let got: Got;
      try { got = await done(d, Number(r.person), Number(r.chat), r.asked); } catch (e) {
        if (!(e instanceof MailError)) { d.log.write("error", "logMailFailed", { reason: String(e) }); got = { why: line("mailAskFailed") }; }
        else got = { why: line("mailAskAway", { reason: e.message }) };
      }
      await d.sql`update mail_requests set got = ${got} where id = ${r.id}`;
    });
  }
}

/** Works in a mailbox on a connection of its own. */
async function inside<T>(d: MailDeps, box: Mailbox, work: (imap: Imap) => Promise<T>): Promise<T> {
  const imap = await enter(d.home, box);
  try { return await work(imap); } finally { await imap.close(); }
}

const said = (v: unknown): string => typeof v === "string" ? v.trim() : "";

async function done(d: ReadDeps, person: number, chat: number, a: Asked): Promise<Got> {
  const { sql } = d;
  const now = d.clock.now();
  const says = said(a.says).replace(/\s+/g, " ").slice(0, 500);
  // What they want may be said before any mailbox is connected (ML29 ML48).
  switch (a.action) {
    case "matters": return { text: await takesText(sql, person) };
    case "matter": {
      const why = await setMatter(sql, person, { chat: said(a.chat), folder: said(a.folder), takes: says, closed: a.closed === true });
      return why ? { why } : { text: await takesText(sql, person) };
    }
    case "unmatter": return await dropMatter(sql, person, { chat: said(a.chat), folder: said(a.folder) }) ? { text: line("mailTakesDropped") } : { why: line("mailAskNoWords") };
    case "words": { const all = await wordsOf(sql, person); return { text: all.length ? [line("mailAskData"), ...all.map((s) => marked(line("mailAskSaidOne", { number: s.id, says: saidWords(s) })))].join("\n") : line("mailAskNoWords") }; }
    case "remember": if (!says) return { why: line("mailAskWhat") }; if (a.mail === undefined) { await addWish(sql, person, says, now); return { text: line("mailAskRemembered") }; } break;
    case "forget": return await dropWords(sql, person, Number(a.number) || 0) ? { text: line("mailAskForgotten") } : { why: line("mailAskNoWords") };
  }
  const boxes = await mailboxes(sql, person);
  if (!boxes.length) return { why: line("mailAskNone") };
  if (a.action === "old") return await old(d, person, chat, boxes, a);
  if (a.action === "find") return await find(d, boxes, a);
  if (a.action === "texts") return await texts(d, person, (a.mails as number[]) ?? []);
  // Everything else is about one mail, of this person's own.
  const [m] = await sql`select m.* from mails m join mailboxes b on b.id = m.mailbox where m.id = ${Number.isInteger(a.mail) ? a.mail as number : 0} and b.person = ${person} and m.gone_at is null` as MailRow[];
  const box = m && await mailbox(sql, Number(m.mailbox));
  if (!m || !box) return { why: line("mailAskNoMail") };
  const id = Number(m.id);
  switch (a.action) {
    case "open": return await texts(d, person, [id]);
    case "show": return await show(d, chat, box, m, Number(a.question));
    case "spam": return await spam(d, person, box, m);
    case "leave": return await leave(d, person, box, m);
    case "attachment": return await attachment(d, box, m, said(a.name));
    case "remember": await addCase(sql, person, m, says, now); return { text: line("mailAskRemembered") };
    case "done":
      if (!m.live) return { why: line("mailAskNotOpen") };
      await sql.begin(async (tx) => { await endMail(tx, id, a.keep === true ? "kept" : "done", now); if (says) await addCase(tx, person, m, says, now); });
      return { text: line("mailAskDone") };
    case "undo": {
      const back = await inside(d, box, (imap) => undoMove(d, box, imap, id));
      if (back === null) return { why: line("mailAskNoUndo") };
      await sql`update mails set live = 'hand', inboxed = true, ended = null, ended_at = null where id = ${id}`;
      const [folder] = await sql`select name from mail_folders where mailbox = ${box.id} and path = ${back}` as { name: string }[];
      return { text: line("mailAskBack", { folder: folder?.name ?? back }) };
    }
    case "draft": {
      // Whether a mail gives orders is known only once it was read.
      const read = !unseen(m) ? m : mayRead(m) ? await inside(d, box, (imap) => readFirst(d, box, m, imap)) : null;
      return read ? await draftAnswer(d, person, chat, box, read, said(a.text)) : { why: line("mailAskNotRead") };
    }
    case "move": return await move(d, person, box, m, a, says);
    default: return { why: line("mailAskWhat") };
  }
}

/** Takes old mails of any kind the person names: by number, or by words, days, folder and which end first (ML65). */
async function old(d: ReadDeps, person: number, chat: number, boxes: Mailbox[], a: Asked): Promise<Got> {
  const named = Array.isArray(a.mails) ? a.mails.filter((n): n is number => Number.isInteger(n)) : [];
  const folder = said(a.folder).toLowerCase();
  if (folder && !(await d.sql`select 1 from mail_folders where mailbox = any(${d.sql.array(boxes.map((b) => Number(b.id)), "bigint")}) and lower(name) = ${folder}`).length) return { why: line("mailOldNoFolder", { folder: said(a.folder) }) };
  let from: number[] | null = named.length ? named : null, missed: string[] = [];
  if (!from && (said(a.words) || said(a.from) || said(a.to))) { const got = await search(d, boxes, a, false); from = got.rows.map((m) => Number(m.id)); missed = got.missed; }
  const got = await nextOld(d, person, { number: a.number, from, folder, oldest: a.order === "oldest", again: a.again === true || named.length > 0 }, chat);
  return "why" in got ? { why: [got.why, ...missed].join("\n") as Line } : { text: [got.text, ...missed].join("\n") };
}

/**
 * Mails by words in their sender or subject, as recorded, or anywhere in them, as their host finds them. A search can
 * spell a code out letter by letter, so a mail with a key is found by its sender and its masked subject alone, and one
 * nobody has read is read first, or found by its sender alone (ML56).
 */
async function find(d: ReadDeps, boxes: Mailbox[], a: Asked): Promise<Got> {
  const { rows, more, missed } = await search(d, boxes, a, true);
  const out = await listOf(d, rows.slice(0, MOST_FOUND));
  return { text: [out.length ? line("mailAskData") : line("mailAskNothing"), ...out, ...(more || rows.length > MOST_FOUND ? [line("mailAskMore")] : []), ...missed].join("\n") };
}

/** The mails a search is about, the newest first. What it is `told` to an agent is held to what may be shown; a batch reads each one itself. */
async function search(d: ReadDeps, boxes: Mailbox[], a: Asked, told: boolean): Promise<{ rows: MailRow[]; more: boolean; missed: string[] }> {
  const { sql } = d;
  const words = said(a.words).split(/\s+/).filter(Boolean).slice(0, 8), low = sql.array(words.map((w) => w.toLowerCase()), "text");
  const day = (v: unknown): Date | null => /^\d{4}-\d{2}-\d{2}$/.test(said(v)) ? new Date(said(v)) : null;
  const [from, to] = [day(a.from), day(a.to)];
  const within = sql`m.gone_at is null and (${from}::timestamptz is null or m.arrived_at >= ${from}) and (${to}::timestamptz is null or m.arrived_at < ${to}::timestamptz + interval '1 day')`;
  const found = new Map<number, MailRow>();
  const missed: string[] = [];
  let more = false;
  for (const box of boxes) {
    const known = async () => { for (const m of await sql`select m.* from mails m where m.mailbox = ${box.id} and ${within} and (select bool_and(position(w in lower(m.sender_name || ' ' || m.sender || case when m.answer is null then '' else ' ' || m.subject end)) > 0) from unnest(${low}) w) is not false` as MailRow[]) found.set(Number(m.id), m); };
    await known();
    if (!words.length) continue;
    try {
      await inside(d, box, async (imap) => {
        const folders = await sql`select path, validity, role from mail_folders where mailbox = ${box.id}` as (Numbered & { role: string | null })[];
        const all = folders.filter((f) => f.role === "all" || f.role === "spam" || f.role === "trash");
        const hits = new Map<number, MailRow>();
        for (const f of folders.some((x) => x.role === "all") ? all : folders) {
          const uids = await imap.search({ path: f.path, validity: Number(f.validity) }, words);
          for (const m of await sql`select m.* from mail_places p join mails m on m.id = p.mail where p.mailbox = ${box.id} and p.path = ${f.path} and p.uid = any(${sql.array(uids, "bigint")}) and ${within}` as MailRow[]) if (!found.has(Number(m.id))) hits.set(Number(m.id), m);
        }
        if (!told) { for (const [id, m] of hits) found.set(id, m); return; }
        const unread = [...hits.values()].filter((m) => !m.answer && mayRead(m) && m.state !== "unread").sort((a, b) => Number(new Date(b.arrived_at)) - Number(new Date(a.arrived_at)));
        more ||= unread.length > MOST_READ;
        for (const m of unread.slice(0, MOST_READ)) hits.set(Number(m.id), await readFirst(d, box, m, imap) ?? m);
        for (const m of hits.values()) if (m.answer && !holdsKey(m)) found.set(Number(m.id), m);
      });
      await known();
    } catch (e) {
      if (!(e instanceof MailError)) throw e;
      missed.push(line("mailAskPart", { mailbox: boxName(box) }));
    }
  }
  const rows = [...found.values()].sort((a, b) => Number(new Date(b.arrived_at)) - Number(new Date(a.arrived_at)));
  return { rows, more, missed };
}

/** Mails as an agent lists them. One nobody read shows no subject, since that may hold a key (ML56). */
async function listOf(d: MailDeps, rows: MailRow[]): Promise<string[]> {
  const zone = readSettings(d.home.settings).settings.timeZone;
  return await Promise.all(rows.map(async (m) => {
    const place = await placeOf(d.sql, m.id);
    const folder = place && (await d.sql`select name from mail_folders where mailbox = ${m.mailbox} and path = ${place.path}` as { name: string }[])[0]?.name;
    return marked(line("mailAskFound", { number: Number(m.id), date: dayWords(new Date(m.arrived_at), zone), sender: m.sender_name, address: m.sender, says: m.line ?? (unseen(m) ? line("mailNotRead") : m.subject), folder: folder ?? "" }));
  }));
}

/** Whether nobody has read a mail yet, so no one knows whether it carries a key. */
const unseen = (m: MailRow): boolean => !m.answer;
const holdsKey = (m: MailRow): boolean => m.mask !== null || m.answer!.key !== null;
/** Whether an agent's request has a mail read: one the loop reads by itself is not. */
const mayRead = (m: MailRow): boolean => m.state === "old" || m.state === "own" || m.state === "unread";

/**
 * Has a mail from before its mailbox was connected read, the first time an agent needs it, so its keys are known and
 * taken out (ML56). One that was listed as not read is then told like any other (ML16). Null when that gave no answer.
 */
async function readFirst(d: ReadDeps, box: Mailbox, m: MailRow, imap: Imap): Promise<MailRow | null> {
  const chat = await mailChat(d.sql, box.person), reader = await readerOf(d, box.person), place = await placeOf(d.sql, m.id);
  const c = chat && reader && place && await contentOf(imap, place, MOST_TEXT, d.sees ?? null);
  if (!c) return null;
  const now = d.clock.now(), late = m.state === "unread";
  const head = late ? await imap.part(place, "HEADER", 1024 * 1024) : null, open = late ? await openMails(d.sql, box.person) : [];
  const x = await contextOf(d, box, m, c, head, openFor(d, open));
  // Its subject was dropped when nobody could read it.
  if (head) m = { ...m, subject: envelope(head, box.addresses, box.host).subject };
  const got = await asked(d, chat, reader, promptOf({ x, m, c }), (a) => answerIn(a, x, keyOut));
  if (!("is" in got)) return null;
  const { answer, keys } = got.is;
  if (late) {
    const o = await outcomeOf(d, box, m, c, x, answer, async (id) => open.find((b) => Number(b.id) === id) ?? null);
    await settle(d, box, m, c, o, keys, (tx, mail, how) => joinMail(tx, mail, Number(m.id), how, now));
    return (await d.sql`select * from mails where id = ${m.id}` as MailRow[])[0] ?? null;
  }
  return (await d.sql`update mails set answer = ${answer}, mask = ${keys.length ? maskOf(c, keys) : null}, subject = ${keyOut(m.subject, keys)} where id = ${m.id} returning *` as MailRow[])[0] ?? null;
}

/** Mails' texts, fetched fresh, together at most as much as a model gets; the first named come first. No key is ever in them, and of one that gives orders only its line (ML56 ML40). */
async function texts(d: ReadDeps, person: number, ids: number[]): Promise<Got> {
  const out: string[] = [];
  let left = MOST_TEXT;
  const no = (m: MailRow) => out.push(line("mailAskNumber", { number: Number(m.id) }), m.line ? marked(m.line) : "", line(m.answer?.orders ? "mailAskOrders" : "mailAskNotRead"));
  for (const box of await mailboxes(d.sql, person)) {
    const mine = (await d.sql`select * from mails where mailbox = ${box.id} and id = any(${d.sql.array(ids, "bigint")})` as MailRow[]).sort((a, b) => ids.indexOf(Number(a.id)) - ids.indexOf(Number(b.id)));
    const give = mine.filter((m) => m.answer ? !m.answer.orders : mayRead(m));
    for (const m of mine) if (!give.includes(m)) no(m);
    if (!give.length) continue;
    await inside(d, box, async (imap) => {
      for (const was of give) {
        const m = unseen(was) ? await readFirst(d, box, was, imap) : was;
        if (!m || m.answer?.orders) { no(m ?? was); continue; }
        const place = left > 0 ? await placeOf(d.sql, m.id) : null;
        // A mask fits the mail as the reader had it, so one with a mask is fetched at that same length.
        const whole = place && await contentOf(imap, place, m.mask ? MOST_TEXT : left, d.sees ?? null);
        const c = whole && m.mask ? masked(whole, m.mask) : whole;
        out.push(line("mailAskNumber", { number: Number(m.id) }), c ? markedMail(m, c) : whole ? line("mailAskKey") : line(left > 0 ? "mailAskNoMail" : "mailAskNoRoom"));
        left -= c ? c.text.length + c.files.reduce((n, p) => n + p.text.length, 0) : 0;
      }
    });
  }
  return { text: [line("mailAskData"), ...out].join("\n") };
}

async function attachment(d: ReadDeps, box: Mailbox, was: MailRow, name: string): Promise<Got> {
  if (unseen(was) && !mayRead(was)) return { why: line("mailAskNotRead") };
  const place = await placeOf(d.sql, was.id);
  if (!place) return { why: line("mailAskNoMail") };
  return await inside(d, box, async (imap): Promise<Got> => {
    const m = unseen(was) ? await readFirst(d, box, was, imap) : was;
    if (!m) return { why: line("mailAskNotRead") };
    if (m.answer?.orders) return { why: line("mailAskOrders") };
    const c = await contentOf(imap, place, MOST_TEXT, d.sees ?? null);
    const file = c?.attachments.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!c || !file) return { why: line("mailAskNoFile") };
    // A key may stand in the file itself, where nothing can take it out.
    if (mayShowKey(c, m, file)) return { why: line("mailAskKey") };
    if (file.runs) return { why: line("mailAskRuns") };
    if (file.size > MOST_FILE_BYTES) return { why: line("mailAskBigFile") };
    return { text: "", file: { name: file.name, base64: (await attachmentBytes(imap, place, file)).toString("base64") } };
  });
}

/** Puts a mail where its person says (ML28 ML29): told in the right chat, in the right place, and what they said kept as a case. */
async function move(d: MailDeps, person: number, box: Mailbox, m: MailRow, a: Asked, says: string): Promise<Got> {
  const { sql } = d;
  const matters = await mattersOf(sql, person);
  const chat = said(a.chat) ? matters.find((c) => c.chat !== null && c.name.toLowerCase() === said(a.chat).toLowerCase()) : null;
  const to = said(a.folder) ? await placeNamed(sql, box, matters, said(a.folder)) : null;
  if (chat === undefined) return { why: line("mailAskNoChat", { chats: matters.filter((c) => c.chat !== null).map((c) => c.name).join(", ") }) };
  if (to === undefined) return { why: line("mailAskNoFolder", { folders: (await placeNames(sql, box, matters)).join(", ") }) };
  if (!chat && !to) return { why: line("mailAskWhat") };
  if (chat && !m.answer) return { why: line("mailAskNotRead") };
  const id = Number(m.id), now = d.clock.now();
  await sql.begin(async (tx) => {
    if (chat) await tellIn(d, tx, person, id, chat);
    if (to) {
      await endMail(tx, id, "done", now);
      // One nobody read yet is still read and told: this says only where it lies.
      await tx`update mails set place = ${to.place}, place_matter = ${to.matter}, place_folder = ${to.folder}, kept = true, filed_at = null, tried_at = null where id = ${id}`;
    }
    if (says) await addCase(tx, person, m, says, now);
  });
  if (!to) return { text: line("mailAskInChat", { chat: chat!.name }) };
  return { text: line(box.approved_at !== null ? "mailAskMoved" : "mailAskUnfiled", { folder: said(a.folder) }) };
}

/** The one request that leaves a list. No redirect is followed and no address inside the household's network is called, since a stranger chose it. */
export const leaveAt = async (url: string, isPublic = publicHost): Promise<boolean> => await isPublic(new URL(url).hostname)
  && await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click", redirect: "manual", signal: AbortSignal.timeout(15_000) }).then((r) => r.ok, () => false);

/** Takes the person off a sender's list, by the one request its newest mail names for that (RFC 8058) and nothing else in it (ML59). */
async function leave(d: MailDeps, person: number, box: Mailbox, m: MailRow): Promise<Got> {
  const { sql } = d, sender = m.sender.toLowerCase();
  // A second press, or another mail of a list left already.
  if ((await sql`select 1 from mail_left where person = ${person} and sender = ${sender}`).length) return { text: "" };
  const place = m.leaves && m.proof === "proven" ? await placeOf(sql, m.id) : null;
  const url = place ? await inside(d, box, async (imap) => { const head = await imap.part(place, "HEADER", 1024 * 1024); return envelope(head, [], "").leave; }) : null;
  const ok = url !== null && await leaveAt(url);
  await sql.begin(async (tx) => {
    if (ok) await tx`insert into mail_left (person, sender, at) values (${person}, ${sender}, ${d.clock.now()}) on conflict do nothing`;
    const mine = await mailChat(tx, person);
    if (mine) await post(tx, mine, "typeMailTold", "told", [], line(ok ? "mailLeft" : "mailNotLeft", { address: sender }), d.clock.now());
  });
  return { text: "" };
}

/** Puts a mail in its host's own spam folder, whose filter learns from it, and keeps that its person called it that (ML62). */
async function spam(d: MailDeps, person: number, box: Mailbox, m: MailRow): Promise<Got> {
  const id = Number(m.id), now = d.clock.now();
  await d.sql.begin(async (tx) => {
    await endMail(tx, id, "spam", now);
    await tx`update mails set place = 'junk', place_matter = null, place_folder = null, kept = true, filed_at = null, tried_at = null where id = ${id}`;
    await addCase(tx, person, m, line("mailCaseSpam"), now);
  });
  await inside(d, box, (imap) => moveNamed(d, box, imap, id));
  return { text: "" };
}

/** The most messages a shown mail may take, the one it was asked under among them. */
const MOST_SHOWN = 3;
/** The least room worth a box under a message. */
const SMALL = 500;

/** Shows a mail's text under the message its person pressed, and what does not fit there in messages after it: as an agent gets it, so with no key and no link in full, but for the person to read (ML67). */
async function show(d: ReadDeps, chat: number, box: Mailbox, was: MailRow, question: number): Promise<Got> {
  const [to] = await d.sql`select * from chats where id = ${chat} and state = 'open' and gone_at is null` as ChatRow[];
  if (!to) return { text: "" };
  const got = await inside(d, box, async (imap): Promise<{ why: Line } | { m: MailRow; c: Content }> => {
    const m = unseen(was) && mayRead(was) ? await readFirst(d, box, was, imap) : was;
    if (!m || unseen(m)) return { why: line("mailShowNot") };
    if (m.answer!.orders) return { why: line("mailShowOrders") };
    const place = await placeOf(d.sql, m.id), whole = place && await contentOf(imap, place, MOST_TEXT, d.sees ?? null);
    const c = whole && m.mask ? masked(whole, m.mask) : whole;
    return c ? { m, c } : { why: line("mailShowNot") };
  });
  await d.sql.begin(async (tx) => {
    const say = (t: string) => post(tx, to, "typeMailTold", "log", [Number(was.id)], t, d.clock.now());
    if ("why" in got) return await say(got.why);
    const { m, c } = got, { text: most, box: held } = LIMITS[to.platform];
    const from = line("mailShowFrom", { name: tidy(m.sender_name), address: `(${m.sender})`, date: dayWords(new Date(m.arrived_at), readSettings(d.home.settings).settings.timeZone) }).replace(/ {2,}/g, " ");
    const whole = asWritten(to.platform, [`${m.subject}\n${from}`, c.text || line("mailShowEmpty"), ...c.attachments.map((x) => line("mailShowFile", { name: x.name }))].join("\n\n"));
    const [q] = await tx`select shows, buttons from questions where id = ${question} and state = 'open' for update` as Pick<QuestionRow, "shows" | "buttons">[];
    // On Telegram the box shares the message's own room.
    const room = held ?? most - (q?.shows.length ?? 0) - 100, boxed = !!q && room >= SMALL;
    const [first, ...others] = boxed ? splitAnswer(whole, room).map((p) => p.text) : [];
    if (boxed) await tx`update questions set subject = subject || ${JSON.stringify({ quoted: first })}::text::jsonb, buttons = ${JSON.stringify(q.buttons.filter((b) => b.label !== line("buttonMailShow")))}::text::jsonb, version = version + 1 where id = ${question}`;
    const rest = splitAnswer(boxed ? others.join("\n") : whole, most - 100).map((p) => p.text), after = MOST_SHOWN - (boxed ? 1 : 0);
    for (const p of rest.slice(0, after)) await say((to.platform === "discord" ? ">>> " : "") + p);
    if (rest.length > after || c.cut) await say(line("mailShowRest"));
  });
  return { text: "" };
}
