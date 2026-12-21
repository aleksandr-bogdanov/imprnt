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

/** A tag's spelling with case and the parts that only separate words set aside: `Tax-Return`, `tax_return` and `tax return` are one. */
const spelling = (tag: string) => tag.toLowerCase().replace(/[-_\s]+/g, "-");

/** Whether `long` is `short`'s plain English plural: with -s, or with -es after s, x, z, ch or sh. */
const pluralOf = (short: string, long: string) =>
  long === `${short}s` || (long === `${short}es` && /(?:s|x|z|ch|sh)$/.test(short));

/**
 * Pairs of tags that are provably one tag written two ways (VC16): the same once case and word separators are set
 * aside, or one the other's plain English plural. Whether two different words mean the same thing is a judgement of
 * meaning, Vault Maintenance's model's to make (VU17), never a spelling distance's. Tags a synonym joins are not
 * reported. Nothing is merged.
 */
export function alikeTags(tags: string[], list: TagList): [string, string][] {
  const sorted = [...new Set(tags)].sort();
  const pairs: [string, string][] = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const [a, b] = [sorted[i]!, sorted[j]!];
      if (list.group(a) === list.group(b)) continue;
      const [x, y] = [spelling(a), spelling(b)];
      if (x === y || pluralOf(x, y) || pluralOf(y, x)) pairs.push([a, b]);
    }
  }
  return pairs;
}
