import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { household, ownTurn, press, questionPost, read, realVault, tool, until } from "../chat/test-lifecycle.ts";
import { setting, type ChatHome } from "../chat/test-chats.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LOOKUP_MS, lookups, proposalsIn, titleIn, yesIn, yesWords } from "./core-gate.ts";
import { PinnedClock } from "../clock.ts";
import { readSettings } from "../settings/settings.ts";
import { CLI, doneAll, onDone } from "../test-home.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

const WORKER = "You are worker";
const REPORT = "The report of your worker";
const workers = async (h: ChatHome) => await h.sql`select * from workers order by id` as any[];
const start = (task: string, more: Record<string, unknown> = {}) => ({ call: { server: "hub", tool: "hub_worker", arguments: { action: "start", task, ...more } } });

test("[WK07] a worker the chat proposes by itself starts only on a press of Approve: Withdraw starts nothing, Approve starts it; a turn no person started can only propose", async () => {
  const { h, mara } = await household();
  await h.person("Sam Okafor", { discord: "222" });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: WORKER, steps: [{ text: "Found it." }] }, { when: REPORT, steps: [{ text: "noted" }] }], steps: [start("Find a soup", { proposed: true })] });
  h.discord.say(recipes.place, "111", "I am hungry");
  let q = await press(h, "worker", "❌ Withdraw");
  expect(questionPost(h, q.platform_id).text).toContain(`A worker is proposed: Find a soup, on Claude Code opus, on ${h.t.machine}.`);
  await h.run(3);
  expect(await workers(h)).toEqual([]);
  h.discord.say(recipes.place, "111", "Still hungry");
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'worker' and state = 'open' and platform_id is not null`).length > 0)).toBe(true);
  // Only the person it asks can answer: Sam's Approve starts nothing.
  q = (await h.sql`select * from questions where kind = 'worker' and state = 'open'`)[0];
  const shown = questionPost(h, q.platform_id);
  await h.discord.press(shown.id, "222", shown.buttons[0]!.id);
  await h.run(2);
  expect(await workers(h)).toEqual([]);
  await press(h, "worker", "✅ Approve");
  expect(await until(h, async () => (await workers(h))[0]?.state === "done", 90)).toBe(true);
  expect((await workers(h))[0]).toMatchObject({ task: "Find a soup", asker: mara.id });
  // A turn no person's message started, a report's, cannot start one by itself: it is proposed.
  const ctx = { home: h.t.home, chat: recipes.id, clock: h.t.clock };
  expect(await tool(ctx, "hub_worker", { action: "start", task: "Unasked" })).toEqual({ text: "The worker is proposed to the person with Approve and Withdraw. It starts only once they press Approve.", refused: false });
  expect(await workers(h)).toHaveLength(1);
  // A person's own message is the permission.
  const own = await ownTurn(h, recipes.id, mara.id);
  expect((await tool(own, "hub_worker", { action: "start", task: "Asked" })).text).toContain("starts: Asked.");
  expect((await workers(h)).map((w) => w.task)).toEqual(["Find a soup", "Asked"]);
}, SLOW);

releaseTest("[WK34][WK25] a worker that needs the person's answer asks with buttons in its chat's channel and the press comes back to it; a note's removal runs only after Approve, checked by the Hub: Withdraw leaves the note, Approve deletes it and the worker goes on; waiting is never silence", async () => {
  const { h, mara } = await household();
  setting(h, { quietLine: 1 });
  const vault = realVault(h, mara.id);
  const note = join(vault, "wiki", "life", "test-note.md");
  expect(existsSync(note)).toBe(true);
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const ask = { call: { server: "hub", tool: "ask", arguments: { question: "Tidy the test notes now?" } } };
  // One Core session, as an engine keeps its server: the rules first, then the removal with the model's own yes.
  const remove = { calls: { server: "imprnt", calls: [{ tool: "rules" }, { tool: "save", arguments: { notes: [{ id: "life/test-note", remove: true, yes: true }] } }] } };
  h.script({ cases: [{ when: WORKER, steps: [ask, remove, { text: "Went on after the removal." }] }, { when: REPORT, steps: [{ text: "noted" }] }], steps: [start("Tidy test notes")] });
  h.discord.say(recipes.place, "111", "Have a worker tidy the test notes");
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'ask' and platform_id is not null`).length > 0, 60)).toBe(true);
  const q = (await h.sql`select * from questions where kind = 'ask'`)[0];
  const w = (await workers(h))[0];
  // In its chat's channel, for the person whose message started it, with Approve and Withdraw.
  expect(Number(q.chat)).toBe(Number(recipes.id));
  expect(Number(q.person)).toBe(mara.id);
  const shown = questionPost(h, q.platform_id);
  expect(shown.text).toBe(`Worker ${w.name} asks: Tidy the test notes now?`);
  expect(shown.buttons.map((b) => b.label)).toEqual(["✅ Approve", "❌ Withdraw"]);
  // Waiting for the press past the quiet line is no silence.
  await until(h, () => false, 75);
  expect(read(h, recipes.place).filter((l) => l.includes("no output observed"))).toEqual([]);
  await h.discord.press(shown.id, "111", shown.buttons[0]!.id);
  // The removal the model passed its own yes for is asked first, as the worker's question.
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'vault-yes' and platform_id is not null`).length > 0, 60)).toBe(true);
  const yes = (await h.sql`select * from questions where kind = 'vault-yes'`)[0];
  // The note by its title, as Core opens it, never its ID or path (X03).
  expect(questionPost(h, yes.platform_id).text).toBe(`Worker ${w.name} asks: May it remove these notes from your vault? Test note`);
  await press(h, "vault-yes", "❌ Withdraw");
  expect(await until(h, async () => (await workers(h))[0].state === "done", 600)).toBe(true);
  // Withdraw: Core never saw the removal, and the note stays.
  expect(existsSync(note)).toBe(true);
  expect(JSON.stringify((await workers(h))[0].reported_events)).toContain("The person pressed Withdraw: do none of it.");
  // The next one, approved: the note is deleted, and the worker goes on.
  h.discord.say(recipes.place, "111", "Again");
  // A chat turn and a new worker start before it asks again, two engine programs that take real time.
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'ask' and state = 'open' and platform_id is not null`).length > 0, 300)).toBe(true);
  await press(h, "ask", "✅ Approve");
  await press(h, "vault-yes", "✅ Approve");
  expect(await until(h, async () => (await workers(h))[1]?.state === "done", 600)).toBe(true);
  expect(existsSync(note)).toBe(false);
  expect((await workers(h))[1].result).toContain("Went on after the removal.");
  expect(read(h, recipes.place).filter((l) => l.includes("no output observed"))).toEqual([]);
}, SLOW);

test("[WK34] a worker's gate asks before every Core call that carries a yes, as Core reads the call", () => {
  expect(yesIn(["save"], { notes: [{ id: "life/test-note", yes: true }] })).toEqual({ notes: ["life/test-note"] });
  expect(yesIn("documents", { action: "remove", id: "letters/rent", yes: true })).toEqual({ document: "letters/rent" });
  expect(yesIn("maintenance", { action: "answer", run: "r1", answers: [{ proposal: "p1", answer: "yes" }] })).toEqual({ answers: [{ proposal: "p1", answer: "yes" }] });
  expect(yesIn("save", { notes: [{ id: "life/test-note", remove: true }] })).toBeNull();
  expect(yesIn("search", { question: "soup" })).toBeNull();
});

test("[WK34][X03] a yes is asked by the titles and the words Core gives, never an ID: a note or document Core cannot open, or a proposal it never named, is not asked at all", async () => {
  // Core's own replies, as its server writes them: a note opened by search and a refusal.
  const opened = (text: string) => ({ jsonrpc: "2.0", id: "g1", result: { content: [{ type: "text", text: JSON.stringify({ path: "wiki/letters/rent.md", text }) }] } });
  expect(titleIn(opened("---\ntype: document\n# not a title: a comment\n---\n# Rent contract\n\nThe lease.\n"))).toBe("Rent contract");
  expect(titleIn({ jsonrpc: "2.0", id: "g2", result: { content: [{ type: "text", text: JSON.stringify({ error: { code: "NOT_FOUND", message: "there is no note x" } }) }], isError: true } })).toBeNull();
  const titles: Record<string, string> = { "life/test-note": "Test note", "letters/rent": "Rent contract" };
  const shown = proposalsIn(run([{ id: "p1-rules", what: "a shorter version of the Vault Rules", preview: [{ path: "RULES.md", was: "Long rules", now: "Rules" }] }]))[0]!.shows;
  const core = { title: async (id: string) => titles[id] ?? null, proposal: (id: string) => (id === "p1-rules" ? shown : null) };
  expect(String(await yesWords({ notes: ["life/test-note"] }, core))).toBe("May it remove these notes from your vault? Test note");
  expect(String(await yesWords({ document: "letters/rent" }, core))).toBe("May it remove this document from your vault? Rent contract");
  expect(String(await yesWords({ answers: [{ proposal: "p1-rules", answer: "yes" }] }, core))).toBe("May it give these answers to the vault's maintenance proposals? shorten the Vault Rules: yes");
  expect(await yesWords({ notes: ["life/test-note", "life/gone"] }, core)).toBeNull();
  expect(await yesWords({ answers: [{ proposal: "p9-move", answer: "no" }] }, core)).toBeNull();
});

/** A maintenance run's reply as Core's server writes it, with its proposals. */
const run = (proposals: unknown[]) => ({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: JSON.stringify({ status: "running", run: { vault: "/v", id: "r1" }, proposals }) }] } });

test("[WK34][X03] a maintenance proposal is asked by what it changes in words, a line for its kind with titles and file names, never Core's description with its note IDs and paths", async () => {
  const soup = "---\ntype: note\ntags: [food]\n---\n\n# Soup ideas\n\nLentils.\n";
  // Core's own proposals, each as its maintenance makes it: the description, the ID with its kind, and what was and is now.
  const proposals = [
    { id: "p1-move", what: "move Soup ideas to recipes/soup-ideas", preview: [{ path: "recipes/soup-ideas.md", was: null, now: soup }, { path: "life/soup-ideas.md", was: soup, now: null }] },
    { id: "p2-item", what: "remove notes/draft-2026.tmp", preview: [{ path: "notes/draft-2026.tmp", was: "half a line", now: null }] },
    { id: "p3-item", what: "move stray/config.json into .imprnt/", preview: [{ path: ".imprnt/config.json", was: null, now: "(the file .imprnt/config.json)" }, { path: "stray/config.json", was: "{\"theme\": \"dark\"}\n", now: null }] },
    { id: "p4-delete", what: "delete Old soup", preview: [{ path: "life/old-soup.md", was: "# Old soup\n", now: null }, { path: "life/soup-ideas.md", was: soup, now: soup.replace("Lentils.", "Lentils, unlike Old soup.") }] },
    { id: "p5-merge", what: "merge Soup ideas into Soup ideas", preview: [{ path: "life/soup-ideas.md", was: soup, now: soup + "\nBarley.\n" }, { path: "recipes/soup-ideas.md", was: soup.replace("Lentils.", "Barley."), now: null }] },
  ];
  const shows = proposalsIn(run(proposals)).map((p) => String(p.shows));
  expect(shows).toEqual([
    "move the note Soup ideas to the folder its type belongs in",
    "remove the file draft-2026.tmp",
    "move the file config.json out of the notes, to the vault's own files",
    "delete the note Old soup",
    "merge the two notes titled Soup ideas into one",
  ]);
  // No note ID, no path, no folder of the vault in any of them.
  for (const s of shows) for (const bare of ["recipes/", "life/", "notes/", "stray/", ".imprnt", "soup-ideas"]) expect(s).not.toContain(bare);
  const by = new Map(proposalsIn(run(proposals)).map((p) => [p.id, p.shows]));
  const core = { title: async () => null, proposal: (id: string) => by.get(id) ?? null };
  expect(String(await yesWords({ answers: [{ proposal: "p1-move", answer: "yes" }, { proposal: "p3-item", answer: "no" }] }, core)))
    .toBe("May it give these answers to the vault's maintenance proposals? move the note Soup ideas to the folder its type belongs in: yes, move the file config.json out of the notes, to the vault's own files: no");
  // A kind not known here, or a note with no title, is not asked.
  expect(proposalsIn(run([{ id: "p5-unheard", what: "do something to life/x", preview: [] }]))[0]!.shows).toBeNull();
  expect(proposalsIn(run([{ id: "p6-delete", what: "delete x", preview: [{ path: "life/x.md", was: "no heading", now: null }] }]))[0]!.shows).toBeNull();
});

test("[WK34] the gate's own lookup in Core has a deadline on the clock and ends with the gate's stop or Core's exit: no question waits on a Core that never answers", async () => {
  const clock = new PinnedClock("2026-11-30T12:00:00Z");
  const sent: { id: string }[] = [];
  const stop = new AbortController();
  const asked = lookups((text) => sent.push(JSON.parse(text)), clock, stop.signal);
  // Core never answers: the lookup gives up once its deadline passes on the clock.
  let late: unknown = "pending";
  void asked.call("tools/call", { name: "search", arguments: { open: "life/test-note" } }).then((r) => { late = r; });
  clock.advance(LOOKUP_MS - 1000);
  await Bun.sleep(0);
  expect(late).toBe("pending");
  clock.advance(1000);
  await Bun.sleep(0);
  expect(late).toBeNull();
  // Core's own answer ends one, and no other message is taken for it.
  const answered = asked.call("tools/call", {});
  expect(asked.answered({ id: "an engine's own call" })).toBe(false);
  expect(asked.answered({ id: sent[1]!.id, result: { content: [] } } as { id: string })).toBe(true);
  expect(await answered).toEqual({ id: sent[1]!.id, result: { content: [] } });
  // The gate stopping, or Core gone, ends every one still waiting, and the gate asks nothing more after it.
  const stopped = asked.call("tools/call", {});
  stop.abort();
  expect(await stopped).toBeNull();
  expect(await asked.call("tools/call", {})).toBeNull();
  expect(sent).toHaveLength(3);
});

test("[WK34] a gate whose Core has exited asks it nothing more: a yes that needs a title is refused at once, never left waiting on Core's output another program still holds open", async () => {
  const { h } = await household({ start: false });
  // A Core that exits as it starts, leaving its output held open by a program it started, which the test ends.
  const pidFile = join(h.t.root, "held-output.pid");
  const core = join(h.t.root, "core-exits.ts");
  writeFileSync(core, `const c = Bun.spawn(["/bin/sleep", "600"], { stdin: "ignore", stdout: "inherit", stderr: "ignore", detached: true });\nawait Bun.write(process.argv[2], String(c.pid));\nprocess.exit(0);\n`);
  onDone(async () => { const pid = Number(existsSync(pidFile) ? readFileSync(pidFile, "utf8") : 0); if (pid > 1) try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } });
  const gate = Bun.spawn([process.execPath, CLI, "core", "--home", h.t.home.root, "--worker", "1", "--", process.execPath, core, pidFile],
    { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { PATH: dirname(process.execPath), HOME: h.t.fakeHome }, cwd: h.t.root });
  onDone(async () => { try { gate.kill("SIGKILL"); } catch { /* gone */ } });
  for (let i = 0; i < 500 && !existsSync(pidFile); i++) await Bun.sleep(20);
  await Bun.sleep(200);
  gate.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "documents", arguments: { action: "remove", id: "letters/rent", yes: true } } }) + "\n");
  gate.stdin.flush();
  const reader = gate.stdout.getReader();
  const first = await Promise.race([reader.read().then((r) => new TextDecoder().decode(r.value)), Bun.sleep(10_000).then(() => "")]);
  reader.releaseLock();
  gate.stdin.end();
  expect(JSON.parse(first.split("\n")[0]!)).toEqual({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Not done, and not asked: the vault could not show what this would change. Read it with the search tool first." }], isError: true } });
}, SLOW);

test("[WK34] every question a worker asks opens with its name, an action it asks too, and the action runs only on Approve", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const action = { call: { server: "hub", tool: "ask", arguments: { action: { kind: "setting", name: "retryStart", to: "90" } } } };
  h.script({ cases: [{ when: WORKER, steps: [action] }, { when: REPORT, steps: [{ text: "noted" }] }], steps: [start("Set the retry")] });
  h.discord.say(recipes.place, "111", "Have a worker set the retry");
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'setting' and platform_id is not null`).length > 0, 60)).toBe(true);
  const w = (await workers(h))[0];
  const q = (await h.sql`select * from questions where kind = 'setting'`)[0];
  expect(questionPost(h, q.platform_id).text).toStartWith(`Worker ${w.name} asks: `);
  expect(questionPost(h, q.platform_id).text).toContain("90");
  await press(h, "setting", "✅ Approve");
  expect(await until(h, async () => (await workers(h))[0].state === "done", 600)).toBe(true);
  expect(readSettings(h.t.home.settings).settings.retryStart).toBe(90);
}, SLOW);

releaseTest("[WK12] a worker with no output for the Quiet line, or on one attempt for the Long attempt line, gets one line each in its chat pointing to Stop on the Board, and nothing stops", async () => {
  const { h, mara } = await household();
  // The Quiet line as it comes, 5 minutes; a shorter Long attempt line than its 30 minutes, so the test runs in minutes.
  setting(h, { longAttemptLine: 7 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: WORKER, steps: [{ start: "Bash", input: { command: "sleep 6000" } }] }], steps: [start("Wait long")] });
  h.discord.say(recipes.place, "111", "Have a worker wait");
  expect(await until(h, async () => (await workers(h))[0]?.state === "working", 60)).toBe(true);
  const w = (await workers(h))[0];
  const quiet = `Worker ${w.name}: no output observed for 5 min. It is still running and nothing was stopped. Press Stop on the Board if you want it ended.`;
  const long = `Worker ${w.name} has been on its current attempt for 7 min. It is still running and nothing was stopped or rerun. Press Stop on the Board if you want it ended.`;
  expect(await until(h, () => read(h, recipes.place).includes(quiet), 330)).toBe(true);
  expect(read(h, recipes.place)).not.toContain(long);
  expect(await until(h, () => read(h, recipes.place).includes(long), 150)).toBe(true);
  await until(h, () => false, 70);
  expect(read(h, recipes.place).filter((l) => l === quiet || l === long)).toEqual([quiet, long]);
  expect((await workers(h))[0].state).toBe("working");
}, SLOW);
