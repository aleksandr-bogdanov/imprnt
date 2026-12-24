import type { SQL } from "bun";
import { readSettings } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";
import type { Asked, Got } from "./ask.ts";
import { boxName, enter, mailbox, mailboxes, type MailDeps, type Mailbox, type MailRow } from "./boxes.ts";
import { attachmentBytes, contentOf, marked, markedMail, MOST_PDF_BYTES, placeOf } from "./content.ts";
import { planLines, replan } from "./first.ts";
import { moveMail, undoMove } from "./file.ts";
import { MailError, type Imap, type Numbered } from "./imap.ts";
import type { Verdict } from "./reader.ts";
import { dropPlace, folderName, foldersOf, mapOf, mapText, matterChats, setPlace } from "./map.ts";
import { chatName, dayOf, moved } from "./report.ts";

// What a chat asks of its person's mailboxes (ML04 ML26 ML28 ML29 ML34): a row the chat's machine writes, and the main
// machine, which alone signs in to a mailbox, answers. A row goes as soon as its answer is read, since it may hold a
// mail's text (ML18).

/** How long a request waits for a main machine that is away; its chat has long stopped waiting by then. */
const OLD_MS = 10 * 60_000;
/** The most mails one search gives. */
const MOST_FOUND = 20;

/** Answers what the chats ask, each on its own, so a long read of new mail holds up no person's question. */
export async function answerAsked(d: MailDeps, once: (key: string, work: () => Promise<unknown>) => void): Promise<void> {
  await d.sql`delete from mail_requests where asked_at < ${new Date(d.clock.now().getTime() - OLD_MS)}`;
  for (const r of await d.sql`select id, person, chat, asked from mail_requests where got is null order by id` as { id: number; person: number; chat: number; asked: Asked }[]) {
    once(`mail-asked:${r.id}`, async () => {
      let got: Got;
      try { got = await done(d, { person: Number(r.person), chat: Number(r.chat) }, r.asked); } catch (e) {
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

async function done(d: MailDeps, who: { person: number; chat: number }, a: Asked): Promise<Got> {
  const { sql } = d;
  const boxes = await mailboxes(sql, who.person);
  // Where mail belongs may be said before any mailbox is connected (ML48).
  if (a.action === "map") return { text: await mapText(sql, who.person) };
  if (a.action === "place") {
    const why = await setPlace(d, who.person, { folder: said(a.folder), chat: said(a.chat), takes: said(a.says).replace(/\s+/g, " ").slice(0, 500), archive: a.archive === true, closed: a.closed === true });
    return why ? { why } : { text: [line("mailMapSet"), await mapText(sql, who.person)].join("\n") };
  }
  if (a.action === "unplace") return await dropPlace(sql, who.person, said(a.folder), said(a.chat)) ? { text: line("mailMapDropped") } : { why: line("mailMapNoEntry") };
  if (a.action === "memory") {
    const rows = await sql`select about, says from mail_memory where person = ${who.person} order by at desc` as { about: string; says: string }[];
    return { text: rows.length ? rows.map((r) => marked(line("mailReaderSaid", r))).join("\n") : line("mailAskNoMemory") };
  }
  const about = said(a.about).toLowerCase().slice(0, 200);
  if (a.action === "remember") {
    const says = said(a.says).slice(0, 500);
    if (!about || !says) return { why: line("mailAskWhat") };
    await remember(sql, who.person, about, says, d.clock.now());
    return { text: line("mailAskRemembered") };
  }
  if (a.action === "forget") return (await sql`delete from mail_memory where person = ${who.person} and about = ${about} returning id`).length ? { text: line("mailAskForgotten") } : { why: line("mailAskNoMemory") };
  if (!boxes.length) return { why: line("mailAskNone") };
  const most = readSettings(d.home.settings).settings.mailText;
  if (a.action === "find") return await find(d, boxes, a);
  if (a.action === "texts") return await texts(d, who.person, (a.mails as number[]) ?? [], most);
  if (a.action === "plan") {
    const out: string[] = [];
    for (const box of boxes.filter((b) => b.read_state === "proposed")) {
      out.push(line("mailFolders", { mailbox: boxName(box) }));
      for (const l of await planLines(sql, box.id)) out.push(marked(line("mailFoldersLine", { now: l.now, suggested: l.suggested ?? line("mailStays"), mails: l.mails, example: l.example })));
    }
    return out.length ? { text: out.join("\n") } : { why: line("mailNoPlan") };
  }
  if (a.action === "replan") {
    const box = boxes.find((b) => b.read_state === "proposed" && (!said(a.mailbox) || b.addresses.includes(said(a.mailbox).toLowerCase())));
    if (!box) return { why: line("mailNoPlan") };
    if (!said(a.folder) || !(said(a.now) || said(a.suggested) || a.mail)) return { why: line("mailAskWhat") };
    const why = await replan(d, box, { ...(said(a.now) ? { now: said(a.now) } : {}), ...(said(a.suggested) ? { suggested: said(a.suggested) } : {}), ...(Number.isInteger(a.mail) ? { mail: a.mail as number } : {}), to: said(a.folder) });
    return why ? { why } : { text: line("mailReplanned") };
  }
  // Everything else is about one mail, of this person's own.
  const [m] = await sql`select m.* from mails m join mailboxes b on b.id = m.mailbox where m.id = ${Number.isInteger(a.mail) ? a.mail as number : 0} and b.person = ${who.person} and m.gone_at is null` as MailRow[];
  const box = m && await mailbox(sql, Number(m.mailbox));
  const place = m && await placeOf(sql, m.id);
  if (!m || !box || !place) return { why: line("mailAskNoMail") };
  switch (a.action) {
    case "open": return await texts(d, who.person, [Number(m.id)], most);
    case "attachment": return await inside(d, box, async (imap): Promise<Got> => {
      const c = await contentOf(imap, place, 1);
      const file = c?.attachments.find((x) => x.name.toLowerCase() === said(a.name).toLowerCase());
      if (!file) return { why: line("mailAskNoFile") };
      if (file.size > MOST_PDF_BYTES) return { why: line("mailAskBigFile") };
      return { text: "", file: { name: file.name, base64: (await attachmentBytes(imap, place, file)).toString("base64") } };
    });
    case "handled": {
      if (m.flagged) await inside(d, box, (imap) => imap.flag(place, false));
      await sql`update mails set flagged = false, verdict = verdict || '{"need":"no"}'::jsonb where id = ${m.id}`;
      return { text: line("mailAskHandled") };
    }
    case "undo": {
      const back = await inside(d, box, (imap) => undoMove(d, box, imap, Number(m.id)));
      if (back === null) return { why: line("mailAskNoUndo") };
      await sql`update mails set state = 'filed' where id = ${m.id} and state = 'reported'`;
      return { text: line("mailAskBack", { folder: await nameOf(sql, box, back) }) };
    }
    case "move": return await move(d, box, m, a);
    default: return { why: line("mailAskWhat") };
  }
}

const nameOf = async (sql: SQL, box: Mailbox, path: string): Promise<string> => (await folderName(sql, box, path)) ?? path;

const remember = (sql: SQL, person: number, about: string, says: string, at: Date) => sql`insert into mail_memory (person, about, says, at) values (${person}, ${about}, ${says}, ${at}) on conflict (person, about) do update set says = excluded.says, at = excluded.at`;

/** Mails by words in their sender or subject, as recorded, or anywhere in them, as their host finds them. */
async function find(d: MailDeps, boxes: Mailbox[], a: Asked): Promise<Got> {
  const { sql } = d;
  const words = said(a.words).split(/\s+/).filter(Boolean).slice(0, 8);
  const ids = new Set<number>();
  const missed: string[] = [];
  for (const box of boxes) {
    const matches = words.map((w) => w.toLowerCase());
    for (const r of await sql`select id from mails where mailbox = ${box.id} and gone_at is null and (select bool_and(position(w in lower(sender_name || ' ' || sender || ' ' || subject)) > 0) from unnest(${sql.array(matches, "text")}) w) is not false` as { id: number }[]) ids.add(Number(r.id));
    if (!words.length) continue;
    try {
      await inside(d, box, async (imap) => {
        const folders = await sql`select path, validity, role from mail_folders where mailbox = ${box.id}` as (Numbered & { role: string | null })[];
        const all = folders.filter((f) => f.role === "all" || f.role === "spam" || f.role === "trash");
        for (const f of folders.some((x) => x.role === "all") ? all : folders) {
          const uids = await imap.search({ path: f.path, validity: Number(f.validity) }, words);
          for (const r of await sql`select mail from mail_places where mailbox = ${box.id} and path = ${f.path} and uid = any(${sql.array(uids, "bigint")})` as { mail: number }[]) ids.add(Number(r.mail));
        }
      });
    } catch (e) {
      if (!(e instanceof MailError)) throw e;
      missed.push(line("mailAskPart", { mailbox: boxName(box) }));
    }
  }
  const day = (v: unknown): Date | null => /^\d{4}-\d{2}-\d{2}$/.test(said(v)) ? new Date(said(v)) : null;
  const [from, to] = [day(a.from), day(a.to)];
  const rows = await sql`select * from mails where id = any(${sql.array([...ids], "bigint")}) and (${from}::timestamptz is null or arrived_at >= ${from}) and (${to}::timestamptz is null or arrived_at < ${to}::timestamptz + interval '1 day')
                         order by arrived_at desc limit ${MOST_FOUND + 1}` as MailRow[];
  const zone = readSettings(d.home.settings).settings.timeZone;
  const out: string[] = [];
  for (const m of rows.slice(0, MOST_FOUND)) {
    const place = await placeOf(sql, m.id);
    const chat = m.chat === null ? null : await chatName(sql, Number(m.chat));
    out.push(marked(line("mailAskFound", { number: Number(m.id), date: dayOf(new Date(m.arrived_at), zone), sender: m.sender_name, address: m.sender, subject: m.subject, folder: place ? await nameOf(sql, boxes.find((b) => b.id === Number(m.mailbox))!, place.path) : "", chat: chat ?? line("mailReaderNone") })));
  }
  return { text: [out.length ? line("mailAskData") : line("mailAskNothing"), ...out, ...(rows.length > MOST_FOUND ? [line("mailAskMore")] : []), ...missed].join("\n") };
}

/** Mails' texts, fetched fresh, together at most `most` characters; the first named come first. */
async function texts(d: MailDeps, person: number, ids: number[], most: number): Promise<Got> {
  const out: string[] = [];
  let left = most;
  for (const box of await mailboxes(d.sql, person)) {
    const mine = (await d.sql`select * from mails where mailbox = ${box.id} and id = any(${d.sql.array(ids, "bigint")})` as MailRow[]).sort((a, b) => ids.indexOf(Number(a.id)) - ids.indexOf(Number(b.id)));
    if (!mine.length) continue;
    await inside(d, box, async (imap) => {
      for (const m of mine) {
        const place = left > 0 ? await placeOf(d.sql, m.id) : null;
        const c = place && await contentOf(imap, place, left);
        out.push(line("mailAskNumber", { number: Number(m.id) }), c ? markedMail(m, c) : line(left > 0 ? "mailAskNoMail" : "mailAskNoRoom"));
        left -= c ? c.text.length + c.pdfs.reduce((n, p) => n + p.text.length, 0) : 0;
      }
    });
  }
  return { text: [line("mailAskData"), ...out].join("\n") };
}

/** Puts a mail where its person says (ML28 ML29): its report in the right chat, the mail in the right folder, and what they said kept for next time. */
async function move(d: MailDeps, box: Mailbox, m: MailRow, a: Asked): Promise<Got> {
  const { sql } = d;
  const folders = (await foldersOf(sql, box)).filter((f) => f.role !== "trash");
  // A chat closed to reports gets the mail its person brings (ML50).
  const chats = await matterChats(sql, box.person);
  const folder = said(a.folder) ? folders.find((f) => f.name.toLowerCase() === said(a.folder).toLowerCase()) : null;
  const chat = said(a.chat) ? chats.find((c) => c.name.toLowerCase() === said(a.chat).toLowerCase()) : null;
  if (folder === undefined) return { why: line("mailAskNoFolder", { folders: folders.map((f) => f.name).join(", ") }) };
  if (chat === undefined) return { why: line("mailAskNoChat", { chats: chats.map((c) => c.name).join(", ") }) };
  if (!folder && !chat) return { why: line("mailAskWhat") };
  return await inside(d, box, async (imap): Promise<Got> => {
    const place = (await placeOf(sql, m.id))!;
    const content = await contentOf(imap, place, readSettings(d.home.settings).settings.mailText);
    if (!content) return { why: line("mailAskNoMail") };
    const v = m.verdict as Verdict | null;
    const next: Verdict = { ...(v ?? { who: m.sender_name || m.sender, want: m.subject || line("mailNoSubject"), deadline: null, recommendation: "", need: "no" }), chat: chat?.id ?? (m.chat === null ? null : Number(m.chat)), folder: folder?.path ?? v?.folder ?? null, spam: folder ? folder.role === "spam" : v?.spam ?? false, unsure: "no" };
    await moved(d, box, m, next, content, folder?.path ?? null);
    const closed = next.chat !== null && (await mapOf(sql, box.person)).some((e) => e.closed && e.chat === next.chat);
    const goes = next.chat && !closed ? chat?.name ?? await chatName(sql, next.chat) : null;
    if (goes || next.folder) await remember(sql, box.person, said(a.about).toLowerCase().slice(0, 200) || m.sender, line("mailReaderThread", { chat: goes ?? line("mailReaderNone"), folder: next.folder ? await nameOf(sql, box, next.folder) : line("mailReaderNone") }), d.clock.now());
    if (!folder) return { text: line(closed ? "mailAskInClosed" : "mailAskInChat", { chat: chat!.name }) };
    if (box.saves === "first") return { text: line("mailAskUnsaved", { folder: folder.name }) };
    // Its new report lands first; the mail follows it (ML31).
    if ((await sql`select 1 from mail_posts x join posts p on p.id = x.post where x.mail = ${m.id} and p.delivered_at is null and p.refused_at is null limit 1`).length) return { text: line("mailAskSoon", { folder: folder.name }) };
    if (place.path !== folder.path && !(await moveMail(d, box, imap, Number(m.id), place, folder.path))) return { why: line("mailAskNoMail") };
    await sql`update mails set state = 'filed', left_why = null where id = ${m.id} and state = 'reported'`;
    return { text: line("mailAskMoved", { folder: folder.name }) };
  });
}
