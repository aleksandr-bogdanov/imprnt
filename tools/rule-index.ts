// The rule index: every rule ID that the core and Hub spec pages use, with the page and section it sits under and the build unit
// that owns it. The pages are the truth; `specs/rules.json` is generated from them plus the hand-reviewed unit mapping in
// `tools/rule-units.ts`, so a rule added to a page cannot slip past the build unnoticed.
//
//   bun tools/rule-index.ts          check: exit 1 when rules.json is missing an ID a page has, holds one no page has, or is stale
//   bun tools/rule-index.ts --write  regenerate rules.json (fails when a core rule has no unit in tools/rule-units.ts)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HUB_PAGES, UNITS, type UnitMapping } from "./rule-units.ts";

export const ROOT = join(import.meta.dir, "..");

/** The core and Hub pages and the ID prefix each one owns. A page cites other pages' IDs as links; only its own prefix is its rules. */
export const PAGES: Record<string, string> = {
  "000-everywhere.md": "X",
  "100-set-up-a-vault.md": "SU",
  "101-save-a-note.md": "IG",
  "102-find-a-note.md": "RC",
  "103-vault-check.md": "VC",
  "104-harvest.md": "HV",
  "106-documents.md": "DC",
  "107-rules.md": "RL",
  "109-vault-maintenance.md": "VU",
  "200-install-hub.md": "IH",
  "201-message.md": "MS",
  "202-progress.md": "PC",
  "203-voice-photos.md": "VN",
  "204-chats.md": "CH",
  "205-slots.md": "SL",
  "206-cut-off-turn.md": "CT",
  "207-engines-and-presets.md": "EN",
  "208-logins-and-usage.md": "LG",
  "209-workers.md": "WK",
  "210-councils.md": "CO",
  "211-agent-messages.md": "AM",
  "212-approve.md": "AP",
  "213-vault-sync.md": "SY",
  "214-backup.md": "BK",
  "215-self-repair.md": "SR",
  "216-watchers.md": "WA",
  "217-grafana.md": "GF",
  "218-the-board.md": "BD",
  "219-secrets.md": "SE",
  "220-move-a-chat.md": "MV",
  "221-shared-zone.md": "SZ",
  "222-instructions.md": "PL",
  "223-mac-app.md": "MA",
  "224-mail.md": "ML",
  "225-plugins.md": "PG",
  "226-reminders.md": "RM",
};

/** Where on a page an ID was seen. Only `rule` and `hub` make an ID a live rule; the others restate or retire it. */
export type Zone = "rule" | "hub" | "retired" | "summary" | "warning" | "acceptance";

export interface Sighting {
  zones: Set<Zone>;
  /** The section of the first sighting in each zone. */
  heading: Partial<Record<Zone, string>>;
  /** The section of the first line in each zone that states the rule itself, not one that cites it. */
  defined: Partial<Record<Zone, string>>;
}

export type Unit = UnitMapping["unit"];

export interface RuleEntry {
  page: string;
  heading: string;
  unit: Unit;
  test: "auto" | "manual";
  reason?: string;
  retired?: true;
}

const ID_RE = /`([A-Z]{1,2}\d{2})`/g;

/**
 * The IDs a line states as its own rule: the run of backticked IDs that ends a rule line (after its status mark), or the last
 * cell of a table row. An ID inside the sentence, or in a link to another page, only cites the rule.
 */
export function definedIds(line: string): string[] {
  const t = line.replace(/\s+$/, "");
  const cells = t.match(/^\|(.*)\|$/);
  const tail = cells ? (cells[1]!.split("|").pop() ?? "") : (t.match(/((?:\s*`[A-Z]{1,2}\d{2}`)+)$/)?.[1] ?? "");
  if (!cells && tail === "") return [];
  if (cells && !/^\s*(`[A-Z]{1,2}\d{2}`\s*|\[`[A-Z]{1,2}\d{2}`\]\([^)]*\)\s*)+$/.test(tail)) return [];
  return [...tail.matchAll(/(?<!\[)`([A-Z]{1,2}\d{2})`(?!\])/g)].map((m) => m[1]!);
}

/** Every own-prefix ID on one page, with the zones it was seen in and the section heading of its first sighting in each zone. */
export function scanPage(text: string, prefix: string): Map<string, Sighting> {
  const found = new Map<string, Sighting>();
  let heading = "";
  let inHub = false;
  let inRetired = false;
  let inFence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const h = line.match(/^(#{2,3})\s+(.+?)\s*$/);
    if (h) {
      heading = h[2]!;
      // Everything from "## With the Hub" to the end of the page is the hub's, its subsections included.
      if (h[1] === "##" && heading.toLowerCase() === "with the hub") inHub = true;
      continue;
    }
    if (/<summary>\s*Retired rules\s*<\/summary>/.test(line)) { inRetired = true; continue; }
    if (inRetired && /<\/details>/.test(line)) { inRetired = false; continue; }
    let zone: Zone;
    if (inRetired) zone = "retired";
    else if (/^>\s*(\[!warning\]|-)/.test(line) || (/^>/.test(line) && /Not true yet/.test(line))) zone = "warning";
    else if (heading === "In one minute") zone = "summary";
    else if (heading === "Acceptance tests" || /^(Acceptance tests|Tests) with the hub/i.test(line)) zone = inHub ? "hub" : "acceptance";
    else zone = inHub ? "hub" : "rule";
    const defining = new Set(definedIds(line));
    const section = zone === "retired" ? "Retired rules" : heading;
    for (const m of line.matchAll(ID_RE)) {
      const id = m[1]!;
      const own = id.startsWith(prefix) && /^\d{2}$/.test(id.slice(prefix.length));
      if (!own) continue;
      const s = found.get(id) ?? { zones: new Set<Zone>(), heading: {}, defined: {} };
      s.zones.add(zone);
      if (s.heading[zone] === undefined) s.heading[zone] = section;
      if (defining.has(id) && s.defined[zone] === undefined) s.defined[zone] = section;
      found.set(id, s);
    }
  }
  return found;
}

const ZONE_ORDER: Zone[] = ["rule", "hub", "retired", "summary", "warning", "acceptance"];

/** The entry for one ID: the unit comes from the mapping for a core rule, and from the page itself for a hub-only or retired one. */
export function entryFor(id: string, page: string, s: Sighting, units: Record<string, UnitMapping>): RuleEntry | string {
  const first = ZONE_ORDER.find((z) => s.zones.has(z))!;
  // A rule stated in core's part of the page is core's, even when the hub adds to it; one that core's part only cites and
  // the hub's part states is the hub's.
  const core = s.defined.rule !== undefined || (s.zones.has("rule") && s.defined.hub === undefined);
  const heading = (core ? s.defined.rule : s.defined.hub) ?? s.heading[first] ?? "";
  const live = s.zones.has("rule") || s.zones.has("hub");
  if (!live) {
    if (s.zones.has("retired")) return { page, heading, unit: "later", test: "manual", reason: "retired: the ID appears only in a Retired line", retired: true };
    // A page not in this build may still lack rule lines; it is read again before it is built.
    if (HUB_PAGES[page]?.unit === "later") return { page, heading, unit: "later", test: "manual", reason: "the page is not built yet and states this ID only outside its rule lines" };
    return `${id} (${page}) appears only in ${[...s.zones].join(", ")}: give it a rule line on the page or a mapping`;
  }
  const hubPage = HUB_PAGES[page];
  const mapped = units[id] ?? (hubPage && { unit: hubPage.sections?.[heading] ?? hubPage.unit });
  if (mapped === undefined) {
    if (!core) return { page, heading, unit: "hub", test: "auto" };
    return `${id} (${page}, "${heading}") has no unit in tools/rule-units.ts`;
  }
  const entry: RuleEntry = { page, heading, unit: mapped.unit, test: mapped.test ?? "auto" };
  if (mapped.reason !== undefined) entry.reason = mapped.reason;
  if (entry.test === "manual" && entry.reason === undefined) return `${id} is manual and needs a reason in tools/rule-units.ts`;
  return entry;
}

/** The whole index from the pages, sorted by ID, or the list of problems that stop it. */
export function buildIndex(readPage: (name: string) => string, units: Record<string, UnitMapping> = UNITS):
  { index: Record<string, RuleEntry>; problems: string[] } {
  const index: Record<string, RuleEntry> = {};
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [page, prefix] of Object.entries(PAGES)) {
    for (const [id, s] of scanPage(readPage(page), prefix)) {
      seen.add(id);
      const e = entryFor(id, page, s, units);
      if (typeof e === "string") problems.push(e); else index[id] = e;
    }
  }
  for (const id of Object.keys(units)) if (!seen.has(id)) problems.push(`${id} is mapped in tools/rule-units.ts but no page has it`);
  const sorted: Record<string, RuleEntry> = {};
  for (const id of Object.keys(index).sort(compareIds)) sorted[id] = index[id]!;
  return { index: sorted, problems };
}

/** Page order first (X, SU, IG, ...), then the number. */
export function compareIds(a: string, b: string): number {
  const order = Object.values(PAGES);
  const pa = order.indexOf(a.replace(/\d+$/, "")), pb = order.indexOf(b.replace(/\d+$/, ""));
  return pa - pb || a.localeCompare(b);
}

/** What differs between the index the pages give and the one on disk: missing, extra and stale IDs. */
export function compareIndex(fresh: Record<string, RuleEntry>, onDisk: Record<string, RuleEntry>): string[] {
  const out: string[] = [];
  for (const id of Object.keys(fresh)) {
    if (!(id in onDisk)) out.push(`${id} (${fresh[id]!.page}) is on a page but missing from specs/rules.json`);
    else if (JSON.stringify(fresh[id]) !== JSON.stringify(onDisk[id])) out.push(`${id} in specs/rules.json is stale: run bun tools/rule-index.ts --write`);
  }
  for (const id of Object.keys(onDisk)) if (!(id in fresh)) out.push(`${id} is in specs/rules.json but on no page`);
  return out;
}

/** `--root <dir>` reads `<dir>/specs` and `<dir>/specs/rules.json` instead of this repository's, for tests. */
export function main(args: string[]): number {
  const at = args.indexOf("--root");
  const root = at >= 0 && args[at + 1] ? args[at + 1]! : ROOT;
  const RULES_JSON = join(root, "specs", "rules.json");
  const read = (name: string) => readFileSync(join(root, "specs", name), "utf8");
  const { index, problems } = buildIndex(read);
  if (problems.length) {
    for (const p of problems) console.error(p);
    return 1;
  }
  if (args.includes("--write")) {
    writeFileSync(RULES_JSON, JSON.stringify(index, null, 2) + "\n");
    const counts = new Map<string, number>();
    for (const e of Object.values(index)) counts.set(String(e.retired ? "retired" : e.unit), (counts.get(String(e.retired ? "retired" : e.unit)) ?? 0) + 1);
    console.log(`wrote ${Object.keys(index).length} rule IDs: ${[...counts].map(([u, n]) => `${u}=${n}`).join(" ")}`);
    return 0;
  }
  let onDisk: Record<string, RuleEntry>;
  try { onDisk = JSON.parse(readFileSync(RULES_JSON, "utf8")); } catch {
    console.error("specs/rules.json is missing or does not parse: run bun tools/rule-index.ts --write");
    return 1;
  }
  const diff = compareIndex(index, onDisk);
  for (const d of diff) console.error(d);
  if (!diff.length) console.log(`specs/rules.json is current: ${Object.keys(index).length} rule IDs.`);
  return diff.length ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
