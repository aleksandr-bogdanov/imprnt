import { linksIn, markdownLines, valuesOf, type Note } from "../notes/note.ts";

/**
 * A note shape the vault declares in its own part of the Vault Rules (RL28): notes of one type that carry a tag, or that
 * belong to a project, need some fields. It is text, never a program.
 */
export interface Shape {
  /** The line as the vault wrote it, without its list mark. */
  line: string;
  type: string;
  by: "tag" | "project";
  value: string;
  needs: string[];
}

// "A note tagged transaction needs an amount and a category." or "A note of project boiler needs a date."
const SHAPE = /^(?:an? )?(\S+) (tagged|of project) (\S+) needs (.+?)\.?$/i;

/** The shapes declared under a heading "Note shapes" in the vault's own part, and the lines there that are no shape. */
export function readShapes(own: string): { shapes: Shape[]; unread: string[] } {
  const shapes: Shape[] = [];
  const unread: string[] = [];
  let level = 0;
  for (const { line, code, heading: h } of markdownLines(own)) {
    if (h) { level = h.text.toLowerCase() === "note shapes" ? h.level : 0; continue; }
    const item = line.match(/^\s*[-*]\s+(.*?)\s*$/)?.[1];
    if (!level || code || !item) continue;
    const m = item.match(SHAPE);
    const needs = m ? m[4]!.split(/,|\band\b/).map((f) => f.trim().replace(/^(?:an?|the)\s+/i, "").trim()).filter(Boolean) : [];
    if (!m || !needs.length) { unread.push(item); continue; }
    shapes.push({ line: item, type: m[1]!.toLowerCase(), by: m[2]!.toLowerCase() === "tagged" ? "tag" : "project", value: m[3]!, needs });
  }
  return { shapes, unread };
}

/** The fields a note lacks for a shape, or none when the shape does not pick the note or the note fits it. */
export function shapeMissing(shape: Shape, note: Note, id: string): string[] {
  if (String(note.fields.type ?? "").toLowerCase() !== shape.type) return [];
  if (shape.by === "tag" && !valuesOf(note.fields.tags).includes(shape.value)) return [];
  if (shape.by === "project" && !inProject(note, id, shape.value)) return [];
  return shape.needs.filter((f) => valuesOf(note.fields[f]).every((v) => !v.trim()));
}

/** A note belongs to a project when its `project` field names it or it sits in the project's folder (IG20). */
function inProject(note: Note, id: string, project: string): boolean {
  if (id.startsWith(`projects/${project}/`)) return true;
  return valuesOf(note.fields.project).some((v) => {
    const target = linksIn(v)[0] ?? v.trim();
    return target === project || target === `projects/${project}`;
  });
}
