import type { SQL } from "bun";
import { existsSync, mkdirSync, readFileSync, rmSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import { linkFree, personFolder, writeInHome, type Home } from "../home.ts";
import { line, type Line } from "../text/catalog.ts";
import { boxName, type MailDeps, type Mailbox } from "./boxes.ts";
import { sizeWords } from "./content.ts";
import { MailError, type Folder, type Imap, type Numbered } from "./imap.ts";

// The copy of a whole mailbox made once, before the Hub first moves anything in it (ML52): each mail as a plain .eml
// file, and a list that says where it lay, its labels and its marks. It lies in the person's private folder beside their
// vault, which no backup takes, and any mail program can read it without the Hub.

export interface SaveRow { id: number; person: number; mailbox: number | null; name: string; folder: string; mails: number; bytes: number; done_at: Date | null }

/** A line of the list. `path`, `validity` and `uid` are the host's own names for the mail, so a copy that stopped goes on. */
interface Saved extends Numbered { file: string; folder: string; labels: string[]; read: boolean; flagged: boolean; flags: string[]; arrived: string; bytes: number; uid: number }

const LIST = "list.jsonl";
/** How many mails are saved before the loop looks for new mail again. */
const SOME = 50;

/** The folders that hold every mail once: on Gmail, where a folder is a label, All Mail with spam and trash. */
function holding(all: Folder[]): Folder[] {
  const open = all.filter((f) => f.opens && f.role !== "view");
  return open.some((f) => f.role === "all") ? open.filter((f) => ["all", "spam", "trash"].includes(f.role ?? "")) : open;
}

export async function sizeOf(imap: Imap): Promise<{ mails: number; bytes: number }> {
  const all = { mails: 0, bytes: 0 };
  for (const f of holding(await imap.folders())) { const s = await imap.sizes(f.path); all.mails += s.mails; all.bytes += s.bytes; }
  return all;
}

const rowOf = async (sql: SQL, box: number): Promise<SaveRow | null> => (await sql`select * from mail_saves where mailbox = ${box}` as SaveRow[])[0] ?? null;

/** What the list holds. A last line that broke off with the Hub is none, and is ended so the next one stands alone. */
function listOf(home: Home, folder: string): Saved[] {
  const file = join(folder, LIST);
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  if (text && !text.endsWith("\n")) writeInHome(home, file, "\n", { append: true });
  return text.split("\n").flatMap((l) => { try { return [JSON.parse(l) as Saved]; } catch { return []; } });
}
const nameOf = (m: Numbered & { uid: number }): string => `${m.path}\n${m.validity}\n${m.uid}`;

/**
 * Saves the next mails of a mailbox. Null while it goes on, and once every mail its host counts is there; else why it
 * cannot be whole. A host out of reach is thrown, and the copy goes on once it is back.
 */
export async function saveSome(d: MailDeps, box: Mailbox, imap: Imap): Promise<Line | null> {
  const { sql, home } = d;
  try {
    let row = await rowOf(sql, box.id);
    if (!row) {
      const folder = join(personFolder(home, box.person), "mail", `${boxName(box).replace(/[^a-z0-9@._-]/g, "_")}-${box.id}`);
      row = (await sql`insert into mail_saves (person, mailbox, name, folder, started_at) values (${box.person}, ${box.id}, ${boxName(box)}, ${folder}, ${d.clock.now()}) returning *` as SaveRow[])[0]!;
    }
    const { folder } = row;
    if (linkFree(home.root, folder) === "refused") return line("mailSaveNotWritten", { reason: "EPERM" });
    mkdirSync(join(folder, "mails"), { recursive: true, mode: 0o700 });
    const list = listOf(home, folder);
    let last = Number(/(\d+)\.eml$/.exec(list.at(-1)?.file ?? "")?.[1] ?? 0);
    const had = new Map(list.map((m) => [nameOf(m), m]));
    if (!list.length) {
      // With a tenth to spare for the list and the disk's own share of so many files.
      const { bytes } = await sizeOf(imap), disk = statfsSync(folder), free = Number(disk.bavail) * Number(disk.bsize);
      if (free < bytes * 1.1) return line("mailSaveNoRoom", { size: sizeWords(bytes), free: sizeWords(free) });
    }
    let saved = 0;
    const whole: Saved[] = [];
    for (const f of holding(await imap.folders())) {
      const at: Numbered = { path: f.path, validity: (await imap.state(f.path)).validity };
      const uids = await imap.uids(at);
      if (!uids) return null;
      for (const uid of uids) {
        const known = had.get(nameOf({ ...at, uid }));
        if (known) { whole.push(known); continue; }
        if (saved >= SOME) return null;
        const m = await imap.whole({ ...at, uid });
        // Gone since it was listed, or not given: the count below tells which.
        if (!m) continue;
        const marks = m.flags.map((x) => x.toLowerCase());
        const one: Saved = { file: `mails/${String(++last).padStart(6, "0")}.eml`, folder: f.name, labels: m.labels, read: marks.includes("\\seen"), flagged: marks.includes("\\flagged"), flags: m.flags, arrived: m.at, bytes: m.raw.length, uid, ...at };
        writeInHome(home, join(folder, one.file), m.raw, { mode: 0o600 });
        // Only now is it saved: a file with no line is written over.
        writeInHome(home, join(folder, LIST), `${JSON.stringify(one)}\n`, { append: true });
        whole.push(one);
        saved++;
      }
    }
    // Each folder is counted again at its host, and each file read back from the disk by its size.
    const there = await sizeOf(imap);
    const good = whole.filter((m) => statSync(join(folder, m.file), { throwIfNoEntry: false })?.size === m.bytes);
    if (good.length !== there.mails) return saved && good.length === whole.length ? null : line("mailSaveCounts", { n: there.mails, saved: good.length });
    await sql.begin(async (tx) => {
      await tx`update mail_saves set done_at = ${d.clock.now()}, mails = ${good.length}, bytes = ${good.reduce((n, m) => n + m.bytes, 0)} where id = ${row.id}`;
      await tx`update mailboxes set saves = 'done' where id = ${box.id}`;
    });
    return null;
  } catch (e) {
    if (e instanceof MailError) { if (e.trouble !== "no") throw e; return line("mailSaveHost", { reason: e.message }); }
    const code = (e as { code?: unknown }).code;
    if (typeof code !== "string" || !/^E[A-Z]+$/.test(code)) throw e;
    return line("mailSaveNotWritten", { reason: code });
  }
}

/** Its person wants no copy: one that was begun goes. */
export async function noSave(d: MailDeps, box: Mailbox): Promise<void> {
  const row = await rowOf(d.sql, box.id);
  if (row) await deleteSave(d, row);
  await d.sql`update mailboxes set saves = 'no' where id = ${box.id}`;
}

export const savesOf = async (sql: SQL, person: number): Promise<SaveRow[]> => (await sql`select * from mail_saves where person = ${person} order by id` as SaveRow[]).map((r) => ({ ...r, id: Number(r.id), bytes: Number(r.bytes) }));

/** Deletes a copy from the disk, then what the Hub knows of it. */
export async function deleteSave(d: { sql: SQL; home: Home }, row: SaveRow): Promise<void> {
  if (linkFree(d.home.root, row.folder) === "ok") rmSync(row.folder, { recursive: true, force: true });
  await d.sql`delete from mail_saves where id = ${row.id}`;
}
