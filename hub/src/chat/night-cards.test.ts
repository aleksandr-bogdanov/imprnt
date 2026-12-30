import { afterEach, expect, test } from "bun:test";
import { chatData } from "../board/chats.ts";
import { readSettings } from "../settings/settings.ts";
import { doneAll } from "../test-home.ts";
import { keepCards, openCard, cardEvent, waitWarnings } from "./cards.ts";
import { intake } from "./intake.ts";
import { postChat } from "./posts.ts";
import { openApps } from "./runtime.ts";
import { chatHome, runUntil } from "./test-chats.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll, 60_000);

async function waiting() {
  const h = await chatHome({ telegram: false });
  const p = await h.person("Mara Lind", { discord: "111" });
  const c = p.discord!;
  const m = h.discord.say(c.place, "111", "Plan dinner");
  const apps = await openApps(h.t.home, h.sql);
  const deps = { ...h.t, sql: h.sql, apps, settingsFile: h.t.home.settings };
  await intake(deps, "discord", await apps.discord!.read(c.place, "0"), c.id);
  return { h, c, m, deps };
}

test("[MS08][MS17] a queued, starting or finishing turn explains the next card and startup needs no Board warning", async () => {
  const { h, c, m, deps } = await waiting();
  const next = h.discord.say(c.place, "111", "And lunch");
  await intake(deps, "discord", await deps.apps.discord!.read(c.place, m.id), c.id);
  const id = (await h.message(m.id)).id;
  h.t.clock.advance(31_000);
  const at = h.t.clock.now();
  await keepCards(deps, c.id);
  expect((await h.card(next.id))?.text).toContain(line("waitEarlier"));
  const [job] = await h.sql`insert into jobs (chat, kind, label, machine, started_at) values (${c.id}, 'turn', 'reply', ${h.t.machine}, ${at}) returning id`;
  await h.sql`update messages set taken = true where id = ${id}`;
  await openCard(h.sql, c.id, id, at);
  await keepCards(deps, c.id);
  await waitWarnings(deps);
  expect(await h.sql`select what from warnings where kind = 'unknown-wait'`).toHaveLength(0);
  await h.sql`insert into turn_records (owner, message, chat, job, machine, started_at, preset, preset_id, model, ended)
              values ('message', ${id}, ${c.id}, ${job.id}, ${h.t.machine}, ${at}, '{}', 'test', 'test', 'answered')`;
  await h.sql`update messages set acked_at = ${at}, started_at = ${at}, answered_at = ${at}, delivered_at = ${at}, answer = '' where id = ${id}`;
  await keepCards(deps, c.id);
  expect((await h.card(next.id))?.text).toContain(line("waitEarlier"));
}, 120_000);

test("[MS15][X19] a stored answer clears its card's earlier wait while delivery is pending", async () => {
  const { h, c, m, deps } = await waiting();
  await h.sql`update chats set paused = true where id = ${c.id}`;
  h.t.clock.advance(31_000);
  await keepCards(deps, c.id);
  expect((await h.card(m.id))!.text).toContain(line("waitPaused"));
  await h.sql`update chats set paused = false where id = ${c.id}`;
  await h.start({ parts: { read: false, turns: true, post: false } });
  expect((await runUntil(h, m.id, (r) => r.answer !== null)).answer).not.toBeNull();
  await keepCards(deps, c.id);
  expect((await h.card(m.id))!.text).not.toContain(line("waitPaused"));
  expect((await h.sql`select reason from cards`)[0].reason).toBeNull();
  expect((await h.message(m.id)).delivered_at).toBeNull();
}, 120_000);

test("[BD41] slow-answer history keeps changing slot holders and deduplicates unchanged explanations", async () => {
  const { h, c, m, deps } = await waiting();
  const dinner = await h.chat(c.person, "discord", "Dinner");
  const garden = await h.chat(c.person, "discord", "Garden");
  const message = (await h.message(m.id)).id;
  await h.sql`insert into slot_waits (machine, key, chat, message, person, since, why)
              values (${h.t.machine}, ${`message:${message}`}, ${c.id}, ${message}, true, ${h.t.clock.now()}, 'slots')`;
  for (const chat of [dinner, garden]) await h.sql`insert into jobs (chat, kind, label, machine, started_at, slot)
              values (${chat.id}, 'turn', 'answer', ${h.t.machine}, ${h.t.clock.now()}, 'shared')`;
  await h.sql`update chats set after_answer = 'remove' where id = ${c.id}`;
  h.t.clock.advance(31_000);
  await keepCards(deps, c.id);
  const first = (await h.card(m.id))!.text.split("\n")[0]!.replace(/^-# /, "");
  expect(first).toContain("Dinner and Garden");
  await h.sql`update jobs set stopped_at = ${h.t.clock.now()} where chat = ${garden.id}`;
  h.t.clock.advance(31_000);
  await keepCards(deps, c.id);
  const second = (await h.card(m.id))!.text.split("\n")[0]!.replace(/^-# /, "");
  expect(second).toContain("Dinner");
  expect(second).not.toContain("Garden");
  h.t.clock.advance(31_000);
  await keepCards(deps, c.id);
  await h.sql`delete from slot_waits where message = ${message}`;
  await h.sql`update jobs set stopped_at = ${h.t.clock.now()} where chat = ${dinner.id}`;
  await h.start({ parts: { read: false, turns: true, post: false } });
  expect((await runUntil(h, m.id, (r) => r.answer !== null)).answer).not.toBeNull();
  await postChat(deps, c.id);
  await keepCards(deps, c.id);
  const data = await chatData(h.sql, c.id, null, readSettings(h.t.home.settings).settings, h.t.clock.now());
  expect(data!.slowest[0]!.said.map((x) => x.text)).toEqual([first, second]);
  expect((await h.sql`select removed from cards where message = ${message}`)[0].removed).toBe(true);
}, 120_000);

test("[CT04][PC02][PC08] automatic recovery finishes the original card only once the continuation's answer lands", async () => {
  const { h, c, m, deps } = await waiting();
  const id = (await h.message(m.id)).id;
  const at = h.t.clock.now();
  await openCard(h.sql, c.id, id, at);
  await keepCards(deps, c.id);
  const original = await h.card(m.id);
  await h.sql`update chats set after_answer = 'remove' where id = ${c.id}`;
  await h.sql`update messages set outcome = 'cut' where id = ${id}`;
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, carry_of, carried)
              values (${c.id}, 'resume', ${c.person}, 'carry-on', 'Continue', ${at}, ${id}, 1)`;
  await keepCards(deps, c.id);
  expect((await h.card(m.id))?.buttons).toHaveLength(1);
  await h.start({ parts: { read: false, turns: true, post: false } });
  await runUntil(h, "resume", r => r.answer !== null);
  await keepCards(deps, c.id);
  expect((await h.card(m.id))?.id).toBe(original!.id);
  await postChat(deps, c.id);
  await keepCards(deps, c.id);
  expect(await h.card(m.id)).toBeNull();
}, 120_000);

test("[PC12] Remove posts the done line even when delivery precedes the first card", async () => {
  const { h, c, m, deps } = await waiting();
  await h.sql`update chats set after_answer = 'remove' where id = ${c.id}`;
  await h.start({ parts: { read: false, turns: true, post: false } });
  expect((await runUntil(h, m.id, (r) => r.answer !== null)).answer).not.toBeNull();
  await postChat(deps, c.id);
  await keepCards(deps, c.id);
  const card = (await h.sql`select * from cards`)[0];
  expect(card.platform_id).not.toBeNull();
  expect(card.removed).toBe(true);
  const sent = h.discord.requests.findIndex((r) => r.method === "POST" && r.body?.content?.includes("done ·"));
  const removed = h.discord.requests.findIndex((r) => r.method === "DELETE" && r.path.endsWith(`/messages/${card.platform_id}`));
  expect(sent).toBeGreaterThanOrEqual(0);
  expect(removed).toBeGreaterThan(sent);
}, 120_000);

test("[BD41] the slow-answer history retains delivered card explanations after completion and removal", async () => {
  const { h, c, m, deps } = await waiting();
  await h.sql`update chats set paused = true, after_answer = 'remove' where id = ${c.id}`;
  h.t.clock.advance(31_000);
  await keepCards(deps, c.id);
  const explanation = (await h.card(m.id))!.text.replace(/^-# /gm, "");
  await h.sql`update chats set paused = false where id = ${c.id}`;
  await h.start({ parts: { read: false, turns: true, post: false } });
  expect((await runUntil(h, m.id, (r) => r.answer !== null)).answer).not.toBeNull();
  await postChat(deps, c.id);
  await keepCards(deps, c.id);
  const data = await chatData(h.sql, c.id, null, readSettings(h.t.home.settings).settings, h.t.clock.now());
  expect(data!.slowest[0]!.said.map((x) => x.text)).toEqual([explanation]);
  expect((await h.sql`select removed from cards`)[0].removed).toBe(true);
}, 120_000);


test("[PC17][PC18] progress shows long vault names with digits while keeping commands and links redacted", async () => {
  const { h, c, m, deps } = await waiting();
  const id = (await h.message(m.id)).id, at = h.t.clock.now();
  await h.sql`update chats set detail = 'trail' where id = ${c.id}`;
  await openCard(h.sql, c.id, id, at);
  const note = "garden-spring-planting-plan-2031", doc = "garden-tools-receipt-2031-04";
  await cardEvent(h.sql, id, { kind: "tool", name: "mcp__imprnt__search", input: { open: `plants/${note}.md` } }, at);
  await cardEvent(h.sql, id, { kind: "tool", name: "imprnt_documents", input: { action: "open", id: `orders/${doc}` } }, at);
  await cardEvent(h.sql, id, { kind: "tool", name: "Bash", input: { command: `fetch ${doc} https://example.org/private` } }, at);
  await keepCards(deps, c.id);
  const text = (await h.card(m.id))!.text;
  expect(text).toContain(note);
  expect(text.split(doc)).toHaveLength(2);
  expect(text).not.toContain("private");
}, 120_000);

test("[PC17][PC19] a long note heading still posts one fitted progress card", async () => {
  const { h, c, m, deps } = await waiting();
  const message = (await h.message(m.id)).id;
  await h.sql`update chats set detail = 'full' where id = ${c.id}`;
  await h.sql`update messages set acked_at = ${h.t.clock.now()}, started_at = ${h.t.clock.now()} where id = ${message}`;
  await openCard(h.sql, c.id, message, h.t.clock.now());
  await cardEvent(h.sql, message, { kind: "tool", name: "mcp__imprnt__search", input: { open: "Recipes ".repeat(400) } }, h.t.clock.now());
  await keepCards(deps, c.id);
  const card = await h.card(m.id);
  expect(card).not.toBeNull();
  expect(card!.text).toContain("Recipes");
  expect(card!.text.length).toBeLessThanOrEqual(2000);
}, 120_000);
