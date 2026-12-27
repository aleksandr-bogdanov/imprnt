import { readFileSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../../src/test-home.ts";
import { line } from "../../src/text/catalog.ts";
import { multipart } from "./test-imap.ts";
import { mailSet, reads, verdict } from "./test-mail.ts";

afterEach(doneAll);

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
  expect(m!.text).toStartWith(line("mailGiven", { n: 1 }));
  const files = await h.sql`select name, path from files where message = ${m!.id} order by id` as { name: string; path: string }[];
  expect(files.map((x) => x.name.replace(/\d+/, "N"))).toEqual(["mail-N.txt", "mail-N-lease.csv"]);
  expect(readFileSync(files[0]!.path, "utf8")).toContain("The end.");
  expect(readFileSync(files[1]!.path, "utf8")).toBe("month,rent\nMay,900\n");
  const turn = prompts().at(-1)!;
  for (const x of files) expect(turn).toContain(x.path);
  // Every word stands in the message itself, and it says to ask for what does not open.
  for (const x of ["| The rent goes up. All of the letter.", "The end.", "| May,900", "asking for exactly what you need"]) expect(turn).toContain(x);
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

test("[ML69] mails done with while the chat's last ones still wait for their turn join them, and what a mail quotes of another there stands once", async () => {
  const { h, flat, look, comes, presses, prompts } = await mailSet("icloud", { waits: true });
  const letter = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the letter about the rent and the garden.`);
  reads(h, { Rent: verdict({ matter: 1, say: "The rent goes up." }), Reply: verdict({ matter: 1, say: "They answer." }) }, "Noted.");
  comes("Rent", multipart("mixed", [`Content-Type: text/plain\r\n\r\n${letter.join("\r\n")}`]));
  comes("Reply", multipart("mixed", [`Content-Type: text/plain\r\n\r\nWe agree.\r\n\r\n${letter.map((l) => `> ${l}`).join("\r\n")}\r\nGoodbye.`]));
  await look();
  await h.sql`update chats set paused = true where id = ${flat.id}`;
  await presses(flat, "The rent goes up.", line("buttonMailGotIt")); await look(2);
  await presses(flat, "They answer.", line("buttonMailGotIt")); await look(2);
  expect((await h.sql`select text from messages where chat = ${flat.id}`).map((m: { text: string }) => m.text)).toEqual([`${line("mailGiven", { n: 2 })}\n\n${line("mailTextAfterGot")}`]);
  await h.sql`update chats set paused = false where id = ${flat.id}`;
  await h.run(6);
  const given = prompts().filter((p) => p.includes("Mails of this chat that I am done with"));
  expect(given).toHaveLength(1);
  expect(given[0]!.split("Line 7 of the letter")).toHaveLength(2);
  for (const x of ["| We agree.", "| Goodbye.", "stand word for word above, in mail-"]) expect(given[0]).toContain(x);
  // The file it names is whole.
  const files = await h.sql`select path from files where whole order by id` as { path: string }[];
  expect(readFileSync(files[1]!.path, "utf8")).toContain("> Line 7 of the letter");
}, 60_000);
