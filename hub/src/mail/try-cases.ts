// Puts the made-up mails of cases/ to a real reader and compares what it says with the expected answers: run by hand
// through scripts/mail-cases.ts, never by a test, since it costs a model's use.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentOf } from "./content.ts";
import type { Imap } from "./imap.ts";
import type { Mailbox, MailRow } from "./boxes.ts";
import { ibans, type Facts } from "./facts.ts";
import { keyOut, outcomeOf, rowOf } from "./judge.ts";
import { envelope } from "./parse.ts";
import { answerIn, promptOf, type Context, type ReadDeps } from "./reader.ts";
import { cases, verdict, type Case } from "./test-cases.ts";
import { FakeImap, signedIn } from "./test-imap.ts";

const NO_FACTS: Facts = { first: false, replies: null, links: [], like: null, to: null, given: null, self: false, runs: [], unread: [] };
const TODAY = "2026-03-02";
const MATTERS = [{ id: null, chat: 1, name: "flat", about: "The lease, the landlord and repairs", takes: "", folder: null, closed: false }];

/** What the guards ask of the store: the bank accounts the earlier mails named, and no other codes this hour. */
const storeOf = (c: Case) => async (words: TemplateStringsArray) => words.join("").includes("mail_banks") ? ibans((c.before ?? []).map((b) => b.body).join("\n")).map((iban) => ({ iban })) : [{ n: 0 }];

/** The open mail a case's last earlier one makes, as the Hub would have it. */
async function openOf(c: Case, d: ReadDeps, box: Mailbox, at: Date): Promise<MailRow | null> {
  const b = c.before?.at(-1);
  if (!b) return null;
  const x = { matters: [], open: [], facts: NO_FACTS };
  const m = { id: 1, sender: b.from.slice(b.from.indexOf("<") + 1, -1), subject: b.subject, arrived_at: at, proof: "proven" } as unknown as MailRow;
  const o = await outcomeOf(d, box, m, { text: b.body, cut: false, attachments: [], files: [], links: [] }, x as unknown as Context, answerIn(verdict(b.fake), x, keyOut)!.answer, null, async () => null);
  return { ...m, state: "told", answer: o.answer, line: o.line, ...rowOf(o, at, at, "UTC", 0) } as MailRow;
}

/** Each case with its prompt and what is wrong with an answer to it; `ask` gives a model's answer. */
export async function tryCases(ask: (prompt: string, cwd: string) => Promise<string>, only: string[], say: (line: string) => void): Promise<number> {
  let wrong = 0;
  const f = await FakeImap.start("icloud");
  const cwd = mkdtempSync(join(tmpdir(), "mail-cases-"));
  let imap: Imap | null = null;
  try {
    for (const c of cases().filter((c) => !only.length || only.includes(c.name))) {
      f.mails = [];
      f.put("INBOX", c.raw);
      await imap?.close();
      imap = await signedIn(f);
      const uids = (await imap.uids({ path: "INBOX", validity: (await imap.state("INBOX")).validity }))!;
      const at = { path: "INBOX", validity: (await imap.state("INBOX")).validity, uid: uids.at(-1)! };
      const content = (await contentOf(imap, at, 20_000, null))!;
      const e = envelope(Buffer.from(c.raw.slice(0, c.raw.indexOf("\r\n\r\n") + 4)), []);
      const x: Context = {
        person: "Kim", today: TODAY, own: ["me@example.org"], matters: MATTERS, thread: [], wishes: [], cases: [],
        open: (c.open ?? []).map((o, i) => ({ id: i + 1, ...o })), facts: { ...NO_FACTS, to: e.to, ...c.facts },
      };
      const m = { sender_name: e.sender.name, sender: e.sender.address, subject: e.subject, arrived_at: e.date!, proof: e.proof } as MailRow;
      const said = await ask(promptOf(x, m, content), cwd);
      const got = answerIn(said, x, keyOut);
      const is = (k: string, v: unknown, wanted: unknown) => [wanted].flat().includes(v) ? [] : [`${k} is ${JSON.stringify(v)}, expected ${JSON.stringify(wanted)}`];
      const off: string[] = got ? Object.entries(c.expect).flatMap(([k, v]) => is(k, got.answer[k as keyof typeof got.answer], v)) : ["no answer in the form"];
      let line = "";
      if (got) {
        // From here on it is the Hub's own code, so a case is judged by what its person would see.
        const d = { sql: storeOf(c), clock: { now: () => e.date! }, home: { settings: join(cwd, "settings.yaml") } } as unknown as ReadDeps, box = { person: 1, host: "imap.example.org", entered_at: new Date(0) } as Mailbox;
        const before = await openOf(c, d, box, e.date!);
        const o = await outcomeOf(d, box, m, content, x, got.answer, null, async (id) => id === 1 ? before : null);
        const r = rowOf(o, e.date!, e.date!, "UTC", 0);
        line = o.line;
        const { told } = c;
        if (told.place) off.push(...is("it rests in", r.place, told.place));
        if (told.live !== undefined) off.push(...is("it stays as", r.live, told.live));
        if (told.loud !== undefined) off.push(...is("a sound now", r.pings.some((p) => p <= e.date!), told.loud));
        // An open question is ended by its person alone. What adds to it waits with it and makes no sound of its own.
        if (told.open && o.lead && o.answer.effect !== "adds") off.push("it ends the open mail");
        if (told.open && o.lead && (r.live !== "with" || r.item !== o.lead.id || r.pings.length)) off.push("it is not told as part of the open mail");
        if (told.line) off.push(...is("the line", line, told.line));
        off.push(...told.not.filter((w) => line.includes(w)).map((w) => `the line holds "${w}"`), ...(c.never ?? []).filter((w) => said.includes(w)).map((w) => `the reader wrote "${w}"`));
      }
      if (off.length) wrong++;
      say(`${off.length ? "WRONG" : "ok   "} ${c.name}: ${off.length ? off.join("; ") : line}`);
      if (off.length) say(`      it said: ${got?.answer.say ?? said.trim().slice(0, 500)}`);
      if (off.length && line) say(`      the person sees: ${line}`);
    }
  } finally { await imap?.close(); f.stop(); rmSync(cwd, { recursive: true, force: true }); }
  return wrong;
}
