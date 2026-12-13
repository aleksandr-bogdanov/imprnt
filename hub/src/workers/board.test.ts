import { afterEach, expect, test } from "bun:test";
import { request } from "../chat/lifecycle.ts";
import { household, otherMachine, ownTurn, read, tool, until } from "../chat/test-lifecycle.ts";
import { setting, type ChatHome } from "../chat/test-chats.ts";
import { testBoard } from "../board/test-board.ts";
import type { Preset } from "../engines/presets.ts";
import { shownProblems } from "../text/catalog.ts";
import { doneAll } from "../test-home.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

const WORKER = "You are worker";
const REPORT = "The report of your worker";
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
const workers = async (h: ChatHome) => await h.sql`select * from workers order by id` as any[];
const start = (task: string, more: Record<string, unknown> = {}) => ({ call: { server: "hub", tool: "hub_worker", arguments: { action: "start", task, ...more } } });
const reportOf = async (h: ChatHome, w: { id: number }) => (await h.sql`select * from messages where platform_id = ${`worker-${w.id}`}`)[0];

test("[WK15] the Workers page is its own page: each worker with its chat's name at the front, its chat, task, setup, machine, state and cost; and a line when the database cannot be read", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const b = await testBoard(h.t);
  expect((await b.get("/workers")).text).toContain("No workers yet.");
  h.script({ cost: 0.25, cases: [{ when: "Long", steps: [{ start: "Bash", input: { command: "sleep 600" } }] }, { when: WORKER, steps: [{ fail: "no" }] }, { when: REPORT, steps: [{ text: "noted" }] }], steps: [start("Long soup list"), start("Failing job")] });
  h.discord.say(recipes.place, "111", "Hand this to a worker");
  expect(await until(h, async () => (await workers(h)).length === 2 && (await workers(h))[1].state === "failed" && (await workers(h))[0].state === "working", 90)).toBe(true);
  // One not started yet, on a machine asleep.
  await h.sql`insert into in_touch (machine, at, logins) values ('attic', ${h.t.clock.now()}, ${h.sql.array(["claude-code"], "text")})`;
  const ctx = await ownTurn(h, recipes.id, mara.id);
  await tool(ctx, "hub_worker", { action: "start", task: "Later", machine: "attic" });
  const [long, failing, later] = await workers(h);
  const page = await b.get("/workers");
  expect(page.text).toContain(`Long soup list Recipes · ${long.name} · Claude Code opus · ${h.t.machine} · Working · no cost recorded Stop`);
  expect(page.text).toContain(`Later Recipes · ${later.name} · Claude Code opus · attic · Waiting to start · no cost recorded Stop`);
  expect(page.text).toContain(`Failing job Recipes · ${failing.name} · Claude Code opus · ${h.t.machine} · Failed`);
  expect(long.name.startsWith("recipes-")).toBe(true);
  // Apart from Chats: the Chats page lists chats only.
  expect((await b.get("/chats")).text).not.toContain(long.name);
  expect(shownProblems(page.text)).toEqual([]);
  // Done and Stopped, as each ends.
  await b.post(`/workers/${later.id}/stop`, {});
  expect((await b.get("/workers")).text).toContain(`Later Recipes · ${later.name} · Claude Code opus · attic · Stopped`);
  await h.t.services.stop("database");
  expect((await b.get("/workers")).text).toContain("Workers could not be read from the Hub's database right now.");
  await h.t.services.start("database");
}, SLOW);

test("[WK16][WK17] finished workers are listed apart from live ones, folded, each with its usage and its commands; a worker's own page shows its result, every command it ran with its input and output, and why one failed", async () => {
  const { h, mara } = await household();
  setting(h, { presets: [{ engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan" }, CODEX] });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.run(2);
  h.script({
    cases: [{ when: "Count notes", steps: [{ tool: "shell", input: { command: "ls notes", output: "soups.md bread.md" } }, { text: "Two notes." }] },
      { when: "Hang", steps: [{ start: "Bash", input: { command: "sleep 600" } }] },
      { when: WORKER, steps: [{ fail: "no" }] }, { when: REPORT, steps: [{ text: "noted" }] }],
    steps: [start("Count notes", { setup: "codex" }), start("Broken"), start("Hang")],
  });
  h.discord.say(recipes.place, "111", "Count the notes with a worker, on Codex");
  expect(await until(h, async () => (await workers(h)).filter((w) => w.state !== "waiting" && w.state !== "working").length === 2 && (await workers(h))[2]?.state === "working", 120)).toBe(true);
  const [count, broken, hang] = await workers(h);
  const b = await testBoard(h.t);
  const page = await b.get("/workers");
  const [live, finished] = page.text.split(" Finished workers ");
  expect(live).toContain(hang.name);
  expect(live).not.toContain(count.name);
  expect(finished).toContain(`Count notes Recipes · ${count.name} · Codex gpt-5.5 · ${h.t.machine} · Done`);
  expect(finished).toContain("10 tokens in, 5 tokens out");
  expect(finished).toContain("shell ls notes");
  expect(finished).not.toContain(hang.name);
  expect(page.html).toContain(`<details><summary><a href="/workers?finished=1#finished">Finished workers</a></summary>`);
  // Opened by its own address, the fold stays open, as nothing on that page reads itself again.
  const opened = await b.get("/workers?finished=1");
  expect(opened.html).toContain(`<details open><summary><a href="/workers">Finished workers</a></summary>`);
  expect(opened.html).not.toContain(`http-equiv="refresh"`);
  const own = await b.get(`/workers/${count.id}`);
  expect(own.text).toContain("Result Two notes.");
  expect(own.text).toContain("Commands shell ls notes");
  // The command's output, as the engine reported it.
  expect(own.text).toContain('"aggregated_output":"soups.md bread.md"');
  const failed = await b.get(`/workers/${broken.id}`);
  expect(failed.text).toContain("Result No result. Why it ended without a result its session was interrupted and there is nobody to ask whether it should go on");
}, SLOW);

test("[WK33] Stop on the Board ends a worker with no agent, also while its chat's machine is asleep: it shows stopped, and once the machine wakes its chat has a report that says it was stopped on the Board", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // The chat runs on the attic, which is asleep; its worker runs on this machine.
  await h.sql`update chats set machine = 'attic' where id = ${recipes.id}`;
  await h.sql`insert into in_touch (machine, at, logins) values ('attic', ${h.t.clock.now()}, ${h.sql.array(["claude-code"], "text")})`;
  h.script({ cases: [{ when: WORKER, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }, { when: REPORT, steps: [{ text: "It was stopped on the Board." }] }], steps: [{ text: "ok" }] });
  const ctx = await ownTurn(h, recipes.id, mara.id);
  await tool(ctx, "hub_worker", { action: "start", task: "Long", machine: h.t.machine });
  expect(await until(h, async () => (await workers(h))[0]?.state === "working", 60)).toBe(true);
  const w = (await workers(h))[0];
  const b = await testBoard(h.t);
  expect((await b.post(`/workers/${w.id}/stop`, {})).text).toContain(w.name);
  expect(await until(h, async () => (await workers(h))[0].state === "stopped", 60)).toBe(true);
  expect((await b.get("/workers")).text).toContain(`Long Recipes · ${w.name} · Claude Code opus · ${h.t.machine} · Stopped`);
  const report = await reportOf(h, w);
  expect(report.text).toBe(`Worker ${w.name} was stopped on the Board before it finished, so it has no result. What it had already done was not undone. Start a new worker if the job is still needed.`);
  expect(report.answer).toBeNull();
  // The machine wakes: its chats take the report.
  const attic = await otherMachine(h, "attic");
  for (let i = 0; i < 60 && !(await reportOf(h, w)).answer; i++) await attic.run(1);
  expect((await reportOf(h, w)).answer).toBe("It was stopped on the Board.");
  // One line for one cause: the report, never the Board's own line about a job besides.
  expect(read(h, recipes.place).filter((l) => l.includes("was stopped on the Board. What it already did stays."))).toEqual([]);
}, SLOW);

test("[WK27] when its chat is deleted the worker ends, and its records go with the chat", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: WORKER, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }], steps: [start("Long")] });
  h.discord.say(recipes.place, "111", "Start a long worker");
  expect(await until(h, async () => (await workers(h))[0]?.state === "working", 60)).toBe(true);
  const w = (await workers(h))[0];
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await h.sql`select 1 from chats where id = ${recipes.id}`).length, 120)).toBe(true);
  expect(await workers(h)).toEqual([]);
  expect(await h.sql`select * from jobs where id = ${w.job}`).toEqual([]);
  expect(await h.sql`select * from turns where worker = ${w.id}`).toEqual([]);
  expect(await h.sql`select * from turn_records where id = ${w.record}`).toEqual([]);
  // The worker's engine was ended with it.
  const pid = h.t.engines.calls().find((c) => c.stdin.includes(WORKER))!.pid;
  expect(() => process.kill(pid, 0)).toThrow();
}, SLOW);

test("[WK30] when its chat is archived the worker stops as if the chat stopped it; the Workers page shows it stopped, and after a reopen the chat has its report, with the plain Worker stopped line", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: WORKER, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }, { when: REPORT, steps: [{ text: "The worker stopped with the archive." }] }], steps: [start("Long")] });
  h.discord.say(recipes.place, "111", "Start a long worker");
  expect(await until(h, async () => (await workers(h))[0]?.state === "working", 60)).toBe(true);
  const w = (await workers(h))[0];
  await request(h.sql, { chat: recipes.id, kind: "archive", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from chats where id = ${recipes.id}`)[0].state === "archived", 120)).toBe(true);
  expect((await workers(h))[0].state).toBe("stopped");
  const b = await testBoard(h.t);
  expect((await b.get("/workers")).text).toContain(`Long Recipes · ${w.name} · Claude Code opus · ${h.t.machine} · Stopped`);
  expect((await reportOf(h, w)).answer).toBeNull();
  await request(h.sql, { chat: recipes.id, kind: "reopen", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await reportOf(h, w)).answer, 120)).toBe(true);
  const report = await reportOf(h, w);
  expect(report.text).toBe(`Worker ${w.name} was stopped before it finished, so it has no result. What it had already done was not undone. Start a new worker if the job is still needed.`);
  expect(report.answer).toBe("The worker stopped with the archive.");
}, SLOW);

test("[WK17][X27] a worker's page shows its commands and everything its engine reported with no key, token or password in them", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const secret = "sk-live0123456789abcdefghij";
  h.script({
    cases: [{ when: WORKER, steps: [{ tool: "Bash", input: { command: `curl -H "Authorization: Bearer ${secret}" https://api.example.com`, password: "correct-horse-battery" } },
      { tool: "Bash", input: { command: "login --password hunter2pass" } }, { text: `Fetched the menu with Authorization: Bearer ${secret} from the menu site.` }] },
      { when: REPORT, steps: [{ text: "noted" }] }],
    steps: [start("Fetch the menu")],
  });
  h.discord.say(recipes.place, "111", "Have a worker fetch the menu");
  expect(await until(h, async () => (await workers(h))[0]?.state === "done", 90)).toBe(true);
  const w = (await workers(h))[0];
  const b = await testBoard(h.t);
  const page = await b.get(`/workers/${w.id}`);
  expect(page.text).toContain("Commands Bash");
  expect(page.text).toContain("Everything its engine reported");
  // Which of them the page holds, by their places only, so a failing test never prints one.
  expect([secret, "hunter2pass", "correct-horse-battery", "api.example.com"].flatMap((kept, i) => page.html.includes(kept) ? [i] : [])).toEqual([]);
  // Its result is shown, through the same redaction.
  expect(page.text).toContain("Result Fetched the menu with Authorization:");
  expect(page.text).toContain("menu site.");
}, SLOW);

test("[WK15][X03] the Workers page names each worker's setup in words: the one its run recorded, its chat's own effort included, else a line for a setup gone from the settings, never an ID", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // The chat runs on its own effort, so the setup its worker runs on is no preset of the settings as it is.
  await h.sql`update chats set effort = 'high' where id = ${recipes.id}`;
  h.script({ cases: [{ when: WORKER, steps: [{ text: "Done." }] }, { when: REPORT, steps: [{ text: "noted" }] }], steps: [start("On the chat's effort")] });
  h.discord.say(recipes.place, "111", "Have a worker do it");
  expect(await until(h, async () => (await workers(h))[0]?.state === "done", 90)).toBe(true);
  // One that never ran, started on a setup the settings no longer hold.
  await h.sql`insert into workers (chat, name, task, preset, model, machine, asker, asked_at) values (${recipes.id}, 'recipes-gone', 'Never ran', '0123456789abcdef', 'opus', 'attic', ${mara.id}, ${h.t.clock.now()})`;
  const [ran] = await workers(h);
  const b = await testBoard(h.t);
  const page = await b.get("/workers");
  expect(page.text).toContain(`On the chat's effort Recipes · ${ran.name} · Claude Code opus · ${h.t.machine} · Done`);
  expect(page.text).toContain("Never ran Recipes · recipes-gone · a setup no longer in the settings · attic · Waiting to start");
  expect(page.text).not.toMatch(/[0-9a-f]{16}/);
  expect((await b.get(`/workers/${ran.id}`)).text).not.toMatch(/[0-9a-f]{16}/);
}, SLOW);
