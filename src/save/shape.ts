import { linksIn, parseNote, valuesOf, type Note } from "../notes/note.ts";
import { shapeMissing, type Shape } from "../rules/shapes.ts";
import type { Settings } from "../settings/settings.ts";
import { REASONS, type Reason } from "./reasons.ts";
import { COMMON_FIELDS, LINK_FIELDS, TYPES } from "./types.ts";

/**
 * The checks of one note's shape that Vault Check does not run: it parses, has a type from the list, a one-line summary
 * no longer than the setting, tags and a title, the fields its type needs, only fields its type or a declared note
 * shape has, links in the fields that name a note, and a file name no longer than the setting (IG04 IG48). Whether
 * the note fits the shapes is Vault Check's finding, which the Save tool refuses like any new one (RL28). The Save tool
 * runs these on every note it writes, and the next tool call on every note written around it (X39). `name` is the
 * note's file name without `.md`.
 */
export function shapeReasons(settings: Settings, shapes: Shape[], id: string, text: string, name: string): Reason[] {
  const out: Reason[] = [];
  const add = (code: Reason["code"], rule: string, words: string) => out.push({ code, rule, note: id, words });
  const note = parseNote(text);
  if (note.problem) {
    add("UNPARSED", "IG48", REASONS.unparsed(note.problem));
    return out;
  }
  const type = typeOf(note);
  const t = type ? TYPES[type] : undefined;
  if (!t) add("BAD_TYPE", "IG04", REASONS.badType(Object.keys(TYPES)));
  const summary = note.fields.summary;
  if (typeof summary !== "string" || !summary.trim() || summary.trim().includes("\n") || summary.trim().length > settings.longestSummary) {
    add("BAD_SUMMARY", typeof summary === "string" && summary.trim().length > settings.longestSummary ? "IG48" : "IG04", REASONS.badSummary(settings.longestSummary));
  }
  // A tag with no letter or digit is no tag, as Vault Check counts them (VC15).
  if (!valuesOf(note.fields.tags).some((tag) => /[\p{L}\p{N}]/u.test(tag))) add("NO_TAGS_OR_TITLE", "IG04", REASONS.noTagsOrTitle("tags"));
  if (!note.title?.trim()) add("NO_TAGS_OR_TITLE", "IG04", REASONS.noTagsOrTitle("title"));
  if (name.length > settings.longestNoteName) add("NAME_TOO_LONG", "IG48", REASONS.nameTooLong(name, settings.longestNoteName));
  if (!t) return out;

  const filled = (f: string) => valuesOf(note.fields[f]).some((v) => v.trim());
  const lacking = t.needs.filter((f) => !filled(f));
  if (lacking.length) add("MISSING_FIELDS", "IG04", REASONS.missingFields(lacking));
  // The fields a declared shape asks of this note are fields it may have (RL28).
  const picked = shapes.filter((s) => picks(s, note, id));
  // Only an org and a thing carry kind, and no note carries domain, whatever a shape asks for (IG20).
  const reserved = (f: string) => (f === "kind" && !t.needs.includes("kind")) || f === "domain";
  const allowed = new Set([...COMMON_FIELDS, ...t.needs, ...(t.may ?? []), ...picked.flatMap((s) => s.needs)]);
  const unknown = Object.keys(note.fields).filter((f) => reserved(f) || (t.may !== null && !allowed.has(f)));
  if (unknown.length) add("UNKNOWN_FIELD", "IG48", REASONS.unknownField(unknown));
  const plain = LINK_FIELDS.filter((f) => valuesOf(note.fields[f]).some((v) => v.trim() && !linksIn(v).length));
  if (plain.length) add("NOT_A_LINK", "IG48", REASONS.notALink(plain));
  return out;
}

/** The note's type when it is one on the list: an own entry of the type table, never a name objects carry (IG04). */
export function typeOf(note: Note): string | null {
  const t = note.fields.type;
  return typeof t === "string" && Object.prototype.hasOwnProperty.call(TYPES, t) ? t : null;
}

/** Whether a shape picks a note, whether or not the note fits it: its fields taken away, the shape finds them missing. */
function picks(s: Shape, note: Note, id: string): boolean {
  const probe: Note = { ...note, fields: { ...note.fields } };
  for (const f of s.needs) delete probe.fields[f];
  return shapeMissing(s, probe, id).length > 0;
}
