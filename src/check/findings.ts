import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { CoreError } from "../errors.ts";
import { gitDirOf } from "../git/git.ts";
import { linksIn, parseNote, splitArchive, valuesOf, wordCount, type Field, type Note } from "../notes/note.ts";
import { namesChanged } from "../notes/mentions.ts";
import { filesNamedIn } from "../notes/references.ts";
import { listWiki } from "../notes/wiki.ts";
import { RULES_FILE } from "../rules/change.ts";
import { coreFinding, readRules, splitRules } from "../rules/rules.ts";
import { readShapes, shapeMissing } from "../rules/shapes.ts";
import { OWN_PERSON_ROLE } from "../save/types.ts";
import { ENGINE_PROJECT_FILES } from "../setup/engines.ts";
import { readSettings } from "../settings/settings.ts";
import { isSystemFile, TOP_NAMES } from "../vault/layout.ts";
import { fingerprintIn, walk, sha256 } from "../vault/records.ts";
import type { FileWrite } from "../vault/write.ts";
import { alikeTags, readTagList, TAGS_FILE } from "./tags.ts";
import { fileHash, isBinary, recordNames } from "./record-names.ts";
import { line } from "../text/catalog.ts";
import { cardFile, cardProblem, isDocumentFile, isEvergreenPlace } from "../documents/cards.ts";
import { isShared, isZoneRecord, ZONE_FILES, ZONE_RAW, ZONE_TOP_SKIPPED, zoneOf } from "../zone/zone.ts";

/** Every kind of finding, in the order findings are listed. */
const KINDS = [
  "broken-link", "unlinked", "untagged", "alike-tags", "unused-record", "source-gone", "shared-links-private",
  "shared-private-record", "clash", "unparsed", "unknown-top", "not-a-note", "file-missing", "file-changed",
  "file-unnamed", "card-no-file", "file-no-card", "shape", "shape-unread", "points-to-raw", "duplicate", "core-rules", "rules-over", "model-memory",
  "setting-below", "unreadable",
] as const;
export type Kind = (typeof KINDS)[number];

/**
 * One finding: its kind, what it is about and its words (VC10). `about` holds note IDs and vault paths, never a folder
 * name or a title: first the note, item or file, then the other note, link target, record, tag or shape line it
 * concerns. Two runs compare findings by kind and `about` (`findingKey`); the words are for reading.
 */
export interface Finding {
  kind: Kind; about: string[]; words: string;
  /** What a reader needs beyond `about` to say the finding in other words, such as the Hub's: why frontmatter does not parse, the fields a shape misses, an engine's memory count. */
  details?: Record<string, string | number | string[]>;
}

/** What tells one finding from another across runs (VC10). */
export const findingKey = (f: Finding) => [f.kind, ...(f.kind === "duplicate" ? [...f.about].sort() : f.about)].join("\u0000");

/** Notes that share another name but not their title: no finding, a list for Vault Maintenance (VC35). */
export interface SharedName { name: string; notes: string[] }

export interface WikiNoteRead extends Note { id: string; path: string; text: string }

export interface Seen {
  findings: Finding[];
  /** What could not be read: paths of notes, records and folders (VC44). */
  unreadable: string[];
  sharedNames: SharedName[];
  notes: WikiNoteRead[];
  tagsInUse: string[];
}

/**
 * What git, Obsidian and the engines keep at the top of a vault, besides what core writes there (SU24 VC37). Known here
 * only, never in what core may write: a model writes no engine's instruction file through core's tools.
 */
const TOP_KNOWN = new Set<string>([...TOP_NAMES, ".git", ".obsidian", ...ENGINE_PROJECT_FILES]);

const stripExt = (p: string) => p.replace(/\.[^./]*$/, "");
const targetOf = (value: string) => linksIn(value)[0] ?? value.trim();
const isRecordPath = (t: string) => t.startsWith("raw/") || t.startsWith("files/");
export const sameTitle = (t: string) => t.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** What a `source` field names: each link by its target, and plain words as they are. */
export const sourceNames = (source: Field | undefined): string[] => valuesOf(source).flatMap((v) => (linksIn(v).length ? linksIn(v) : [v.trim()]));

/** The raw records and files a note names as what it was made from: its `source` and its Archive section's links (VC17). */
export const recordsNamedBy = (n: Note): string[] => [
  ...sourceNames(n.fields.source),
  ...linksIn(splitArchive(n.body).archive),
];

/** The folders a record sits in, below the top folder, such as raw/transcripts for raw/transcripts/call.md. */
const foldersOf = (path: string) => path.split("/").slice(1, -1).map((_, i, parts) => [path.split("/")[0], ...parts.slice(0, i + 1)].join("/"));

/**
 * Whether a kept record is among the names, written with or without its extension. A record kept as a folder, such as a
 * transcript with its page photos, is named by the folder's name, and that names every record in it (VC17).
 */
export const isNamed = (named: Set<string>, path: string) => named.has(path) || named.has(stripExt(path)) || foldersOf(path).some((f) => named.has(f));

/**
 * Reads the vault and lists every finding, with code alone. It uses no model, network or clock, so the
 * same vault always gives the same answer (VC02). It writes nothing. With `planned`, it reads the vault as it would be
 * after those writes (a null removes the file), so the Save tool refuses exactly what Vault Check would find (IG05 X39).
 */
export function see(vault: string, planned: FileWrite[] = []): Seen {
  const settings = readSettings(vault);
  const shared = settings.sharedFolders.map((f) => f.slice("wiki/".length) + "/");
  const sharedOf = (id: string) => shared.find((s) => id.startsWith(s));
  const zone = zoneOf(vault, settings);
  // The zone's own raw records and files count as records, like the vault's own (SZ22).
  const isRecord = (t: string) => isRecordPath(t) || isZoneRecord(zone, t);
  const over = new Map(planned.map((p) => [p.path, p.bytes]));
  const unreadable: string[] = [];
  const bytesOf = (p: string): Buffer | null => {
    const b = over.get(p);
    try { return b === undefined || b === null ? readFileSync(join(vault, p)) : Buffer.from(b); }
    catch { unreadable.push(p); return null; }
  };
  const textOf = (p: string) => bytesOf(p)?.toString("utf8") ?? null;
  const present = (paths: string[], top: string, isNote = (_: string) => true) => {
    const added = [...over].filter(([p, b]) => b !== null && p.startsWith(`${top}/`) && isNote(p) && !paths.includes(p)).map(([p]) => p);
    return [...paths.filter((p) => over.get(p) !== null), ...added.sort()];
  };
  // Unreadable content is left out; its path still exists for resolving links (VC44).
  const { notes: onDisk, strays } = listWiki(vault, settings.sharedFolders, { unread: unreadable });
  const unknownWikiPaths = unreadable.some((p) => p === "wiki" || p.startsWith("wiki/"));
  // A planned write in the zone's own records or rules is no note, as the walk skips them on disk (SZ07 SZ22).
  const zoneTop = (p: string) => settings.sharedFolders.some((f) => p.startsWith(`${f}/`) && ZONE_TOP_SKIPPED.has(p.slice(f.length + 1).split("/")[0]!));
  const notePaths = present(onDisk.map((n) => n.path), "wiki", (p) => p.endsWith(".md") && !zoneTop(p));
  // The files in wiki/documents/ that are no note, as the planned writes leave them: evergreen documents' files (DC26).
  const docFile = (p: string) => isDocumentFile(p, zone?.folder);
  const docFiles = present(strays.filter((p) => docFile(p) && lstatSync(join(vault, p)).isFile()), "wiki", docFile);
  const docFileSet = new Set(docFiles);
  const notes: WikiNoteRead[] = notePaths.flatMap((path) => {
    const text = textOf(path);
    return text === null ? [] : [{ id: path.slice("wiki/".length, -".md".length), path, text, ...parseNote(text) }];
  });
  const byId = new Map(notes.map((n) => [n.id, n]));
  const byName = new Map<string, string[]>();
  const ids = new Set(notePaths.map((p) => p.slice("wiki/".length, -".md".length)));
  for (const id of ids) byName.set(basename(id), [...(byName.get(basename(id)) ?? []), id]);
  const nameOf = (id: string) => byId.get(id)?.title ?? basename(id);
  // A link names a note by its ID, exact in case (VC11); a bare name stands for the one note with that file name.
  // A link to an evergreen file opens that file, which is no note and no broken link (DC26).
  const isDocFileLink = (target: string) => docFileSet.has(`wiki/${target}`);
  const resolve = (target: string): string | null => {
    if (ids.has(target)) return target;
    const one = target.includes("/") ? undefined : byName.get(target);
    return one?.length === 1 ? one[0]! : null;
  };

  const raw = present(walk(vault, "raw", undefined, unreadable), "raw");
  const files = present(walk(vault, "files", undefined, unreadable), "files");
  const unreadRecords = unreadable.filter((p) => isRecordPath(p) && lstatSync(join(vault, p), { throwIfNoEntry: false })?.isFile());
  const kept = new Map<string, string>();
  for (const p of [...raw, ...files, ...unreadRecords]) { kept.set(p, p); kept.set(stripExt(p), p); }
  // A source that names a folder of raw records names a record that is there (VC36).
  for (const p of raw) for (const f of foldersOf(p)) if (!kept.has(f)) kept.set(f, f);
  for (const top of zone ? [ZONE_RAW, ZONE_FILES] : []) {
    for (const p of present(walk(vault, `${zone!.folder}/${top}`, undefined, unreadable), `${zone!.folder}/${top}`)) {
      const id = p.slice("wiki/".length);
      kept.set(id, p); kept.set(stripExt(id), p);
    }
  }

  const out: Finding[] = [];
  // What lies in a folder left out is not known to be missing: no finding is about it but the one that names the folder.
  const leftOut = (x: string) => unreadable.some((u) => [x, `wiki/${x}`, `wiki/${x}.md`].some((p) => p === u || p.startsWith(`${u}/`)));
  const add = (kind: Kind, about: string[], words: string, details?: Finding["details"]) => { out.push({ kind, about, words, ...(details ? { details } : {}) }); };
  // A link that opens no note read may open one in a folder left out: by its ID, or by a bare name no note read carries
  // while part of wiki/ is. A bare name two notes read carry is broken whatever the folder holds.
  const wikiLeftOut = unreadable.some((u) => u === "wiki" || u.startsWith("wiki/"));
  const mayBeLeftOut = (target: string) => leftOut(target) || (unknownWikiPaths && !target.includes("/") && !byName.get(target)?.length);
  // The owner's note among the notes already read, so a people folder left out is not read a second time (VC44).
  // In the zone once the Hub joined the vault: every member's one card is there (SZ27).
  const cardOf = (p: string) => /^wiki\/people\/[^/]+\.md$/.test(p) || (!!zone && p.startsWith(`${zone.folder}/people/`) && !p.slice(zone.folder.length + 8).includes("/"));
  const person = settings.person ? notes.filter((n) => cardOf(n.path)).sort((a, b) => (a.path < b.path ? -1 : 1)).find((n) => n.title === settings.person)?.path : undefined;
  // Another member's card, as their own setup wrote it, is as bare as this vault's own person's (VC12).
  const isPersonCard = (n: WikiNoteRead) => n.path === person || (cardOf(n.path) && n.fields.role === OWN_PERSON_ROLE);
  const named = new Set<string>();
  const tagList = readTagList(readText(vault, TAGS_FILE));
  const tagsInUse: string[] = [];
  const rules = readRules(vault);
  const { shapes, unread } = readShapes(splitRules(rules).own);

  for (const n of notes) {
    const title = nameOf(n.id);
    const sources = valuesOf(n.fields.source).map(targetOf);
    // A card's own file is checked as its file below, never as a link to a note (VC39).
    const fieldLinks = Object.entries(n.fields).filter(([k]) => !(k === "file" && n.fields.type === "document")).flatMap(([, f]) => valuesOf(f).flatMap(linksIn));
    const links = [...new Set([...linksIn(n.body), ...fieldLinks])];
    const { rest } = splitArchive(n.body);

    // A link names a note first, one under a folder named like the records included; only a link no note answers is a record's.
    const unknown = links.filter((t) => resolve(t) === null && !isRecord(t) && !isDocFileLink(t));
    for (const target of unknown) if (!mayBeLeftOut(target)) add("broken-link", [n.id, target], line("brokenLink", { note: title, name: target }));
    const others = links.map(resolve).filter((id): id is string => id !== null && id !== n.id);
    if (!others.length && !unknown.some(mayBeLeftOut) && !isPersonCard(n)) add("unlinked", [n.id], line("unlinked", { note: title }));

    const tags = valuesOf(n.fields.tags).map((t) => t.trim()).filter(Boolean);
    tagsInUse.push(...tags);
    if (!tags.some((t) => /[\p{L}\p{N}]/u.test(t))) add("untagged", [n.id], line("untagged", { note: title }));

    for (const s of recordsNamedBy(n)) named.add(s);
    for (const s of sources) {
      if (isRecord(s) && !kept.has(s)) add("source-gone", [n.id, s], line("sourceGone", { note: title, record: basename(s) }));
    }

    if (sharedOf(n.id)) {
      for (const id of new Set(others)) if (!sharedOf(id)) add("shared-links-private", [n.id, id], line("sharedLinksPrivate", { note: title, name: nameOf(id) }));
      // A private record the note names, by its source or in its Archive section, and no note answers to (SZ22).
      if (recordsNamedBy(n).some((r) => isRecordPath(r) && resolve(r) === null)) add("shared-private-record", [n.id], line("sharedPrivateRecord", { note: title }));
    }

    if (/^(?:<{7}|>{7})(?: |\r?$)/m.test(n.text)) add("clash", [n.id], line("clash", { note: title }));
    if (n.problem) add("unparsed", [n.id], line("unparsed", { note: title, reason: n.problem.replace(/\.$/, "") }), { reason: n.problem.replace(/\.$/, "") });

    for (const shape of shapes) {
      const missing = shapeMissing(shape, n, n.id);
      if (missing.length) add("shape", [n.id, shape.line], line("shape", { note: title, shape: shape.line.replace(/\.$/, ""), missing: `no ${missing.join(", no ")}` }), { missing });
    }

    for (const r of new Set(linksIn(rest).filter((t) => t.startsWith("raw/")))) add("points-to-raw", [n.id, r], line("pointsToRaw", { note: title, record: basename(r) }));
  }

  // A note in a folder left out may name the record (VC44).
  if (!wikiLeftOut) for (const p of raw) if (!isNamed(named, p)) add("unused-record", [p], line("unusedRecord", { record: basename(p) }));

  // Only tags notes carry: the list keeps a tag no note has any more (VC32), and retagging must clear the pair (VC16).
  for (const [a, b] of alikeTags(tagsInUse, tagList)) add("alike-tags", [a, b], line("alikeTags", { a, b }));

  for (const name of readdirSync(vault).sort()) if (!TOP_KNOWN.has(name) && !isSystemFile(name)) add("unknown-top", [name], line("unknownTop", { item: name }));
  // A file in wiki/documents/ next to a card of the same name that names it is no unknown item; any other is (VC37).
  const cardBeside = (file: string) => byId.get(file.slice("wiki/".length).replace(/\.[^./]*$/, ""));
  const besideItsCard = (file: string) => { const c = cardBeside(file); return !!c && c.fields.type === "document" && isEvergreenPlace(c.id, zone?.id) && cardFile(c)?.path === file; };
  for (const s of strays) if (docFileSet.has(s) ? !besideItsCard(s) : over.get(s) !== null) add("not-a-note", [s], line("notANote", { item: basename(s) }));
  // Every card names its one file in its place, and an evergreen file's bytes still give the fingerprint its card keeps;
  // a file in wiki/documents/ has a card of the same name next to it (VC39 DC16 DC26).
  const fieldsById = new Map(notes.map((n) => [n.id, n.fields]));
  for (const n of notes) {
    const why = cardProblem(n.id, fieldsById, (p) => docFileSet.has(p), zone?.id);
    if (why) { add("card-no-file", [n.id], line("cardNoFile", { card: nameOf(n.id), why })); continue; }
    const f = isEvergreenPlace(n.id, zone?.id) ? cardFile(n) : null;
    const bytes = f && bytesOf(f.path);
    if (f && bytes && !sha256(bytes).startsWith(f.short!)) add("file-changed", [f.path], line("fileChanged", { file: basename(f.path), record: nameOf(n.id) }));
  }
  for (const p of docFiles) if (!besideItsCard(p)) add("file-no-card", [p], line("fileNoCard", { file: basename(p) }));
  const names = recordNames(vault, vaultRoots(vault));
  const namesOf = (p: string): string[] | null => {
    if (!over.has(p)) { const got = names.namesOf(p); if (got === null) unreadable.push(p); return got; }
    const b = bytesOf(p);
    return b === null ? null : names.namesOf(p, b);
  };
  const recordText = (p: string): string | null => { const b = bytesOf(p); return b === null || isBinary(b) ? null : b.toString("utf8"); };
  const hashOf = (p: string): string | null => over.has(p) ? (((b) => (b === null ? null : sha256(b)))(bytesOf(p))) : fileHash(vault, p, () => bytesOf(p), sha256);
  seeFiles(vault, notes, raw, files, namesOf, recordText, hashOf, add, unreadable.some((p) => /^(wiki|raw)(\/|$)/.test(p)), (p) => ids.has(p));
  names.save();
  for (const p of new Set(unreadable)) add("unreadable", [p], line("unreadable", { path: p }));

  for (const text of unread) add("shape-unread", [RULES_FILE, text], line("shapeUnread", { line: text }));

  const titled = new Map<string, WikiNoteRead[]>();
  for (const n of notes) if (n.title) titled.set(sameTitle(n.title), [...(titled.get(sameTitle(n.title)) ?? []), n]);
  for (const group of titled.values()) {
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      // A private note that links the shared note of the same name is the writer's own note about it, no duplicate (SZ27 VC25).
      if (ownNoteOf(zone, group[i]!, group[j]!) || ownNoteOf(zone, group[j]!, group[i]!)) continue;
      add("duplicate", [group[i]!.id, group[j]!.id], line("duplicate", { a: group[i]!.title!, b: group[j]!.title! }));
    }
  }

  const core = coreFinding(vault);
  if (core) add("core-rules", [RULES_FILE], line("coreRules", { vault: basename(vault), state: core }));
  const words = wordCount(rules);
  if (words > settings.rulesLimit) add("rules-over", [RULES_FILE], line("rulesOver", { vault: basename(vault), n: words, limit: settings.rulesLimit }));

  return { findings: sortFindings(out.filter((f) => f.kind === "unreadable" || !f.about.some(leftOut))), unreadable: [...new Set(unreadable)], sharedNames: sharedNames(notes), notes, tagsInUse };
}

/**
 * Files in `files/` against the records that name them (VC39): a file a note or card names that is not there, a file
 * whose bytes no longer give the fingerprint its name carries, and a file no text holds the name of, now or in git's
 * history. A raw record is someone's words kept as they came, never edited: a path in it is talk, not a promise that a
 * file is kept, so it never makes a file missing, and it still holds a file's name. A file once held and held no more
 * waits for the sweep and is not reported. A file is held as the sweep reads it, so Vault Check and the sweep agree.
 */
function seeFiles(vault: string, notes: WikiNoteRead[], raw: string[], files: string[], namesOf: (p: string) => string[] | null, recordText: (p: string) => string | null, hashOf: (p: string) => string | null, add: (k: Kind, about: string[], words: string) => void, recordsLeftOut: boolean, isNote: (id: string) => boolean): void {
  const namedBy = new Map<string, string>();
  const roots = vaultRoots(vault);
  // A link that names a note, one under a folder named `files` included, names no file (SZ10). Notes come first.
  const named = (record: string, path: string) => { if (!namedBy.has(path) && !isNote(path)) namedBy.set(path, record); };
  for (const n of notes) for (const path of filesNamedIn(n.text, roots)) named(n.title ?? basename(n.id), path);
  const present = new Set(files);
  for (const [path, record] of namedBy) if (!present.has(path)) add("file-missing", [path], line("fileMissing", { record, file: basename(path) }));
  for (const p of raw) for (const path of namesOf(p) ?? []) named(basename(p), path);
  // The texts are lowered only for a file no record names by path, and a binary record holds no name.
  let lower: [string, string][] | undefined;
  const lowered = () => (lower ??= [
    ...notes.map((n): [string, string] => [n.title ?? basename(n.id), n.text.toLowerCase()]),
    ...raw.flatMap((p): [string, string][] => { const text = recordText(p); return text === null ? [] : [[basename(p), text.toLowerCase()]]; }),
  ]);
  const unnamed: string[] = [];
  for (const path of files) {
    const sha = hashOf(path);
    if (sha === null) continue;
    const name = basename(path).toLowerCase();
    // Its fingerprint names it too, as the sweep holds: a document made evergreen leaves its archive copy here, and its
    // card then names only the copy beside it (DC26).
    const token = fingerprintIn(name);
    const record = namedBy.get(path) ?? lowered().find(([, text]) => text.includes(name) || (token !== undefined && text.includes(token)))?.[0];
    if (record !== undefined) {
      const short = fingerprintIn(path);
      if (short && !sha.startsWith(short)) add("file-changed", [path], line("fileChanged", { file: basename(path), record }));
    } else if (!recordsLeftOut) {
      // A note in a folder left out may name the file (VC44).
      unnamed.push(path);
    }
  }
  const mentioned = namesChanged(vault, unnamed.map((p) => basename(p)));
  for (const path of unnamed) if (!mentioned.has(basename(path))) add("file-unnamed", [path], line("fileUnnamed", { file: basename(path) }));
}

/** A vault's folder, and for a branch's working copy, the vault it belongs to too, read from its `.git` file. */
function vaultRoots(dir: string): string[] {
  const git = gitDirOf(dir);
  const at = git.indexOf("/.git/worktrees/");
  return at < 0 ? [dir] : [dir, git.slice(0, at)];
}

function sharedNames(notes: WikiNoteRead[]): SharedName[] {
  const carriers = new Map<string, Set<string>>();
  for (const n of notes) {
    for (const name of [n.title ?? "", ...valuesOf(n.fields.aliases)].map(sameTitle).filter(Boolean)) {
      carriers.set(name, (carriers.get(name) ?? new Set()).add(n.id));
    }
  }
  const out: SharedName[] = [];
  const titleOf = new Map(notes.map((n) => [n.id, sameTitle(n.title ?? "")]));
  for (const [name, ids] of carriers) {
    const list = [...ids].sort();
    if (list.length > 1 && new Set(list.map((id) => titleOf.get(id))).size > 1) out.push({ name, notes: list });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The edge rule, judged on the whole note set as it would be, not off what Vault Check adds (SZ10): each link of a shared
 * note that reaches a private note, or a private note or folder that cannot be read and so may be private. A bare name
 * stands for the one note with that file name; one no note read carries may be in a private folder left out. Every
 * break of a `touched` note counts, one there already included, and so does a break `before` did not have on any
 * other shared note, such as one a new private note makes of a link to nothing.
 */
export function edgeBreaks(zone: ReturnType<typeof zoneOf>, seen: Pick<Seen, "notes" | "unreadable">, touched: Set<string>, before?: Pick<Seen, "notes" | "unreadable">): Finding[] {
  if (!zone) return [];
  const old = before ? new Set(breaksIn(zone, before).map(findingKey)) : null;
  return breaksIn(zone, seen).filter((f) => touched.has(f.about[0]!) || (old !== null && !old.has(findingKey(f))));
}

function breaksIn(zone: NonNullable<ReturnType<typeof zoneOf>>, seen: Pick<Seen, "notes" | "unreadable">): Finding[] {
  const ids = new Set(seen.notes.map((n) => n.id));
  const hidden = seen.unreadable.filter((p) => p === "wiki" || (p.startsWith("wiki/") && !p.startsWith(`${zone.folder}/`)));
  const named = (t: string) => seen.notes.filter((n) => basename(n.id) === t).map((n) => n.id);
  const out: Finding[] = [];
  for (const n of seen.notes) {
    if (!isShared(zone, n.id)) continue;
    const links = [...linksIn(n.body), ...Object.values(n.fields).flatMap((f) => valuesOf(f).flatMap(linksIn))];
    for (const t of new Set(links)) {
      // A link names a note first, one under a folder named like the records included (`files/warranty`).
      const one = ids.has(t) ? t : !t.includes("/") && named(t).length === 1 ? named(t)[0]! : null;
      if (!one && (isZoneRecord(zone, t) || isRecordPath(t) || t.startsWith("#"))) continue;
      const unread = !one && hidden.some((p) => p === "wiki" || [`wiki/${t}.md`, `wiki/${t}`].some((x) => x === p || x.startsWith(`${p}/`))
        || (!t.includes("/") && !named(t).length && (!p.endsWith(".md") || p.endsWith(`/${t}.md`))));
      if ((one && !isShared(zone, one)) || unread) out.push({ kind: "shared-links-private", about: [n.id, one ?? t], words: line("sharedLinksPrivate", { note: n.title ?? basename(n.id), name: one ? (seen.notes.find((x) => x.id === one)?.title ?? basename(one)) : t }) });
    }
  }
  return out;
}

/** Whether a link names the note `id`: by its ID, or by a bare name only it carries among these IDs (VC11). */
export const linksTo = (ids: Iterable<string>, id: string): ((target: string) => boolean) => {
  const same = [...ids].filter((x) => basename(x) === basename(id));
  return (t) => t === id || (!t.includes("/") && t === basename(id) && same.length === 1 && same[0] === id);
};

/**
 * Whether a note may use a record, by its vault path: its `source`, its Archive section or a card's `file` names it,
 * with or without its extension. A note that does not parse may name it anywhere, so its text is searched for the
 * record's name: it is a possible user, never a known non-user (SZ12 SZ34 SZ38).
 */
export function namesRecord(zone: ReturnType<typeof zoneOf>, text: string, path: string): boolean {
  const n = parseNote(text);
  if (n.problem) return text.includes(basename(stripExt(path)));
  const asPath = (t: string) => (isZoneRecord(zone, t) ? `wiki/${t}` : t);
  const named = [...recordsNamedBy(n).map(asPath), ...(cardFile(n) ? [cardFile(n)!.path] : [])];
  return named.some((t) => t === path || t === stripExt(path) || stripExt(t) === stripExt(path));
}

/** Whether `own`, a private note, links `shared`, a note in the zone: the writer's own note about it (SZ27 VC25 IG44). */
export function ownNoteOf(zone: ReturnType<typeof zoneOf>, own: Pick<WikiNoteRead, "id" | "body" | "fields">, shared: Pick<WikiNoteRead, "id">): boolean {
  if (!isShared(zone, shared.id) || isShared(zone, own.id)) return false;
  const links = [...linksIn(own.body), ...Object.values(own.fields).flatMap((f) => valuesOf(f).flatMap(linksIn))];
  return links.includes(shared.id);
}

function sortFindings(list: Finding[]): Finding[] {
  const key = (f: Finding) => `${String(KINDS.indexOf(f.kind)).padStart(2, "0")}\u0000${findingKey(f)}`;
  const seen = new Set<string>();
  return list
    .filter((f) => !seen.has(key(f)) && !!seen.add(key(f)))
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** A control file's text, or null when there is none; a folder in its place is refused with what to do. */
export function readText(vault: string, path: string): string | null {
  const p = join(vault, path);
  if (!existsSync(p)) return null;
  if (!statSync(p).isFile()) throw new CoreError("NAME_TAKEN", `${path} is not a file. Remove or rename it, then check again`);
  return readFileSync(p, "utf8");
}
