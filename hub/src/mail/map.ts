import type { SQL } from "bun";
import { householdName } from "../chat/names.ts";
import { line, type Line } from "../text/catalog.ts";
import type { MailDeps, Mailbox } from "./boxes.ts";
import { folderPath } from "./imap.ts";

// A person's own map of their mail (ML48 to ML51): the folders they want, each with the chat it belongs to and what it
// takes, in their words. It is one map for all their mailboxes and stands before any is connected. The reader judges by
// it; code holds a chat closed to reports out of the reader's reach, and finds each folder in each mailbox.

/** What a folder may be called: no sign any host uses to put one folder in another, and nothing a post would lose. */
export const FOLDER_NAME = /^[^\\/|.*%"&<>`~_#[\]\x00-\x1f]{1,40}$/;

export interface Entry { folder: string | null; chat: number | null; takes: string; /** The one that takes what fits nowhere else: a host's own archive where it has one (ML51). */ archive: boolean; /** Its chat gets no report by itself (ML50). */ closed: boolean }

export async function mapOf(sql: SQL, person: number): Promise<Entry[]> {
  return (await sql`select folder, chat, takes, archive, closed from mail_map where person = ${person} and (folder is not null or chat is not null) order by id` as Entry[]).map((e) => ({ ...e, chat: e.chat === null ? null : Number(e.chat) }));
}

/** A folder a mailbox has, or one of the person's map that it gets with its first mail; `name` as the person calls it. */
export interface Place { path: string; name: string; role: string | null; missing: boolean; entry: Entry | null }

/** What finding a folder needs to know of its mailbox. */
export type Box = Pick<Mailbox, "id" | "person" | "prefix">;

/** A mailbox's folders with the map's, each once, the map's first. */
export async function foldersOf(sql: SQL, box: Box): Promise<Place[]> {
  const there = await sql`select path, name, role from mail_folders where mailbox = ${box.id} order by path` as { path: string; name: string; role: string | null }[];
  const out: Place[] = [];
  for (const entry of await mapOf(sql, box.person)) {
    if (!entry.folder) continue;
    const named = there.find((f) => f.name.toLowerCase() === entry.folder!.toLowerCase());
    // On Gmail the archive is All Mail: a mail leaves the inbox and is there already.
    const at = (entry.archive ? there.find((f) => f.role === "all") : undefined) ?? named ?? (entry.archive ? there.find((f) => f.role === "archive") : undefined);
    if (at && !mayHold(at.role)) continue;
    const path = at?.path ?? box.prefix + folderPath(entry.folder);
    if (!out.some((f) => f.path === path)) out.push({ path, name: entry.folder, role: at?.role ?? null, missing: !at, entry });
  }
  return [...out, ...there.filter((f) => !out.some((x) => x.path === f.path)).map((f) => ({ ...f, missing: false, entry: null }))];
}

/** Whether mail may be filed there: not in a folder its host keeps for something else. */
export const mayHold = (role: string | null): boolean => role === null || role === "archive" || role === "all";

export const folderName = async (sql: SQL, box: Box, path: string): Promise<string | null> => (await foldersOf(sql, box)).find((f) => f.path === path)?.name ?? null;

/** What the map says of a folder, for the reader and for the person's agent; `chat` names its chat. */
export const entryWords = (e: Entry | null, chat: string | null): Line[] => !e ? [] : [
  ...(chat ? [line(e.closed ? "mailMapClosed" : "mailMapChat", { chat })] : e.folder ? [line("mailMapNoChat")] : []),
  ...(e.takes ? [line("mailMapTakes", { takes: e.takes })] : []), ...(e.archive ? [line("mailMapArchive")] : []),
];

/** The person's open chats that may handle a matter, by the name the household calls them: all but General and the Mail chat. */
export async function matterChats(sql: SQL, person: number): Promise<{ id: number; name: string; about: string }[]> {
  const rows = await sql`select c.id, c.name, c.general, c.platform, p.name as person_name,
                            coalesce((select m.text from messages m where m.chat = c.id and m.kind = 'brief' order by m.id limit 1), (select m.text from messages m where m.chat = c.id and m.kind = 'person' order by m.id limit 1), '') as about
                          from chats c join people p on p.id = c.person where c.person = ${person} and c.state = 'open' and c.gone_at is null and not c.general
                            and c.id is distinct from (select chat from mail_people where person = ${person}) order by c.id` as { id: number; name: string; general: boolean; platform: string; person_name: string; about: string }[];
  return rows.map((c) => ({ id: Number(c.id), name: householdName(c, c.person_name), about: c.about.replace(/\s+/g, " ").slice(0, 1_000) }));
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The map as the agent reads it. */
export async function mapText(sql: SQL, person: number): Promise<string> {
  const chats = await matterChats(sql, person);
  const said = (await mapOf(sql, person)).map((e) => {
    const chat = e.chat === null ? null : chats.find((c) => c.id === e.chat)?.name ?? line("mailMapChatGone");
    return [e.folder ? line("mailMapFolder", { folder: e.folder }) : line("mailMapOnlyChat"), ...entryWords(e, chat)].join(" ");
  });
  return said.length ? said.join("\n") : line("mailMapNone");
}

/** Sets one entry whole, by its folder, or by its chat when it has none; gives why not. */
export async function setPlace(d: Pick<MailDeps, "sql">, person: number, a: { folder: string; chat: string; takes: string; archive: boolean; closed: boolean }): Promise<Line | null> {
  const chats = await matterChats(d.sql, person);
  const chat = a.chat ? chats.find((c) => same(c.name, a.chat)) : null;
  if (chat === undefined) return line("mailAskNoChat", { chats: chats.map((c) => c.name).join(", ") });
  if (!a.folder && !chat) return line("mailAskWhat");
  if (a.folder && !FOLDER_NAME.test(a.folder)) return line("mailBadFolder");
  if (a.closed && !chat) return line("mailMapClosedWhich");
  await d.sql.begin(async (tx) => {
    await tx`delete from mail_map where person = ${person} and (${a.folder ? tx`lower(folder) = lower(${a.folder})` : tx`folder is null and chat = ${chat!.id}`})`;
    await tx`insert into mail_map (person, folder, chat, takes, archive, closed) values (${person}, ${a.folder || null}, ${chat?.id ?? null}, ${a.takes}, ${a.archive}, ${a.closed})`;
  });
  return null;
}

/** Drops an entry; false when there is none like it. The folder itself stays in every mailbox. */
export async function dropPlace(sql: SQL, person: number, folder: string, chat: string): Promise<boolean> {
  const id = chat ? (await matterChats(sql, person)).find((c) => same(c.name, chat))?.id ?? null : null;
  return (await sql`delete from mail_map where person = ${person} and ${folder ? sql`lower(folder) = lower(${folder})` : sql`folder is null and chat = ${id}`} returning id`).length > 0;
}
