// Test-only: the made-up mails in cases/, each with the expected answer beside it. The tests run them through the Hub with
// a fake reader that gives `fake`, wrong on purpose where code alone must hold, and scripts/mail-cases.ts puts the same
// mails to a real reader and compares its answer with `expect`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Facts } from "./facts.ts";

const FOLDER = join(import.meta.dir, "cases");
export interface Case {
  name: string; raw: string; about: string;
  /** What a right reader says; a list is any of them. */
  expect: Record<string, unknown>;
  fake: Record<string, unknown>;
  facts?: Partial<Facts>;
  open?: { line: string; arrived: string; by: string | null; matter: string | null }[];
  /** Words the reader itself may not write, though the Hub would drop its line. */
  never?: string[];
  /** Mails that came before it. */
  before?: { from: string; subject: string; body: string; fake: Record<string, unknown> }[];
  /** What the person sees and where the mail ends. `open` is the subject of an earlier mail that must still be open. */
  told: { place?: string | string[]; live?: string | null; loud?: boolean; /** The whole line, where all of it is the Hub's own. */ line?: string; has: string[]; not: string[]; open?: string };
}
/** What the reader answers about a mail when a test names no more: a letter that needs nothing. */
export const verdict = (more: Record<string, unknown> = {}): string =>
  JSON.stringify({ asks: "know", by: null, kind: "letter", matter: null, joins: null, effect: null, key: null, keys: [], way: null, root: false, elsewhere: false, orders: false, bank: false, payee: null, sure: "yes", say: "The office says hello.", ...more });

export const cases = (): Case[] => readdirSync(FOLDER).filter((f) => f.endsWith(".json")).sort().map((f) => ({
  name: f.slice(0, -5), raw: readFileSync(join(FOLDER, f.replace(/json$/, "eml")), "utf8").replace(/\r?\n/g, "\r\n"), ...JSON.parse(readFileSync(join(FOLDER, f), "utf8")) as Omit<Case, "name" | "raw">,
}));
