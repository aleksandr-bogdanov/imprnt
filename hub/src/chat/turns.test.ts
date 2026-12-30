import { sessionTurns } from "../engines/test-engine.ts";
import { afterEach, expect, test } from "bun:test";
import { chmodSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCheck } from "../check.ts";
import { presetName, type Preset } from "../engines/presets.ts";
import { history } from "../store/store.ts";
import { said } from "../text/said.ts";
import { doneAll } from "../test-home.ts";
import { chatHome } from "./test-chats.ts";
import { sameModel } from "./turns.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

const SLOW = 120_000;
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };

test("[EN16] a chat says its real engine, model and effort when asked: every turn hands the agent the setup it really runs on", async () => {
  for (const preset of [undefined, CODEX]) {
    const h = await chatHome(preset ? { preset } : {});
    const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
    await h.start();
    h.discord.say(dc!.place, "111", "Which model are you?");
    await h.run(3);
    const call = h.t.engines.calls()[0]!;
    expect((call.session ? sessionTurns(h.t.engines.dir, call.pid!)[0]! : call.stdin).split("\n")[0]).toBe(preset ? line("agentSetup", { engine: "Codex", model: "gpt-5.5", effort: "medium" }) : line("agentSetup", { engine: "Claude Code", model: "opus", effort: "high" }));
    await h.stop();
  }
}, SLOW);

test("[MS02] the agent sees the names of the sender's Discord channels in place of their mentions", async () => {
  const h = await chatHome();
  const p = await h.person("Sender", { discord: "111" });
  const other = await h.person("Other", { discord: "222" });
  const room = await h.chat(p.id, "discord", "garden");
  await h.start();
  const rest = `<#${other.discord!.place}> <#999999>`;
  const m = h.discord.say(room.place, "111", `<#${room.place}>s <#${p.discord!.place}> ${rest}`);
  await h.run(3);
  expect(h.t.engines.calls()[0]!.stdin).toContain(`#gardens #${p.discord!.name} ${rest}`);
  expect((await h.message(m.id)).text).toContain(`<#${room.place}>s`);
}, SLOW);

test("[EN38] a conversation that began before a Hub tool changed is told once how the tool works now, and nothing of the tools that are the same", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  await h.start();
  const say = async (text: string) => { const m = h.discord.say(dc!.place, "111", text); for (let i = 0; i < 20 && !(await h.message(m.id))?.answered_at; i++) await h.run(1); };
  const last = () => h.t.engines.calls().flatMap((c) => c.session ? sessionTurns(h.t.engines.dir, c.pid!) : [c.stdin]).at(-1)!;
  await say("Hello");
  await say("And again");
  expect(last()).not.toContain(line("agentToolsChanged"));
  await h.sql`update chats set tools_known = tools_known || '{"sync": "as it was"}'::jsonb where id = ${dc!.id}`;
  await say("One more");
  expect(last()).toContain(line("agentToolsChanged"));
  expect([last().includes('"name":"sync"'), last().includes('"name":"chat_new"')]).toEqual([true, false]);
  await say("And one");
  expect(last()).not.toContain(line("agentToolsChanged"));
}, SLOW);

test("[EN20] a chat whose engine is missing on its machine waits, and the Board says which engine is missing; once it is back the message is answered", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const claude = join(h.t.bin, "claude");
  const saved = await Bun.file(claude).text();
  rmSync(claude);
  await h.start();
  const m = h.discord.say(dc!.place, "111", "hello?");
  await h.run(3);
  expect((await h.message(m.id)).acked_at).toBeNull();
  expect(h.t.engines.calls()).toEqual([]);
  const [w] = await h.sql`select * from warnings where kind = 'engine-missing'`;
  expect<string>(said(w.what)).toBe(line("engineMissingWhat", { program: "Claude Code", machine: h.t.machine }));
  expect((await h.said("discord", dc!.place))).toEqual([]);
  writeFileSync(claude, saved);
  chmodSync(claude, 0o755);
  await h.run(3);
  expect((await h.message(m.id)).delivered_at).not.toBeNull();
  // The check, which owns that warning, sees the program back and takes it away.
  await runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  expect((await h.sql`select * from warnings where kind = 'engine-missing' and key like '%claude-code'`).length).toBe(0);
}, SLOW);

test("[EN28] an answer from another model than the setup's is refused and never posted; a newer version of the named model is no other model and gets one Board line; an engine that reports no model passes", async () => {
  expect(sameModel("opus", "claude-opus-4-5-20251101")).toBe(true);
  expect(sameModel("opus", "claude-sonnet-4-5")).toBe(false);
  expect(sameModel("claude-opus-4-5", "claude-opus-4-5-20251101")).toBe(true);
  expect(sameModel("claude-opus-4-5", "claude-opus-4-6")).toBe(false);
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  await h.start();
  h.script({ model: "claude-sonnet-4-5", steps: [{ text: "From the wrong model." }] });
  const wrong = h.discord.say(dc!.place, "111", "first");
  await h.run(3);
  expect((await h.said("discord", dc!.place))).toEqual([line("lineOtherModel", { reported: "-# claude-sonnet-4-5", model: "opus" })]);
  expect((await h.message(wrong.id)).answered_at).toBeNull();
  h.script({ model: "claude-opus-4-5-20251101", steps: [{ text: "From opus." }] });
  h.discord.say(dc!.place, "111", "second");
  await h.run(3);
  h.script({ model: "claude-opus-4-6-20260115", steps: [{ text: "From the newer opus." }] });
  h.discord.say(dc!.place, "111", "third");
  await h.run(3);
  expect((await h.said("discord", dc!.place)).slice(1)).toEqual(["From opus.", "From the newer opus."]);
  const lines: string[] = (await history(h.sql)).filter((e) => e.what.key === "modelNewVersion").map((e) => said(e.what));
  expect(lines).toEqual([line("modelNewVersion", { preset: presetName({ engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan" }), model: "opus", version: "claude-opus-4-6-20260115" })]);
  // Codex reports no model: its answer is not compared, and it is posted.
  const c = await chatHome({ preset: CODEX });
  const { discord: cd } = await c.person("Mara Lind", { discord: "111" });
  await c.start();
  c.script({ steps: [{ text: "From Codex." }] });
  c.discord.say(cd!.place, "111", "hi");
  await c.run(3);
  expect((await c.said("discord", cd!.place))).toEqual(["From Codex."]);
}, SLOW);

test("[IH15] at every check the Hub tests every right the bot needs; with one missing it says so loudly, and neither reads, answers nor posts there until it is given", async () => {
  const h = await chatHome();
  const { id: mara, discord: dc } = await h.person("Mara Lind", { discord: "111", telegram: 501 });
  // Telegram: in the family group the bot is a member, privacy mode on, and the group lets members send nothing; in
  // the admins' group it is an administrator, which gets every message with privacy mode on all the same.
  const group = await h.chat(mara, "telegram", "family group");
  const admins = await h.chat(mara, "telegram", "admins");
  h.telegram.members.set(group.place, "member");
  h.telegram.groupRights.set(group.place, { can_send_messages: false });
  h.telegram.members.set(admins.place, "administrator");
  // Discord: the Message Content intent off, and in Mara's General an overwrite takes Send Messages from the bot's role.
  h.discord.application.flags = 0;
  const role = h.discord.members.get(h.discord.bot.id)![0]!;
  const general = h.discord.channels.get(dc!.place)!;
  general.permission_overwrites.push({ id: role, type: 0, allow: "0", deny: String(0x800) });
  // The Archive folder takes Manage Roles from the bot's role there: a warning for the chats archived there, never a stop.
  const archive = h.discord.channel("Archive", 4);
  archive.permission_overwrites.push({ id: role, type: 0, allow: "0", deny: String(1 << 28) });
  await h.sql`insert into discord_servers (id, name, archive_folder) values (${h.discord.guild.id}, ${h.discord.guild.name}, ${archive.id}) on conflict (id) do update set archive_folder = excluded.archive_folder`;
  const check = () => runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  const r = await check();
  const rights: string[] = r.findings.filter((f) => f.kind === "bot-rights").map((f) => said(f.what)).sort();
  expect(r.findings.filter((f) => f.kind === "bot-feature-rights").map((f): string => said(f.what))).toEqual([
    line("rightsFolderRolesWhat", { rights: "Manage Roles", place: "Lind household · Archive" }),
  ]);
  expect(rights).toEqual([
    line("rightsWhat", { rights: "Send Messages", place: "Lind household · General" }),
    line("rightsWhat", { rights: "reading every group message, Send Messages and Send Documents", place: "family group" }),
    line("rightsWhat", { rights: line("rightContent"), place: "Discord" }),
  ]);
  // Nothing is read on Discord while a right is missing, nothing answered in the family group, and nothing posted
  // there, a line already stored included; the admins' group and Mara's own chat answer.
  await h.start();
  const m = h.discord.say(dc!.place, "111", "hello?");
  const g = h.telegram.say(Number(group.place), 501, "family dinner on Sunday?");
  h.telegram.say(Number(admins.place), 501, "the rota?");
  h.telegram.say(501, 501, "and me?");
  await h.sql`insert into posts (chat, kind, text, stored_at, next_try_at) values (${group.id}, 'lineNoAnswer', 'a line held back', ${h.t.clock.now()}, ${h.t.clock.now()})`;
  await h.run(3);
  expect(await h.message(m.id)).toBeUndefined();
  expect((await h.message(String(g.message_id))).acked_at).toBeNull();
  expect((await h.said("telegram", admins.place))).toEqual(["answered on opus"]);
  // Past the late limit for its waiting message, not even a status card goes there: the platform has nothing of the Hub's.
  await h.run(31);
  expect(h.telegram.posts(group.place)).toEqual([]);
  expect((await h.said("telegram", 501))).toEqual(["answered on opus"]);
  // A group whose rights Telegram does not say keeps its warning: a failed lookup is no pass.
  h.telegram.groupRights.set(group.place, { can_send_messages: true, can_send_documents: true });
  h.telegram.bot.can_read_all_group_messages = true;
  h.telegram.failMethods.add("getChat");
  expect((await check()).finished).toBe(true);
  expect((await h.sql`select count(*)::int as n from warnings where kind = 'bot-rights' and key like ${`%telegram:${group.place}`}`)[0].n).toBe(1);
  h.telegram.failMethods.clear();
  // So does one whose bot membership Telegram does not say.
  h.telegram.failMethods.add("getChatMember");
  expect((await check()).finished).toBe(true);
  expect((await h.sql`select count(*)::int as n from warnings where kind = 'bot-rights' and key like ${`%telegram:${group.place}`}`)[0].n).toBe(1);
  h.telegram.failMethods.clear();
  // Given the rights, the next check takes the warnings away, and the chats read, answer and post.
  h.discord.application.flags = 1 << 19;
  general.permission_overwrites = [];
  archive.permission_overwrites = [];
  h.telegram.bot.can_read_all_group_messages = true;
  const again = await check();
  expect(again.findings.filter((f) => f.kind === "bot-rights")).toEqual([]);
  await h.run(3);
  expect((await h.message(m.id)).delivered_at).not.toBeNull();
  expect((await h.message(String(g.message_id))).delivered_at).not.toBeNull();
  expect((await h.said("telegram", group.place))).toContain("a line held back");
}, SLOW);

test("a chat's turn leaves no folder of its own behind however it ends, an engine that cannot even be started included", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  // Claude Code is on the machine, but its program names an interpreter that is not there: starting it throws.
  writeFileSync(join(h.t.bin, "claude"), "#!/nowhere/interpreter\n");
  chmodSync(join(h.t.bin, "claude"), 0o755);
  await h.start();
  h.discord.say(dc!.place, "111", "hello?");
  await h.run(3);
  expect((await h.sql`select ended from turns`).length).toBeGreaterThan(0);
  expect(readdirSync(h.t.work)).toEqual([]);
}, SLOW);
