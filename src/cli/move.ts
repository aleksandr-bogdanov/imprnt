import { readFileSync } from "node:fs";
import { CoreError, MoveRefused, SplitRefused } from "../errors.ts";
import { line } from "../text/catalog.ts";
import { show } from "../text/out.ts";
import { locateVault } from "../vault/locate.ts";
import { move } from "../zone/move.ts";
import { parseArgs, valueOf } from "./args.ts";

const REFUSED = 2;

/**
 * `imprnt move <note> <to>`: shares a note into the zone (`shared`), takes it back (`own`) or renames it (a new ID),
 * for the Hub's buttons, which run it after a person's press; a model has no move tool (SZ14 X33). `--yes` is the
 * person's yes for transcripts and chat exports, `--excerpt <record>=<file>` the part of a record that also feeds
 * private notes, `--shared-half <file> --own-half <file>` a note split once, `--told <file>` its shared half's lines told about another member, one a line, `--mark <hex>` the mark both commits carry,
 * `--expect <sha256>` the note's fingerprint as the person was asked about it, `--dry-run` only plans. With `--json` the answer
 * is one JSON object for the Hub.
 */
export function moveCommand(argv: string[]): number {
  const p = parseArgs("move", argv, { valued: ["--vault", "--excerpt", "--shared-half", "--own-half", "--told", "--mark", "--expect"], bare: ["--yes", "--dry-run", "--json"], words: true });
  if (p.help) { show("out", line("moveUsage")); return 0; }
  const json = p.flags.some(([f]) => f === "--json");
  const [note, to] = p.words;
  if (!note || !to || p.words.length > 2) throw new CoreError("BAD_ARGUMENTS", line("moveNeeds"));
  const excerpts: Record<string, string> = {};
  for (const [f, v] of p.flags) {
    if (f !== "--excerpt") continue;
    const at = String(v).indexOf("=");
    if (at < 1) throw new CoreError("BAD_ARGUMENTS", line("moveNeeds"));
    excerpts[String(v).slice(0, at)] = readFileSync(String(v).slice(at + 1), "utf8");
  }
  const shared = valueOf(p, "--shared-half");
  const own = valueOf(p, "--own-half");
  const told = valueOf(p, "--told");
  if ((shared === undefined) !== (own === undefined) || (told !== undefined && shared === undefined)) throw new CoreError("BAD_ARGUMENTS", line("moveNeeds"));
  const vault = locateVault({ vault: valueOf(p, "--vault") });
  try {
    const a = move(vault, {
      note, to, yes: p.flags.some(([f]) => f === "--yes"), excerpts, dryRun: p.flags.some(([f]) => f === "--dry-run"), mark: valueOf(p, "--mark"), expect: valueOf(p, "--expect"),
      ...(shared !== undefined ? { split: { shared: readFileSync(shared, "utf8"), own: readFileSync(own!, "utf8"), told: told === undefined ? [] : readFileSync(told, "utf8").split("\n").filter((l) => l.trim()) } } : {}),
    });
    show("out", json ? line("json", { json: JSON.stringify(a) }) : line("moved", { from: a.from, to: a.to, records: a.records.join(", ") || "-" }));
    return 0;
  } catch (e) {
    if (!json || !(e instanceof CoreError)) throw e;
    show("out", line("json", { json: JSON.stringify({ status: "refused", code: e.code, words: e.message, ...(e instanceof SplitRefused ? { lost: e.lost, fewer: e.fewer, added: e.added, divided: e.divided, unlinked: e.unlinked } : {}), ...(e instanceof MoveRefused ? { why: e.why } : {}) }) }));
    return REFUSED;
  }
}
