import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { testBoard } from "../board/test-board.ts";
import { readSettings } from "../settings/settings.ts";
import { doneAll } from "../test-home.ts";
import { cardUntil, chatHome, driven, runUntil, setting, stepIn } from "./test-chats.ts";
import { line } from "../text/catalog.ts";

// Page 202: the choices a person makes for the card on the Board, and Stop.

// Room for the chats to stop when a failing test left a turn running: no cluster is left behind.
afterEach(doneAll, 60_000);

const SLOW = 180_000;

/** Whether a process is still there. */
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function waitFile(path: string): Promise<string> {
  for (let i = 0; i < 1000 && !existsSync(path); i++) await Bun.sleep(10);
  return readFileSync(path, "utf8");
}

test("[PC20][PC21] the Board's Settings page sets the global default and a chat's page, reached from the Chats page, its own choice; a new choice works from the card's next update, also mid-turn, from card to reaction and back", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const b = await testBoard(h.t);
  await h.chat(1, "discord", "garden");
  // The Chats page lists every chat, each a link to its own page.
  const list = await b.get("/chats");
  const link = (name: string) => list.html.match(new RegExp(`<a class="name" href="(/chats/\\d+)">${name}</a>`))?.[1];
  const general = link("General")!;
  const garden = link("garden")!;
  expect([general, garden].every(Boolean)).toBe(true);
  // The global default: Full, set on the Settings page.
  expect((await b.post("/settings", { version: readSettings(h.t.home.settings).version, detail: "full", editPace: "1" })).text).toContain(line("settingsSaved"));
  // General follows the default; the garden chat has its own choice, Off.
  expect((await b.get(garden)).text).toContain(`Default (${line("choiceFull")})`);
  expect((await b.post(`${garden}/progress`, { whileWorking: "", afterAnswer: "line", detail: "off" })).text).toContain(line("settingsSaved"));
  let go = driven(h, [{ tool: "Bash", input: { command: "du -sh photos" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "How big?");
  expect(await cardUntil(h, m.id, (t) => t.includes("↳"))).toMatch(/^-# running shell command · \d+s\n-# ↳ du -sh photos$/);
  const first = (await h.card(m.id))!.id;
  const reactions = () => h.discord.messages.find((x) => x.id === m.id)!.reactions;
  // Mid-turn, General's own page picks Reaction only: at the next update the card goes and ⏳ comes.
  expect((await b.post(`${general}/progress`, { whileWorking: "reaction", afterAnswer: "", detail: "" })).text).toContain(line("settingsSaved"));
  for (let i = 0; i < 10 && (await h.card(m.id)); i++) await h.run(1, ["turn"]);
  expect(await h.card(m.id)).toBeNull();
  expect(h.discord.messages.some((x) => x.id === first)).toBe(false);
  expect(reactions()).toEqual(["⏳"]);
  // And back to the card: at the next update ⏳ goes and a card shows again.
  expect((await b.post(`${general}/progress`, { whileWorking: "", afterAnswer: "", detail: "" })).text).toContain(line("settingsSaved"));
  expect(await cardUntil(h, m.id, (t) => t.includes("↳"), 10)).toMatch(/^-# running shell command · \d+s\n-# ↳ du -sh photos$/);
  expect(reactions()).toEqual([]);
  // Mid-turn, the Settings page goes back to Actions, and Remove after the answer: the next edit shows it, and the
  // answer leaves what is chosen when it lands.
  expect((await b.post("/settings", { version: readSettings(h.t.home.settings).version, detail: "actions", afterAnswer: "remove" })).text).toContain(line("settingsSaved"));
  expect(await cardUntil(h, m.id, (t) => !t.includes("↳"))).toMatch(/^-# running shell command · \d+s$/);
  go([{ text: "4 GB." }]);
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  await h.run(2);
  expect((await h.sql`select removed from cards k join messages m on m.id = k.message where m.platform_id = ${m.id}`)[0].removed).toBe(true);
  // The garden chat's own Off and One line hold there.
  go = driven(h, [{ tool: "Bash", input: { command: "ls" } }]);
  h.discord.person("111", "Mara Lind");
  const own = (await h.sql`select place from chats where name = 'garden'`)[0];
  const g = h.discord.say(own.place, "111", "Count the seeds");
  await runUntil(h, g.id, (r) => r.started_at !== null);
  await stepIn(h, g.id);
  await h.run(2, ["turn"]);
  expect((await h.card(g.id))!.text).toMatch(/^-# working · \d+s$/);
  go([{ text: "Forty." }]);
  await runUntil(h, g.id, (r) => r.delivered_at !== null);
  await h.run(2);
  expect((await h.card(g.id))!.text).toMatch(/^-# done · \d+s · 1 tool call$/);
  // Back to the default for the garden chat.
  expect((await b.post(`${garden}/progress`, { whileWorking: "", afterAnswer: "", detail: "" })).text).toContain("Default (Current step)");
  expect((await h.sql`select while_working, after_answer, detail from chats where name = 'garden'`)[0]).toEqual({ while_working: null, after_answer: null, detail: null });
}, SLOW);

test("[PC24] every choice and every detail level works in every chat, whoever's it is: each person's chat shows what only its own level shows, a vault note of another person named too", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const { telegram: tg } = await h.person("Sam Okafor", { telegram: 502 });
  // Mara's chat shows Current step with details, Sam's Every step.
  await h.sql`update chats set detail = 'full' where id = ${dc!.id}`;
  await h.sql`update chats set detail = 'trail' where id = ${tg!.id}`;
  setting(h, { editPace: 1 });
  let go = driven(h, [{ tool: "mcp__imprnt__search", input: { open: "people/sam-okafor" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "What did Sam say?").id;
  expect(await cardUntil(h, m, (t) => t.includes("↳"))).toMatch(/^-# reading vault note people\/sam-okafor · \d+s\n-# ↳ people\/sam-okafor$/);
  go([{ text: "Noted." }]);
  await runUntil(h, m, (r) => r.delivered_at !== null);
  go = driven(h, [{ tool: "mcp__imprnt__search", input: { open: "people/mara-lind" } }, { tool: "Grep", input: { pattern: "garden" } }]);
  const s = String(h.telegram.say(502, 502, "What did Mara say?").message_id);
  expect(await cardUntil(h, s, (t) => t.includes("garden"))).toMatch(/^working · \d+s\n• reading vault note people\/mara-lind: people\/mara-lind\n• searching files: garden$/);
  go([{ text: "Noted." }]);
  await runUntil(h, s, (r) => r.delivered_at !== null);
}, SLOW);

test("[PC27] with Reaction only, the card still shows for a wait with a reason and for a stopped turn", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { whileWorking: "reaction" });
  // A chat on a machine that is out of touch: its wait has a reason, so its card shows.
  const attic = await h.chat(1, "discord", "attic-chat");
  await h.sql`update chats set machine = 'attic' where id = ${attic.id}`;
  await h.start();
  const w = h.discord.say(attic.place, "111", "Anyone there?");
  await h.run(2);
  expect((await h.card(w.id))!.text).toStartWith("-# waiting · ");
  expect((await h.card(w.id))!.text).toContain("attic is off or offline");
  // A stopped turn shows its whole card.
  driven(h, [{ tool: "Bash", input: { command: "sleep 3600" } }]);
  const m = h.discord.say(dc!.place, "111", "Long job");
  await runUntil(h, m.id, (r) => r.started_at !== null);
  await h.run(2, ["turn"]);
  expect(await h.card(m.id)).toBeNull();
  await h.sql`update cards set stop_asked = true where message = (select id from messages where platform_id = ${m.id})`;
  await runUntil(h, m.id, (r) => r.outcome === "stopped");
  await h.run(2);
  expect((await h.card(m.id))!.text).toStartWith("-# **Interrupted.**");
}, SLOW);

test("[PC29] during quiet hours the card of a person's own message comes through with its answer, and so does the whole card of an undelivered answer", async () => {
  const h = await chatHome();
  const { id, discord: dc } = await h.person("Mara Lind", { discord: "111" });
  // 09:00 now, in the household's zone: quiet until 10:00.
  await h.sql`update people set quiet = '08:00-10:00' where id = ${id}`;
  setting(h, { editPace: 1 });
  const go = driven(h, [{ tool: "WebSearch", input: { query: "trains" } }]);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "When is the next train?");
  expect(await cardUntil(h, m.id, (t) => t.includes(line("stepWeb")))).toMatch(/^-# using the web · \d+s$/);
  go([{ tool: "WebFetch", input: { url: "https://rail.example/times" } }, { text: "At 9:40." }]);
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  await h.run(2);
  expect(await h.said("discord", dc!.place)).toEqual(["At 9:40."]);
  expect((await h.card(m.id))!.text).toStartWith("-# done · ");
  // An answer that cannot be posted: its card with the bold lead comes through too.
  h.script({ steps: [{ text: "Tomorrow at 7." }] });
  h.discord.onPost = (_c, content) => { if (content === "Tomorrow at 7.") h.discord.failing = { status: 503, times: 1 }; };
  const n = h.discord.say(dc!.place, "111", "And tomorrow?");
  await runUntil(h, n.id, (r) => r.answer !== null);
  for (let i = 0; i < 5; i++) { h.t.clock.advance(4 * 60_000); await h.run(2); }
  expect((await h.card(n.id))!.text).toStartWith(`-# **${line("leadNotDelivered")}**`);
  h.discord.onPost = null;
}, SLOW);

test("[PC30] press Stop on the card of a turn that runs a command for an hour: the command and the turn end, and the card shows the stopped turn; on Telegram too, and on the chat's Board page with Reaction only", async () => {
  const h = await chatHome();
  const { discord: dc, telegram: tg } = await h.person("Mara Lind", { discord: "111", telegram: 501 });
  const pid = join(h.t.root, "sleep.pid");
  h.script({ steps: [{ tool: "Bash", input: { command: "sleep 3600" } }, { sleep: pid }] });
  await h.start();
  for (let i = 0; i < 500 && !h.discord.gateway.some((g) => g.identified); i++) await Bun.sleep(10);
  const m = h.discord.say(dc!.place, "111", "Sleep for an hour");
  await h.run(2, ["turn"]);
  const sleeper = Number(await waitFile(pid));
  expect(alive(sleeper)).toBe(true);
  await h.run(1, ["turn"]);
  const card = (await h.card(m.id))!;
  const row = await h.message(m.id);
  expect(card.buttons).toEqual([{ label: line("buttonStop"), id: `stop:${row.id}` }]);
  const pressed = await h.discord.press(card.id, "111", card.buttons[0]!.id);
  expect(pressed).toEqual({ answered: true, response: { type: 6 } });
  await runUntil(h, m.id, (r) => r.outcome === "stopped");
  for (let i = 0; i < 200 && alive(sleeper); i++) await Bun.sleep(10);
  expect(alive(sleeper)).toBe(false);
  await h.run(2);
  const stopped = (await h.card(m.id))!;
  expect(stopped.text).toStartWith(`-# **Interrupted.** ${line("causeStopPressed")}.`);
  expect(stopped.buttons).toEqual([]);
  expect((await h.sql`select ended from turns order by id desc limit 1`)[0].ended).toBe("stopped");
  // Telegram: the press is a callback query.
  rmIfThere(pid);
  const t = h.telegram.say(501, 501, "Sleep again");
  await h.run(2, ["turn"]);
  const second = Number(await waitFile(pid));
  await h.run(1, ["turn"]);
  const tcard = (await h.card(String(t.message_id)))!;
  const q = h.telegram.press(501, Number(tcard.id), 501, tcard.buttons[0]!.id);
  await runUntil(h, String(t.message_id), (r) => r.outcome === "stopped");
  for (let i = 0; i < 200 && alive(second); i++) await Bun.sleep(10);
  expect(alive(second)).toBe(false);
  expect(h.telegram.answers.get(q)).toEqual({});
  // Reaction only has no card while it works: Stop is on the chat's Board page.
  setting(h, { whileWorking: "reaction" });
  rmIfThere(pid);
  const b = await testBoard(h.t);
  const r = h.discord.say(dc!.place, "111", "Once more");
  await h.run(2, ["turn"]);
  const third = Number(await waitFile(pid));
  await h.run(1, ["turn"]);
  expect(await h.card(r.id)).toBeNull();
  expect((await b.post(`/chats/${dc!.id}/stop`, {})).text).toContain(line("chatStopSent"));
  await runUntil(h, r.id, (x) => x.outcome === "stopped");
  for (let i = 0; i < 200 && alive(third); i++) await Bun.sleep(10);
  expect(alive(third)).toBe(false);
  expect(tg).toBeDefined();
}, SLOW);

const rmIfThere = (path: string) => rmSync(path, { force: true });
