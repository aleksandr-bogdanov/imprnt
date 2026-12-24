import type { SQL } from "bun";
import { householdName } from "../chat/names.ts";
import { line, type Line } from "../text/catalog.ts";
import type { Mailbox } from "./boxes.ts";
import { folderPath, NAMED_ROLES } from "./imap.ts";
import type { Place } from "./rules.ts";

// A person's matters (ML48 to ML50): each has a name, what it takes in their words, and a chat it is told in, a folder its
// mail rests in, or both. Every chat of theirs is one from the start. They serve all their mailboxes and stand before any
// is connected. Beside them each mailbox has the same few places for everyone (ML51), made when the first mail goes there.

/** What a folder the Hub makes may be called: no sign any host uses to put one folder in another, and nothing a post would lose. */
const FOLDER_NAME = /^[^\\/|.*%"&<>`~_#[\]\x00-\x1f]{1,40}$/;

export interface Matter { /** Its row, once the person said anything about it. */ id: number | null; chat: number | null; name: string; /** What its chat was made for. */ about: string; takes: string; folder: string | null; closed: boolean }

/** The person's matters: their open chats but General and the Mail chat, by the name the household calls them, then their folders with no chat. */
export async function mattersOf(sql: SQL, person: number): Promise<Matter[]> {
  const rows = await sql`select c.id, t.id as matter, c.name, c.general, c.platform, p.name as person_name, t.folder, coalesce(t.takes, '') as takes, coalesce(t.closed, false) as closed,
                            coalesce((select m.text from messages m where m.chat = c.id and m.kind = 'brief' order by m.id limit 1), (select m.text from messages m where m.chat = c.id and m.kind = 'person' order by m.id limit 1), '') as about
                          from chats c join people p on p.id = c.person left join mail_matters t on t.chat = c.id and t.person = c.person
                          where c.person = ${person} and c.state = 'open' and c.gone_at is null and not c.general
                            and c.id not in (select chat from mail_people where person = ${person} and chat is not null) order by c.id` as { id: number; matter: number | null; name: string; general: boolean; platform: string; person_name: string; about: string; takes: string; folder: string | null; closed: boolean }[];
  const alone = await sql`select id, folder, takes from mail_matters where person = ${person} and chat is null order by id` as { id: number; folder: string; takes: string }[];
  return [
    ...rows.map((c): Matter => ({ id: c.matter === null ? null : Number(c.matter), chat: Number(c.id), name: householdName(c, c.person_name), about: c.about.replace(/\s+/g, " ").slice(0, 1_000), takes: c.takes, folder: c.folder, closed: c.closed })),
    ...alone.map((t): Matter => ({ id: Number(t.id), chat: null, name: t.folder, about: "", takes: t.takes, folder: t.folder, closed: false })),
  ];
}
/** The matter an answer names, while it is there. */
export const matterOf = (all: Matter[], a: { chat: number | null; matter: number | null }): Matter | undefined => a.chat !== null ? all.find((m) => m.chat === a.chat) : a.matter !== null ? all.find((m) => m.id === a.matter) : undefined;

/** What the person said of a matter, for the reader and for their agent. */
const takesWords = (m: Matter): string => [...(m.takes ? [line("mailTakes", { takes: m.takes })] : []), ...(m.chat === null ? [line("mailTakesNoChat")] : []), ...(m.folder ? [line("mailTakesFolder", { folder: m.folder })] : []), ...(m.closed ? [line("mailTakesClosed")] : [])].join(" ");

export async function takesText(sql: SQL, person: number): Promise<string> {
  const said = (await mattersOf(sql, person)).filter((m) => m.id !== null);
  return said.length ? said.map((m) => line("mailTakesOne", { chat: m.name, says: takesWords(m) })).join("\n") : line("mailTakesNone");
}

const PLACES = { receipts: "mailPlaceReceipts", newsletters: "mailPlaceNewsletters", archive: "mailPlaceArchive", rubbish: "mailPlaceRubbish" } as const;
/** The folder names that are not a matter's to take: the common places, and what hosts call the folders they use themselves, since they empty some of them. */
async function taken(sql: SQL, person: number, name: string): Promise<boolean> {
  const n = name.toLowerCase();
  if ([...Object.values(PLACES).map((k) => String(line(k))), "INBOX", "Outbox", "All Mail", "Starred", "Important"].some((x) => x.toLowerCase() === n) || n in NAMED_ROLES) return true;
  return (await sql`select 1 from mail_folders f join mailboxes b on b.id = f.mailbox where b.person = ${person} and f.role is not null and lower(f.name) = ${n}`).length > 0;
}

/** Sets a matter, whole, by its chat, or by its folder when it has none; gives why not. */
export async function setMatter(sql: SQL, person: number, a: { chat: string; folder: string; takes: string; closed: boolean }): Promise<Line | null> {
  const all = await mattersOf(sql, person);
  const there = await sql`select 1 from mail_folders f join mailboxes b on b.id = f.mailbox where b.person = ${person} and f.role is null and lower(f.name) = ${a.folder.toLowerCase()}`;
  if (a.folder && ((!there.length && !FOLDER_NAME.test(a.folder)) || await taken(sql, person, a.folder))) return line("mailBadFolder");
  if (!a.chat) {
    if (!a.folder) return line("mailAskWhat");
    if (!a.takes) return line("mailTakesNeeded");
    const there = all.find((m) => m.chat === null && m.folder!.toLowerCase() === a.folder.toLowerCase());
    if (there) await sql`update mail_matters set takes = ${a.takes} where id = ${there.id}`;
    else await sql`insert into mail_matters (person, folder, takes) values (${person}, ${a.folder}, ${a.takes})`;
    return null;
  }
  const chat = all.find((c) => c.chat !== null && c.name.toLowerCase() === a.chat.toLowerCase());
  if (!chat) return line("mailAskNoChat", { chats: all.filter((c) => c.chat !== null).map((c) => c.name).join(", ") });
  await sql`insert into mail_matters (person, chat, folder, takes, closed) values (${person}, ${chat.chat}, ${a.folder || null}, ${a.takes}, ${a.closed})
            on conflict (person, chat) do update set folder = excluded.folder, takes = excluded.takes, closed = excluded.closed`;
  return null;
}
/** Forgets what was said of a matter: its chat is one again by what it was made for alone, its folder and the mail in it stay as they are. */
export async function dropMatter(sql: SQL, person: number, a: { chat: string; folder: string }): Promise<boolean> {
  const m = (await mattersOf(sql, person)).find((m) => m.id !== null && (a.chat ? m.chat !== null && m.name.toLowerCase() === a.chat.toLowerCase() : m.folder?.toLowerCase() === a.folder.toLowerCase()));
  return m ? (await sql`delete from mail_matters where id = ${m.id} returning id`).length > 0 : false;
}

/** Where a place is in a mailbox: the folder that is there, or the one to make with its first mail. `named` is a folder of the mailbox its person named for 1 mail. */
export async function folderOf(sql: SQL, box: Pick<Mailbox, "id" | "person" | "prefix">, place: Place, matter: number | null, named: string | null = null): Promise<{ path: string; name: string; missing: boolean } | null> {
  const there = await sql`select path, name, role from mail_folders where mailbox = ${box.id}` as { path: string; name: string; role: string | null }[];
  // The host's own places stand for ours where it has them; on Gmail the archive is All Mail, where a mail is already.
  const own = place === "junk" ? there.find((f) => f.role === "spam") : place === "archive" ? there.find((f) => f.role === "all") ?? there.find((f) => f.role === "archive") : undefined;
  if (place === "junk") return own ? { ...own, missing: false } : null;
  const name = place === "matter" ? (await sql`select folder from mail_matters where id = ${matter} and person = ${box.person}` as { folder: string | null }[])[0]?.folder ?? named ?? line(PLACES.archive) : line(PLACES[place]);
  // A matter that lost its folder since: its mail rests where that of others does.
  if (place === "matter" && name === line(PLACES.archive)) return await folderOf(sql, box, "archive", null);
  const at = own ?? there.find((f) => f.name.toLowerCase() === name.toLowerCase() && f.role === null);
  // A name only another mailbox's host gives a folder is none to make here.
  if (!at && !FOLDER_NAME.test(name)) return await folderOf(sql, box, "archive", null);
  return at ? { path: at.path, name: at.name, missing: false } : { path: box.prefix + folderPath(name), name, missing: true };
}
/** The folders every mailbox gets on its person's Approve. */
export const COMMON: Place[] = ["receipts", "newsletters", "archive", "rubbish"];

const foldersOf = async (sql: SQL, box: Mailbox): Promise<string[]> => (await sql`select name from mail_folders where mailbox = ${box.id} and role is null order by name` as { name: string }[]).map((f) => f.name);

/** The place a person names: one of the common ones, a matter's own folder, or any folder of the mailbox no host uses itself. */
export async function placeNamed(sql: SQL, box: Mailbox, matters: Matter[], name: string): Promise<{ place: Place; matter: number | null; folder: string | null } | undefined> {
  const is = (n: string) => n.toLowerCase() === name.toLowerCase();
  const common = COMMON.find((p) => is(line(PLACES[p as keyof typeof PLACES])));
  const own = matters.find((m) => m.folder && is(m.folder));
  if (is(line("mailPlaceJunk")) || common) return { place: common ?? "junk", matter: null, folder: null };
  if (own) return { place: "matter", matter: own.id, folder: null };
  const folder = (await foldersOf(sql, box)).find(is);
  return folder === undefined ? undefined : { place: "matter", matter: null, folder };
}
/** A place as a person reads it: a matter's own folder by its name, or Archive when it has none. */
export const placeWords = (place: Place, folder: string | null): string => place === "matter" ? folder ?? line(PLACES.archive) : place === "junk" ? line("mailPlaceJunk") : line(PLACES[place]);
export const placeNames = async (sql: SQL, box: Mailbox, matters: Matter[]): Promise<string[]> => [...new Set([...COMMON.map((p) => String(line(PLACES[p as keyof typeof PLACES]))), line("mailPlaceJunk"), ...matters.flatMap((m) => m.folder ? [m.folder] : []), ...await foldersOf(sql, box)])];
