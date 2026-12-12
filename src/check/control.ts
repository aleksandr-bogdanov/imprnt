import { wikiLink } from "../notes/links.ts";
import { dirname } from "node:path";
import { appended, valuesOf } from "../notes/note.ts";
import type { Finding, WikiNoteRead } from "./findings.ts";

export const INDEX_FILE = ".imprnt/index.md";
export const REVIEW_FILE = ".imprnt/review.md";

/** The index: every note, by folder, with its summary, or its title when it has none, and its tags (VC31). */
export function indexOf(notes: WikiNoteRead[]): string {
  const folderOf = (id: string) => (dirname(id) === "." ? "(top)" : dirname(id));
  const sorted = [...notes].sort((a, b) => {
    const ka = `${folderOf(a.id)}\u0000${a.id}`;
    const kb = `${folderOf(b.id)}\u0000${b.id}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  const out = ["# Index", "", "Every note, by folder. Vault Check rebuilds this file whole on every run."];
  let folder = "";
  for (const n of sorted) {
    if (folderOf(n.id) !== folder) {
      folder = folderOf(n.id);
      out.push("", `## ${folder}`, "");
    }
    const summary = valuesOf(n.fields.summary).join(" ").trim() || n.title || n.id;
    const tags = valuesOf(n.fields.tags).map((t) => t.trim()).filter(Boolean);
    out.push(`- ${wikiLink(n.id)} ${summary.replace(/\s+/g, " ")}${tags.length ? ` Tags: ${tags.join(", ")}` : ""}`);
  }
  return out.join("\n") + "\n";
}

// Vault Check owns only the part of the review list between these markers; every line outside it stays (VC33).
const BEGIN = "<!-- vault-check: begin. Vault Check rewrites this part on every run. -->";
const END = "<!-- vault-check: end -->";

/**
 * The review list with Vault Check's part rewritten whole from the findings, or removed when none is left. Look-alike
 * tags stay out of it (VC16). Null when there is no review list and nothing to put in one.
 */
export function reviewWith(current: string | null, findings: Finding[]): string | null {
  const lines = findings.filter((f) => f.kind !== "alike-tags").map((f) => `- ${f.words}`);
  const part = lines.length ? `${BEGIN}\n${lines.join("\n")}\n${END}\n` : "";
  if (current === null) return part ? `# Review list\n\n${part}` : null;
  const start = current.indexOf(BEGIN);
  const end = start < 0 ? -1 : current.indexOf(END, start);
  if (start < 0 || end < 0) return part ? appended(current, part) : current;
  return current.slice(0, start) + part + current.slice(end + END.length).replace(/^\n/, "");
}
