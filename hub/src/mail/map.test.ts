import { afterEach, expect, test } from "bun:test";
import type { ChatRow } from "../chat/posts.ts";
import { ownTurn, tool } from "../chat/test-lifecycle.ts";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { mailbox, type Mailbox } from "./boxes.ts";
import { startFirstRead } from "./first.ts";
import { mapOf } from "./map.ts";
import { mailHome, reads, verdict, type MailHome } from "./test-mail.ts";
import { mail, type FakeImap } from "./test-imap.ts";

afterEach(doneAll);

interface Set {
  h: MailHome; person: number; log: ChatRow; flat: ChatRow;
  use(args: Record<string, unknown>): Promise<{ text: string; refused: boolean }>;
  /** What the reader was handed about a mail. */
  handed(subject: string): string;
  /** Lets a mail arrive and be looked for. */
  arrives(f: FakeImap, subject: string): Promise<void>;
}
/** A person with a Mail chat and a chat about their flat, and no mailbox yet. */
async function set(): Promise<Set> {
  const h = await mailHome();
  const { id: person } = await h.person("Kim", { discord: "1" });
  const log = await h.chat(person, "discord", "mail");
  const flat = await h.chat(person, "discord", "lease");
  await h.sql`insert into mail_people (person, chat) values (${person}, ${log.id})`;
  await h.start();
  const prompts = () => h.t.engines.calls().map((c) => c.stdin || c.args.join(" "));
  return {
    h, person, log, flat,
    async use(args) {
      let got: { text: string; refused: boolean } | null = null;
      const asked = tool(await ownTurn(h, log.id, person), "mail", args).then((r) => { got = r; });
      for (let i = 0; i < 60 && !got; i++) await h.run(1);
      await asked;
      return got!;
    },
    handed: (subject) => prompts().filter((p) => p.includes(`Subject: ${subject}\n`)).at(-1) ?? "",
    async arrives(f, subject) { f.put("INBOX", mail({ subject, id: subject }), h.t.clock.now()); h.t.clock.advance(301_000); await h.run(6); },
  };
}
const answered = (h: MailHome) => h.sql`update mailboxes set read_state = 'answered', saves = 'no'`;
/** The place of a line in what the reader was handed, as its number. */
const numberOf = (prompt: string, name: string): number => Number(new RegExp(`\\| (\\d+): ${name}\\b`).exec(prompt)?.[1]);
const SORT = line("mailSortTaskMap").slice(0, 60);

test("[ML48] a person says their folders before any mailbox is connected, and the first read starts from them and from the folders already there, and invents none", async () => {
  const { h, person, log, use } = await set();
  expect((await use({ action: "map" })).text).toBe(line("mailMapNone"));
  expect((await use({ action: "place", folder: "Lease", chat: "lease", says: "only the landlord and the lawyer" })).refused).toBe(false);
  expect((await use({ action: "place", folder: "finished", says: "matters that are over" })).refused).toBe(false);
  expect((await use({ action: "place", folder: "Archive", archive: true })).refused).toBe(false);
  expect((await use({ action: "place", folder: "Bank", chat: "nobody" })).text).toContain("lease");
  expect((await use({ action: "place", folder: "a/b" })).refused).toBe(true);
  // Said again, it is the same folder.
  expect((await use({ action: "place", folder: "Finished", says: "what is over" })).text).toContain(line("mailMapTakes", { takes: "what is over" }));
  expect((await mapOf(h.sql, person)).length).toBe(3);

  const { f, box } = await h.connect(person, "icloud", (f) => { f.folder("Misc"); for (const [b, s] of [["INBOX", "Rent"], ["INBOX", "Shop"], ["Misc", "Old claim"], ["Misc", "Keep"]] as const) f.put(b, mail({ subject: s, id: s })); });
  await h.run(3);
  // The newest comes first; a folder of the model's own is refused, and asked for again.
  const all = JSON.stringify({ 1: "Misc", 2: "Finished", 3: "Archive", 4: "Lease" });
  h.script({ cases: [{ when: SORT, steps: [{ text: all }] }], steps: [{ text: "{}" }] });
  await startFirstRead(h.sql, (await mailbox(h.sql, box.id))!);
  await h.run(8);
  const asked = h.t.engines.calls().map((c) => c.stdin || c.args.join(" ")).filter((p) => p.includes(SORT));
  expect(asked.length).toBe(1);
  for (const words of ["Lease. " + line("mailMapChat", { chat: "lease" }), line("mailMapTakes", { takes: "only the landlord and the lawyer" }), "Finished. " + line("mailMapNoChat"), line("mailMapArchive"), "| Misc"]) expect(asked[0]).toContain(words);
  // Nobody evened out names that are the person's own.
  expect(h.t.engines.calls().length).toBe(1);
  const q = h.discord.messages.filter((m) => m.channel_id === log.place && (m.components ?? []).length).at(-1)!;
  expect(q.content).toContain(line("mailFoldersLine", { now: "INBOX", suggested: "Lease", mails: 1, example: "Rent" }));
  void h.discord.press(q.id, "1", q.components!.flatMap((r: any) => r.components).find((c: any) => c.label === line("buttonApprove")).custom_id);
  await Bun.sleep(100);
  await h.run(8);
  expect([f.in("INBOX"), f.in("Lease"), f.in("Finished"), f.in("Archive"), f.in("Misc")]).toEqual([[], ["Rent"], ["Old claim"], ["Shop"], ["Keep"]]);
});

test("[ML48] a folder of the model's own is no answer once the person has a map: the mail stays", async () => {
  const { h, person, use, log } = await set();
  await use({ action: "place", folder: "Archive", archive: true });
  const { box } = await h.connect(person, "icloud", (f) => f.put("INBOX", mail({ subject: "Rent" })));
  await h.run(3);
  h.script({ cases: [{ when: SORT, steps: [{ text: '{"1":"Housing"}' }] }], steps: [{ text: "{}" }] });
  await startFirstRead(h.sql, (await mailbox(h.sql, box.id))!);
  await h.run(8);
  expect(h.t.engines.calls().length).toBe(2);
  expect((await h.said("discord", log.place)).at(-1)).toStartWith(line("mailFoldersFine", { mailbox: "me@example.org" }));
});

test("[ML49] a chat's narrow rule reaches the reader whole, and a mail outside it is reported in the Mail chat", async () => {
  const { h, person, log, flat, use, handed, arrives } = await set();
  // A rule of a chat alone, and one far into what the chat was made for.
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at) values (${flat.id}, 'brief-1', ${person}, 'brief', ${`${"All about the flat. ".repeat(30)}Never the lift company.`}, ${h.t.clock.now()})`;
  await use({ action: "place", chat: "lease", says: "only the landlord and the lawyer, not the internet provider" });
  const { f } = await h.connect(person, "icloud", (f) => { f.folder("Flat"); });
  await answered(h);
  reads(h, { Router: verdict({ chat: null, folder: 2 }), Rent: verdict({ chat: 1, folder: 2 }) });
  await arrives(f, "Router");
  await arrives(f, "Rent");
  expect(handed("Router")).toContain(line("mailMapTakes", { takes: "only the landlord and the lawyer, not the internet provider" }));
  expect(handed("Router")).toContain("Never the lift company.");
  expect((await h.said("discord", flat.place)).filter((t) => /Router|Rent/.test(t)).map((t) => t.includes("Rent"))).toEqual([true]);
  expect((await h.said("discord", log.place)).some((t) => t.includes("Router") && t.includes(line("mailRecommend", { recommendation: "Answer them" })))).toBe(true);
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([[], ["Router", "Rent"]]);
});

test("[ML50] a chat closed to reports gets none by itself, its mail is still filed, and gets the one its person brings, with no more after it", async () => {
  const { h, person, log, flat, use, handed, arrives } = await set();
  expect((await use({ action: "place", folder: "Lease", closed: true })).refused).toBe(true);
  await use({ action: "place", folder: "Lease", chat: "lease", closed: true });
  const { f } = await h.connect(person, "icloud");
  await answered(h);
  reads(h, { "Rent 1": verdict({ chat: 1, folder: 1 }), "Rent 2": verdict({ folder: 1 }), "Rent 3": verdict({ folder: 1 }) });
  // The chat is on no list, so naming it is no answer.
  await arrives(f, "Rent 1");
  expect((await h.said("discord", flat.place)).length).toBe(0);
  expect(handed("Rent 1")).toContain(line("mailMapClosed", { chat: "lease" }));
  await arrives(f, "Rent 2");
  expect([f.in("Lease"), (await h.said("discord", flat.place)).length]).toEqual([["Rent 2"], 0]);
  const id = Number((await h.sql`select id from mails where subject = 'Rent 2'` as { id: number }[])[0]!.id);
  expect(await use({ action: "move", mail: id, chat: "lease" })).toEqual({ text: line("mailAskInClosed", { chat: "lease" }), refused: false });
  await h.run(3);
  expect((await h.said("discord", flat.place)).filter((t) => t.includes("Rent 2")).length).toBe(1);
  await arrives(f, "Rent 3");
  expect((await h.said("discord", flat.place)).some((t) => t.includes("Rent 3"))).toBe(false);
  expect((await h.said("discord", log.place)).some((t) => t.includes("Rent 3"))).toBe(true);
});

test("[ML48] [ML51] 2 mailboxes share one map: a finished or archived mail leaves both inboxes, to folders made with their first mail, and on Gmail the archive is All Mail with its other labels kept", async () => {
  const { h, person, use, arrives, handed, log } = await set();
  await use({ action: "place", folder: "Finished" });
  await use({ action: "place", folder: "Archive", archive: true });
  const a: { f: FakeImap; box: Mailbox } = await h.connect(person, "icloud");
  const g = await h.connect(person, "gmail", (f) => { f.folder("Family"); });
  await answered(h);
  reads(h, { Done: verdict({ folder: 1 }), Shop: verdict({ folder: 2 }), Party: verdict({ folder: 2 }) });
  await arrives(a.f, "Done");
  await arrives(a.f, "Shop");
  expect([numberOf(handed("Done"), "Finished"), numberOf(handed("Done"), "Archive")]).toEqual([1, 2]);
  expect([a.f.in("INBOX"), a.f.in("Finished"), a.f.in("Archive")]).toEqual([[], ["Done"], ["Shop"]]);
  // On Gmail this one has 2 labels: it is 1 mail, with 1 report.
  g.f.put("INBOX", mail({ subject: "Party", id: "Party" }), h.t.clock.now());
  g.f.mails[0]!.in.set("Family", g.f.boxes.get("Family")!.next++);
  await arrives(g.f, "Done");
  const all = "[Gmail]/All Mail";
  expect([g.f.in("INBOX"), g.f.in(all).sort(), g.f.in("Family"), g.f.in("Finished"), g.f.in("[Gmail]/Trash"), g.f.boxes.has("Archive")]).toEqual([[], ["Done", "Party"], ["Party"], ["Done"], [], false]);
  const party = await h.sql`select id from mails where subject = 'Party'` as { id: number }[];
  expect([party.length, (await h.said("discord", log.place)).filter((t) => t.includes("Party")).length]).toEqual([1, 1]);
  expect((await h.said("discord", log.place)).find((t) => t.includes("Party"))).toContain(line("mailGoesTo", { folder: "Archive" }));
  // Taken back, it is in the inbox again and has lost nothing.
  expect((await use({ action: "undo", mail: Number(party[0]!.id) })).refused).toBe(false);
  expect([g.f.in("INBOX"), g.f.in("Family"), g.f.in(all).sort()]).toEqual([["Party"], ["Party"], ["Done", "Party"]]);
});

test("[ML51] on Gmail a mail that has its folder's label already only leaves the inbox, and an undo leaves it that label", async () => {
  const { h, person, use, arrives } = await set();
  await use({ action: "place", folder: "Family" });
  const { f } = await h.connect(person, "gmail", (f) => { f.folder("Family"); });
  await answered(h);
  reads(h, { Party: verdict({ folder: 1 }), Other: verdict({ folder: 1 }) });
  f.put("INBOX", mail({ subject: "Party", id: "Party" }), h.t.clock.now());
  f.mails[0]!.in.set("Family", f.boxes.get("Family")!.next++);
  await arrives(f, "Other");
  expect([f.in("INBOX"), f.in("Family").sort(), f.in("[Gmail]/Trash")]).toEqual([[], ["Other", "Party"], []]);
  const id = Number((await h.sql`select id from mails where subject = 'Party'` as { id: number }[])[0]!.id);
  expect((await use({ action: "undo", mail: id })).refused).toBe(false);
  expect([f.in("INBOX"), f.in("Family").sort()]).toEqual([["Party"], ["Other", "Party"]]);
});
