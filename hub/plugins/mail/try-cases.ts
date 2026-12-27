// Puts the made-up mails of cases/ to a real reader and compares what it says with the expected answers: run by hand
// through scripts/mail-cases.ts, never by a test, since it costs a model's use.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { line } from "imprnt-hub/plugin";
import { contentOf } from "./content.ts";
import type { Imap } from "./imap.ts";
import { HOSTS, type Mailbox, type MailRow } from "./boxes.ts";
import type { Facts } from "./facts.ts";
import { keyOut, outcomeOf, rowOf } from "./judge.ts";
import { envelope } from "./parse.ts";
import { answerIn, promptOf, type Context, type ReadDeps, type Answer } from "./reader.ts";
import { cases, verdict, type Case } from "./test-cases.ts";
import { FakeImap, signedIn } from "./test-imap.ts";

const NO_FACTS: Facts = { first: false, replies: null, links: [], self: false, answered: false, old: false, runs: [], unread: [], locked: [] };
const TODAY = "2026-03-02";
const MATTERS = [{ id: null, chat: 1, name: "flat", about: "The lease, the landlord and repairs", takes: "", folder: null }];

/** The open mail a case's last earlier one makes, as the Hub would have it. */
async function openOf(c: Case, d: ReadDeps, box: Mailbox, at: Date): Promise<MailRow | null> {
  const b = c.before?.at(-1);
  if (!b) return null;
  const x = { matters: [], open: [], facts: NO_FACTS };
  const m = { id: 1, sender: b.from.slice(b.from.indexOf("<") + 1, -1), subject: b.subject, arrived_at: at, proof: "proven" } as unknown as MailRow;
  const o = await outcomeOf(d, box, m, { text: b.body, cut: false, attachments: [], files: [], links: [] }, x as unknown as Context, (answerIn(verdict(b.fake), x, keyOut) as { answer: Answer }).answer, async () => null);
  return { ...m, state: "told", answer: o.answer, line: o.line, ...rowOf(o, at, at, "UTC", 0) } as MailRow;
}

/** Each case with its prompt and what is wrong with an answer to it; `ask` gives a model's answer, and `own` is what the person's instructions say (ML76). */
export async function tryCases(ask: (prompt: string, cwd: string) => Promise<string>, only: string[], say: (line: string) => void, own: { sorting: string; summaries: string }): Promise<number> {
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
      const e = envelope(Buffer.from(c.raw.slice(0, c.raw.indexOf("\r\n\r\n") + 4)), [], HOSTS.icloud);
      const x: Context = {
        person: "Kim", today: TODAY, own: ["me@example.org"], matters: MATTERS, thread: [], wishes: [], cases: [],
        open: (c.open ?? []).map((o, i) => ({ id: i + 1, ...o })), facts: { ...NO_FACTS, ...c.facts }, ...own,
      };
      const m = { sender_name: e.sender.name, sender: e.sender.address, subject: e.subject, arrived_at: e.date!, proof: e.proof } as MailRow;
      const prompt = promptOf({ x, m, c: content });
      let said = await ask(prompt, cwd), took = answerIn(said, x, keyOut);
      // Asked once more, as the Hub does (ML16).
      if ("wrong" in took) {
        const fields = took.wrong.join(", ");
        say(`again ${c.name}: ${fields}`);
        said = await ask(`${prompt}\n\n${line("mailReaderAgain", { fields })}`, cwd);
        took = answerIn(said, x, keyOut);
      }
      const got = "wrong" in took ? null : took;
      const is = (k: string, v: unknown, wanted: unknown) => [wanted].flat().includes(v) ? [] : [`${k} is ${JSON.stringify(v)}, expected ${JSON.stringify(wanted)}`];
      const off: string[] = got ? Object.entries(c.expect).flatMap(([k, v]) => is(k, got.answer[k as keyof typeof got.answer], v)) : [`no answer in the form: ${(took as { wrong: string[] }).wrong.join(", ")}`];
      let told = "";
      if (got) {
        // From here on it is the Hub's own code, so a case is judged by what its person would see.
        const d = { clock: { now: () => e.date! }, home: { settings: join(cwd, "settings.yaml") } } as unknown as ReadDeps, box = { person: 1, host: HOSTS.icloud, entered_at: new Date(0) } as Mailbox;
        const before = await openOf(c, d, box, e.date!);
        const o = await outcomeOf(d, box, m, content, x, got.answer, async (id) => id === 1 ? before : null);
        const r = rowOf(o, e.date!, e.date!, "UTC", 0);
        told = o.line;
        const want = c.told;
        if (want.place) off.push(...is("it rests in", r.place, want.place));
        if (want.live !== undefined) off.push(...is("it stays as", r.live, want.live));
        if (want.loud !== undefined) off.push(...is("a sound now", r.pings.some((p) => p <= e.date!), want.loud));
        if (want.line) off.push(...is("the line", told, want.line));
        off.push(...want.not.filter((w) => told.includes(w)).map((w) => `the line holds "${w}"`), ...(c.never ?? []).filter((w) => said.includes(w)).map((w) => `the reader wrote "${w}"`));
      }
      if (off.length) wrong++;
      say(`${off.length ? "WRONG" : "ok   "} ${c.name}: ${off.length ? off.join("; ") : told}`);
      if (off.length) say(`      it said: ${got?.answer.say ?? said.trim().slice(0, 500)}`);
      if (off.length && told) say(`      the person sees: ${told}`);
    }
  } finally { await imap?.close(); f.stop(); rmSync(cwd, { recursive: true, force: true }); }
  return wrong;
}
