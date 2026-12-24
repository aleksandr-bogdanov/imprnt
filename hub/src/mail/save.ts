import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { linkFree, personFolder, writeInHome, type Home } from "../home.ts";
import { line, type Line } from "../text/catalog.ts";
import { boxName, mailboxes, type MailDeps, type Mailbox } from "./boxes.ts";
import { sizeWords } from "./content.ts";
import { MailError, type Folder, type Imap, type Numbered } from "./imap.ts";

// The copy of a whole mailbox made once, before the Hub first moves anything in it (ML52): each mail as a plain .eml
// file, and a list that says where it lay, its labels and its marks. It lies in the person's private folder beside their
// vault, which no backup takes, and any mail program can read it without the Hub.

interface SaveRow { id: number; person: number; mailbox: number | null; name: string; folder: string; mails: number; bytes: number; day_bytes: number; done_at: Date | null }

/** A line of the list. `path`, `validity` and `uid` are the host's own names for the mail, so a copy that stopped goes on. */
interface Saved extends Numbered { file: string; folder: string; labels: string[]; read: boolean; flagged: boolean; flags: string[]; arrived: string; bytes: number; sha256: string; uid: number }

const LIST = "list.jsonl";
/** How many mails are saved before the loop looks for new mail again. */
const SOME = 50;
/** What a copy fetches from Gmail before it waits a day: Google suspends an account that takes 2,500 MB a day by IMAP. */
const GMAIL_DAY_BYTES = 1.5 * 1024 ** 3;
/** On how many tries in a row the connection may break on 1 mail before the copy says that its host does not give it. */
const TRIES = 3;

/** The folders that hold every mail once: on Gmail, where a folder is a label, All Mail with spam and trash. */
function holding(all: Folder[]): Folder[] {
  const open = all.filter((f) => f.opens && f.role !== "view");
  return open.some((f) => f.role === "all") ? open.filter((f) => ["all", "spam", "trash"].includes(f.role ?? "")) : open;
}

/** What a mailbox holds; without the bytes when its host will not say, since that is no reason not to save it. */
async function sizeOf(imap: Imap): Promise<{ mails: number; bytes: number | null }> {
  const all: { mails: number; bytes: number | null } = { mails: 0, bytes: 0 };
  for (const f of holding(await imap.folders())) {
    all.mails += (await imap.state(f.path)).messages;
    if (all.bytes !== null) { const n = await imap.bytesOf(f.path).catch((e) => { if (e instanceof MailError && e.trouble === "no") return null; throw e; }); all.bytes = n === null ? null : all.bytes + n; }
  }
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
/** The list of each copy that goes on, so it is read from the disk once. `mended`: files that did not hold were fetched again already. */
const going = new Map<number, { list: Saved[]; last: number; mended: boolean }>();

/** Has the disk itself hold a file, also when the machine loses its power. */
function onDisk(path: string): void { const f = openSync(path, "r+"); try { fsyncSync(f); } finally { closeSync(f); } }
/** Whether a saved mail is on the disk as it was fetched, by its size and its hash (ML52). */
async function holds(folder: string, m: Saved): Promise<boolean> {
  const file = Bun.file(join(folder, m.file));
  return (await file.exists()) && file.size === m.bytes && createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex") === m.sha256;
}
const nameOf = (m: Numbered & { uid: number }): string => `${m.path}\n${m.validity}\n${m.uid}`;

/**
 * Saves the next mails of a mailbox. Null while it goes on, and once every mail its host counts is there; else why it
 * cannot be whole. A host out of reach is thrown, and the copy goes on once it is back.
 */
export async function saveSome(d: MailDeps, box: Mailbox, imap: Imap): Promise<Line | null> {
  let goes = false;
  try { const why = await some(d, box, imap); goes = why === null; return why; } finally {
    // However it stopped, the next step starts from what the disk holds then.
    const row = goes ? null : await rowOf(d.sql, box.id);
    if (row) going.delete(row.id);
  }
}

async function some(d: MailDeps, box: Mailbox, imap: Imap): Promise<Line | null> {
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
    if (!going.has(row.id)) { const list = listOf(home, folder); going.set(row.id, { list, last: Math.max(0, ...list.map((m) => Number(/(\d+)\.eml$/.exec(m.file)?.[1] ?? 0))), mended: false }); }
    const copy = going.get(row.id)!;
    const had = new Map(copy.list.map((m) => [nameOf(m), m]));
    if (!had.size) {
      // With a tenth to spare for the list and the disk's own share of so many files.
      const { bytes } = await sizeOf(imap), disk = statfsSync(folder), free = Number(disk.bavail) * Number(disk.bsize);
      if (bytes !== null && free < bytes * 1.1) return line("mailSaveNoRoom", { size: sizeWords(bytes), free: sizeWords(free) });
    }
    let saved = 0, there = 0, gone = 0, today = Number(row.day_bytes);
    const whole: Saved[] = [];
    // Written down after each step, however it ends.
    const step = async () => { if (saved) onDisk(join(folder, LIST)); await sql`update mail_saves set day_bytes = ${today}, stuck = null, tries = 0 where id = ${row!.id}`; };
    for (const f of holding(await imap.folders())) {
      const at: Numbered = { path: f.path, validity: (await imap.state(f.path)).validity };
      const uids = await imap.uids(at);
      if (!uids) return null;
      there += uids.length;
      for (const uid of uids) {
        const known = had.get(nameOf({ ...at, uid }));
        if (known) { whole.push(known); continue; }
        if (saved >= SOME) { await step(); return null; }
        if (imap.gmail && today >= GMAIL_DAY_BYTES) {
          today = 0;
          await step();
          await sql`update mailboxes set wait_until = ${new Date(d.clock.now().getTime() + 86_400_000)} where id = ${box.id}`;
          return null;
        }
        const m = await imap.whole({ ...at, uid }).catch(async (e) => {
          if (!(e instanceof MailError) || e.trouble === "no") throw e;
          const name = nameOf({ ...at, uid });
          const [n] = await sql`update mail_saves set tries = case when stuck = ${name} then tries + 1 else 1 end, stuck = ${name}, day_bytes = ${today} where id = ${row!.id} returning tries` as { tries: number }[];
          if (n!.tries < TRIES) throw e;
          await sql`update mail_saves set stuck = null, tries = 0 where id = ${row!.id}`;
          throw new MailError("no", e.message);
        });
        // Gone since it was listed: the next round counts without it.
        if (!m) { gone++; continue; }
        const marks = m.flags.map((x) => x.toLowerCase());
        const one: Saved = { file: `mails/${String(++copy.last).padStart(6, "0")}.eml`, folder: f.name, labels: m.labels, read: marks.includes("\\seen"), flagged: marks.includes("\\flagged"), flags: m.flags, arrived: m.at, bytes: m.raw.length, sha256: createHash("sha256").update(m.raw).digest("hex"), uid, ...at };
        writeInHome(home, join(folder, one.file), m.raw, { mode: 0o600 });
        onDisk(join(folder, one.file));
        // Only now is it saved: a file with no line is written over.
        writeInHome(home, join(folder, LIST), `${JSON.stringify(one)}\n`, { append: true });
        copy.list.push(one);
        whole.push(one);
        saved++;
        today += one.bytes;
      }
    }
    await step();
    // What this step saved is counted at the host once more before the copy is whole.
    if (saved || gone) return null;
    // Each file is read back from the disk. One that does not hold is fetched again, once.
    const bad = new Set<Saved>();
    for (const m of whole) if (!(await holds(folder, m))) bad.add(m);
    if (whole.length !== there || (bad.size && copy.mended)) return line("mailSaveCounts", { n: there, saved: whole.length - bad.size });
    if (bad.size) {
      copy.mended = true;
      copy.list = copy.list.filter((m) => !bad.has(m));
      const fresh = join(folder, `${LIST}.new`);
      writeInHome(home, fresh, copy.list.map((m) => `${JSON.stringify(m)}\n`).join(""), { mode: 0o600 });
      onDisk(fresh);
      renameSync(fresh, join(folder, LIST));
      for (const m of bad) rmSync(join(folder, m.file), { force: true });
      return null;
    }
    going.delete(row.id);
    await sql.begin(async (tx) => {
      await tx`update mail_saves set done_at = ${d.clock.now()}, mails = ${whole.length}, bytes = ${whole.reduce((n, m) => n + m.bytes, 0)} where id = ${row!.id}`;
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

/** Whether a copy its person asked for has a step to take now. */
export const saveDue = (box: Mailbox, now: Date): boolean => box.approved_at !== null && box.saves === "first" && (box.wait_until === null || new Date(box.wait_until) <= now);

/** Its person wants no copy any more: one that was begun goes. */
async function dropSave(d: MailDeps, box: Mailbox): Promise<void> {
  const row = await rowOf(d.sql, box.id);
  if (row) await deleteSave(d, row);
}

export const savesOf = async (sql: SQL, person: number): Promise<SaveRow[]> => (await sql`select * from mail_saves where person = ${person} order by id` as SaveRow[]).map((r) => ({ ...r, id: Number(r.id), bytes: Number(r.bytes) }));

/** Deletes a copy from the disk, then what the Hub knows of it. */
export async function deleteSave(d: { sql: SQL; home: Home }, row: SaveRow): Promise<void> {
  if (linkFree(d.home.root, row.folder) === "ok") rmSync(row.folder, { recursive: true, force: true });
  await d.sql`delete from mail_saves where id = ${row.id}`;
}

/** Switches filing on or off for all of a person's mailboxes, with or without a copy of each before its first move (ML08 ML52). */
export async function setFiling(d: MailDeps, person: number, files: boolean, copy: boolean): Promise<void> {
  for (const box of await mailboxes(d.sql, person)) {
    const saves = box.saves === "done" ? "done" : files && copy ? "first" : "no";
    if (box.saves === "first" && saves === "no") await dropSave(d, box);
    await d.sql`update mailboxes set approved_at = ${files ? box.approved_at ?? d.clock.now() : null}, saves = ${saves}, wait_until = null where id = ${box.id}`;
  }
}
