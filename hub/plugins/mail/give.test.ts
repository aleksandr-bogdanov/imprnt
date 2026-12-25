import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { line } from "../../src/text/catalog.ts";
import { multipart } from "./test-imap.ts";
import { mailSet, reads, verdict } from "./test-mail.ts";

test("[ML69] after Got it the chat's agent gets the mail whole, with every file it came with, and nothing of one that is not done with", async () => {
  const { h, flat, look, comes, presses, prompts } = await mailSet("icloud", { waits: true });
  const long = `The rent goes up. ${"All of the letter. ".repeat(3000)}The end.`;
  reads(h, { Rent: verdict({ matter: 1, say: "The rent goes up." }), Keys: verdict({ matter: 1, say: "New keys come." }) }, "Noted.");
  comes("Rent", multipart("mixed", [`Content-Type: text/plain\r\n\r\n${long}`, 'Content-Type: text/csv; name="lease.csv"\r\nContent-Disposition: attachment; filename="lease.csv"\r\n\r\nmonth,rent\nMay,900\n']));
  comes("Keys");
  await look();
  expect(await h.sql`select 1 from messages where chat = ${flat.id}`).toHaveLength(0);
  await presses(flat, "The rent goes up.", line("buttonMailGotIt"));
  await look(); await h.run(4);
  const [m] = await h.sql`select id, text from messages where chat = ${flat.id}` as { id: number; text: string }[];
  expect(m!.text).toBe(line("mailGiven", { n: 1 }));
  const files = await h.sql`select name, path from files where message = ${m!.id} order by id` as { name: string; path: string }[];
  expect(files.map((x) => x.name.replace(/\d+/, "N"))).toEqual(["mail-N.txt", "mail-N-lease.csv"]);
  expect(readFileSync(files[0]!.path, "utf8")).toContain("The end.");
  expect(readFileSync(files[1]!.path, "utf8")).toBe("month,rent\nMay,900\n");
  const turn = prompts().at(-1)!;
  for (const x of files) expect(turn).toContain(x.path);
  // Every word stands in the message itself, and it says to ask for what does not open.
  for (const x of ["| The rent goes up. All of the letter.", "The end.", "| May,900", "ask me for exactly what you need"]) expect(turn).toContain(x);
  expect(turn).not.toContain("New keys come.");
}, 60_000);

test("[ML69] many long mails come to the agent over several messages, each with all of its words", async () => {
  const { h, flat, look, comes, presses, prompts } = await mailSet("icloud", { waits: true });
  const all = ["One", "Two", "Three"];
  reads(h, Object.fromEntries(all.map((n) => [n, verdict({ matter: 1, say: `Letter ${n}.` })])), "Noted.");
  for (const n of all) comes(n, multipart("mixed", [`Content-Type: text/plain\r\n\r\n${n} begins. ${"All of the letter. ".repeat(2500)}${n} ends.`]));
  await look();
  for (const n of all) await presses(flat, `Letter ${n}.`, line("buttonMailGotIt"));
  await look(3); await h.run(8);
  const given = prompts().filter((p) => p.includes("Mails of this chat that I am done with"));
  expect(given.length).toBe(2);
  for (const n of all) expect(given.filter((p) => p.includes(`${n} begins.`) && p.includes(`${n} ends.`)).length).toBe(1);
}, 60_000);
