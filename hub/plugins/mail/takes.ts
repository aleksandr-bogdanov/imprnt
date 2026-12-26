import type { SQL } from "bun";
import { householdName, line, type Line } from "imprnt-hub/plugin";
import type { Mailbox, MailRow } from "./boxes.ts";
import { folderPath, NAMED_ROLES } from "./imap.ts";
import type { Place } from "./rules.ts";

// A person's matters (ML48 ML49): what their mail may be about, each with what it takes in their words. Every chat of
// theirs is one from the start; one with no chat is only a sentence. Which folder takes a matter's mail is said for each
// mailbox by its list (ML73), and so is where every other mail rests (ML51).

/** What a folder the Hub makes may be called: no sign any host uses to put one folder in another, and nothing a post would lose. */
export const FOLDER_NAME = /^[^\\/|.*%"&<>`~_#[\]\x00-\x1f]{1,40}$/;

export interface Matter { /** Its row, once the person said anything about it. */ id: number | null; chat: number | null; /** Its chat's name, or its folder's when it has no chat. */ name: string; /** What its chat was made for. */ about: string; takes: string; /** Its folder in the mailbox asked about. */ folder: string | null }

/**
 * The person's matters, with the folder each has in this mailbox: their open chats but General and the Mail chat, by the
 * name the household calls them, then those with no chat. They are the same in the same order whichever mailbox is asked about.
 */
export async function mattersOf(sql: SQL, person: number, mailbox: number | null): Promise<Matter[]> {
  const rows = await sql`select c.id, t.id as matter, c.name, c.general, c.platform, p.name as person_name, coalesce(l.folder, t.folder) as folder, coalesce(t.takes, '') as takes,
                            coalesce((select m.text from messages m where m.chat = c.id and m.kind = 'brief' order by m.id limit 1), (select m.text from messages m where m.chat = c.id and m.kind = 'person' order by m.id limit 1), '') as about
                          from chats c join people p on p.id = c.person left join mail_matters t on t.chat = c.id and t.person = c.person left join mail_lists l on l.matter = t.id and l.mailbox = ${mailbox}::bigint
                          where c.person = ${person} and c.state = 'open' and c.gone_at is null and not c.general
                            and c.id not in (select chat from mail_people where person = ${person} and chat is not null) order by c.id` as { id: number; matter: number | null; name: string; general: boolean; platform: string; person_name: string; about: string; takes: string; folder: string | null }[];
  const alone = await sql`select t.id, t.takes, coalesce(l.folder, t.folder) as folder, coalesce(l.folder, t.folder, (select folder from mail_lists where matter = t.id order by id limit 1)) as name
                          from mail_matters t left join mail_lists l on l.matter = t.id and l.mailbox = ${mailbox}::bigint where t.person = ${person} and t.chat is null order by t.id` as { id: number; folder: string | null; name: string; takes: string }[];
  return [
    ...rows.map((c): Matter => ({ id: c.matter === null ? null : Number(c.matter), chat: Number(c.id), name: householdName(c, c.person_name), about: c.about.replace(/\s+/g, " ").slice(0, 1_000), takes: c.takes, folder: c.folder })),
    ...alone.map((t): Matter => ({ id: Number(t.id), chat: null, name: t.name, about: "", takes: t.takes, folder: t.folder })),
  ];
}
/** The matter an answer names, while it is there. */
export const matterOf = (all: Matter[], a: { chat: number | null; matter: number | null }): Matter | undefined => a.chat !== null ? all.find((m) => m.chat === a.chat) : a.matter !== null ? all.find((m) => m.id === a.matter) : undefined;

/** Which folder names are its host's own, since it empties some of those: by what the host says, and by name, as it may have two of a kind and mark one. */
export async function hostsOwn(sql: SQL, mailbox: number | null): Promise<(name: string) => boolean> {
  const own = new Set(["inbox", "outbox", "all mail", "starred", "important", ...Object.keys(NAMED_ROLES), ...(await sql`select lower(name) as name from mail_folders where mailbox = ${mailbox}::bigint and role is not null` as { name: string }[]).map((f) => f.name)]);
  return (name) => own.has(name.toLowerCase());
}

/** The kinds of mail a list has a folder for beside the matters', in the order it shows them. All that no row takes goes where the last does. */
export const KINDS = ["newsletters", "receipts", "seen"] as const;
export type Kind = (typeof KINDS)[number];
export interface ListRow { id: number; folder: string; matter: number | null; kind: Kind | null }
/** A mailbox's list as a person reads it: from A to Z, and the kinds last. */
export async function listOf(sql: SQL, mailbox: number): Promise<ListRow[]> {
  const rows = (await sql`select id, folder, matter, kind from mail_lists where mailbox = ${mailbox} order by lower(folder), id` as ListRow[]).map((r) => ({ ...r, id: Number(r.id), matter: r.matter === null ? null : Number(r.matter) }));
  return [...rows.filter((r) => r.kind === null), ...KINDS.flatMap((k) => rows.filter((r) => r.kind === k))];
}

/** All that says where a mailbox's mail goes: its folders and its list. */
export interface Filing { prefix: string; there: { path: string; name: string; role: string | null }[]; rows: ListRow[] }
export const filingOf = async (sql: SQL, box: Pick<Mailbox, "id" | "prefix">): Promise<Filing> =>
  ({ prefix: box.prefix, there: await sql`select path, name, role from mail_folders where mailbox = ${box.id}` as Filing["there"], rows: await listOf(sql, box.id) });

type Placed = Pick<MailRow, "place" | "place_matter" | "place_folder">;
/** Where a mail goes: the folder that is there, or the one to make with its first mail. */
export function folderOf(f: Filing, m: Placed): { path: string; name: string; missing: boolean } | null {
  // The host's own junk folder stands for ours.
  if (m.place === "junk") { const own = f.there.find((x) => x.role === "spam"); return own ? { ...own, missing: false } : null; }
  const row = f.rows.find((r) => m.place === "matter" ? r.matter !== null && r.matter === Number(m.place_matter) : r.kind === m.place);
  // A name only another host gives a folder is none to make here.
  for (const name of [row?.folder ?? (m.place === "matter" ? m.place_folder : null), f.rows.find((r) => r.kind === "seen")?.folder, line("mailPlaceSeen")]) {
    const at = name && f.there.find((x) => x.name.toLowerCase() === name.toLowerCase() && x.role === null);
    if (at) return { path: at.path, name: at.name, missing: false };
    if (name && FOLDER_NAME.test(name)) return { path: f.prefix + folderPath(name), name, missing: true };
  }
  return null;
}
/** The same as a person reads it. */
export const placeWords = (f: Filing, m: Placed): string => m.place === "junk" ? line("mailPlaceJunk") : folderOf(f, m)!.name;

/** What goes in a folder of a list: a matter's mail, a kind of the other mail, or nothing. */
export type Goes = { matter: number } | { kind: Kind } | null;
/** Gives a row of a list what goes in it. Each has 1 folder in a mailbox, so the row that had it before is left with nothing. */
export async function giveRow(tx: SQL, mailbox: number, row: number, goes: Goes): Promise<void> {
  const matter = goes && "matter" in goes ? goes.matter : null, kind = goes && "kind" in goes ? goes.kind : null;
  await tx`update mail_lists set matter = null, kind = null where mailbox = ${mailbox} and id <> ${row} and (matter = ${matter} or kind = ${kind})`;
  await tx`update mail_lists set matter = ${matter}, kind = ${kind} where mailbox = ${mailbox} and id = ${row}`;
}
/** Puts a folder on a list, or uses its row there that has nothing yet; false when it is there and would have nothing. */
export async function addRow(tx: SQL, mailbox: number, folder: string, goes: Goes): Promise<boolean> {
  const there = (await listOf(tx, mailbox)).filter((r) => r.folder.toLowerCase() === folder.toLowerCase());
  if (there.length && !goes) return false;
  const free = there.find((r) => r.matter === null && r.kind === null)?.id ?? Number((await tx`insert into mail_lists (mailbox, folder) values (${mailbox}, ${folder}) returning id` as { id: number }[])[0]!.id);
  await giveRow(tx, mailbox, free, goes);
  return true;
}
/** Forgets the matters with no chat that no list has any more. */
export const dropAlone = async (sql: SQL, person: number): Promise<void> => { await sql`delete from mail_matters t where person = ${person} and chat is null and folder is null and not exists (select 1 from mail_lists l where l.matter = t.id)`; };

/** A folder's name as a mailbox's list may have it, as its host writes it when it is there; null for one it may not have. */
export async function mayList(sql: SQL, mailbox: number | null, name: string): Promise<string | null> {
  if ((await hostsOwn(sql, mailbox))(name)) return null;
  const [there] = await sql`select name from mail_folders where mailbox = ${mailbox}::bigint and role is null and lower(name) = lower(${name})` as { name: string }[];
  return there?.name ?? (FOLDER_NAME.test(name) ? name : null);
}

/** The mailboxes a person means: the one they have, or the one they name, or all of them. */
function boxesNamed(boxes: Mailbox[], name: string): Mailbox[] | null {
  if (!name) return boxes.length > 1 ? null : boxes;
  const named = name.toLowerCase() === "all" ? boxes : boxes.filter((b) => b.addresses.includes(name.toLowerCase()));
  return named.length ? named : null;
}
const whichBox = (boxes: Mailbox[]): Line => line("mailAskWhichBox", { mailboxes: boxes.map((b) => b.addresses[0]!).join(", ") });

/** Sets what a person said of a matter, by its chat, or by its folder when it has none, and leaves the rest of it; gives why not. */
export async function setMatter(tx: SQL, person: number, all: Mailbox[], a: { chat: string; folder: string; takes: string; mailbox: string }): Promise<Line | null> {
  if (!a.folder && (!a.chat || !a.takes)) return line("mailAskWhat");
  const boxes = boxesNamed(all, a.mailbox), matters = await mattersOf(tx, person, null);
  let id: number;
  if (a.chat) {
    const chat = matters.find((c) => c.chat !== null && c.name.toLowerCase() === a.chat.toLowerCase());
    if (!chat) return line("mailAskNoChat", { chats: matters.filter((c) => c.chat !== null).map((c) => c.name).join(", ") });
    if (a.folder && !boxes) return whichBox(all);
    id = await chatMatter(tx, person, chat.chat!);
  } else {
    const there = (await inFolder(tx, person, a.folder)).find((m) => m.chat === null);
    if (!there && !a.takes) return line("mailTakesNeeded");
    if (!boxes && !(there && a.takes)) return whichBox(all);
    id = there?.id ?? Number((await tx`insert into mail_matters (person) values (${person}) returning id` as { id: number }[])[0]!.id);
  }
  if (a.takes) await tx`update mail_matters set takes = ${a.takes} where id = ${id}`;
  if (!a.folder || !boxes) return null;
  if (!boxes.length) {
    const folder = await mayList(tx, null, a.folder);
    if (folder) await tx`update mail_matters set folder = ${folder} where id = ${id}`;
    return folder ? null : line("mailBadFolder");
  }
  for (const b of boxes) {
    const folder = await mayList(tx, b.id, a.folder);
    if (!folder) return line("mailBadFolder");
    // Its folder is changed, not left behind on the list with nothing.
    await tx`delete from mail_lists where mailbox = ${b.id} and matter = ${id}`;
    await addRow(tx, b.id, folder, { matter: id });
  }
  return null;
}
/** The row of a chat's matter, made when nothing was said of it yet. */
export const chatMatter = async (tx: SQL, person: number, chat: number): Promise<number> =>
  Number((await tx`insert into mail_matters (person, chat) values (${person}, ${chat}) on conflict (person, chat) do update set chat = excluded.chat returning id` as { id: number }[])[0]!.id);
/** The matters that have this folder, in any mailbox. */
const inFolder = async (sql: SQL, person: number, folder: string): Promise<{ id: number; chat: number | null }[]> =>
  (await sql`select t.id, t.chat from mail_matters t where t.person = ${person} and (lower(t.folder) = lower(${folder}) or exists (select 1 from mail_lists l where l.matter = t.id and lower(l.folder) = lower(${folder}))) order by t.chat is not null, t.id` as { id: number; chat: number | null }[]).map((m) => ({ ...m, id: Number(m.id) }));

/** Forgets a matter's folder in the mailbox named, or with none named all that was said of it: its chat is one again by what it was made for alone. Its folder and the mail in it stay as they are. Gives why not. */
export async function dropMatter(tx: SQL, person: number, all: Mailbox[], a: { chat: string; folder: string; mailbox: string }): Promise<Line | null> {
  const id = a.chat ? (await mattersOf(tx, person, null)).find((m) => m.chat !== null && m.name.toLowerCase() === a.chat.toLowerCase())?.id : (await inFolder(tx, person, a.folder))[0]?.id;
  if (!id) return line("mailAskNoWords");
  const boxes = a.mailbox ? boxesNamed(all, a.mailbox) : all;
  if (!boxes) return whichBox(all);
  await tx`delete from mail_lists where matter = ${id} and mailbox = any(${tx.array(boxes.map((b) => b.id), "bigint")})`;
  if (!a.mailbox) await tx`delete from mail_matters where id = ${id}`;
  await dropAlone(tx, person);
  return null;
}

/** What the person said of their matters, for their agent. */
export async function takesText(sql: SQL, person: number, boxes: Mailbox[]): Promise<string> {
  const said = (await mattersOf(sql, person, null)).filter((m) => m.id !== null);
  const rows = await sql`select l.matter, l.folder, b.addresses from mail_lists l join mailboxes b on b.id = l.mailbox where b.person = ${person} and l.matter is not null order by b.id` as { matter: number; folder: string; addresses: string[] }[];
  const rests = (m: Matter) => m.folder ? [line("mailTakesFolder", { folder: m.folder })] : rows.filter((r) => Number(r.matter) === m.id).map((r) => boxes.length > 1 ? line("mailTakesFolderIn", { folder: r.folder, mailbox: r.addresses[0]! }) : line("mailTakesFolder", { folder: r.folder }));
  const words = (m: Matter) => [...(m.takes ? [line("mailTakes", { takes: m.takes })] : []), ...(m.chat === null ? [line("mailTakesNoChat")] : []), ...(rests(m).length ? rests(m) : [line("mailTakesOff")])].join(" ");
  const out = said.filter((m) => m.takes || rests(m).length).map((m) => line("mailTakesOne", { chat: m.name, says: words(m) }));
  return out.length ? out.join("\n") : line("mailTakesNone");
}

/** The folders a person may name for a mail: those on the mailbox's list, and every other one its host does not use itself. */
const foldersOf = async (sql: SQL, box: Pick<Mailbox, "id">): Promise<string[]> => (await sql`select folder as name from mail_lists where mailbox = ${box.id} union select name from mail_folders where mailbox = ${box.id} and role is null order by 1` as { name: string }[]).map((f) => f.name);

/** The place a person names. */
export async function placeNamed(sql: SQL, box: Mailbox, name: string): Promise<{ place: Place; folder: string | null } | undefined> {
  const is = (n: string) => n.toLowerCase() === name.toLowerCase();
  if (is(line("mailPlaceJunk"))) return { place: "junk", folder: null };
  const folder = (await foldersOf(sql, box)).find(is);
  return folder === undefined ? undefined : { place: "matter", folder };
}
export const placeNames = async (sql: SQL, box: Mailbox): Promise<string[]> => [...await foldersOf(sql, box), line("mailPlaceJunk")];
