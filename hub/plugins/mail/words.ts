import type { SQL } from "bun";
import { line } from "imprnt-hub/plugin";
import type { MailRow } from "./boxes.ts";
import { domainOf } from "./facts.ts";

// What a person said about their mail, in their own words (ML29): wishes about all of it, and corrections, each kept as a
// case with the mail it was about. Both are evidence the reader weighs. No code reads them, so none can make a mail pass
// unread, and the guards on accounts, bank details and unproven senders never see them.

export interface Said { id: number; sender: string | null; about: string | null; says: string; at: Date }

export const wordsOf = async (sql: SQL, person: number): Promise<Said[]> => (await sql`select id, sender, about, says, at from mail_words where person = ${person} order by id desc` as Said[]).map((r) => ({ ...r, id: Number(r.id) }));
export const saidWords = (s: Said): string => s.about === null ? s.says : line("mailCase", { about: s.about, says: s.says, day: s.at.toISOString().slice(0, 10) });

export async function addWish(sql: SQL, person: number, says: string, at: Date): Promise<void> { await sql`insert into mail_words (person, says, at) values (${person}, ${says.slice(0, 500)}, ${at})`; }
/** Puts other words in the place of a wish; false when it is none. */
export const setWish = async (sql: SQL, person: number, id: number, says: string): Promise<boolean> => (await sql`update mail_words set says = ${says.slice(0, 500)} where person = ${person} and id = ${id} and about is null returning id`).length > 0;
/** The same words about the same sender are 1 case, the newest, so the few a reader gets are all different. */
export async function addCase(sql: SQL, person: number, m: MailRow, says: string, at: Date): Promise<void> {
  await sql`delete from mail_words where person = ${person} and sender = ${m.sender.toLowerCase()} and says = ${says.slice(0, 500)} and about is not null`;
  await sql`insert into mail_words (person, sender, about, says, at) values (${person}, ${m.sender.toLowerCase()}, ${m.line ?? line("mailFrom", { address: m.sender })}, ${says.slice(0, 500)}, ${at})`;
}
export const dropWords = async (sql: SQL, person: number, id: number): Promise<boolean> => (await sql`delete from mail_words where person = ${person} and id = ${id} returning id`).length > 0;

const MOST_WISHES = 50, MOST_CASES = 8;
const parts = (s: string): Set<string> => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);

/** What the reader is given with a mail: every wish, and the cases closest to it, by who sent them, then by the words they share. */
export async function closest(sql: SQL, person: number, m: Pick<MailRow, "sender" | "subject">): Promise<{ wishes: string[]; cases: string[] }> {
  const all = await wordsOf(sql, person);
  const own = parts(m.subject);
  const near = (s: Said): number => (s.sender === m.sender.toLowerCase() ? 100 : s.sender && domainOf(s.sender) === domainOf(m.sender) ? 50 : 0) + [...parts(s.about ?? "")].filter((w) => own.has(w)).length;
  return {
    wishes: all.filter((s) => s.about === null).slice(0, MOST_WISHES).map((s) => s.says),
    cases: all.filter((s) => s.about !== null).map((s) => ({ s, n: near(s) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, MOST_CASES).map((x) => saidWords(x.s)),
  };
}
