import { wikiLink } from "../notes/links.ts";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readText, sameTitle, type WikiNoteRead } from "../check/findings.ts";
import { TAGS_FILE } from "../check/tags.ts";
import { appended, linksIn, markdownLines, outsideCode, parseNote, valuesOf, withFields, wordCount, type Field } from "../notes/note.ts";
import { slug } from "../notes/slug.ts";
import { RULES_FILE, rulesChangedLine } from "../rules/change.ts";
import { readRules, splitRules } from "../rules/rules.ts";
import { readShapes, shapeMissing } from "../rules/shapes.ts";
import { placeNew, type Say } from "../save/save.ts";
import { typeOf } from "../save/shape.ts";
import { COMMON_FIELDS, LINK_FIELDS, TYPES } from "../save/types.ts";
import { paragraphsOf } from "../search/paragraphs.ts";
import type { Settings } from "../settings/settings.ts";
import { locked } from "../vault/lock.ts";
import { planSource, sha256 } from "../vault/records.ts";
import type { Base } from "./change.ts";
import { bodyOf, headOf, titleOf } from "./fixes.ts";
import { followLinks, linkFirst, rewriteLinks, unlink } from "./links.ts";
import type { Candidate, Change, Judgement, Listed, SplitPart, StoredWrite } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

// The model's judgement made into a change: code picks every path, writes every note and rewrites every link, and the
// model only names its choice (VU04 VU05). Nothing here writes: the change is checked before it is made (VU20 VU21).
// A judgement that names no choice the question takes, or one code cannot make, leaves the question open (VU01).

type Made = { change: Change } | { refused: string[] } | { listed: Listed } | { nothing: true };

interface Ctx { tree: string; vault: string; now: Date; seen: Base; settings: Settings }

const refuse = (...why: string[]): Made => ({ refused: why });
const titleLine = (n: WikiNoteRead) => markdownLines(bodyOf(n)).find((l) => l.heading?.level === 1)?.line ?? "";
const noChoice = (c: Candidate) => refuse(W.noChoice(c.question));
export function judge(ctx: Ctx, cand: Candidate, j: Judgement): Made {
  if (j.uncertain) return { listed: { what: W.uncertain(cand.question), about: cand.notes.map((n) => n.id) } };
  const note = (id: string) => ctx.seen.notes.find((n) => n.id === id);
  const n0 = cand.notes[0] ? note(cand.notes[0].id) : undefined;
  switch (cand.kind) {
    case "stray-folder": return moveFolder(ctx, cand.about![0]!, [...new Set(cand.notes.map((n) => n.id))].map((id) => note(id)!), j);
    case "same-title": case "shared-name": case "ranked-pair": {
      const [a, b] = cand.notes.map((n) => note(n.id)!);
      if (j.same) return merge(ctx, a!, b!, j);
      if (j.different) return cand.kind === "ranked-pair" ? { nothing: true } : rename(ctx, a!, b!, j.titles ?? {});
      return noChoice(cand);
    }
    case "rule-break": return repair(ctx, n0!, j, cand);
    case "plain-name": {
      if (j.means === false) return { nothing: true };
      if (j.means !== true) return noChoice(cand);
      const t = note(cand.notes[1]!.id)!;
      const name = cand.about![0]!;
      const text = headOf(n0!) + linkFirst(bodyOf(n0!), name, t.id);
      return { change: { key: `plain:${n0!.id}|${t.id}`, what: `${titleOf(n0!)}: ${name} links ${titleOf(t)}`, small: true, writes: [{ path: n0!.path, text }], rests: [cand.about![1]!], reads: [t.path] } };
    }
    case "alike-tags": {
      if (j.different) return { nothing: true };
      if (!j.same) return noChoice(cand);
      const [a, b] = cand.about as [string, string];
      if (j.keep !== a && j.keep !== b) return refuse(W.notOfPair(String(j.keep)));
      const other = j.keep === a ? b : a;
      const text = withSynonym(readText(ctx.tree, TAGS_FILE), j.keep, other);
      return { change: { key: `synonym:${[a, b].sort().join("|")}`, what: `join the tags ${other} and ${j.keep}`, small: false, writes: [{ path: TAGS_FILE, text }], rests: [a, b], reads: [] } };
    }
    case "unknown-item": return item(ctx, cand.about![0]!, j, cand);
    case "oversized": {
      if (j.split) return split(ctx, n0!, j.split);
      if (j.remove) return remove(ctx, n0!);
      return noChoice(cand);
    }
    case "read": {
      if (j.split) return split(ctx, n0!, j.split);
      if (j.stub) {
        const links = ctx.seen.notes.filter((o) => o.id !== n0!.id && linksIn(o.text).includes(n0!.id)).map(titleOf);
        return { listed: { what: W.stub(titleOf(n0!), links), about: [n0!.id] } };
      }
      return j.fine ? { nothing: true } : noChoice(cand);
    }
    case "rules-over": {
      if (typeof j.rules !== "string") return noChoice(cand);
      const old = cand.texts![0]!.text;
      const [was, now] = [splitRules(old).core, splitRules(j.rules).core];
      if (wordCount(j.rules) >= wordCount(old) || JSON.stringify(was) !== JSON.stringify(now)) return refuse(W.notShorter());
      return { change: { key: "rules", what: "a shorter version of the Vault Rules", small: false, writes: [{ path: RULES_FILE, text: j.rules }], rests: [splitRules(old).own], reads: [], line: rulesChangedLine(basename(ctx.vault), old, j.rules) } };
    }
  }
}

/** Every other note's links to a note pointed at its new ID, so every link follows a move or a merge (VU11 VU12). */
const follow = (ctx: Ctx, to: (target: string, heading: string | null) => string | null, skip: Set<string>): StoredWrite[] =>
  followLinks(ctx.seen.notes, to, skip).map(({ note, text }) => ({ path: note.path, text }));

const byMap = (map: Record<string, string>) => (t: string) => map[t] ?? null;

/**
 * Where a note goes, from its text and area, as the Save tool places a new note, and the project note that placing
 * read, which a yes must find unchanged (IG20 VU05 VU27). A path another note holds, or one this change gives a second
 * note, is refused.
 */
function placeOf(ctx: Ctx, text: string, area: string | undefined, without: string[], taken: Set<string>, name?: string): { id: string; path: string; reads: string[] } | { refused: string[] } {
  const why: string[] = [];
  const say: Say = (_c, _r, _n, words) => why.push(words);
  const notes = new Map(ctx.seen.notes.filter((n) => !without.includes(n.id)).map((n) => [n.id, n]));
  const at = placeNew({ text, area }, ctx.settings, notes, [{ text, area }], say, "the note");
  if (!at) return { refused: why };
  // Ordinary moves preserve filenames; events use Save's date-prefixed name.
  if (name && typeOf(parseNote(text)) !== "event") { at.id = `${dirname(at.id)}/${name}`; at.path = `wiki/${at.id}.md`; }
  if (notes.has(at.id) || taken.has(at.path) || (readText(ctx.tree, at.path) !== null && !without.includes(at.id))) return { refused: [W.placeTaken(at.path)] };
  taken.add(at.path);
  const project = valuesOf(parseNote(text).fields.project).flatMap(linksIn)[0];
  return { ...at, reads: project ? [`wiki/${project}.md`] : [] };
}

/**
 * A stray folder's notes moved to the folders their type, area or project gives: the model names each one's, code
 * picks the path, every link follows, and the folder goes once its last note moved. Two notes never get one path
 * (VU11 VU19).
 */
function moveFolder(ctx: Ctx, folder: string, notes: WikiNoteRead[], j: Judgement): Made {
  const writes: StoredWrite[] = [];
  const reads: string[] = [];
  const map: Record<string, string> = {};
  const taken = new Set<string>();
  for (const n of notes) {
    const p = j.place?.[n.id];
    if (!p || (!p.type && !p.area && !p.project)) return refuse(W.needsPlace(n.id));
    const fields: Record<string, Field> = { ...n.fields };
    if (p.type) fields.type = p.type;
    if (p.project) fields.project = wikiLink(p.project);
    const text = n.problem ? null : withFields(n.text, fields);
    if (text === null) return refuse(W.unwritable(n.id));
    const at = placeOf(ctx, text, p.area, notes.map((x) => x.id), taken, basename(n.id));
    if ("refused" in at) return at;
    writes.push({ path: at.path, text }, { path: n.path, remove: true });
    reads.push(...at.reads);
    map[n.id] = at.id;
    if (basename(at.id) !== basename(n.id)) map[basename(n.id)] = at.id;
  }
  // Links between the folder's own notes follow too.
  for (const w of writes) if (w.text !== undefined) w.text = rewriteLinks(w.text, byMap(map));
  return { change: { key: `folder:${folder}`, what: `move the ${notes.length} notes of ${folder} to their folders`, small: false, writes: [...writes, ...follow(ctx, byMap(map), new Set(notes.map((n) => n.id)))], rests: [folder, ...notes.map((n) => n.id)], reads, moved: map } };
}

/** The lines a merge or a rename of two notes rests on: their titles and other names (VU26). */
const pairRests = (a: WikiNoteRead, b: WikiNoteRead) => [a, b].flatMap((n) => [`${n.id}: ${titleLine(n)}`, `${n.id} aliases: ${valuesOf(n.fields.aliases).join(", ")}`]);

/** Keep headingless text before a new title, and demote old titles when inserting their sections into another note. */
function headedParts(body: string, demoteTitle = true): [string, string] {
  const lines = markdownLines(body);
  const first = lines.findIndex((l) => l.heading);
  const at = first < 0 ? lines.length : first;
  const title = demoteTitle ? lines.findIndex((l) => l.heading?.level === 1) : -1;
  return [lines.slice(0, at).map((l) => l.line).join("\n"),
    lines.slice(at).map((l, i) => at + i === title ? `## ${l.heading!.text}` : l.line).join("\n")];
}

/**
 * A merge: the kept note gets the body of both, or the merged body the model wrote, and the other note's title as
 * another name; the other note goes, and every link to it points to the kept one. A field the kept note has keeps its
 * value (VU12 VU39 VU19).
 */
function merge(ctx: Ctx, a: WikiNoteRead, b: WikiNoteRead, j: Judgement): Made {
  if (j.keep !== a.id && j.keep !== b.id) return refuse(W.notOfPair(String(j.keep)));
  const [k, o] = j.keep === a.id ? [a, b] : [b, a];
  if (k.problem || o.problem) return refuse(W.unwritable(k.problem ? k.id : o.id));
  let body = j.body;
  if (body === undefined) {
    // Keep the other note's headings with its text; equal paragraphs under different headings differ in meaning.
    const [intro, sections] = headedParts(bodyOf(k).trim() === bodyOf(o).trim() ? "" : bodyOf(o));
    body = [intro, bodyOf(k), sections].filter((s) => s.trim()).join("\n\n");
  }
  const union = (f: string) => [...new Set([...valuesOf(k.fields[f]), ...valuesOf(o.fields[f])])];
  const fields: Record<string, Field> = { ...k.fields };
  for (const [f, v] of Object.entries(o.fields)) if (fields[f] === undefined && f !== "type" && f !== "summary") fields[f] = v;
  const aliases = union("aliases").concat(o.title && o.title !== k.title ? [o.title] : []).filter((x, i, all) => all.indexOf(x) === i);
  if (aliases.length) fields.aliases = aliases;
  for (const f of ["tags", "source"]) if (union(f).length) fields[f] = union(f);
  const text = withFields(`---\n---\n${body.startsWith("\n") || body.startsWith("\r\n") ? body : `\n${body}`}`, fields);
  if (text === null) return refuse(W.unwritable(k.id));
  const map: Record<string, string> = { [o.id]: k.id };
  // A bare name that opened the other note opens the kept one.
  if (ctx.seen.notes.filter((n) => basename(n.id) === basename(o.id)).length === 1) map[basename(o.id)] = k.id;
  const writes: StoredWrite[] = [{ path: k.path, text: rewriteLinks(text, byMap(map)) }, { path: o.path, remove: true }];
  return { change: { key: `merge:${[a.id, b.id].sort().join("|")}`, what: `merge ${titleOf(o)} into ${titleOf(k)}`, small: false, writes: [...writes, ...follow(ctx, byMap(map), new Set([k.id, o.id]))], rests: pairRests(a, b), reads: [], moved: map } };
}

/** Namesakes given titles that tell them apart; each keeps its file name, and its old title joins its other names (VU12 IG47 IG15). */
function rename(ctx: Ctx, a: WikiNoteRead, b: WikiNoteRead, titles: Record<string, string>): Made {
  const next = (n: WikiNoteRead) => titles[n.id]?.trim() || n.title || basename(n.id);
  if (sameTitle(next(a)) === sameTitle(next(b))) return refuse(W.titlesApart());
  // Titles that tell them apart already need no change.
  if (!titles[a.id] && !titles[b.id]) return { nothing: true };
  const writes: StoredWrite[] = [];
  for (const n of [a, b]) {
    const t = titles[n.id]?.trim();
    if (!t || t === n.title) continue;
    if (n.problem) return refuse(W.unwritable(n.id));
    const line = titleLine(n);
    const body = bodyOf(n).replace(line, `${line.replace(n.title!, t)}\n\n## ${n.title}`);
    const aliases = [...valuesOf(n.fields.aliases), ...(n.title ? [n.title] : [])].filter((x, i, all) => all.indexOf(x) === i);
    const text = withFields(`---\n---\n${body}`, { ...n.fields, aliases });
    if (text === null) return refuse(W.unwritable(n.id));
    writes.push({ path: n.path, text });
  }
  return { change: { key: `rename:${[a.id, b.id].sort().join("|")}`, what: `retitle ${[a, b].map((n) => `${titleOf(n)} as ${next(n)}`).join(" and ")}`, small: false, writes, rests: pairRests(a, b), reads: [] } };
}

/**
 * A note that breaks the rules repaired from the model's answer: its frontmatter rewritten whole, fields written,
 * renamed or removed, its status made current, a link added after the body. Filling what is missing or not on the
 * list is a small fix; anything that changes or removes a value a field held, or rewrites a frontmatter that parses,
 * changes a fact, so it waits for the person's yes. A new type that puts the note in another folder is a move that
 * waits for a yes (VU13 X17 VU11).
 */
function repair(ctx: Ctx, n: WikiNoteRead, j: Judgement, cand: Candidate): Made {
  let body = bodyOf(n);
  let fields: Record<string, Field>;
  const changed: string[] = [];
  const rests: string[] = [];
  // Whether every part only fills what was missing or broken; any other part is a fact changed, for a person's yes.
  let small = true;
  // Every part that cannot be made, named in one refusal.
  const why: string[] = [];
  const lineOf = (f: string) => n.front.filter((l) => l.startsWith(`${f}:`));
  if (j.frontmatter !== undefined) {
    if (!n.problem) small = false;
    const back = parseNote(`---\n${j.frontmatter.replace(/\n*$/, "")}\n---\n`);
    if (back.problem) return refuse(W.unwritable(n.id));
    fields = back.fields;
    changed.push("frontmatter");
    rests.push(...n.front);
  } else {
    if (n.problem) return refuse(W.unwritable(n.id));
    fields = { ...n.fields };
  }
  const t = typeof fields.type === "string" ? TYPES[fields.type] : undefined;
  const shapes = readShapes(splitRules(readRules(ctx.tree)).own).shapes;
  const allowed = new Set([...COMMON_FIELDS, ...(t?.needs ?? []), ...(t?.may ?? []), ...shapes.flatMap((s) => s.needs)]);
  for (const [from, to] of Object.entries(j.rename ?? {})) {
    if (!(from in fields) || to in fields || !allowed.has(to)) { why.push(W.notAFix(from)); continue; }
    if (allowed.has(from)) small = false;
    fields = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k === from ? to : k, v]));
    changed.push(to);
    rests.push(...lineOf(from));
  }
  for (const [k, v] of Object.entries(j.fields ?? {})) {
    if (v === null || !mayWrite(ctx, n, fields, k, v, shapes)) small = false;
    if (v === null) delete fields[k];
    else fields[k] = v;
    changed.push(k);
    // A written summary, type or tags rests on the text it was written from; any other field on its own line (VU26 VU35).
    if (["summary", "type", "tags"].includes(k)) rests.push(n.body);
    else rests.push(...lineOf(k), `${k}:`);
  }
  if (j.status !== undefined) {
    if (valuesOf(fields.status).length) small = false;
    fields.status = j.status;
    changed.push("status");
    rests.push(...lineOf("status"));
  }
  if (j.link !== undefined) {
    const link = /^\[\[([^\[\]\n]+)\]\]$/.exec(j.link)?.[1] ?? j.link;
    if (!ctx.seen.notes.some((o) => o.id === link && o.id !== n.id)) why.push(W.notALink(j.link));
    else body = appended(body.replace(/\n*$/, "\n"), `${wikiLink(link)}\n`);
    changed.push("link");
    rests.push(n.body);
  }
  if (why.length) return refuse(...why);
  if (!changed.length) return noChoice(cand);
  const text = withFields(`---\n---\n${body.startsWith("\n") || body.startsWith("\r\n") ? body : `\n${body}`}`, fields);
  if (text === null) return refuse(W.unwritable(n.id));
  // A type that puts the note elsewhere is a move, placed by its area or project (VU11 VU13).
  const type = typeof fields.type === "string" ? fields.type : null;
  if (type && type !== n.fields.type) {
    const area = j.place?.[n.id]?.area ?? (ctx.settings.areaFolders.includes(n.id.split("/")[0]!) ? n.id.split("/")[0] : undefined);
    const at = placeOf(ctx, text, area, [n.id], new Set());
    if ("refused" in at) return at;
    if (at.id !== n.id) {
      const map = { [n.id]: at.id };
      return { change: { key: `move:${n.id}`, what: `move ${titleOf(n)} to ${at.id}`, small: false, writes: [{ path: at.path, text }, { path: n.path, remove: true }, ...follow(ctx, byMap(map), new Set([n.id]))], rests: [n.id, `type: ${type}`], reads: at.reads, moved: map } };
    }
  }
  return { change: { key: `fields:${n.id}:${[...new Set(changed)].sort().join(",")}`, what: `${titleOf(n)}: ${[...new Set(changed)].join(", ")} written`, small, writes: [{ path: n.path, text }], rests, reads: [] } };
}

/**
 * Whether a small fix may write a field: a type, summary or tags that is missing, a type not on the list, a summary
 * too long or of several lines, a field the note's type or a declared shape needs that is empty, or a field that names
 * a note in plain words made a link to that note. Any other value is a fact, which Vault Maintenance never changes
 * (VU13 VU22 X17).
 */
function mayWrite(ctx: Ctx, n: WikiNoteRead, fields: Record<string, Field>, k: string, v: Field, shapes: ReturnType<typeof readShapes>["shapes"]): boolean {
  const now = valuesOf(fields[k]).filter((x) => x.trim());
  if (k === "type") return !now.length || !(typeof fields.type === "string" && fields.type in TYPES);
  if (k === "tags") return !now.some((tag) => /[\p{L}\p{N}]/u.test(tag));
  if (k === "summary") {
    const s = typeof fields.summary === "string" ? fields.summary.trim() : "";
    return !s || s.length > ctx.settings.longestSummary || s.includes("\n");
  }
  if (!now.length) {
    const t = typeof fields.type === "string" ? TYPES[fields.type] : undefined;
    return !!t?.needs.includes(k) || shapes.some((s) => shapeMissing(s, { ...n, fields }, n.id).includes(k));
  }
  if (!LINK_FIELDS.includes(k)) return false;
  const next = valuesOf(v);
  if (next.length !== now.length || now.some((x) => linksIn(x).length)) return false;
  return now.every((plain, i) => {
    const target = ctx.seen.notes.find((o) => o.id === linksIn(next[i]!)[0]);
    const names = target ? [target.title ?? "", ...valuesOf(target.fields.aliases)].map(sameTitle) : [];
    return names.includes(sameTitle(plain));
  });
}

/** The tag list with a synonym line that joins two tags under its Synonyms section, so a search finds both (VU17). */
function withSynonym(text: string | null, keep: string, other: string): string {
  const line = `- ${keep} = ${other}`;
  if (text === null) return `# Tags\n\n## Tags\n\n## Synonyms\n\n${line}\n`;
  const lines = text.split("\n");
  const head = lines.findIndex((l) => /^##\s+synonyms\s*$/i.test(l));
  if (head < 0) return appended(text, `## Synonyms\n\n${line}\n`);
  let at = head;
  for (let i = head + 1; i < lines.length && !/^##\s/.test(lines[i]!); i++) if (lines[i]!.trim()) at = i;
  lines.splice(at === head ? head + 1 : at + 1, 0, ...(at === head ? ["", line] : [line]));
  return lines.join("\n");
}

/**
 * An unknown item made what the model says: a note, through the Save tool on the yes, a binary kept in `files/` with
 * a note that names it, the same way, a control file in `.imprnt/`, or scratch removed. All of it waits for a yes
 * (VU40 VU23).
 */
function item(ctx: Ctx, path: string, j: Judgement, cand: Candidate): Made {
  const bytes = readFileSync(join(ctx.tree, path));
  const removal: StoredWrite = { path, remove: true };
  const base = { key: `item:${path}`, small: false, rests: [path, sha256(bytes)], reads: [] };
  if (j.becomes === "scratch") return { change: { ...base, what: `remove ${path}`, writes: [removal] } };
  if (j.becomes === "control") {
    const to = `.imprnt/${basename(path)}`;
    if (readText(ctx.tree, to) !== null) return refuse(W.placeTaken(to));
    return { change: { ...base, what: `move ${path} into .imprnt/`, writes: [{ path: to, base64: bytes.toString("base64") }, removal] } };
  }
  if ((j.becomes === "note" || j.becomes === "file") && j.note) {
    const writes: StoredWrite[] = [];
    let planned = j.note.text;
    let file: { base64: string; what: string; ext?: string } | undefined;
    if (j.becomes === "file") {
      // Planned as the Save tool keeps a binary, so the preview and the checks show the note as Save will write it.
      const name = basename(path);
      file = { base64: bytes.toString("base64"), what: slug(name.replace(/\.[^.]*$/, "")) || "file", ext: name.match(/\.[a-z0-9]+$/i)?.[0] };
      const kept = locked(ctx.tree, () => planSource(ctx.tree, { bytes, kind: "binary", what: file!.what, ext: file!.ext }, ctx.now));
      const n = parseNote(planned);
      const named = n.problem ? null : withFields(planned, { ...n.fields, source: [...valuesOf(n.fields.source), wikiLink(kept.path)] });
      if (named === null) return refuse(W.unwritable(path));
      planned = named;
      if (kept.write) writes.push({ path: kept.path, base64: file.base64 });
    }
    const at = placeOf(ctx, planned, j.note.area, [], new Set());
    if ("refused" in at) return at;
    writes.push({ path: at.path, text: planned }, removal);
    const save = { text: j.note.text, area: j.note.area, file, leaves: writes.filter((w) => w.path !== path).map((w) => w.path) };
    return { change: { ...base, what: `make ${path} the note ${at.id}`, writes, reads: at.reads, save } };
  }
  return j.becomes ? refuse(W.needsPlace(path)) : noChoice(cand);
}

/** Selected lines retain the heading that gave them their meaning, even when that heading stays in the source. */
function selectedWithHeadings(text: string, keep: (line: string, index: number) => boolean, carryTitle = true): string {
  const parents: { level: number; line: string }[] = [], written: typeof parents = [];
  const out: string[] = [];
  let title: (typeof parents)[number] | undefined;
  markdownLines(text).forEach((l, i) => {
    if (l.heading) {
      while (parents.length && parents.at(-1)!.level >= l.heading.level) parents.pop();
      parents.push({ level: l.heading.level, line: l.line });
      if (l.heading.level === 1) title ??= parents.at(-1);
    }
    if (!keep(l.line, i)) return;
    if (l.line.trim()) {
      for (const h of parents) {
        if (written.some((w) => w === h)) continue;
        while (written.length && written.at(-1)!.level >= h.level) written.pop();
        // Keep the title for an introduction; nested sections carry their own parents.
        if (h.line !== l.line && (h !== title || (carryTitle && parents.length === 1))) out.push(h.line, "");
        written.push(h);
      }
    }
    out.push(l.line);
  });
  return out.join("\n");
}

/**
 * A split: every paragraph moves word for word into exactly one note, the note with the main subject keeps its path
 * and every link to it, a link to a heading or block ID that moved points to the note it moved to, and code places each new note
 * from the type, area or project the model gives (VU44 VU05).
 */
function split(ctx: Ctx, n: WikiNoteRead, parts: SplitPart[]): Made {
  const body0 = bodyOf(n).replace(/\r\n/g, "\n");
  const blocks = paragraphsOf(body0);
  const title = blocks.findIndex((b) => /^#\s/.test(b));
  const all = parts.flatMap((p) => p.blocks);
  if (!parts.length || all.some((i) => !Number.isInteger(i) || i < 0 || i >= blocks.length || i === title) || new Set(all).size !== all.length) return refuse(W.badBlocks());
  const writes: StoredWrite[] = [];
  const reads: string[] = [];
  const taken = new Set<string>();
  const movedTo = new Map<string, string>();
  const ranges: [number, number][] = [];
  let offset = 0;
  for (const block of blocks) {
    const start = body0.indexOf(block, offset);
    ranges.push([start, start + block.length]);
    offset = start + block.length;
  }
  const selected = (indexes: number[], carryTitle = true) => {
    let at = 0;
    return selectedWithHeadings(body0, (line) => {
      const keep = !line.trim() || indexes.some((i) => at >= ranges[i]![0] && at < ranges[i]![1]);
      at += line.length + 1;
      return keep;
    }, carryTitle);
  };
  const body = selected(blocks.map((_, i) => i).filter((i) => !all.includes(i)));
  for (const p of parts) {
    // Each new note links the note it came from, so it links at least one note (VC12).
    const [intro, sections] = headedParts(selected(p.blocks, false), false);
    const text = withFields(`---\n---\n${intro}\n\n# ${p.title}\n\n${sections}\n\n${wikiLink(n.id)}\n`, p.fields);
    if (text === null) return refuse(W.unwritable(p.title));
    const at = placeOf(ctx, text, p.area, [], taken);
    if ("refused" in at) return at;
    writes.push({ path: at.path, text });
    reads.push(...at.reads);
    for (const i of p.blocks) {
      for (const l of markdownLines(blocks[i]!)) if (l.heading) movedTo.set(l.heading.text, at.id);
      for (const m of outsideCode(blocks[i]!).matchAll(/(?:^|\s)(\^[A-Za-z0-9-]+)[ \t]*(?:\|[ \t]*)?$/gm)) movedTo.set(m[1]!, at.id);
    }
  }
  writes.unshift({ path: n.path, text: headOf(n) + body.replace(/\n{3,}/g, "\n\n") });
  const to = (t: string, heading: string | null) => (t === n.id && heading !== null ? movedTo.get(heading) ?? null : null);
  const local = (t: string, h: string | null) => t ? to(t, h) : h === null ? null : movedTo.get(h) ?? n.id;
  for (const w of writes) w.text = rewriteLinks(w.text!, local);
  const links = follow(ctx, to, new Set([n.id]));
  return { change: { key: `split:${n.id}`, what: `split ${titleOf(n)} into ${parts.length + 1} notes`, small: false, writes: [...writes, ...links], rests: all.map((i) => blocks[i]!), reads } };
}

/** An oversized note deleted on a yes: every link to it becomes plain words, its title (VU43 VU19). */
function remove(ctx: Ctx, n: WikiNoteRead): Made {
  const title = titleOf(n);
  const writes: StoredWrite[] = [{ path: n.path, remove: true }];
  for (const o of ctx.seen.notes) {
    if (o.id === n.id) continue;
    const text = unlink(o.text, n.id, title);
    if (text !== o.text) writes.push({ path: o.path, text });
  }
  return { change: { key: `delete:${n.id}`, what: `delete ${title}`, small: false, writes, rests: [titleLine(n)], reads: [] } };
}
