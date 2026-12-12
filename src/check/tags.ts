import { appended } from "../notes/note.ts";

// The tag list, `.imprnt/tags.md`: every tag in use under "## Tags", one per line, and under "## Synonyms" lines that
// join tags meaning the same thing, such as "- finances = finance". Vault Check adds tags and never removes one or
// changes a synonym (VC32); a person or Vault Maintenance writes the synonyms.

export const TAGS_FILE = ".imprnt/tags.md";

export interface TagList {
  /** Every tag the list knows: under Tags or in a synonym. */
  known: Set<string>;
  /** Each tag's group of tags that a synonym joins, as one representative. */
  group: (tag: string) => string;
}

export function readTagList(text: string | null): TagList {
  const known = new Set<string>();
  const parent = new Map<string, string>();
  const root = (t: string): string => {
    const p = parent.get(t);
    if (p === undefined || p === t) return t;
    const r = root(p);
    parent.set(t, r);
    return r;
  };
  let section = "";
  for (const line of (text ?? "").split("\n")) {
    const h = line.match(/^##\s+(.*?)\s*$/);
    if (h) { section = h[1]!.toLowerCase(); continue; }
    const item = line.match(/^\s*-\s+(.*?)\s*$/)?.[1];
    if (!item) continue;
    if (section === "tags") known.add(item);
    if (section === "synonyms") {
      const joined = item.split("=").map((t) => t.trim()).filter(Boolean);
      for (const t of joined) known.add(t);
      for (const t of joined.slice(1)) parent.set(root(t), root(joined[0]!));
    }
  }
  return { known, group: root };
}

/**
 * The tag list with every tag in use that it does not know added at the end of its Tags section, in a fixed order; every
 * other line is kept. Null when there is no list and no tag to put in one.
 */
export function tagListWith(text: string | null, inUse: string[]): string | null {
  const { known } = readTagList(text);
  const added = [...new Set(inUse)].filter((t) => !known.has(t)).sort();
  if (!added.length) return text;
  const items = added.map((t) => `- ${t}`);
  if (text === null) return `# Tags\n\n## Tags\n\n${items.join("\n")}\n\n## Synonyms\n`;
  const lines = text.split("\n");
  const head = lines.findIndex((l) => /^##\s+tags\s*$/i.test(l));
  if (head < 0) return appended(text, `## Tags\n\n${items.join("\n")}\n`);
  let at = head;
  for (let i = head + 1; i < lines.length && !/^##\s/.test(lines[i]!); i++) if (/^\s*-\s+\S/.test(lines[i]!)) at = i;
  if (at === head) lines.splice(head + 1, 0, "", ...items);
  else lines.splice(at + 1, 0, ...items);
  return lines.join("\n");
}

export interface AlikeLimits { shortestTagCompared: number; longestTagStart: number; lettersApart: number }

/**
 * Pairs of tags that look like one tag (VC16): one starts the other and is at most a few letters shorter, or they differ
 * by a letter, the shorter long enough to compare. Tags that differ only by a number, and tags a synonym joins, are not
 * reported. Nothing is merged.
 */
export function alikeTags(tags: string[], list: TagList, limits: AlikeLimits): [string, string][] {
  const sorted = [...new Set(tags)].sort();
  const pairs: [string, string][] = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const [a, b] = [sorted[i]!, sorted[j]!];
      const [short, long] = a.length <= b.length ? [a, b] : [b, a];
      if ((short.match(/\p{L}/gu)?.length ?? 0) < limits.shortestTagCompared) continue;
      if (list.group(a) === list.group(b)) continue;
      if (a.replace(/\p{N}+/gu, "0") === b.replace(/\p{N}+/gu, "0")) continue;
      const starts = long.startsWith(short) && long.length - short.length <= limits.longestTagStart;
      if (starts || distance(a, b, limits.lettersApart) <= limits.lettersApart) pairs.push([a, b]);
    }
  }
  return pairs;
}

/** The edit distance of two words, counted only up to `most + 1`, which is all the caller needs. */
function distance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}
