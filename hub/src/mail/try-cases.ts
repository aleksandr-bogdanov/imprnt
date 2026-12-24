// Puts the made-up mails of cases/ to a real reader and compares what it says with the expected answers: run by hand
// through scripts/mail-cases.ts, never by a test, since it costs a model's use.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentOf } from "./content.ts";
import type { Imap } from "./imap.ts";
import { keyOut } from "./judge.ts";
import { envelope } from "./parse.ts";
import { answerIn, promptOf, type Context } from "./reader.ts";
import { cases } from "./test-cases.ts";
import { FakeImap, signedIn } from "./test-imap.ts";

const TODAY = "2026-03-02";
const MATTERS = [{ id: null, chat: 1, name: "flat", about: "The lease, the landlord and repairs", takes: "", folder: null, closed: false }];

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
        open: (c.open ?? []).map((o, i) => ({ id: i + 1, ...o })), facts: { first: false, replies: null, links: [], like: null, to: e.to, given: null, self: false, runs: [], unread: [], ...c.facts },
      };
      const said = await ask(promptOf(x, { sender_name: e.sender.name, sender: e.sender.address, subject: e.subject, arrived_at: e.date!, proof: e.proof }, content), cwd);
      const got = answerIn(said, x, keyOut);
      const off = !got ? ["no answer in the form"] : Object.entries(c.expect).filter(([k, v]) => !(Array.isArray(v) ? v : [v]).includes(got.answer[k as keyof typeof got.answer])).map(([k, v]) => `${k} is ${JSON.stringify(got.answer[k as keyof typeof got.answer])}, expected ${JSON.stringify(v)}`);
      const leaked = c.told.not.filter((w) => got?.answer.say.includes(w) && !c.facts?.self);
      if (off.length || leaked.length) wrong++;
      say(`${off.length || leaked.length ? "WRONG" : "ok   "} ${c.name}: ${[...off, ...leaked.map((w) => `the line holds "${w}"`)].join("; ") || got!.answer.say}`);
      if (off.length && got) say(`      it said: ${got.answer.say}`);
    }
  } finally { await imap?.close(); f.stop(); rmSync(cwd, { recursive: true, force: true }); }
  return wrong;
}
