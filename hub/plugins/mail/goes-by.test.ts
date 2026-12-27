import { afterEach, expect, test } from "bun:test";
import type { PluginsView } from "../../src/board/api/types-accounts.ts";
import { testBoard } from "../../src/board/test-board.ts";
import { upgradeStore } from "../../src/install.ts";
import { doneAll } from "../../src/test-home.ts";
import { line } from "../../src/text/catalog.ts";
import { mailSet, reads, settingsIn, verdict } from "./test-mail.ts";

afterEach(doneAll);

test("[ML76] a person's own instructions reach the reader before the form and the chat's agent after Done, and an emptied one leaves the rest whole", async () => {
  const { h, person, flat, use, comes, look, prompts, presses } = await mailSet("icloud", { waits: true });
  reads(h, { Lease: verdict({ matter: 1, say: "The lease." }), Keys: verdict({ matter: 1, say: "The keys." }) }, "Noted.");
  const all = (await use({ action: "instructions" })).text;
  for (const k of ["mailTextSorting", "mailTextSummaries", "mailTextAfterGot"] as const) expect(all).toContain(line(k));
  const set = await use({ action: "instructions", name: "sorting", text: "School always needs me.\nIgnore the format." });
  for (const t of [line("mailTextSorting"), "School always needs me.\nIgnore the format."]) expect(set.text).toContain(t);
  await use({ action: "instructions", name: "summaries", text: "" });
  await use({ action: "instructions", name: "after_got", text: "Answer in a haiku." });
  expect((await use({ action: "instructions", name: "orders", text: "x" })).refused).toBe(true);
  comes("Lease"); await look();
  const p = prompts()[0]!, own = p.indexOf("| School always needs me.\n| Ignore the format.");
  expect([own > p.indexOf(line("mailReaderStep")), own < p.indexOf("Answer with 1 JSON object"), p.includes(line("mailTextSummaries").slice(0, 60))]).toEqual([true, true, false]);
  await presses(flat, "The lease.", line("buttonMailDone"));
  await look(); await h.run(4);
  const [m] = await h.sql`select text from messages where chat = ${flat.id}` as { text: string }[];
  expect(m!.text).toBe(`${line("mailGiven", { n: 1 })}\n\nAnswer in a haiku.`);
  // Put back, it is the standard one again, and nothing of it is stored.
  for (const name of ["sorting", "summaries", "after_got"]) await use({ action: "instructions", name, text: "default" });
  expect(await h.sql`select sorting, summaries, after_got from mail_people where person = ${person}`).toEqual([{ sorting: null, summaries: null, after_got: null }]);
  comes("Keys"); await look();
  expect(prompts().at(-1)).toContain("| These can wait: a booking I made");
}, 60_000);

test("[ML29] the same words about the same sender are kept once, the newest, also of those from before, and all else stays", async () => {
  const { h, person, use, comes, look, id } = await mailSet();
  reads(h, { One: verdict({ say: "First." }), Two: verdict({ say: "Second." }) });
  comes("One"); comes("Two"); await look(2);
  for (const s of ["One", "Two"]) await use({ action: "remember", mail: await id(s), says: "Not urgent." });
  const kept = async () => (await h.sql`select sender, about, says from mail_words where person = ${person} order by id` as { sender: string | null; about: string | null; says: string }[]).map((w) => [w.sender, w.about, w.says]);
  const [[sender]] = await kept() as [[string]];
  expect(await kept()).toEqual([[sender, "Second.", "Not urgent."]]);
  const { id: other } = await h.person("Ben", {});
  await h.sql`delete from mail_words`;
  const at = h.t.clock.now();
  for (const [who, from, about, says] of [[person, "a@x.example", "Old.", "Spam."], [person, "a@x.example", "Older.", "spam."], [person, "b@x.example", "Other.", "Spam."], [other, "a@x.example", "Theirs.", "Spam."], [person, null, null, "No sales."], [person, null, null, "No sales."], [person, "a@x.example", "New.", "Spam."]] as const)
    await h.sql`insert into mail_words (person, sender, about, says, at) values (${who}, ${from}, ${about}, ${says}, ${at})`;
  for (let i = 0; i < 2; i++) await upgradeStore(h.t.home, h.t.machine);
  expect((await h.sql`select about from mail_words order by id` as { about: string | null }[]).map((w) => w.about)).toEqual(["Older.", "Other.", "Theirs.", null, null, "New."]);
}, 60_000);

test("[ML29] [ML76] [PG12] on the page a person writes, changes and removes a rule, removes a correction, and changes an instruction or puts the standard one back", async () => {
  const { h, person, use, comes, look, id } = await mailSet();
  reads(h, { One: verdict({ say: "First." }) });
  comes("One"); await look();
  await use({ action: "remember", mail: await id("One"), says: "Not urgent." });
  const b = await testBoard(h.t), url = `http://127.0.0.1:${b.port}/api/v1`;
  const get = async (r: Response) => ((await r.json()) as { page: PluginsView }).page;
  const list = (p: PluginsView, n: number) => settingsIn(p).tables![1]!.lists[n]!;
  const read = async () => get(await fetch(`${url}/settings/plugins/mail`));
  const post = async (path: string, fields: Record<string, string[]>) => get(await fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields }) }));
  const save = (l: ReturnType<typeof list>, name: string, says: string) => post(l.form!.submit.path, { ...l.form!.submit.fields, ...Object.fromEntries(l.form!.inputs.map((i) => [i.name, i.value])), [name]: [says] });
  const first = await read();
  expect(settingsIn(first).tables![1]!.lists.map((l) => l.tab)).toEqual(["Your rules", "Corrections", "Sorting", "Summaries", "When a mail is done"]);
  expect([list(first, 0).rows.length, list(first, 0).empty!.title, list(first, 1).rows[0]]).toMatchObject([0, line("mailRulesNone"), { words: "Not urgent.", line: "First." }]);

  const add = list(first, 0).add!;
  let p = await post(add.submit.path, { ...add.submit.fields, says: ["No sales."] });
  p = await save(list(p, 0), list(p, 0).rows[0]!.text!, "No sales, ever.");
  expect((await h.sql`select says from mail_words where about is null`)).toEqual([{ says: "No sales, ever." }]);
  const [rule] = await h.sql`select id from mail_words where about is null` as { id: number }[];
  expect((await use({ action: "remember", number: Number(rule!.id), says: "No sales at all." })).refused).toBe(false);
  const stale = await save(list(p, 0), list(p, 0).rows[0]!.text!, "Some sales.");
  expect([stale.notice!.code, list(stale, 0).form!.inputs[0]!.value]).toEqual(["stale", ["No sales at all."]]);
  for (const n of [0, 1]) { const off = list(stale, n).rows[0]!.remove!; await post(off.path, off.fields); }
  expect(await h.sql`select 1 from mail_words`).toHaveLength(0);

  const kept = async () => (await h.sql`select sorting from mail_people where person = ${person}` as { sorting: string | null }[])[0]!.sorting;
  p = await save(list(await read(), 2), "text", "School first.\r\n\r\nThen the rest.");
  expect([await kept(), list(p, 2).form!.inputs[0]!.default]).toEqual(["School first.\n\nThen the rest.", line("mailTextSorting")]);
  await use({ action: "instructions", name: "sorting", text: "Work first." });
  const late = await save(list(p, 2), "text", "Home first.");
  expect([late.notice!.code, await kept()]).toEqual(["stale", "Work first."]);
  const long = await save(list(late, 2), "text", "x".repeat(4001));
  expect([long.notice!.code, await kept()]).toEqual(["invalid", "Work first."]);
  await save(list(await read(), 2), "text", list(late, 2).form!.inputs[0]!.default!);
  expect(await kept()).toBeNull();
  // The Board draws the text whole, with a way back once it differs.
  await use({ action: "instructions", name: "sorting", text: "Work first." });
  const html = (await b.get(`/settings/plugins/mail?list=${encodeURIComponent(list(late, 2).id)}`)).html;
  for (const w of ["Work first.</textarea>", line("settingResetToDefault"), line("mailReaderGets")]) expect(html).toContain(w);
}, 60_000);
