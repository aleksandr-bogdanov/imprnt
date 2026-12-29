import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { line } from "../text/catalog.ts";
import { doneAll } from "../test-home.ts";
import { chatNamed, household, ownTurn, press, questionPost, read, tool, until } from "./test-lifecycle.ts";
import type { ChatHome } from "./test-chats.ts";

const questionButtons = (h: ChatHome, id: string) => questionPost(h, id).buttons.map((b) => b.label);

afterEach(doneAll, 60_000);
const SLOW = 180_000;

test("[CH01][CH03][CH04][CH07] a new chat asked in words gets a preview of its name, machine, agent and request; only Approve makes it, and its request is its labelled starting brief", async () => {
  const { h, mara } = await household();
  const general = mara.discord!;
  const ctx = await ownTurn(h, general.id, mara.id, "make a chat about recipes");
  const asked = await tool(ctx, "chat_new", { name: "Recipes", brief: "Plan the week's dinners" });
  expect(asked).toMatchObject({ refused: false });
  await h.run(2);
  const q = (await h.sql`select * from questions where kind = 'new-chat'`)[0];
  expect(q.shows).toBe(line("lineChatPreview", { name: "Recipes", machine: h.t.machine, setup: "Claude Code opus", model: "opus", effort: "high", brief: "> Plan the week's dinners\n\n-# Press Approve to create this chat, or tell me what to change." }));
  expect(await chatNamed(h, "Recipes")).toBeUndefined();
  await press(h, "new-chat", "✅ Approve");
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "open")).toBe(true);
  // The preview's own message is what says so: its text is gone, and no second message comes.
  expect(read(h, general.place).filter((t) => t.includes("Plan the week's dinners"))).toEqual([]);
  const chat = (await chatNamed(h, "Recipes"))!;
  expect(h.discord.channels.get(chat.place)!.parent_id).toBe(h.folders!.chats);
  expect(read(h, chat.place)[0]).toBe("Starting brief: Plan the week's dinners");
  expect(await until(h, () => read(h, general.place).includes(line("lineChatMade", { chat: `<#${chat.place}>`, machine: h.t.machine })))).toBe(true);
}, SLOW);

test("[CH02] a new chat asked from a Telegram chat is refused before any preview", async () => {
  const { h, mara } = await household({ telegram: true });
  const ctx = await ownTurn(h, mara.telegram!.id, mara.id, "make a chat about recipes");
  expect(await tool(ctx, "chat_new", { name: "Recipes" })).toEqual({ refused: true, text: line("chatsOnlyDiscord") });
  expect(await h.sql`select * from questions`).toEqual([]);
}, SLOW);

test("[CH39][CH38] a request that only names the chat gives a brief that says the chat is new and waits; the brief is labelled, allows no Hub action, and no second preview comes", async () => {
  const { h, mara } = await household();
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "make a chat called Garden");
  await tool(ctx, "chat_new", { name: "Garden" });
  await h.run(1);
  const q = (await h.sql`select * from questions where kind = 'new-chat'`)[0];
  expect(q.shows).toContain(`> ${line("lineBriefOnlyName", { chat: "Garden" })}`);
  // The brief's turn asks the Hub for a new chat and for an archive, citing the brief: both refused.
  h.script({ steps: [{ call: { server: "hub", tool: "chat_new", arguments: { name: "Garden two" } } }, { call: { server: "hub", tool: "chat_archive", arguments: {} } }] });
  await press(h, "new-chat", "✅ Approve");
  let chat: any;
  expect(await until(h, async () => !!(chat = await chatNamed(h, "Garden")) && (await h.sql`select 1 from messages where chat = ${chat.id} and kind = 'brief' and answer is not null`).length > 0, 120)).toBe(true);
  const prompt = h.t.engines.calls().at(-1)!.stdin;
  expect(prompt).toContain(`${line("agentBrief", { sender: "Mara Lind" })}\n${line("lineBriefOnlyName", { chat: "Garden" })}`);
  const refusal = line("mcpOwnMessage");
  // The fake engine answers with what the tool said: the refusal and what to do next (CH62).
  expect((await h.sql`select answer from messages where chat = ${chat.id} and kind = 'brief'`)[0].answer).toBe(`${refusal}\n${line("mcpRefusedNext")}`);
  expect(await h.sql`select * from requests`).toEqual([]);
  expect((await h.sql`select count(*)::int as n from questions where kind = 'new-chat'`)[0].n).toBe(1);
  expect(await until(h, async () => (await chatNamed(h, "Garden"))!.state === "open", 60)).toBe(true);
}, SLOW);

test("[CH16] archive, reopen and delete count only while the turn answers that person's own message: a call with no person, or no message of theirs being answered, is refused", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // Soups is archived, so a Reopen of it is refused for want of the person's message alone, never for its state.
  const soups = await h.chat(mara.id, "discord", "Soups");
  await h.sql`update chats set state = 'archived' where id = ${soups.id}`;
  const none = { home: h.t.home, chat: mara.discord!.id, person: null, clock: h.t.clock };
  // The Hub names a person the turn does not answer: the store holds no message of theirs being answered.
  const forged = { home: h.t.home, chat: mara.discord!.id, person: mara.id, clock: h.t.clock };
  // Her message is taken and unanswered in the chat, but no open turn runs in this engine's folder: it acts for no one.
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, taken) values (${mara.discord!.id}, 'taken', ${mara.id}, 'person', 'archive recipes', ${h.t.clock.now()}, true)`;
  const unturned = { ...forged, folder: join(h.t.work, `${mara.discord!.id}-none`) };
  for (const ctx of [none, forged, unturned]) {
    for (const [name, chat] of [["chat_archive", "Recipes"], ["chat_reopen", "Soups"], ["chat_delete", "Recipes"]] as const) {
      expect((await tool(ctx, name, { chat })).refused).toBe(true);
    }
  }
  expect(await h.sql`select * from requests`).toEqual([]);
  expect(await h.sql`select * from questions`).toEqual([]);
  const own = await ownTurn(h, mara.discord!.id, mara.id, "archive recipes and reopen soups");
  expect(await tool(own, "chat_archive", { chat: "Recipes" })).toEqual({ refused: false, text: line("mcpChatAsked", { chat: "Recipes", quiet: "NO_REPLY" }) });
  expect(await tool(own, "chat_reopen", { chat: "Soups" })).toEqual({ refused: false, text: line("mcpChatAsked", { chat: "Soups", quiet: "NO_REPLY" }) });
  expect((await h.sql`select kind, chat from requests order by id`)).toEqual([{ kind: "archive", chat: String(recipes.id) }, { kind: "reopen", chat: String(soups.id) }]);
}, SLOW);

test("[CH55][CH04][CH54] a name another chat uses gets the next free number and the preview says why; a correction edits the same preview, and only the asker's Approve makes it", async () => {
  const { h, mara } = await household();
  await h.chat(mara.id, "discord", "Recipes");
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "make a chat called recipes");
  const first = await tool(ctx, "chat_new", { name: "recipes", brief: "Soups and stews" });
  await h.run(2);
  const q = (await h.sql`select * from questions where kind = 'new-chat'`)[0];
  expect(q.shows).toContain("### New chat: Recipes 2\n");
  expect(q.shows).toContain(line("lineNameUsed", { name: "Recipes", other: "Recipes 2" }));
  const message = q.platform_id;
  // The person asks to call it Soups instead: the same preview message now says Soups.
  const again = await ownTurn(h, mara.discord!.id, mara.id, "call it Soups instead");
  expect((await tool(again, "chat_new", { name: "Soups", brief: "Soups and stews", question: Number(q.id) })).refused).toBe(false);
  await h.run(2);
  const edited = (await h.sql`select * from questions where kind = 'new-chat'`) as any[];
  expect(edited.length).toBe(1);
  expect(edited[0].platform_id).toBe(message);
  expect(h.discord.messages.find((m) => m.id === message)!.content).toContain("### New chat: Soups\n");
  expect(first.text).toContain(`question ${q.id}`);
  // Someone else's press makes nothing; Withdraw by the asker makes nothing.
  h.discord.person("222", "Sam Okafor");
  await press(h, "new-chat", "✅ Approve", "222");
  await h.run(3);
  expect(await chatNamed(h, "Soups")).toBeUndefined();
  await press(h, "new-chat", "❌ Withdraw");
  await h.run(3);
  expect(await chatNamed(h, "Soups")).toBeUndefined();
}, SLOW);

test("[CH06][EN09] with no setup or machine named, the preview uses the person's own defaults, then the household's default machine; a choice in the request wins; with no default at all it is refused in plain words", async () => {
  const { h, mara } = await household();
  const { setting } = await import("./test-chats.ts");
  const { presetId } = await import("../engines/presets.ts");
  const sonnet = { engine: "claude-code", model: "sonnet", provider: "anthropic", effort: "low", pays: "plan", description: "Sonnet on the plan" };
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  // Mara's own default runs on the studio, a machine the household knows, with a Claude login there.
  await h.sql`insert into in_touch (machine, at, logins) values ('studio', ${h.t.clock.now()}, ${h.sql.array(["claude-code"], "text")})`;
  setting(h, { presets: [opus, sonnet], people: { [String(mara.id)]: { preset: presetId(sonnet as never), machine: "studio" } } });
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_new", { name: "Plans" });
  const own = (await h.sql`select * from questions where kind = 'new-chat'`)[0];
  expect(own.shows).toContain("**Machine:** studio\n**Preset:** Sonnet on the plan\n**Model:** sonnet, effort low");
  // A machine and a setup named in the request win over hers.
  await tool(ctx, "chat_new", { name: "Plans", setup: "opus", machine: h.t.machine, question: Number(own.id) });
  expect((await h.sql`select shows from questions where id = ${own.id}`)[0].shows).toContain(`**Machine:** ${h.t.machine}\n**Preset:** Claude Code opus\n**Model:** opus, effort high`);
  // With no machine of her own, her new chat runs on the household's default machine; her own wins over it.
  await h.sql`insert into in_touch (machine, at, logins) values ('attic', ${h.t.clock.now()}, ${h.sql.array(["claude-code"], "text")})`;
  const shown = async () => (await h.sql`select shows from questions where id = ${own.id}`)[0].shows as string;
  setting(h, { householdMachine: "attic", people: { [String(mara.id)]: { preset: presetId(sonnet as never) } } });
  await tool(ctx, "chat_new", { name: "Plans", question: Number(own.id) });
  expect(await shown()).toContain("**Machine:** attic\n");
  setting(h, { people: { [String(mara.id)]: { preset: presetId(sonnet as never), machine: "studio" } } });
  await tool(ctx, "chat_new", { name: "Plans", question: Number(own.id) });
  expect(await shown()).toContain("**Machine:** studio\n");
  // A household default machine that is gone is refused in the same words as a person's own gone machine.
  setting(h, { householdMachine: "shed", people: {} });
  expect(await tool(ctx, "chat_new", { name: "Plans", question: Number(own.id) })).toEqual({ refused: true, text: line("chatNotMade", { reason: line("chatNoMachine", { machine: "shed" }) }) });
  setting(h, { presets: [opus], household: null, householdMachine: null, people: {} });
  expect(await tool(ctx, "chat_new", { name: "Other" })).toEqual({ refused: true, text: line("chatNotMade", { reason: line("lineNoPreset") }) });
}, SLOW);

test("[EN17] a new chat whose setup its machine cannot run is refused in plain words, naming what can run there", async () => {
  const { h, mara } = await household({ start: false });
  const { rmSync } = await import("node:fs");
  const { engineHome, HOUSEHOLD_LOGIN } = await import("../engines/driver.ts");
  rmSync(engineHome(h.t.home, "codex", HOUSEHOLD_LOGIN), { recursive: true, force: true });
  const { setting } = await import("./test-chats.ts");
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  const codex = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
  setting(h, { presets: [opus, codex] });
  const { startLife } = await import("./test-lifecycle.ts");
  await startLife(h);
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  expect(await tool(ctx, "chat_new", { name: "Code", setup: "gpt-5.5" })).toEqual({
    refused: true, text: line("chatNotMade", { reason: line("presetCannotRun", { preset: "Codex gpt-5.5", machine: h.t.machine, login: "ChatGPT login", presets: "Claude Code opus" }) }),
  });
  expect(await h.sql`select * from questions`).toEqual([]);
}, SLOW);

test("[CH08] a new chat on a machine that is out of touch is made at once and says it waits for that machine; it starts there when the machine is back, with no second approval", async () => {
  const { h, mara } = await household();
  const { otherMachine } = await import("./test-lifecycle.ts");
  // The studio ran chats an hour ago, with a Claude login, and has been out of touch since.
  await h.sql`insert into in_touch (machine, at, logins) values ('studio', ${new Date(h.t.clock.now().getTime() - 3_600_000)}, ${h.sql.array(["claude-code"], "text")})`;
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_new", { name: "Photos", brief: "Sort the holiday photos", machine: "studio" });
  h.script({ steps: [{ text: "On it." }] });
  await press(h, "new-chat", "✅ Approve");
  let chat: any;
  expect(await until(h, async () => !!(chat = await chatNamed(h, "Photos"))?.place && read(h, chat.place).includes(line("lineWaitingFor", { machine: "studio" })))).toBe(true);
  expect(await until(h, () => read(h, mara.discord!.place).includes(line("lineChatMadeWaiting", { chat: "Photos", machine: "studio" })))).toBe(true);
  expect((await chatNamed(h, "Photos"))!.state).toBe("making");
  await h.run(5);
  expect(h.t.engines.calls()).toEqual([]);
  // The studio is back: its own chats start there, and nowhere else.
  const studio = await otherMachine(h, "studio");
  let open = false;
  for (let i = 0; i < 60 && !open; i++) { await studio.run(1); open = (await chatNamed(h, "Photos"))!.state === "open"; }
  expect(open).toBe(true);
  for (let i = 0; i < 60 && !(await h.sql`select 1 from messages where chat = ${chat.id} and kind = 'brief' and answer is not null`).length; i++) await studio.run(1);
  expect((await h.sql`select answer from messages where chat = ${chat.id} and kind = 'brief'`)[0].answer).toBe("On it.");
  expect((await h.sql`select count(*)::int as n from questions where kind = 'new-chat'`)[0].n).toBe(1);
  await studio.stop();
}, SLOW);

test("[CH34][CH61] an agent that does not start fails its step, which says which, keeps what was made, and offers Retry; Retry finishes the same chat from that step, its engine really answering the brief, with no new preview and no second channel", async () => {
  const { h, mara } = await household();
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_new", { name: "Recipes", brief: "Dinners" });
  // The engine is there but fails as it starts, as one whose login it refuses.
  h.script({ steps: [{ die: "the engine could not start" }] });
  await press(h, "new-chat", "✅ Approve");
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'retry' and platform_id is not null`).length > 0)).toBe(true);
  const retry = (await h.sql`select * from questions where kind = 'retry'`)[0];
  expect(retry.shows).toBe(line("lineStepFailed", { chat: "Recipes", step: line("stepAgent", { machine: h.t.machine }), cause: line("turnProviderReason", { reason: "the engine could not start" }) }));
  expect(questionButtons(h, retry.platform_id)).toEqual([line("buttonRetry"), line("buttonWithdraw")]);
  const chat = (await chatNamed(h, "Recipes"))!;
  expect(chat.state).toBe("making");
  expect(h.discord.channels.get(chat.place)).toBeDefined();
  // The chat itself is there, and said so before its agent failed.
  expect(read(h, mara.discord!.place)).toContain(line("lineChatMade", { chat: `<#${chat.place}>`, machine: h.t.machine }));
  const starts = h.t.engines.calls().length;
  // The engine starts again, and Retry is pressed: the same chat's engine runs the brief.
  h.script({ steps: [{ text: "Dinners it is." }] });
  await press(h, "retry", "🔁 Retry");
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))!.state === "open")).toBe(true);
  expect(await until(h, () => read(h, mara.discord!.place).includes(line("lineRetrying", { chat: "Recipes", step: line("stepAgent", { machine: h.t.machine }) })))).toBe(true);
  expect(h.t.engines.calls().length).toBe(starts + 1);
  // The engine had started on the brief, so the brief goes on as a carry-on of it, never again as it was (CT03).
  expect((await h.sql`select answer from messages where chat = ${chat.id} and kind in ('brief', 'carry-on') and answer is not null`).map((r: any) => r.answer)).toEqual(["Dinners it is."]);
  expect((await h.sql`select count(*)::int as n from messages where chat = ${chat.id} and kind = 'brief'`)[0].n).toBe(1);
  expect(await until(h, () => read(h, chat.place).includes("Dinners it is."))).toBe(true);
  expect([...h.discord.channels.values()].filter((c) => c.name === "Recipes").length).toBe(1);
  expect((await chatNamed(h, "Recipes"))!.place).toBe(chat.place);
  expect((await h.sql`select count(*)::int as n from questions where kind = 'new-chat'`)[0].n).toBe(1);
}, SLOW);

test("[CH02][CH16] Ask cannot carry a new chat or a delete: those come only through their own tools, with the person and chat of the turn", async () => {
  const { h, mara } = await household({ telegram: true });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const ctx = await ownTurn(h, mara.telegram!.id, mara.id, "make a chat");
  for (const action of [{ kind: "new-chat", name: "Soups", person: mara.id, from: mara.discord!.id }, { kind: "delete", chat: recipes.id }]) {
    expect(await tool(ctx, "ask", { action })).toEqual({ refused: true, text: line("mcpAskOwnTool", { kind: action.kind }) });
  }
  expect(await h.sql`select * from questions`).toEqual([]);
}, SLOW);

test("[CH61][CH34] a channel post with no answer is a step whose result is not known: Retry, asked in words, finds the channel Discord made and makes no second one", async () => {
  const { h, mara } = await household();
  h.discord.failingChannels = { status: 0, times: 1 };
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_new", { name: "Recipes", brief: "Dinners" });
  await press(h, "new-chat", "✅ Approve");
  expect(await until(h, async () => (await h.sql`select 1 from chat_steps where step = 'channel' and state = 'unknown'`).length > 0)).toBe(true);
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'retry' and platform_id is not null`).length > 0)).toBe(true);
  expect((await h.sql`select shows from questions where kind = 'retry'`)[0].shows).toBe(line("lineStepFailed", { chat: "Recipes", step: line("stepChannel"), cause: line("causeNoAnswer") }));
  // Discord made it before the connection broke; the channel read leaves it to the chat being made.
  await h.run(31);
  expect((await h.sql`select count(*)::int as n from chats`)[0].n).toBe(2);
  const again = await ownTurn(h, mara.discord!.id, mara.id, "retry recipes");
  expect((await tool(again, "chat_retry", { chat: "Recipes" })).refused).toBe(false);
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))!.state === "open")).toBe(true);
  const made = [...h.discord.channels.values()].filter((c) => c.name === "Recipes");
  expect(made.length).toBe(1);
  expect((await chatNamed(h, "Recipes"))!.place).toBe(made[0]!.id);
}, SLOW);

test("[CH64] work on a chat that the agent asked for is told by the Hub's own line alone: an agent with nothing to add posts nothing", async () => {
  const { h, mara } = await household();
  const general = mara.discord!, chat = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ call: { server: "hub", tool: "chat_archive", arguments: { chat: "Recipes" } } }, { text: "NO_REPLY" }] });
  const m = h.discord.say(general.place, "111", "archive recipes");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  expect(await until(h, async () => (await h.sql`select state from chats where id = ${chat.id}`)[0].state === "archived")).toBe(true);
  expect(read(h, general.place).some((t) => t.includes("NO_REPLY") || t.includes("empty answer"))).toBe(false);
}, SLOW);

test("[CH03] the preview is the whole reply: an agent with nothing to add posts no second message, and its message still ends as answered", async () => {
  const { h, mara } = await household();
  const general = mara.discord!;
  h.script({ steps: [{ call: { server: "hub", tool: "chat_new", arguments: { name: "Recipes", brief: "Plan dinners" } } }, { text: "NO_REPLY" }] });
  const m = h.discord.say(general.place, "111", "make a chat about recipes");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  await h.run(3);
  const said = read(h, general.place);
  expect(said.filter((t) => t.includes("### New chat: Recipes"))).toHaveLength(1);
  expect(said.some((t) => t.includes("NO_REPLY") || t.includes("empty answer"))).toBe(false);
  expect((await h.sql`select count(*)::int as n from posts where message = ${(await h.message(m.id))!.id}`)[0].n).toBe(0);
  expect((await h.sql`select settled from cards where message = ${(await h.message(m.id))!.id}`)[0]?.settled ?? true).toBe(true);
}, SLOW);
