import { wikiLink } from "../notes/links.ts";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readText, sameTitle, type WikiNoteRead } from "../check/findings.ts";
import { TAGS_FILE } from "../check/tags.ts";
import { appended, linksIn, mapInlineText, markdownLines, outsideCode, parseNote, splitArchive, valuesOf, withFields, wordCount, type Field } from "../notes/note.ts";
import { slug } from "../notes/slug.ts";
import { RULES_FILE, rulesChangedLine } from "../rules/change.ts";
import { readRules, rulesStamp, splitRules } from "../rules/rules.ts";
import { readShapes, shapeMissing } from "../rules/shapes.ts";
import { heldIn, isReplaced, stampOf, tableRows, typedStamps } from "../save/facts.ts";
import { placeNew, type Say } from "../save/save.ts";
import { typeOf } from "../save/shape.ts";
import { COMMON_FIELDS, LINK_FIELDS, TYPES } from "../save/types.ts";
import { paragraphsOf } from "../search/paragraphs.ts";
import type { Settings } from "../settings/settings.ts";
import { locked } from "../vault/lock.ts";
import { planSource, sha256 } from "../vault/records.ts";
import type { Base } from "./change.ts";
import { bodyOf, headOf, projectOf, titleOf } from "./fixes.ts";
import { followLinks, linkFirst, rewriteLinks, unlink, withArchive } from "./links.ts";
import type { Candidate, Change, Judgement, Listed, SplitPart, StoredWrite } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

// The model's judgement made into a change: code picks every path, writes every note and rewrites every link, and the
// model only names its choice (VU04 VU05). Nothing here writes: the change is checked before it is made (VU20 VU21).
// A judgement that names no choice the question takes, or one code cannot make, leaves the question open (VU01).

type Made = { change: Change } | { refused: string[] } | { listed: Listed } | { nothing: true };

interface Ctx { tree: string; vault: string; now: Date; seen: Base; settings: Settings }
type Held = Ctx & { held: () => Set<string> };

const refuse = (...why: string[]): Made => ({ refused: why });
const titleLine = (n: WikiNoteRead) => markdownLines(bodyOf(n)).find((l) => l.heading?.level === 1)?.line ?? "";
const noChoice = (c: Candidate) => refuse(W.noChoice(c.question));
/**
 * Who said a fact and when is the vault's mark, never the model's: every body a change puts together, from the model's
 * words, a record's or a field's, or from a note's own lines in a new order, keeps a stamp only on a line some note held
 * with it, checked as put together, before code rewrites a link in it (SZ37). Null when it does.
 */
const typedIn = (ctx: Held, body: string, prior = ""): Made | null => {
  const typed = typedStamps(body, ctx.held, prior);
  return typed.length ? refuse(...typed.map(W.stampTyped)) : null;
};

export function judge(c: Ctx, cand: Candidate, j: Judgement): Made {
  if (j.uncertain) return { listed: { what: W.uncertain(cand.question), about: cand.notes.map((n) => n.id) } };
  // The stamped lines of the notes, read once and only when a body holds a stamp its note did not. A new note made from
  // an item goes through the Save tool, which checks it the same way.
  const ctx: Held = { ...c, held: heldIn(() => c.seen.notes.map((n) => n.text)) };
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
      const body = linkFirst(bodyOf(n0!), name, t.id);
      const text = headOf(n0!) + body;
      const lines = Object.fromEntries(text.split("\n").flatMap((l, i) => l === n0!.text.split("\n")[i] ? [] : [[i, l]]));
      return { change: { key: `plain:${n0!.id}|${t.id}`, what: `${titleOf(n0!)}: ${name} links ${titleOf(t)}`, small: true, writes: [{ path: n0!.path, text }], rests: [cand.about![1]!], reads: [t.path], loss: { lines: { [n0!.path]: lines } } } };
    }
    case "alike-tags": {
      if (j.different) return { nothing: true };
      if (!j.same) return noChoice(cand);
      const [a, b] = cand.about as [string, string];
      if (j.keep !== a && j.keep !== b) return refuse(W.notOfPair(String(j.keep)));
      const other = j.keep === a ? b : a;
      const text = withSynonym(readText(ctx.tree, TAGS_FILE), j.keep, other);
      return { change: { key: `synonym:${[a, b].sort().join("|")}`, what: `join the tags ${other} and ${j.keep}`, small: false, writes: [{ path: TAGS_FILE, text }], rests: [a, b], reads: [], loss: {} } };
    }
    case "unknown-item": return item(ctx, cand.about![0]!, j, cand);
    case "points-to-raw": {
      if (j.holds) return { nothing: true };
      if (j.copy === undefined) return noChoice(cand);
      return copyIn(ctx, n0!, cand.about![0]!, cand.texts![0]!, j.copy);
    }
    case "oversized": {
      if (j.compact) return compact(ctx, n0!, j.compact);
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
      return { change: { key: "rules", what: "a shorter version of the Vault Rules", small: false, writes: [{ path: RULES_FILE, text: j.rules }], rests: [splitRules(old).own], reads: [], loss: {}, letGo: [RULES_FILE], line: rulesChangedLine(basename(ctx.vault), old, j.rules) } };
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

/** Apply a permitted field repair at its source lines, without exempting the same value elsewhere. */
function fieldRewrites(n: WikiNoteRead, fields: Record<string, Field>, keys: string[]): Record<number, string> {
  const lines: Record<number, string> = {};
  for (const key of keys) {
    const span = n.fieldLines[key];
    if (!span) continue;
    for (let i = span[0]; i < span[1]; i++) lines[i + 1] = i === span[0] ? `${key}: ${JSON.stringify(fields[key])}` : "";
  }
  return lines;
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
  const lines: Record<string, Record<number, string>> = {};
  for (const n of notes) {
    const p = j.place?.[n.id];
    if (!p || (!p.type && !p.area && !p.project)) return refuse(W.needsPlace(n.id));
    const fields: Record<string, Field> = { ...n.fields };
    if (p.type) fields.type = p.type;
    lines[n.path] = fieldRewrites(n, fields, p.type ? ["type"] : []);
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
  return { change: { key: `folder:${folder}`, what: `move the ${notes.length} notes of ${folder} to their folders`, small: false, writes: [...writes, ...follow(ctx, byMap(map), new Set(notes.map((n) => n.id)))], rests: [folder, ...notes.map((n) => n.id)], reads, loss: { links: map, fields: lines } } };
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

/** The fields a merge joins as lists; every other field keeps the kept note's value. */
const JOINED = ["aliases", "tags", "source"];

/**
 * A merge: the kept note gets every row of both and the other note's title as another name, the other note goes, and
 * every link to it points to the kept one. A field the other note holds a different value in keeps its label and value
 * as a line of the body, word for word, except type and summary, which describe the kept note. The model may write
 * the merged body; code checks that it loses nothing (VU12 VU39 VC26 VU19 VU22).
 */
function merge(ctx: Held, a: WikiNoteRead, b: WikiNoteRead, j: Judgement): Made {
  if (j.keep !== a.id && j.keep !== b.id) return refuse(W.notOfPair(String(j.keep)));
  const [k, o] = j.keep === a.id ? [a, b] : [b, a];
  if (k.problem || o.problem) return refuse(W.unwritable(k.problem ? k.id : o.id));
  const same = (f: string) => JSON.stringify(valuesOf(k.fields[f])) === JSON.stringify(valuesOf(o.fields[f]));
  const differing = Object.keys(o.fields).filter((f) => !JOINED.includes(f) && f !== "type" && f !== "summary" && k.fields[f] !== undefined && valuesOf(o.fields[f]).length && !same(f));
  const kept = differing.flatMap((f) => valuesOf(o.fields[f]).map((v) => `${f}: ${v}`));
  let body = j.body;
  if (body === undefined) {
    // Keep the other note's headings with its text; equal paragraphs under different headings differ in meaning.
    const [intro, sections] = headedParts(bodyOf(k).trim() === bodyOf(o).trim() ? "" : bodyOf(o));
    body = [kept.join("\n\n"), intro, bodyOf(k), sections].filter((s) => s.trim()).join("\n\n");
  }
  const typed = typedIn(ctx, body);
  if (typed) return typed;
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
  return { change: { key: `merge:${[a.id, b.id].sort().join("|")}`, what: `merge ${titleOf(o)} into ${titleOf(k)}`, small: false, writes: [...writes, ...follow(ctx, byMap(map), new Set([k.id, o.id]))], rests: pairRests(a, b), reads: [], loss: { links: map, fields: { [o.path]: fieldRewrites(o, { type: "", summary: "" }, ["type", "summary"]) } } } };
}

/** Namesakes given titles that tell them apart; each keeps its file name, and its old title joins its other names (VU12 IG47 IG15). */
function rename(ctx: Held, a: WikiNoteRead, b: WikiNoteRead, titles: Record<string, string>): Made {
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
    const typed = typedIn(ctx, body, n.text);
    if (typed) return typed;
    const aliases = [...valuesOf(n.fields.aliases), ...(n.title ? [n.title] : [])].filter((x, i, all) => all.indexOf(x) === i);
    const text = withFields(`---\n---\n${body}`, { ...n.fields, aliases });
    if (text === null) return refuse(W.unwritable(n.id));
    writes.push({ path: n.path, text });
  }
  return { change: { key: `rename:${[a.id, b.id].sort().join("|")}`, what: `retitle ${[a, b].map((n) => `${titleOf(n)} as ${next(n)}`).join(" and ")}`, small: false, writes, rests: pairRests(a, b), reads: [], loss: {} } };
}

/**
 * A note that breaks the rules repaired from the model's answer, each part only for its own defect: frontmatter that
 * does not parse rewritten whole, a missing type, summary or tags written, a summary too long shortened, a field a
 * type or a declared shape needs filled, an unknown field renamed to one the type has, a plain name in a field made a
 * link, a status field that holds dated history made current with the history moved into the body word for word, a
 * link added to a note that links none. Moved field values precede the first heading; added links follow the body.
 * A new type that puts the note in another folder is a move that waits for a yes (VU13 X17 VU11).
 */
function repair(ctx: Held, n: WikiNoteRead, j: Judgement, cand: Candidate): Made {
  let body = bodyOf(n);
  let fields: Record<string, Field>;
  const changed: string[] = [];
  const rests: string[] = [];
  const lineOf = (f: string) => n.front.filter((l) => l.startsWith(`${f}:`));
  // A whole frontmatter is written only for one that does not parse; one that parses gets only its own fixes.
  if (j.frontmatter !== undefined) {
    if (!n.problem) return refuse(W.parsesAlready(n.id));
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
    if (!(from in fields) || to in fields || allowed.has(from) || !allowed.has(to)) return refuse(W.notAFix(from));
    fields = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k === from ? to : k, v]));
    changed.push(to);
    rests.push(...lineOf(from));
  }
  for (const [k, v] of Object.entries(j.fields ?? {})) {
    if (v === null || !mayWrite(ctx, n, fields, k, v, shapes)) return refuse(W.notAFix(k));
    fields[k] = v;
    changed.push(k);
    // A written summary, type or tags rests on the text it was written from; any other field on its own line (VU26 VU35).
    if (["summary", "type", "tags"].includes(k)) rests.push(n.body);
    else rests.push(...lineOf(k), `${k}:`);
  }
  if (j.status !== undefined) {
    const old = valuesOf(fields.status);
    if ((old.join(" ").match(/\d{4}-\d{2}-\d{2}/g)?.length ?? 0) < 2) return refuse(W.notAFix("status"));
    fields.status = j.status;
    body = `${old.join("\n\n")}\n\n${body}`;
    changed.push("status");
    rests.push(...lineOf("status"));
  }
  if (j.link !== undefined) {
    if (!ctx.seen.findings.some((f) => f.kind === "unlinked" && f.about[0] === n.id)) return refuse(W.linksAlready(n.id));
    const link = /^\[\[([^\[\]\n]+)\]\]$/.exec(j.link)?.[1] ?? j.link;
    if (!ctx.seen.notes.some((o) => o.id === link && o.id !== n.id)) return refuse(W.notALink(j.link));
    body = appended(body.replace(/\n*$/, "\n"), `${wikiLink(link)}\n`);
    changed.push("link");
    rests.push(n.body);
  }
  if (!changed.length) return noChoice(cand);
  // A status field's history comes into the body from the frontmatter, where no reader takes a stamp as a fact.
  const typed = typedIn(ctx, body, n.text);
  if (typed) return typed;
  const text = withFields(`---\n---\n${body.startsWith("\n") || body.startsWith("\r\n") ? body : `\n${body}`}`, fields);
  if (text === null) return refuse(W.unwritable(n.id));
  const lines = { [n.path]: fieldRewrites(n, fields, Object.keys(j.fields ?? {}).filter((k) => ["summary", "type", ...LINK_FIELDS].includes(k))) };
  // A type that puts the note elsewhere is a move, placed by its area or project (VU11 VU13).
  const type = typeof fields.type === "string" ? fields.type : null;
  if (type && type !== n.fields.type) {
    const area = j.place?.[n.id]?.area ?? (ctx.settings.areaFolders.includes(n.id.split("/")[0]!) ? n.id.split("/")[0] : undefined);
    const at = placeOf(ctx, text, area, [n.id], new Set());
    if ("refused" in at) return at;
    if (at.id !== n.id) {
      const map = { [n.id]: at.id };
      return { change: { key: `move:${n.id}`, what: `move ${titleOf(n)} to ${at.id}`, small: false, writes: [{ path: at.path, text }, { path: n.path, remove: true }, ...follow(ctx, byMap(map), new Set([n.id]))], rests: [n.id, `type: ${type}`], reads: at.reads, loss: { links: map, fields: lines } } };
    }
  }
  return { change: { key: `fields:${n.id}:${[...new Set(changed)].sort().join(",")}`, what: `${titleOf(n)}: ${[...new Set(changed)].join(", ")} written`, small: true, writes: [{ path: n.path, text }], rests, reads: [], loss: { fields: lines } } };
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
  const base = { key: `item:${path}`, small: false, rests: [path, sha256(bytes)], reads: [], loss: {} };
  if (j.becomes === "scratch") return { change: { ...base, what: `remove ${path}`, writes: [removal], letGo: [path] } };
  if (j.becomes === "control") {
    const to = `.imprnt/${basename(path)}`;
    if (readText(ctx.tree, to) !== null) return refuse(W.placeTaken(to));
    return { change: { ...base, what: `move ${path} into .imprnt/`, writes: [{ path: to, base64: bytes.toString("base64") }, removal], letGo: [path] } };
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
    const save = { text: j.note.text, area: j.note.area, file, rules: rulesStamp(readRules(ctx.tree)), leaves: writes.filter((w) => w.path !== path).map((w) => w.path) };
    return { change: { ...base, what: `make ${path} the note ${at.id}`, writes, reads: at.reads, letGo: j.becomes === "file" ? [path] : [], becomes: { [path]: [at.path] }, save } };
  }
  return j.becomes ? refuse(W.needsPlace(path)) : noChoice(cand);
}

/** The project note whose Archive section lists a note's records, or the note itself when it names no project (VU38 VU42 VU43). */
function archiveHolder(ctx: Ctx, n: WikiNoteRead): WikiNoteRead {
  const p = projectOf(n);
  return (p && ctx.seen.notes.find((o) => o.id === p && typeOf(o) === "project")) || n;
}

/** A note's body with one more change: the same note, or the holder of its Archive section, may be written twice. */
function writeBoth(n: WikiNoteRead, body: string, holder: WikiNoteRead, add: string): StoredWrite[] {
  if (holder.id === n.id) return [{ path: n.path, text: headOf(n) + withArchive(body, [add]) }];
  return [{ path: n.path, text: headOf(n) + body }, { path: holder.path, text: headOf(holder) + withArchive(bodyOf(holder), [add]) }];
}

/**
 * Whether each paragraph of the data to copy is one run of the record's lines, word for word, the runs in the record's
 * order, and a table only whole (VU42).
 */
function wordForWord(record: string, copy: string): boolean {
  const lines = record.split("\n").map((l) => l.trimEnd());
  const table = lines.map((l) => l.includes("|"));
  let from = 0;
  for (const block of copy.split(/\n\s*\n/).map((b) => b.split("\n").map((l) => l.trimEnd())).filter((b) => b.some((l) => l.trim()))) {
    const at = lines.findIndex((_, i) => i >= from && block.every((l, k) => lines[i + k] === l));
    if (at < 0) return false;
    const end = at + block.length;
    // A table's rows go together: the run starts and ends where the table does.
    if ((table[at] && table[at - 1]) || (table[end - 1] && table[end])) return false;
    from = end;
  }
  return true;
}

/**
 * The data a note only pointed to, copied in from its raw record word for word, and the link to the record moved into
 * the Archive section of the note's project, or of the note itself (VU42 VC42). It waits for a yes.
 */
function copyIn(ctx: Held, n: WikiNoteRead, target: string, record: { path: string; text: string }, copy: string): Made {
  if (!copy.trim() || !wordForWord(record.text, copy)) return refuse(W.notWordForWord());
  // A record is no note, so a stamp only a record holds is none the vault wrote: checked where the copy lands.
  const typed = typedIn(ctx, appended(bodyOf(n).replace(/\n*$/, "\n"), `${copy.replace(/\n*$/, "")}\n`), n.text);
  if (typed) return typed;
  const words = basename(target).replace(/\.[^.]*$/, "");
  const unlinked = unlinkIn(bodyOf(n), target, words);
  const body = appended(unlinked.replace(/\n*$/, "\n"), `${copy.replace(/\n*$/, "")}\n`);
  const holder = archiveHolder(ctx, n);
  // The lines that held the link keep their words; the link itself is in the Archive section.
  const changed = (headOf(n) + unlinked).split("\n");
  const lines = Object.fromEntries(n.text.split("\n").flatMap((l, i) => changed[i] !== l ? [[i, changed[i]!]] : []));
  const held = splitArchive(n.body).rest.split("\n").filter((l) => linksIn(l).includes(target));
  return { change: { key: `copy:${n.id}|${target}`, what: `copy the data of ${basename(record.path)} into ${titleOf(n)}`, small: false, writes: writeBoth(n, body, holder, target), rests: held, reads: [record.path], loss: { lines: { [n.path]: lines } } } };
}

/** The body with the links to a record outside its Archive section made plain words. */
function unlinkIn(body: string, target: string, words: string): string {
  let inArchive = 0;
  return markdownLines(body).map((l) => {
    if (l.heading && inArchive && l.heading.level <= inArchive) inArchive = 0;
    if (l.heading && !inArchive && l.heading.text.toLowerCase() === "archive") inArchive = l.heading.level;
    return inArchive ? l.line : unlink(l.line, target, words);
  }).join("\n");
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
 * A compaction: only history, the lines the model names as replaced lines and past states, moves word for word into a
 * record in the raw archive; a current fact stays, the Archive section lists the record, and the body does not link it
 * (VU43 VU22 IG17).
 */
function compact(ctx: Held, n: WikiNoteRead, history: string[]): Made {
  const lines = bodyOf(n).split("\n");
  // A stamp in a code block is no fact, so an example of one is no current fact either.
  const code = markdownLines(bodyOf(n)).map((l) => l.code);
  const take = new Set<number>();
  for (const h of history) {
    const at = lines.findIndex((l, i) => !take.has(i) && l.trimEnd() === h.trimEnd());
    if (at < 0) return refuse(W.notALine(h));
    if (!code[at] && stampOf(lines[at]!) && !isReplaced(lines[at]!)) return refuse(W.currentFact(h.trim()));
    take.add(at);
  }
  if (!take.size) return refuse(W.notALine(""));
  const moved = [...take].sort((a, b) => a - b).map((i) => lines[i]!.trimEnd());
  const archived = selectedWithHeadings(bodyOf(n), (_, i) => take.has(i));
  const body = selectedWithHeadings(bodyOf(n), (_, i) => !take.has(i)).replace(/\n{3,}/g, "\n\n");
  // Lines taken out of a code block, such as its fence, leave a stamp the note held only as code read as a fact.
  const typed = typedIn(ctx, body, n.text);
  if (typed) return typed;
  const kept = locked(ctx.tree, () => planSource(ctx.tree, { bytes: archived + "\n", kind: "text", what: `${slug(titleOf(n)) || "note"} history`, folder: "archive" }, ctx.now));
  const holder = archiveHolder(ctx, n);
  const writes: StoredWrite[] = [...(kept.write ? [{ path: kept.path, text: String(kept.write.bytes) }] : []), ...writeBoth(n, body, holder, kept.path)];
  return { change: { key: `compact:${n.id}`, what: `compact ${titleOf(n)}: ${moved.length} lines of history into ${basename(kept.path)}`, small: false, writes, rests: moved, reads: [], loss: {}, becomes: { [n.path]: [n.path, kept.path] } } };
}

/**
 * A split: every paragraph moves word for word into exactly one note, the note with the main subject keeps its path
 * and every link to it, a link to a heading or block ID that moved points to the note it moved to, and code places each new note
 * from the type, area or project the model gives (VU44 VU05).
 */
function split(ctx: Held, n: WikiNoteRead, parts: SplitPart[]): Made {
  const body0 = bodyOf(n).replace(/\r\n/g, "\n");
  const blocks = paragraphsOf(body0);
  const title = blocks.findIndex((b) => /^#\s/.test(b));
  const all = parts.flatMap((p) => p.blocks);
  if (!parts.length || all.some((i) => !Number.isInteger(i) || i < 0 || i >= blocks.length || i === title) || new Set(all).size !== all.length) return refuse(W.badBlocks());
  const writes: StoredWrite[] = [];
  const reads: string[] = [];
  const taken = new Set<string>();
  const movedTo = new Map<string, string>();
  const movedRows = new Map<string, string>();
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
  const kept = typedIn(ctx, body, n.text);
  if (kept) return kept;
  for (const p of parts) {
    // Each new note links the note it came from, so it links at least one note (VC12).
    const [intro, sections] = headedParts(selected(p.blocks, false), false);
    const typed = typedIn(ctx, `${intro}\n\n# ${p.title}\n\n${sections}`, n.text);
    if (typed) return typed;
    const text = withFields(`---\n---\n${intro}\n\n# ${p.title}\n\n${sections}\n\n${wikiLink(n.id)}\n`, p.fields);
    if (text === null) return refuse(W.unwritable(p.title));
    const at = placeOf(ctx, text, p.area, [], taken);
    if ("refused" in at) return at;
    const lines = text.split("\n");
    for (const i of tableRows(lines)) {
      const before = lines[i]!;
      lines[i] = mapInlineText(before, (text) => text.replaceAll(`(replaced by ${wikiLink(n.id)})`, `(replaced by ${wikiLink(at.id)})`));
      if (lines[i] !== before) movedRows.set(before, lines[i]!);
    }
    writes.push({ path: at.path, text: lines.join("\n") });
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
  // Compare the original lines with exactly the link rewrites made in their outputs, preserving code (VU20).
  const lines = Object.fromEntries([n, ...ctx.seen.notes.filter((o) => links.some((w) => w.path === o.path))].map((o) => {
    const before = o.text.split("\n");
    const text = o.id === n.id ? before.map((l) => movedRows.get(l) ?? l).join("\n") : o.text;
    const after = rewriteLinks(text, o.id === n.id ? local : to).split("\n");
    return [o.path, Object.fromEntries(after.flatMap((l, i) => l === before[i] ? [] : [[i, l]]))];
  }));
  return { change: { key: `split:${n.id}`, what: `split ${titleOf(n)} into ${parts.length + 1} notes`, small: false, writes: [...writes, ...links], rests: all.map((i) => blocks[i]!), reads, loss: { lines }, becomes: { [n.path]: writes.map((w) => w.path) } } };
}

/** An oversized note deleted on a yes: every link to it becomes plain words, its title (VU43 VU19 VU20). */
function remove(ctx: Ctx, n: WikiNoteRead): Made {
  const title = titleOf(n);
  const writes: StoredWrite[] = [{ path: n.path, remove: true }];
  for (const o of ctx.seen.notes) {
    if (o.id === n.id) continue;
    const text = unlink(o.text, n.id, title);
    if (text !== o.text) writes.push({ path: o.path, text });
  }
  return { change: { key: `delete:${n.id}`, what: `delete ${title}`, small: false, writes, rests: [titleLine(n)], reads: [], loss: { plain: { [n.id]: title } }, letGo: [n.path] } };
}
