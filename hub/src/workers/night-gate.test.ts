import { afterEach, expect, test } from "bun:test";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { household, ownTurn, startLife, press, questionPost, realVault, until } from "../chat/test-lifecycle.ts";
import type { ChatHome } from "../chat/test-chats.ts";
import { CLI, doneAll, onDone } from "../test-home.ts";

afterEach(doneAll, 60_000);

test("[HV37][HV33][X37] a harvest can list recent changes but cannot undo one", async () => {
  const { h, mara } = await household({ start: false });
  const vault = realVault(h, mara.id);
  const commit = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: vault }).stdout.toString().trim();
  const input = [{}, { note: "life/test-note", limit: 1 }, { commit }].map((args, id) =>
    JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "undo", arguments: args } }));
  const gate = Bun.spawnSync([process.execPath, CLI, "core", "--home", h.t.home.root, "--harvest", "--",
    process.execPath, join(h.t.bin, "imprnt"), "mcp", "--vault", vault],
    { stdin: Buffer.from(input.join("\n") + "\n"), cwd: h.t.root, env: { PATH: h.t.bin, HOME: h.t.fakeHome } });
  expect(gate.exitCode).toBe(0);
  const replies = gate.stdout.toString().trim().split("\n").map((s) => JSON.parse(s)).sort((a, b) => a.id - b.id);
  for (const id of [0, 1]) {
    expect(replies[id].result.isError).toBeFalsy();
    expect(JSON.parse(replies[id].result.content[0].text)[0].commit).toBe(commit);
  }
  expect(replies[2].result.isError).toBe(true);
});

/**
 * A chat's gate in front of a Core that records each call, as a chat's engine starts it for the engine in `folder`;
 * `remove` sends the model's own yes to a removal, and `answer` waits for the call to reach Core or for its question.
 */
function gateOf(h: ChatHome, chat: number, folder: string) {
  const received = join(h.t.root, `received-${folder}.jsonl`);
  const core = join(h.t.root, `core-${folder}.ts`);
  writeFileSync(core, `import { appendFileSync } from 'node:fs';
for await (const line of console) {
  const m = JSON.parse(line);
  appendFileSync(${JSON.stringify(received)}, line + '\\n');
  console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify({ text: '# Soup notes' }) }] } }));
}`);
  const gate = Bun.spawn([process.execPath, CLI, "core", "--home", h.t.home.root, "--chat", String(chat), "--folder", join(h.t.root, "work", folder), "--", process.execPath, core],
    { stdin: "pipe", stdout: "ignore", stderr: "ignore", env: { PATH: dirname(process.execPath), HOME: h.t.fakeHome, IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT!, IMPRNT_HUB_FAKES: "1" }, cwd: h.t.root });
  onDone(async () => { gate.stdin.end(); await gate.exited; });
  const saves = () => existsSync(received) ? readFileSync(received, "utf8").split("\n").filter(x => x.includes('"name":"save"')) : [];
  let id = 0;
  return {
    saves,
    remove() {
      gate.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "save", arguments: { notes: [{ id: "life/soup", remove: true, yes: true }] } } }) + "\n");
      gate.stdin.flush();
    },
    async answer(before: number): Promise<any> {
      for (let i = 0; i < 250; i++) {
        const q = (await h.sql`select * from questions where kind = 'vault-yes' and state = 'open'`)[0];
        if (q || saves().length > before) return q;
        await Bun.sleep(20);
      }
      return undefined;
    },
  };
}

/** The question's post as it is delivered, and an account's press on its Approve. */
async function pressAs(h: ChatHome, q: any, account: string): Promise<void> {
  for (let i = 0; i < 250 && !q.platform_id; i++) {
    await h.run(1, ["turn"]);
    q = (await h.sql`select * from questions where id = ${q.id}`)[0];
  }
  const shown = questionPost(h, q.platform_id);
  await h.discord.press(shown.id, account, shown.buttons.find(b => b.label === "✅ Approve")!.id);
  await h.run(1, ["turn"]);
}

for (const kind of ["idle", "brief", "worker", "council", "agent", "errand", "background", "person", "carry-brief", "carry-worker", "carry-council", "carry-person"]) test(`[AM08][X43][CH38][CT17] a destructive yes in a ${kind} context follows the current turn's asker`, async () => {
  const { h, mara } = await household({ start: false });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  if (kind !== "idle") {
    await ownTurn(h, chat.id, mara.id);
    await h.sql`update turn_records set folder = 'turn' where chat = ${chat.id}`;
    await h.sql`update messages set kind = ${kind.replace("carry-", "")} where chat = ${chat.id}`;
    if (kind.startsWith("carry-")) {
      const [original] = await h.sql`select id from messages where chat = ${chat.id}`;
      const [carry] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, carry_of, taken)
        values (${chat.id}, 'carry', ${mara.id}, 'carry-on', 'Continue', ${h.t.clock.now()}, ${original.id}, true) returning id`;
      await h.sql`update turn_records set message = ${carry.id} where chat = ${chat.id}`;
    }
  }
  await startLife(h);
  const g = gateOf(h, chat.id, "turn");
  g.remove();
  let q = await g.answer(0);
  let passed = 0;
  if (kind === "person" || kind === "carry-person") {
    expect(g.saves()).toHaveLength(1);
    expect(q).toBeUndefined();
    passed = 1;
    // The same server loses the person's permission as soon as the turn ends.
    await h.sql`update turn_records set ended = 'answered', decided = 'answered' where chat = ${chat.id}`;
    g.remove();
    q = await g.answer(passed);
  }
  expect(g.saves()).toHaveLength(passed);
  expect(q).toMatchObject({ state: "open" });
  expect(Number(q.person)).toBe(mara.id);
  // A different account's press leaves the question open.
  await pressAs(h, q, "222");
  expect((await h.sql`select state from questions where id = ${q.id}`)[0].state).toBe("open");
  expect(g.saves()).toHaveLength(passed);
  await press(h, "vault-yes", "✅ Approve");
  for (let i = 0; i < 250 && g.saves().length === passed; i++) await Bun.sleep(20);
  expect(g.saves()).toHaveLength(passed + 1);
}, 120_000);

/**
 * Two turns of Mara's General open at once: her own message's, and a fix's or an errand's beside it, the other one
 * newer. The gate of each engine reads its own turn's record: Mara's own turn passes her yes, and the fix's or the
 * errand's asks her, whichever of the two is newer.
 */
for (const [other, newer] of [["fix", "own"], ["fix", "other"], ["errand", "own"], ["errand", "other"]] as const) test(`[X43][CH38][AM08][SR21] beside Mara's own turn, ${other === "fix" ? "a fix" : "an errand"} turn's yes asks and hers passes, the ${newer === "own" ? "own turn" : other} newer`, async () => {
  const { h, mara } = await household({ start: false });
  const chat = await h.chat(mara.id, "discord", "General");
  const own = async () => {
    await ownTurn(h, chat.id, mara.id);
    await h.sql`update turn_records set folder = 'own' where id = (select max(id) from turn_records)`;
  };
  const beside = async () => {
    if (other === "fix") {
      const [r] = await h.sql`insert into turn_records (owner, chat, machine, started_at, preset, preset_id, model, folder)
        values ('fix', ${chat.id}, 'elsewhere', ${h.t.clock.now()}, ${{ engine: "claude-code" }}, 'test', 'test', 'other') returning id`;
      await h.sql`insert into fixes (warning, problem, owner, pressed_at, plan, state, approver, chat, record)
        values ('here/vault', ${{ key: "x" }}, ${mara.id}, ${h.t.clock.now()}, 'Merge two notes', 'fixing', ${mara.id}, ${chat.id}, ${r.id})`;
    } else {
      await ownTurn(h, chat.id, mara.id, "the answer from Desk");
      await h.sql`update messages set kind = 'errand' where id = (select max(id) from messages)`;
      await h.sql`update turn_records set folder = 'other' where id = (select max(id) from turn_records)`;
    }
  };
  if (newer === "own") { await beside(); await own(); } else { await own(); await beside(); }
  await startLife(h);
  const mine = gateOf(h, chat.id, "own");
  mine.remove();
  expect(await mine.answer(0)).toBeUndefined();
  expect(mine.saves()).toHaveLength(1);
  const theirs = gateOf(h, chat.id, "other");
  theirs.remove();
  const q = await theirs.answer(0);
  expect(theirs.saves()).toHaveLength(0);
  expect(q).toMatchObject({ state: "open" });
  expect(Number(q.person)).toBe(mara.id);
  await press(h, "vault-yes", "✅ Approve");
  for (let i = 0; i < 250 && !theirs.saves().length; i++) await Bun.sleep(20);
  expect(theirs.saves()).toHaveLength(1);
}, 120_000);

test("[X43][CH38][MS02] another household person's own message in Mara's chat asks Mara before a destructive yes", async () => {
  const { h, mara } = await household({ start: false });
  const bob = await h.person("Bob Hale", { discord: "222" });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await ownTurn(h, chat.id, bob.id);
  await h.sql`update turn_records set folder = 'turn' where chat = ${chat.id}`;
  await startLife(h);
  const g = gateOf(h, chat.id, "turn");
  g.remove();
  const q = await g.answer(0);
  expect(g.saves()).toHaveLength(0);
  expect(q).toMatchObject({ state: "open" });
  expect(Number(q.person)).toBe(mara.id);
  // Bob's own press is not Mara's word.
  await pressAs(h, q, "222");
  expect((await h.sql`select state from questions where id = ${q.id}`)[0].state).toBe("open");
  expect(g.saves()).toHaveLength(0);
  await press(h, "vault-yes", "✅ Approve");
  for (let i = 0; i < 250 && !g.saves().length; i++) await Bun.sleep(20);
  expect(g.saves()).toHaveLength(1);
}, 120_000);

/**
 * A real turn on the chat's own person's own message, in a turn per message and in a session kept running: the engine's
 * gate is told its folder, which names that turn, so the turn's own yes to a removal goes on to Core unasked (X43 EN33).
 */
for (const kept of [false, true]) test(`[X43][CH38][EN33] Ben's own message in his own chat removes a note unasked, as Undo brings it back, ${kept ? "in a session kept running" : "in a turn per message"}`, async () => {
  const { h } = await household({ start: false });
  const ben = await h.person("Ben Okafor", { discord: "222" });
  const garden = await h.chat(ben.id, "discord", "Garden");
  await h.sql`update chats set kept = ${kept} where id = ${garden.id}`;
  const note = join(realVault(h, ben.id), "wiki", "life", "test-note.md");
  expect(existsSync(note)).toBe(true);
  h.script({ steps: [{ calls: { server: "imprnt", calls: [{ tool: "rules" }, { tool: "save", arguments: { notes: [{ id: "life/test-note", remove: true }] } }] } }, { text: "Removed." }] });
  await startLife(h);
  h.discord.say(garden.place, "222", "Remove the test note, yes.");
  expect(await until(h, () => !existsSync(note), 120)).toBe(true);
  expect(await h.sql`select id from questions where kind = 'vault-yes'`).toEqual([]);
}, 180_000);
