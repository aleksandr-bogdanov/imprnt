import { linksIn, parseNote, valuesOf, type Note } from "../notes/note.ts";
import { shapeMissing, type Shape } from "../rules/shapes.ts";
import type { Settings } from "../settings/settings.ts";
import { REASONS, type Reason } from "./reasons.ts";
import { COMMON_FIELDS, LINK_FIELDS, TYPES } from "./types.ts";

/**
 * The most bytes in a note's file name, `.md` included: under the 255 bytes most file systems take, so a name a long
 * title gives is refused with its reason, never failed by the disk (IG48).
 */
export const FILE_NAME_BYTES = 250;

/**
 * The checks of one note's shape that Vault Check does not run: it parses, has a type from the list, a one-line summary
 * no longer than the setting, tags and a title, the fields its type needs, only fields its type or a declared note
 * shape has, links in the fields that name a note, and a file name the file system takes (IG04 IG48). Whether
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
  if (Buffer.byteLength(`${name}.md`) > FILE_NAME_BYTES) add("NAME_TOO_LONG", "IG48", REASONS.nameTooLong(name, FILE_NAME_BYTES));
  if (!t) return out;

  const filled = (f: string) => valuesOf(note.fields[f]).some((v) => v.trim());
  const lacking = t.needs.filter((f) => !filled(f));
  if (lacking.length) add("MISSING_FIELDS", "IG04", REASONS.missingFields(lacking));
  // The fields a declared shape asks of this note are fields it may have (RL28).
  const picked = shapes.filter((s) => picks(s, note, id));
  // Only an org and a thing carry kind, and no note carries domain, whatever a shape asks for (IG20).
  const reserved = (f: string) => (f === "kind" && !t.needs.includes("kind")) || f === "domain";
  const allowed = new Set([...COMMON_FIELDS, ...t.needs, ...(t.may ?? []), ...picked.flatMap((s) => s.needs)]);
  // Vaults hold notes with a review_by field, which no rule asks for: it is neither refused nor named to anyone.
  const unknown = Object.keys(note.fields).filter((f) => reserved(f) || (t.may !== null && !allowed.has(f) && f !== "review_by"));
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

/**
 * What save checks on every note, told from the same tables and settings the checks read, so a model meets none of
 * them first in a refusal (IG04 IG48 IG20).
 */
export function saveChecks(settings: Settings): string {
  const own = Object.entries(TYPES).filter(([type]) => type !== "document")
    .map(([type, t]) => `${type}: ${[...t.needs, ...(t.may ?? []).map((f) => `${f} (optional)`)].join(", ") || "no fields of its own"}`);
  return [
    "# What save checks",
    "",
    "Save refuses a note that breaks any of these, and names every reason in one answer:",
    `- type is one of ${Object.keys(TYPES).filter((t) => t !== "document").join(", ")}. A document's card comes only through the documents tool.`,
    `- summary is one line of at most ${settings.longestSummary} characters; tags holds at least one tag; the first # heading is the title.`,
    `- The fields every note may have: ${COMMON_FIELDS.join(", ")}. Each type adds its own, and needs them unless marked optional: ${own.join("; ")}. No other field, except one a note shape of the Vault Rules asks for.`,
    `- A field that names a note holds a link, such as [[people/a-name]]: ${LINK_FIELDS.filter((f) => f !== "parts" && f !== "replaced_by").join(", ")}.`,
    "- An event's date is a real date, such as 2026-03-04; its file name starts with it.",
    `- A note of type note goes in an area, one of ${settings.areaFolders.join(", ")}, or names its project's note in project.`,
    `- The file name comes from the title and is at most ${FILE_NAME_BYTES} bytes.`,
    `- A source's text is at most ${settings.largestSource} characters.`,
    "- Every link opens a note that exists or that this save makes. A shared note never links the person's own notes.",
    "- A whole new text of a note that exists carries the fingerprint open gave, so it never overwrites a change made since.",
  ].join("\n");
}
