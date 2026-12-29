import { afterEach, expect, test } from "bun:test";
import { startJob } from "../chat/jobs.ts";
import { request } from "../chat/lifecycle.ts";
import { driven, setting } from "../chat/test-chats.ts";
import { chatNamed, household, ownTurn, questionPost, read, tool, until } from "../chat/test-lifecycle.ts";
import { line, shownProblems } from "../text/catalog.ts";
import { doneAll } from "../test-home.ts";
import { testBoard } from "./test-board.ts";
import { chatStatuses, heldFor, statusLine, type ChatListRow } from "./chats.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

test("[BD26][BD31][BD32][BD33][CH20] Chats lists every chat by its own name with its state and what it runs on; archived ones only under Archived with Reopen, which brings it back; a deleted chat never shows", async () => {
  const { h, mara } = await household();
  await h.person("Sam Okafor", { discord: "222" });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const old = await h.chat(mara.id, "discord", "Old plans");
  await request(h.sql, { chat: recipes.id, kind: "archive", person: mara.id, at: h.t.clock.now() });
  await request(h.sql, { chat: old.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))!.state === "archived" && !(await chatNamed(h, "Old plans")))).toBe(true);
  const b = await testBoard(h.t);
  const page = await b.get("/chats");
  expect(page.text).toContain("General Mara Lind Discord, Lind household Open Claude Code opus");
  expect(page.text).toContain("General Sam Okafor Discord, Lind household Open");
  const [open, archived] = page.text.split(" Archived 1 ");
  expect(open).not.toContain("Recipes");
  expect(archived).toContain("Recipes Mara Lind Discord, Lind household Archived");
  expect(archived).toContain("Reopen");
  expect(page.text).not.toContain("Old plans");
  // A chat is called by its name, never an id, and the page shows nothing a person may not be shown.
  expect(page.text).not.toMatch(new RegExp(`\\b${recipes.id}\\b`));
  expect(shownProblems(page.text)).toEqual([]);
  const reopened = await b.post(`/chats/${recipes.id}/reopen`, {});
  expect(reopened.text).toContain("Requested. Recipes is working on it and will post an update in chat.");
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))!.state === "open")).toBe(true);
  expect(h.discord.channels.get(recipes.place)!.parent_id).toBe(h.folders!.chats);
}, SLOW);

test("[BD29][BD36][BD37] a chat's page shows its setup as it really runs: machine, engine, model, the model its last answer really came from, effort, platform, provider, and the real lists of permissions and tool servers its engine starts with", async () => {
  const { h, mara } = await household();
  setting(h, { people: { [String(mara.id)]: { mcp: { notes: { command: "notes-server" } } } } });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const b = await testBoard(h.t);
  let page = await b.get(`/chats/${recipes.id}`);
  expect(page.text).toContain("Last reply not recorded");
  h.script({ model: "claude-opus-4-5-20251101", steps: [{ text: "ok" }] });
  const m = h.discord.say(recipes.place, "111", "hi");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  page = await b.get(`/chats/${recipes.id}`);
  for (const part of [`Machine ${h.t.machine}`, "Preset Claude Code", "Model opus", "Last reply claude-opus-4-5-20251101", "Effort high", "Platform Discord", "Provider anthropic"]) expect(page.text).toContain(part);
  expect(page.text).toContain("allowed: mcp__hub__*");
  expect(page.text).toContain("allowed: mcp__notes__*");
  expect(page.text).toContain("Connected tools hub imprnt notes");
  // The engine was really started with those servers.
  expect(h.t.engines.calls().at(-1)!.args.join(" ")).toContain('"notes":{"command":"notes-server"');
  // The Chats list shows the model the answer came from; a failed turn and a handover after it never replace it.
  expect((await b.get("/chats")).text).toContain("Recipes Mara Lind Discord, Lind household Open Claude Code opus model claude-opus-4-5-20251101");
  h.script({ model: "claude-opus-4-9", steps: [{ fail: "the model refused the request" }] });
  const failed = h.discord.say(recipes.place, "111", "again");
  expect(await until(h, async () => (await h.message(failed.id))?.outcome === "failed")).toBe(true);
  await h.sql`insert into turns (at, preset_id, engine, model, reported_model, ended, chat, handover) values (${h.t.clock.now()}, 'p', 'claude-code', 'opus', 'claude-opus-4-9', 'answered', ${recipes.id}, true)`;
  expect((await b.get(`/chats/${recipes.id}`)).text).toContain("Last reply claude-opus-4-5-20251101");
  expect((await b.get("/chats")).text).toContain("model claude-opus-4-5-20251101");
}, SLOW);

test("[BD38][BD40][BD57] a chat's page pauses and resumes it, and shows its history newest first; Older pages back, ending with when older history moved to the backups", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  for (let i = 1; i <= 25; i++) await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, outcome) values (${recipes.id}, ${`old-${i}`}, ${mara.id}, 'person', ${`note ${i}`}, ${h.t.clock.now()}, 'failed')`;
  await h.sql`update chats set history_moved_at = '2026-10-01T00:00:00Z' where id = ${recipes.id}`;
  const b = await testBoard(h.t);
  const page = await b.get(`/chats/${recipes.id}`);
  expect(page.text.indexOf("note 25")).toBeLessThan(page.text.indexOf("note 24"));
  expect(page.text).not.toContain("note 5 ");
  const older = page.html.match(/href="(\/chats\/\d+\?before=\d+)#history"/)![1]!;
  const next = await b.get(older);
  expect(next.text).toContain("note 5 ");
  expect(next.text).toContain("Older activity was archived to backups on 1 Oct 2026");
  // Paused on the Board, a message waits and its card says why; Resume lets it answer.
  await b.post(`/chats/${recipes.id}/pause`, {});
  h.script({ steps: [{ text: "Soup." }] });
  const m = h.discord.say(recipes.place, "111", "dinner?");
  await h.run(35, ["turn"]);
  expect((await h.message(m.id)).acked_at).toBeNull();
  expect((await h.card(m.id))?.text).toContain("this chat is paused. Press Resume on its Board page");
  await b.post(`/chats/${recipes.id}/resume`, {});
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
}, SLOW);

test("[BD41] a chat's page shows its slowest answers, the three slowest, slowest first, each with its times and what the Hub said meanwhile", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // Four answers, each kept waiting so long more: none, 90, 60 and 30 seconds.
  for (const [text, seconds] of [["quick soup", 0], ["plan a slow dinner", 90], ["a medium salad", 60], ["a short stew", 30]] as const) {
    const go = driven(h, [{ tool: "Read", input: { file_path: "menu" } }]);
    const m = h.discord.say(recipes.place, "111", text);
    await until(h, async () => !!(await h.message(m.id))?.started_at);
    if (seconds === 90) await h.sql`insert into posts (chat, kind, text, stored_at, next_try_at) values (${recipes.id}, 'lineFileMissing', '-# the photo has not downloaded yet', ${h.t.clock.now()}, ${h.t.clock.now()})`;
    await h.run(seconds, ["turn"]);
    go([{ text: "Done." }]);
    expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  }
  const b = await testBoard(h.t);
  const page = await b.get(`/chats/${recipes.id}`);
  const slow = page.text.slice(page.text.indexOf("Slowest replies"));
  const shown = ["plan a slow dinner", "a medium salad", "a short stew"].map((t) => slow.indexOf(t));
  expect(shown.every((i) => i > 0)).toBe(true);
  expect([...shown].sort((a, b) => a - b)).toEqual(shown);
  expect(slow).not.toContain("quick soup");
  expect(slow).toMatch(/30 Nov 2026: received \d\d:\d\d, queued \d\d:\d\d, started .*, finished .*, sent /);
  expect(slow).toContain("the photo has not downloaded yet");
}, SLOW);

test("[BD52][BD53] the Workers page stops a worker and a council with no word from the chat's agent; each stops as if its chat stopped it, and the chat gets one line", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const stopped: string[] = [];
  await startJob(h.sql, { chat: recipes.id, kind: "worker", label: "worker Plan meals", machine: h.t.machine, at: h.t.clock.now() }, () => { stopped.push("worker"); });
  await startJob(h.sql, { chat: recipes.id, kind: "council", label: "the council on soups", machine: h.t.machine, at: h.t.clock.now() }, () => { stopped.push("council"); });
  const b = await testBoard(h.t);
  const page = await b.get("/workers");
  expect(page.text).toContain("worker Plan meals in Recipes Stop");
  expect(page.text).toContain("the council on soups in Recipes Stop");
  for (const id of [...page.html.matchAll(/action="(\/jobs\/\d+\/stop)"/g)].map((x) => x[1]!)) await b.post(id, {});
  expect(await until(h, () => stopped.length === 2)).toBe(true);
  expect(await until(h, () => read(h, recipes.place).includes("worker Plan meals was stopped on the Board.") && read(h, recipes.place).includes("the council on soups was stopped on the Board."))).toBe(true);
  expect((await b.get("/workers")).text).toContain("No workers yet.");
}, SLOW);

test("[BD54][EN15][AP13] a chat's page changes its setup at once with no word from its agent, replacing a question asked in the chat; the next reply comes from the new setup", async () => {
  const { h, mara } = await household();
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const b = await testBoard(h.t);
  // Another effort is another preset, which the page picks (EN03).
  const max = { ...opus, effort: "max", description: "Opus thinking hardest" };
  setting(h, { presets: [opus, max] });
  const { presetId } = await import("../engines/presets.ts");
  const page = await b.get(`/chats/${recipes.id}`);
  expect(page.html).toContain(`<option value="${presetId(max)}">`);
  // A change asked in the chat waits for Approve; the Board's press is the yes, so it applies at once and replaces it (EN15 AP13).
  const ctx = await ownTurn(h, recipes.id, mara.id, "use low effort");
  expect((await tool(ctx, "chat_change", { effort: "low" })).refused).toBe(false);
  let q: any;
  expect(await until(h, async () => !!(q = (await h.sql`select * from questions where kind = 'setup-change' and platform_id is not null`)[0]))).toBe(true);
  const said = await b.post(`/chats/${recipes.id}/setup`, { preset: presetId(max) });
  expect(said.text).toContain("Updated. Recipes will switch to effort max on its next reply.");
  expect(await until(h, () => read(h, recipes.place).includes("Recipes now runs on effort max, from the next reply."))).toBe(true);
  expect(await until(h, () => questionPost(h, q.platform_id).text.startsWith("Not done: the setup of Recipes changed in the meantime."))).toBe(true);
  expect(questionPost(h, q.platform_id).buttons).toEqual([]);
  h.script({ steps: [{ text: "ok" }] });
  const m = h.discord.say(recipes.place, "111", "hi");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  expect(h.t.engines.calls().at(-1)!.args.join(" ")).toContain("--effort max");
  expect(opus.engine).toBe("claude-code");
}, SLOW);

test("[BD54][EN12] a chat whose approved preset was removed waits, and its page still gives it a setup that is there; the next reply comes from that setup", async () => {
  const { h, mara } = await household();
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  const sonnet = { ...opus, model: "sonnet", description: "Sonnet on the plan" };
  const { presetId } = await import("../engines/presets.ts");
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set preset = ${presetId(opus)}, engine = 'claude-code' where id = ${recipes.id}`;
  // The household drops the chat's preset; its default is now another one.
  setting(h, { presets: [sonnet], household: presetId(sonnet) });
  const m = h.discord.say(recipes.place, "111", "hi");
  expect(await until(h, () => read(h, recipes.place).some((l) => l.startsWith("Recipes is stopped because its preset was removed")))).toBe(true);
  expect((await h.message(m.id)).outcome).toBeNull();
  const b = await testBoard(h.t);
  const said = await b.post(`/chats/${recipes.id}/setup`, { preset: presetId(sonnet) });
  expect(said.text).toContain("Updated. Recipes will switch to");
  h.script({ steps: [{ text: "Hello from sonnet." }] });
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  expect((await chatNamed(h, "Recipes"))!.preset).toBe(presetId(sonnet));
  const args = h.t.engines.calls().at(-1)!.args;
  expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
}, SLOW);

test("[BD55] a moving chat's page shows the move with Cancel while it can be cancelled; Cancel stops it as a cancel in words does", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  let cancelled = false;
  const id = await startJob(h.sql, { chat: recipes.id, kind: "move", label: "Switching to studio", machine: h.t.machine, at: h.t.clock.now() }, () => { cancelled = true; });
  const b = await testBoard(h.t);
  let page = await b.get(`/chats/${recipes.id}`);
  expect(page.text).toContain("Switching to studio Cancel");
  await b.post(`/jobs/${id}/stop`, {});
  expect(await until(h, () => cancelled)).toBe(true);
  page = await b.get(`/chats/${recipes.id}`);
  expect(page.text).not.toContain("Switching to studio");
  // A move past the point it can be cancelled shows no Cancel.
  await startJob(h.sql, { chat: recipes.id, kind: "move", label: "Switching to studio", machine: h.t.machine, at: h.t.clock.now(), cancellable: false }, () => {});
  expect((await b.get(`/chats/${recipes.id}`)).text).not.toContain("Switching to studio Cancel");
}, SLOW);

test("[BD58][LG17] a chat's page and Status show each chat's cost over the Spend period, and the chat's page its whole life's, with its label, from what its turns recorded: marked at API prices on a plan, no price recorded with none, never 0", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const soups = await h.chat(mara.id, "discord", "Soups");
  const now = h.t.clock.now();
  await h.sql`insert into turns (at, preset_id, engine, model, ended, chat, cost, pays) values (${now}, 'p', 'claude-code', 'opus', 'answered', ${recipes.id}, 1.25, 'plan'), (${now}, 'p', 'claude-code', 'opus', 'answered', ${recipes.id}, 0.5, 'plan')`;
  await h.sql`insert into turns (at, preset_id, engine, model, ended, chat, pays) values (${now}, 'p', 'claude-code', 'opus', 'answered', ${soups.id}, 'plan')`;
  // A turn 9 days back is outside the 7 days of the Spend period; one 6 days back is inside it.
  await h.sql`insert into turns (at, preset_id, engine, model, ended, chat, cost, pays) values (${new Date(now.getTime() - 9 * 86_400_000)}, 'p', 'claude-code', 'opus', 'answered', ${recipes.id}, 9, 'plan'),
              (${new Date(now.getTime() - 6 * 86_400_000)}, 'p', 'claude-code', 'opus', 'answered', ${recipes.id}, 2, 'plan')`;
  const b = await testBoard(h.t);
  expect((await b.get(`/chats/${recipes.id}`)).text).toContain("Cost (7 days) $3.75 at standard API rates");
  // Its whole life's cost counts every turn, the one outside the period too.
  expect((await b.get(`/chats/${recipes.id}`)).text).toContain(`${line("chatCostTotal")} ${line("costAtApi", { amount: "12.75" })}`);
  expect((await b.get(`/chats/${soups.id}`)).text).toContain("Cost (7 days) no cost recorded");
  let status = (await b.get("/")).text;
  expect(status).toContain("Cost by chat (7 days)");
  expect(status).toContain("Recipes: $3.75 at standard API rates");
  expect(status).toContain("Soups: no cost recorded");
  // A shorter Spend period leaves the older turn out, on both pages.
  setting(h, { spendPeriod: 3 });
  expect((await b.get(`/chats/${recipes.id}`)).text).toContain("Cost (3 days) $1.75 at standard API rates");
  status = (await b.get("/")).text;
  expect(status).toContain("Cost by chat (3 days)");
  expect(status).toContain("Recipes: $1.75 at standard API rates");
}, SLOW);

test("[BD59] a chat's page has Stop and Restart: Restart ends the running turn's engine, the cut-off turn does not carry on by itself, and the next message gets an answer", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  driven(h, [{ tool: "Bash", input: { command: "sleep 3600" } }]);
  const m = h.discord.say(recipes.place, "111", "run the long job");
  expect(await until(h, async () => !!(await h.message(m.id))?.started_at)).toBe(true);
  const b = await testBoard(h.t);
  const page = await b.get(`/chats/${recipes.id}`);
  expect(page.text).toContain("Stop");
  expect(page.text).toContain("Restart");
  const r = await b.post(`/chats/${recipes.id}/restart`, {});
  expect(r.text).toContain("Agent stopped. It will start fresh on the next message without resuming interrupted work.");
  expect(await until(h, async () => (await h.message(m.id)).outcome === "stopped")).toBe(true);
  const calls = h.t.engines.calls().length;
  await h.run(5, ["turn"]);
  expect(h.t.engines.calls().length).toBe(calls);
  h.script({ steps: [{ text: "Back." }] });
  const next = h.discord.say(recipes.place, "111", "hello again");
  expect(await until(h, async () => !!(await h.message(next.id))?.delivered_at)).toBe(true);
}, SLOW);

test("[BD59] Stop and Restart reach every running turn of the chat, background work's too, and the page offers Stop exactly while one runs", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const b = await testBoard(h.t);
  expect((await b.get(`/chats/${recipes.id}`)).html).not.toContain(`action="/chats/${recipes.id}/stop"`);
  const { storeBackground } = await import("../chat/intake.ts");
  for (const press of ["stop", "restart"]) {
    driven(h, [{ tool: "Bash", input: { command: "sleep 3600" } }]);
    const id = await storeBackground(h.sql, recipes.id, `The worker found a soup (${press})`, h.t.clock.now());
    expect(await until(h, async () => !!(await h.sql`select started_at from messages where id = ${id}`)[0].started_at)).toBe(true);
    expect((await b.get(`/chats/${recipes.id}`)).html).toContain(`action="/chats/${recipes.id}/stop"`);
    const r = await b.post(`/chats/${recipes.id}/${press}`, {});
    expect(r.text).not.toContain("Nothing is running right now.");
    expect(await until(h, async () => (await h.sql`select outcome from messages where id = ${id}`)[0].outcome === "stopped")).toBe(true);
    expect(await until(h, async () => !(await h.sql`select 1 from jobs where chat = ${recipes.id} and stopped_at is null`).length)).toBe(true);
  }
  expect((await b.get(`/chats/${recipes.id}`)).html).not.toContain(`action="/chats/${recipes.id}/stop"`);
}, SLOW);

test("[CH53] when a person's General channel is gone too, the Board offers Reconnect for it and for their other gone chats; pressed, General is back and answers", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.discord.removeChannel(mara.discord!.place);
  h.discord.removeChannel(recipes.place);
  expect(await until(h, async () => !!(await chatNamed(h, "General"))!.gone_at && !!(await chatNamed(h, "Recipes"))!.gone_at, 40)).toBe(true);
  const b = await testBoard(h.t);
  const page = await b.get("/chats");
  expect(page.text).toContain("Channel deleted: The Discord channel for General was deleted. All chat data is safe. Reconnect");
  expect(page.text).toContain("Channel deleted: The Discord channel for Recipes was deleted. All chat data is safe. Reconnect");
  await b.post(`/chats/${mara.discord!.id}/reconnect`, {});
  expect(await until(h, async () => !(await chatNamed(h, "General"))!.gone_at)).toBe(true);
  const general = (await chatNamed(h, "General"))!;
  h.script({ steps: [{ text: "Here." }] });
  const m = h.discord.say(general.place, "111", "are you there?");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  // With General back, it asks about Recipes there.
  expect(await until(h, () => read(h, general.place).some((l) => l.startsWith("The channel of Recipes was deleted in Discord.")))).toBe(true);
}, SLOW);

test("[BD72][CH63] a chat's page renames it at once with no question, as a rename in words does: a used name gets the next free number, a refused name changes nothing, and a General, a Telegram chat and a deleted channel get no Rename", async () => {
  const { h, mara } = await household({ telegram: true });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.chat(mara.id, "discord", "Garden");
  const family = await h.chat(mara.id, "telegram", "Family");
  const channel = h.discord.channels.get(recipes.place)!;
  const b = await testBoard(h.t);
  expect((await b.get(`/chats/${recipes.id}`)).html).toContain(`action="/chats/${recipes.id}/rename#name"`);
  const asked = await b.post(`/chats/${recipes.id}/rename`, { name: "car" });
  expect(asked.text).toContain("Requested. Recipes is working on it and will post an update in chat.");
  expect(await until(h, async () => (await chatNamed(h, "car"))?.id === recipes.id)).toBe(true);
  expect(channel.name).toBe("car");
  expect(await until(h, () => read(h, recipes.place).includes("Recipes is now called car."))).toBe(true);
  expect(await h.sql`select * from questions`).toEqual([]);
  // A name another chat uses gets the next free number, said once in the chat.
  await b.post(`/chats/${recipes.id}/rename`, { name: "garden" });
  expect(await until(h, async () => (await chatNamed(h, "garden 2"))?.id === recipes.id)).toBe(true);
  expect(channel.name).toBe("garden 2");
  expect(await until(h, () => read(h, recipes.place).includes("There is already a chat called garden, so car is now called garden 2."))).toBe(true);
  // A name of only emoji, or an agent's number, is refused on the page in CH63's words, and nothing is asked.
  expect((await b.post(`/chats/${recipes.id}/rename`, { name: "🍲" })).text).toContain("Chat names must include a letter or number, so garden 2 was not renamed.");
  expect((await b.post(`/chats/${recipes.id}/rename`, { name: "garden 2" })).text).toContain("garden 2 is called that already.");
  expect((await b.post(`/chats/${recipes.id}/rename`, { name: "#7" })).text).toContain("#7 looks like an agent number, so a chat cannot use it. Choose another name");
  expect(await h.sql`select kind from requests where state = 'open'`).toEqual([]);
  expect(channel.name).toBe("garden 2");
  // A General and a Telegram chat get no Rename, and a press sent anyway is refused.
  expect((await b.get(`/chats/${mara.discord!.id}`)).html).not.toContain("/rename");
  expect((await b.get(`/chats/${family.id}`)).html).not.toContain("/rename");
  expect((await b.post(`/chats/${mara.discord!.id}/rename`, { name: "home" })).text).toContain("General is a General chat and cannot be renamed.");
  expect((await b.post(`/chats/${family.id}/rename`, { name: "home" })).text).toContain("Family is on Telegram, where the Hub cannot rename chats.");
  // An archived chat keeps Rename and stays archived; a deleted channel loses it.
  await request(h.sql, { chat: recipes.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "garden 2"))!.state === "archived")).toBe(true);
  await b.post(`/chats/${recipes.id}/rename`, { name: "soups" });
  expect(await until(h, async () => (await chatNamed(h, "soups"))?.id === recipes.id)).toBe(true);
  expect((await chatNamed(h, "soups"))!.state).toBe("archived");
  expect(await until(h, () => read(h, recipes.place).includes("garden 2 is now called soups."))).toBe(true);
  expect(channel.parent_id).toBe(h.folders!.archive);
  h.discord.removeChannel(recipes.place);
  expect(await until(h, async () => !!(await chatNamed(h, "soups"))!.gone_at, 40)).toBe(true);
  expect((await b.get(`/chats/${recipes.id}`)).html).not.toContain("/rename");
}, SLOW);

test("[CH41] Compact on a chat's Board page compacts it, offering the harvest first when talk is not in the vault", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ text: "Noted." }] });
  const m = h.discord.say(recipes.place, "111", "remember the soup");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  const b = await testBoard(h.t);
  await b.post(`/chats/${recipes.id}/compact`, {});
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'compact-first' and platform_id is not null`).length > 0)).toBe(true);
  const { press } = await import("../chat/test-lifecycle.ts");
  h.script({ steps: [{ text: "Handover: soup." }] });
  await press(h, "compact-first", "Compact without");
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))!.compacted_at)).toBe(true);
}, SLOW);

test("[HV05][HV42][BD75] a chat's Board page sets when it is harvested: three choices and the household's last, the current one pressed, in grey while it follows, with what it does", async () => {
  const { h, mara } = await household();
  const diary = await h.chat(mara.id, "discord", "Diary");
  const b = await testBoard(h.t);
  const pressed = (html: string) => [...html.matchAll(/<button type="submit" name="mode" value="(\w+)" aria-pressed="true"/g)].map((m) => m[1]);
  const grey = (html: string) => [...html.matchAll(/<button type="submit" name="mode" value="(\w+)" aria-pressed="true" class="inherited">/g)].map((m) => m[1]);
  const names = ["buttonHarvestNightly", "buttonHarvestCompact", "buttonHarvestNever", "buttonHouseholdDefault"].map((k) => line(k as never)).join(" ");
  // A new chat follows the household's harvest, every night until a person changes it: that value pressed, in grey,
  // and no words beside it say so.
  let page = await b.get(`/chats/${diary.id}`);
  expect(pressed(page.html)).toEqual(["nightly"]);
  expect(grey(page.html)).toEqual(["nightly"]);
  expect(page.html).toContain(`value="default" disabled>`);
  expect(page.text).toContain(`${names} ${line("chatHarvestNightlyNow", { time: "03:00" })}`);
  page = await b.post(`/chats/${diary.id}/harvest`, { mode: "compact" });
  expect(page.text).toContain(line("chatHarvestCompactSaved", { chat: "Diary" }));
  expect(pressed(page.html)).toEqual(["compact"]);
  expect(grey(page.html)).toEqual([]);
  expect(page.text).toContain(line("chatHarvestCompactNow", { time: "03:00" }));
  page = await b.post(`/chats/${diary.id}/harvest`, { mode: "never" });
  expect(page.text).toContain(line("chatHarvestNeverSaved", { chat: "Diary" }));
  expect(pressed(page.html)).toEqual(["never"]);
  expect(page.text).toContain(line("chatHarvestNeverNow"));
  page = await b.post(`/chats/${diary.id}/harvest`, { mode: "nightly" });
  expect(page.text).toContain(line("chatHarvestNightlySaved", { chat: "Diary" }));
  expect((await chatNamed(h, "Diary"))!.harvest_mode).toBe("nightly");
  // The household's changed default reaches a chat that follows it, and the page says what it comes to now.
  setting(h, { harvestMode: "compact" });
  page = await b.post(`/chats/${diary.id}/harvest`, { mode: "default" });
  expect(page.text).toContain(line("chatHarvestCompactSaved", { chat: "Diary" }));
  expect((await chatNamed(h, "Diary"))!.harvest_mode).toBeNull();
  expect(grey(page.html)).toEqual(["compact"]);
  expect(page.text).toContain(line("chatHarvestCompactNow", { time: "03:00" }));
  expect((await b.post(`/chats/${diary.id}/harvest`, { mode: "sometimes" })).status).toBe(404);
}, SLOW);

test("[BD70] a chat's state has one set of words, worst first: a cut-off turn before a deleted channel, a deleted channel never not responding, a held message with its reset, a reopen or reconnect asked; a deleted channel is normal, an archived chat's too", () => {
  const row = (r: Partial<ChatListRow>) => ({ id: 1, state: "open", ...r }) as ChatListRow;
  const kinds = (r: Partial<ChatListRow>, held?: Date | null) => chatStatuses(row(r), held).map((s) => s.kind);
  expect(kinds({ cut_off: true, gone_at: new Date(), answering: true, paused: true })).toEqual(["cutOff", "gone", "answering", "paused"]);
  expect(kinds({ fresh: false })).toEqual(["outOfTouch"]);
  // A deleted channel's chat answers nothing until it is reconnected, so its machine's touch does not matter to it.
  expect(kinds({ fresh: false, gone_at: new Date() })).toEqual(["gone"]);
  // An archived chat whose channel was deleted waits for nothing: it shows as gone, quiet, and never as a need.
  const archived = chatStatuses(row({ state: "archived", gone_at: new Date(), cut_off: true, paused: true }));
  expect(archived.map((s) => [s.kind, s.state])).toEqual([["gone", "idle"]]);
  expect(kinds({ state: "archived", reopening: true })).toEqual(["reopening"]);
  expect(kinds({ reconnecting: true, gone_at: new Date() })).toEqual(["gone", "reconnecting"]);
  expect(kinds({ state: "making" })).toEqual(["making"]);
  expect(kinds({})).toEqual([]);
  // A message held for the chat names the earliest reset a plan said, and says Held where none said when.
  const at = new Date("2026-12-12T20:00:00Z");
  const holds = heldFor([
    { chatId: 1, until: null, from: "", chat: "", plan: "" }, { chatId: 1, until: at, from: "", chat: "", plan: "" },
    { chatId: 1, until: new Date("2026-12-12T22:00:00Z"), from: "", chat: "", plan: "" }, { chatId: 2, until: null, from: "", chat: "", plan: "" },
  ]);
  expect(holds.get(1)).toEqual(at);
  expect(statusLine(row({}), holds, "Europe/Berlin")).toMatchObject({ line: "Paused until 12 Dec 2026 at 21:00", state: "idle", status: { kind: "held" } });
  expect(statusLine(row({ id: 2 }), holds, "Europe/Berlin").line).toBe("Paused");
  expect(statusLine(row({ id: 3 }), holds, "Europe/Berlin")).toMatchObject({ line: "Open", state: "idle", status: null });
  expect(statusLine(row({ id: 3, state: "archived" }), holds, "Europe/Berlin").line).toBe("Archived");
});
