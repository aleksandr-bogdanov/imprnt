import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { edgeBreaks, findingKey, linksTo, namesRecord, recordsNamedBy, see, type WikiNoteRead } from "../check/findings.ts";
import { cardFile } from "../documents/cards.ts";
import { CoreError, MoveRefused, SplitRefused, type Fewer, type MoveWhy } from "../errors.ts";
import { linkFirst, rewriteLinks, unlink } from "../maintenance/links.ts";
import { wikiLink } from "../notes/links.ts";
import { linksIn, parseNote, valuesOf, withFields } from "../notes/note.ts";
import { heldIn, markTold, noteData, type NoteData } from "../save/facts.ts";
import { readSettings } from "../settings/settings.ts";
import { openVault } from "../vault/locate.ts";
import { sha256, walk } from "../vault/records.ts";
import type { FileWrite } from "../vault/write.ts";
import { holdingBoth, MOVED_TRAILER, writePair } from "./write.ts";
import { isShared, isZoneRecord, toldAt, ZONE_FILES, ZONE_RAW, ZONE_RESERVED, zoneOf, type Zone } from "./zone.ts";

// Core's move command (SZ14 SZ16 SZ32), which the Hub runs after a person's press, never a model: it shares a note
// into the zone, takes a shared note back into the person's own notes, or renames a note, with its raw records and
// files, every link in this vault and the zone updated, and one commit in each repository it touched (SZ17). The whole
// change is planned before either repository is written. Other people's own notes are never edited: they are in other
// vaults, which this command never opens (X36 SZ38).

/** Raw records of these kinds move into the zone only after the person's yes: audio transcripts and chat exports (SZ12). */
export const ASK_FIRST = ["raw/transcripts/", "raw/chats/"];

export interface MoveRequest {
  /** The note's ID. */
  note: string;
  /** `shared`, `own`, or the note's new ID. */
  to: string;
  /** The person's yes for the audio transcripts and chat exports that move with it (SZ12). */
  yes?: boolean;
  /** For a raw record that also feeds private notes: the part the shared note needs, word for word, as the model chose it (SZ34). */
  excerpts?: Record<string, string>;
  /**
   * A note that mixes household and personal facts, split once: its shared half and its own half (SZ30), and the lines
   * of the shared half that tell a fact about another member, which Core marks with who said it and when (SZ37).
   */
  split?: { shared: string; own: string; told?: string[] };
  /** Plan only: what would move, and what still needs a yes or an excerpt; nothing is written. */
  dryRun?: boolean;
  /** The mark both commits carry, the Hub's for the press it runs, so it can tell later whether the move was made (SZ17). */
  mark?: string;
  /** The fingerprint of the note as the person was asked about it: a note changed since moves nothing (AP19). */
  expect?: string;
  now?: Date;
}

export interface MoveAnswer {
  status: "moved" | "plan";
  from: string;
  to: string;
  title: string;
  /** Where it went: into the zone, back into own notes, a rename on the same side, or split as it was shared. */
  kind: "share" | "back" | "rename" | "split";
  commit: string | null;
  zoneCommit: string | null;
  mark: string | null;
  /** The raw records and files that moved with it, by their new paths. */
  records: string[];
  /** Records that move only after the person's yes (SZ12), and records that need an excerpt (SZ34). */
  needsYes: string[];
  needsExcerpt: string[];
}

const refuse = (why: MoveWhy, words: string) => new MoveRefused(why, words);

/** The new ID: into the zone under the same folders, back out of it, or the ID given. */
function targetOf(zone: Zone, from: string, to: string): string {
  if (to === "shared") return isShared(zone, from) ? from : `${zone.id}/${from}`;
  if (to === "own") return isShared(zone, from) ? from.slice(zone.id.length + 1) : from;
  return to;
}

/** A record's path on the other side of the move: a vault path, `raw/` and `files/` to the zone's `_raw/` and `_files/` and back. */
function recordTo(zone: Zone, path: string, into: boolean, now: Date): string {
  if (into) return path.startsWith("raw/") ? `${zone.folder}/${ZONE_RAW}/${path.slice(4)}` : `${zone.folder}/${ZONE_FILES}/${basename(path)}`;
  const rest = path.slice(zone.folder.length + 1);
  if (rest.startsWith(`${ZONE_RAW}/`)) return `raw/${rest.slice(ZONE_RAW.length + 1)}`;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `files/${now.getFullYear()}/${pad(now.getMonth() + 1)}/${basename(rest)}`;
}

/** A link's target for a vault path: `raw/...` as it is, a path in `wiki/` as the ID-like path inside it. */
const linkOf = (p: string) => (p.startsWith("wiki/") ? p.slice(5) : p);

export function move(folder: string, req: MoveRequest): MoveAnswer {
  const vault = openVault(folder);
  const settings = readSettings(vault);
  const zone = zoneOf(vault, settings);
  if (!zone?.rules) throw refuse("no-zone", "This vault has no shared zone with its rules, so there is nowhere to share a note. The Hub joins a vault to the zone.");
  // The zone is held with the vault from the first read to the last write (SZ17).
  return holdingBoth(vault, zone, () => planAndMove(vault, zone, settings.person, req));
}

function planAndMove(vault: string, zone: Zone, person: string | undefined, req: MoveRequest): MoveAnswer {
  const now = req.now ?? new Date();
  const base = see(vault, now);
  const notes = new Map(base.notes.map((n) => [n.id, n]));
  const n = notes.get(req.note);
  if (!n) throw new CoreError("NOT_FOUND", `No note has the ID ${req.note}. Nothing was moved.`);
  const id = n.id;
  // Read under the hold: the note as it is now is the one the person said yes to, or nothing moves (AP19).
  if (req.expect !== undefined && sha256(Buffer.from(n.text, "utf8")) !== req.expect) throw new CoreError("NOTE_CHANGED", `${n.title ?? n.id} changed since the person was asked. Nothing was moved.`);
  const to = targetOf(zone, n.id, req.to);
  const shared = (id: string) => isShared(zone, id);
  const into = !shared(n.id) && shared(to);
  const back = shared(n.id) && !shared(to);
  const kind: MoveAnswer["kind"] = req.split ? "split" : into ? "share" : back ? "back" : "rename";
  if (req.split && !into) throw refuse("split-not-shared", "A note is split only as it is shared: its household half goes to the zone.");
  if (to === n.id) throw refuse("there", `${n.id} is there already. Nothing was moved.`);
  destinationFree(vault, zone, notes, to);
  const title = n.title ?? basename(n.id);
  const answer: MoveAnswer = { status: "plan", from: n.id, to, title, kind, commit: null, zoneCommit: null, mark: null, records: [], needsYes: [], needsExcerpt: [] };
  if (req.split) splitChecked(n.text, req.split, to);

  const writes: FileWrite[] = [];
  // What goes to the new place, and for a split what stays at the old one.
  // Both halves are the model's text, so each keeps a stamp only where a note held it on that line (SZ37).
  const held = heldIn(() => [...notes.values()].map((o) => o.text));
  let moved = req.split ? toldMarked(req.split.shared, req.split.told ?? [], person, now, n.text, held) : n.text;
  const stays = req.split ? toldMarked(req.split.own, [], person, now, n.text, held) : null;
  const records = new Map<string, string>();
  if (into || back) planRecords();
  if (n.fields.type === "document") planCardFile();
  if (req.dryRun) return answer;
  if (answer.needsYes.length) throw refuse("needs-yes", `${answer.needsYes.map((p) => basename(p)).join(", ")} moves only after the person's yes. Nothing was moved.`);
  if (answer.needsExcerpt.length) throw refuse("needs-excerpt", `${answer.needsExcerpt.map((p) => basename(p)).join(", ")} also feeds private notes: give the excerpt the shared note needs. Nothing was moved.`);

  // Every link to the note follows it, by its ID or a bare name that stands for it; a shared note never links a private
  // one, so a shared note that linked a note taken back names it in plain words (SZ14 SZ16 SZ32 SZ38).
  const isIt = linksTo(notes.keys(), id);
  const follow = (text: string) => rewriteLinks(text, (t) => (isIt(t) ? to : null));
  const texts = new Map<string, string>();
  if (!req.split) {
    for (const o of base.notes) {
      if (o.id === n.id) continue;
      const next = back && shared(o.id) ? unlink(o.text, isIt, title) : follow(o.text);
      if (next !== o.text) texts.set(o.id, next);
    }
    moved = follow(moved);
  }
  // A note shared later turns the plain name a shared note gave it into a link again, from the link it kept (SZ36 VC27).
  if (into) {
    for (const target of new Set(linksIn(moved))) {
      const s = notes.get(target);
      if (!s || !shared(s.id) || linksIn(texts.get(s.id) ?? s.text).includes(to)) continue;
      const text = texts.get(s.id) ?? s.text;
      const at = parseNote(text).bodyAt;
      // The name as the shared note wrote it, in whatever case, made the link's words.
      const said = text.slice(at).match(new RegExp(`(?<![\\p{L}\\p{N}_])${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "iu"))?.[0] ?? title;
      const next = text.slice(0, at) + linkFirst(text.slice(at), said, to);
      if (next !== text) texts.set(s.id, next);
    }
  }
  writes.push({ path: `wiki/${to}.md`, bytes: moved }, { path: n.path, bytes: stays });
  for (const [id, text] of texts) writes.push({ path: notes.get(id)!.path, bytes: text });

  // The move leaves no broken link or record and no shared note it writes that links a private note (SZ10 SZ12).
  const old = new Set(base.findings.map(findingKey));
  const after = see(vault, now, writes);
  const touched = new Set([to, ...texts.keys()]);
  const fresh = [
    ...edgeBreaks(zone, after, touched, base),
    ...after.findings.filter((f) => !old.has(findingKey(f)) && ["broken-link", "source-gone", "shared-private-record"].includes(f.kind)),
  ];
  if (fresh.length) throw refuse("links", `${fresh.map((f) => f.words).join(" ")} Share those notes too, or name them in plain words. Nothing was moved.`);

  const verb = { share: "Shared", back: "Took back", rename: "Renamed", split: "Split and shared" }[kind];
  const r = writePair(vault, zone, writes, `${verb} ${title}\n\n${MOVED_TRAILER}: ${n.id} ${to}`, person, req.mark);
  return { ...answer, status: "moved", commit: r.commit, zoneCommit: r.zone, mark: r.mark };

  /**
   * The note's raw records move with it when no note left on the side it leaves may use them: a note that cannot be
   * parsed there may, and so may one that cannot be read, so sharing such a record is refused. A record other private notes use stays private and a dated excerpt
   * goes to the zone; one other shared notes use stays shared, and the note taken back keeps naming it (SZ12 SZ16 SZ34).
   */
  function planRecords(): void {
    const kept = new Set([...walk(vault, "raw"), ...walk(vault, "files"), ...walk(vault, `${zone.folder}/${ZONE_RAW}`), ...walk(vault, `${zone.folder}/${ZONE_FILES}`)]);
    const pathOf = (named: string) => {
      const p = isZoneRecord(zone, named) ? `wiki/${named}` : named;
      return kept.has(p) ? p : [...kept].find((k) => k.replace(/\.[^./]*$/, "") === p) ?? null;
    };
    const leaving = (id: string) => (into ? !shared(id) : shared(id));
    const blind = base.unreadable.some((u) => u === "wiki" || (u.startsWith("wiki/") && (into ? !u.startsWith(`${zone.folder}/`) : u.startsWith(`${zone.folder}/`))));
    for (const r of recordsNamedBy(parseNote(moved))) {
      const path = pathOf(r);
      if (!path || (into ? path.startsWith("wiki/") : !path.startsWith(`${zone.folder}/`))) continue;
      const uses = (text: string | null) => !!text && namesRecord(zone, text, path);
      const used = uses(stays) || base.notes.some((o) => o.id !== id && leaving(o.id) && uses(o.text));
      if (back) {
        if (!used && !blind) moveRecord(r, path);
        continue;
      }
      if (blind) throw refuse("unreadable", `Some of your own notes cannot be read, and one of them may use ${basename(path)}. Nothing was moved.`);
      if (!used) {
        if (ASK_FIRST.some((p) => path.startsWith(p)) && !req.yes) answer.needsYes.push(path);
        else moveRecord(r, path);
        continue;
      }
      // A dated excerpt of the part the shared note needs goes to the zone; the whole record stays private (SZ34).
      const part = req.excerpts?.[path] ?? req.excerpts?.[r];
      if (part === undefined) { answer.needsExcerpt.push(path); continue; }
      if (!part.trim() || !readFileSync(join(vault, path), "utf8").includes(part)) throw refuse("excerpt", `The excerpt of ${basename(path)} is not word for word in it. Nothing was moved.`);
      // Its name carries a fingerprint of its words, so two excerpts of one record on one day never take one name.
      const excerpt = `${zone.folder}/${ZONE_RAW}/excerpts/${toldAt(now).slice(0, 10)}-${basename(path).replace(/\.[^.]*$/, "")}-${sha256(Buffer.from(part, "utf8")).slice(0, 8)}.md`;
      writes.push({ path: excerpt, bytes: part });
      records.set(r, linkOf(excerpt));
      answer.records.push(linkOf(excerpt));
    }
    moved = withRecords(moved, records);
  }

  function moveRecord(named: string, path: string): void {
    const dest = recordTo(zone, path, into, now);
    writes.push({ path: dest, bytes: readFileSync(join(vault, path)) }, { path, bytes: null });
    records.set(named, linkOf(dest));
    answer.records.push(linkOf(dest));
  }

  /** A card's original moves with it: beside the card when evergreen, else into or out of the zone's `_files/` (SZ12 DC26). */
  function planCardFile(): void {
    const f = cardFile(parseNote(moved));
    if (!f || !existsSync(join(vault, f.path))) return;
    const beside = f.path.startsWith(`wiki/${n!.id}.`);
    const filesStore = f.path.startsWith("files/") || f.path.startsWith(`${zone.folder}/${ZONE_FILES}/`);
    const dest = beside ? `wiki/${to}${f.path.slice(`wiki/${n!.id}`.length)}` : filesStore && (into || back) ? recordTo(zone, f.path, into, now) : null;
    if (!dest || dest === f.path) return;
    writes.push({ path: dest, bytes: readFileSync(join(vault, f.path)) }, { path: f.path, bytes: null });
    answer.records.push(linkOf(dest));
    const fields = { ...parseNote(moved).fields, file: `${wikiLink(linkOf(dest))}${f.short && beside ? ` (${f.short})` : ""}` };
    moved = withFields(moved, fields) ?? moved;
  }
}

/** Refuses a place that is taken: by a note, in any case, by a file there, or by what the zone keeps for itself (SZ14 SZ07). */
function destinationFree(vault: string, zone: Zone, notes: Map<string, WikiNoteRead>, to: string): void {
  const top = isShared(zone, to) ? to.slice(zone.id.length + 1).split("/")[0]!.toLowerCase() : "";
  if (ZONE_RESERVED.has(`${top}.md`) || ZONE_RESERVED.has(top) || top === ZONE_RAW || top === ZONE_FILES) throw refuse("reserved", `${to} is a place the shared notes keep for themselves. Nothing was moved.`);
  const lower = to.toLowerCase();
  if ([...notes.keys()].some((id) => id.toLowerCase() === lower) || existsSync(join(vault, "wiki", `${to}.md`))) throw refuse("taken", `${to} is taken by another note. Nothing was moved.`);
}

/**
 * The halves keep every number and ID of the whole note, invent no number, and land each table and block mark whole in
 * exactly one half, and the own half links the shared one (SZ30). A number or ID of the body stays as often as the body
 * holds it, in the halves' bodies and their fields but the summary; one of a field at least once anywhere, since each
 * half writes its own summary. Only a run with a digit counts as added: a name, a unit or a label such as GmbH, EUR or
 * ID is the rewording a split needs. Each refusal says what is wrong, with the counts it compared, so the model can fix
 * the halves it wrote.
 */
function splitChecked(whole: string, split: { shared: string; own: string }, to: string): void {
  const all = noteData(whole);
  const halves = [noteData(split.shared), noteData(split.own)] as const;
  const inHalves = (pick: (d: NoteData) => Map<string, number>, k: string) => (pick(halves[0]).get(k) ?? 0) + (pick(halves[1]).get(k) ?? 0);
  const held = (k: string) => inHalves((d) => d.body, k) + inHalves((d) => d.fields, k);
  const kept = (k: string) => inHalves((d) => d.body, k) + inHalves((d) => d.stated, k);
  const values = [...new Set([...all.body.keys(), ...all.fields.keys()])];
  const lost = values.filter((k) => held(k) === 0);
  const fewer: Fewer[] = values.filter((k) => held(k) > 0 && kept(k) < (all.body.get(k) ?? 0)).map((k) => ({ value: k, note: all.body.get(k)!, halves: kept(k) }));
  const added = [...new Set(halves.flatMap((h) => [...h.body.keys(), ...h.fields.keys()]))].filter((k) => /\p{N}/u.test(k) && !all.body.has(k) && !all.fields.has(k));
  const divided = [...new Set([all, ...halves].flatMap((d) => [...d.once.keys()]))].filter((k) => (all.once.get(k) ?? 0) !== inHalves((d) => d.once, k))
    .map((k) => k.startsWith("table ") ? `the table under ${k.slice(6).split("\n")[0]}` : k);
  const unlinked = !linksIn(split.own).includes(to);
  if (!lost.length && !fewer.length && !added.length && !divided.length && !unlinked) return;
  const words = [
    lost.length ? `The halves leave out ${lost.join(", ")}: each number and ID of the note stays in at least one half.` : "",
    fewer.length ? `The halves hold ${fewer.map((f) => `${f.value} ${f.halves} of the ${f.note} times`).join(", ")} the note's body does: each number and ID stays as often as the body holds it.` : "",
    added.length ? `The halves add ${added.join(", ")}, which the note does not hold.` : "",
    divided.length ? `Each table and each block mark lands whole in exactly one half: ${divided.join(", ")}.` : "",
    unlinked ? `The own half links the shared half, ${wikiLink(to)}.` : "",
  ].filter(Boolean);
  throw new SplitRefused(lost, fewer, added, divided.length > 0, unlinked, `${words.join(" ")} Nothing was moved.`);
}

/**
 * A half of a split with who told each told line and when, the vault's person and its clock to the minute, as Save
 * writes it; only the shared half names told lines (SZ37). The model never writes that mark, so a line of either half
 * keeps a stamp only where the note, or another note of the vault, held it on that line, told or not, and a split that
 * added it would add numbers the note does not hold.
 */
function toldMarked(text: string, told: string[], person: string | undefined, now: Date, note: string, vault: () => Set<string>): string {
  if (told.length && !person) throw refuse("told-no-person", "The vault names no person, so who told a fact cannot be written. Name the vault's person first. Nothing was moved.");
  const out = markTold(text, told, toldAt(now), person ?? "", note, true, vault);
  if (typeof out === "string") return out;
  if (out.missing.length) throw refuse("told-missing", `The shared half holds no line ${out.missing.map((l) => JSON.stringify(l)).join(", ")} to mark as told. Give each told fact as the line the half holds. Nothing was moved.`);
  throw refuse("stamp-typed", `The line ${out.stamped.map((l) => JSON.stringify(l)).join(", ")} carries who said it and when, which no note held on that line: the vault writes that mark, never the model. Give the line without it, or keep the line the note held word for word. Nothing was moved.`);
}

/**
 * The note naming each record by its new place: its `source`, written as a link or as a bare path, and the links of its
 * Archive section and body (SZ12).
 */
function withRecords(text: string, to: Map<string, string>): string {
  if (!to.size) return text;
  const at = (t: string) => to.get(t) ?? [...to].find(([k]) => k.replace(/\.[^./]*$/, "") === t)?.[1] ?? null;
  const out = rewriteLinks(text, (t) => at(t));
  const fields = parseNote(out).fields;
  if (fields.source === undefined) return out;
  const values = valuesOf(fields.source);
  const next = values.map((v) => (linksIn(v).length ? v : at(v.trim()) ?? v));
  if (next.every((v, i) => v === values[i])) return out;
  return withFields(out, { ...fields, source: Array.isArray(fields.source) ? next : next[0]! }) ?? out;
}
