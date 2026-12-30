import { afterEach, expect, test } from "bun:test";
import type { Preset } from "../engines/presets.ts";
import { sessionTurns } from "../engines/test-engine.ts";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { cardUntil, clockUntil, driven, OPUS, stepIn, type ChatHome } from "./test-chats.ts";
import { household, until } from "./test-lifecycle.ts";

// What a person writes while the agent works on their message (page 201, MS34): the fake engines read it as the real
// ones were watched to, between two steps, and answer both messages once.

afterEach(doneAll, 60_000);
const SLOW = 180_000;
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
const OPENCODE: Preset = { engine: "opencode", model: "qwen/qwen3-coder:free", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" };

/** Everything the engines were given as a turn of its own, in order. */
const prompts = (h: ChatHome) => h.t.engines.calls().flatMap((c) => c.session ? sessionTurns(h.t.engines.dir, c.pid) : [c.stdin]);
/** A message whose turn runs: its engine has taken its first step. */
async function working(h: ChatHome, place: string, text: string) {
  const m = h.discord.say(place, "111", text);
  await h.run(2, ["turn"]);
  await stepIn(h, m.id);
  return m;
}
/** The running turn has the message at hand: claimed by it, and handed over within the next looks. */
async function handed(h: ChatHome, id: string): Promise<void> {
  expect(await clockUntil(h, async () => (await h.message(id))?.taken === true)).toBe(true);
  await h.run(2, ["turn"]);
}
const delivered = async (h: ChatHome, id: string) => expect(await until(h, async () => (await h.message(id))?.delivered_at != null)).toBe(true);

for (const [name, preset, kept] of [["Claude Code per message", OPUS, false], ["Claude Code kept running", OPUS, true], ["Codex", CODEX, false]] as const) {
  test(`[MS34][PC34] ${name}: a message sent while the agent works reaches it in that turn, and one answer covers both`, async () => {
    const { h, mara } = await household({ preset });
    const c = await h.chat(mara.id, "discord", "Films");
    await h.sql`update chats set kept = ${kept} where id = ${c.id}`;
    const tool = preset === CODEX ? "shell" : "Bash";
    const go = driven(h, [{ tool, input: { command: "look for the word" } }]);
    const first = await working(h, c.place, "Find the word");
    const second = h.discord.say(c.place, "111", "It is mango");
    await handed(h, second.id);
    go([{ tool, input: { command: "try it" } }, { read: true }, { wait: `${h.t.root}/end.json` }]);
    // Its card says it is being worked on, with no second Stop beside the running turn's.
    expect(await cardUntil(h, second.id, (t) => t.includes("working"))).not.toContain(line("waitEarlier"));
    expect((await h.card(second.id))!.buttons).toEqual([]);
    expect((await h.card(first.id))!.buttons.length).toBe(1);
    await Bun.write(`${h.t.root}/end.json`, "[]");
    await delivered(h, second.id);
    const said = await h.said("discord", c.place);
    expect(said.length).toBe(1);
    expect(said[0]).toStartWith("read meanwhile: ");
    expect(said[0]).toContain("It is mango");
    expect((await h.message(first.id)).delivered_at).not.toBeNull();
    expect(prompts(h).length).toBe(1);
    await h.run(3);
    expect((await h.card(second.id))!.text).toMatch(/^-# done · \w+( \w+)?$/);
    // Both messages stand in the chat's history before their one answer.
    await h.sql`update chats set session = null where id = ${c.id}`;
    h.script({ steps: [{ text: "Fine." }] });
    await delivered(h, h.discord.say(c.place, "111", "And now?").id);
    const told = prompts(h).at(-1)!;
    expect(told.indexOf("Find the word")).toBeGreaterThan(-1);
    expect(told.indexOf("It is mango")).toBeGreaterThan(told.indexOf("Find the word"));
    expect(told.indexOf("read meanwhile: ")).toBeGreaterThan(told.indexOf("It is mango"));
  }, SLOW);
}

for (const kept of [false, true]) test(`[MS34] a message the agent had no step left to read is the next turn, answered once (${kept ? "kept running" : "per message"})`, async () => {
  const { h, mara } = await household();
  const c = await h.chat(mara.id, "discord", "Films");
  await h.sql`update chats set kept = ${kept} where id = ${c.id}`;
  const go = driven(h, [{ tool: "Bash", input: { command: "look" } }]);
  const first = await working(h, c.place, "Find the word");
  const second = h.discord.say(c.place, "111", "It is mango");
  await handed(h, second.id);
  h.script({ steps: [{ text: "Thanks for the word." }] });
  go([{ text: "Not found." }]);
  await delivered(h, second.id);
  await h.run(3);
  expect(await h.said("discord", c.place)).toEqual(["Not found.", "Thanks for the word."]);
  expect((await h.message(second.id)).went_with).toBeNull();
}, SLOW);

for (const how of ["the engine dies", "Stop"] as const) test(`[MS34][CT09] a message the agent had read is the next turn when ${how} ends the turn with no answer`, async () => {
  const { h, mara } = await household();
  const c = await h.chat(mara.id, "discord", "Films");
  const go = driven(h, [{ tool: "Bash", input: { command: "look" } }]);
  const first = await working(h, c.place, "Find the word");
  const second = h.discord.say(c.place, "111", "It is mango");
  await handed(h, second.id);
  go([{ tool: "Bash", input: { command: "try" } }, { wait: `${h.t.root}/end.json` }]);
  expect(await clockUntil(h, async () => (await h.message(second.id)).went_with !== null)).toBe(true);
  h.script({ steps: [{ text: "Got the word." }] });
  if (how === "Stop") await h.sql`update cards set stop_asked = true where message = ${(await h.message(first.id)).id}`;
  else await Bun.write(`${h.t.root}/end.json`, JSON.stringify([{ die: true }]));
  await delivered(h, second.id);
  expect((await h.message(first.id)).answer).toBeNull();
  expect((await h.message(second.id)).answer).toBe("Got the word.");
  const own = prompts(h).filter((p) => p.includes("It is mango"));
  expect(own.length).toBe(1);
  // Its turn is told that the work it was read in is not to be gone on with.
  expect(own[0]).toContain(line("agentNotCarriedOn", { broke: line(how === "Stop" ? "brokeStopped" : "brokeEngine") }));
}, SLOW);

test("[MS34][MS08] an engine that takes no message during a turn answers it in the next one", async () => {
  const { h, mara } = await household({ preset: OPENCODE });
  const c = await h.chat(mara.id, "discord", "Films");
  const go = driven(h, [{ tool: "bash", input: { command: "look" } }]);
  const first = await working(h, c.place, "Find the word");
  const second = h.discord.say(c.place, "111", "It is mango");
  await h.run(4, ["turn"]);
  expect((await h.message(second.id)).taken).toBe(false);
  h.script({ steps: [{ text: "Thanks for the word." }] });
  go([{ tool: "bash" }, { text: "Not found." }]);
  await delivered(h, second.id);
  expect(await h.said("discord", c.place)).toEqual(["Not found.", "Thanks for the word."]);
}, SLOW);
