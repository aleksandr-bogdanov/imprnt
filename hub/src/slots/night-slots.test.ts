import { afterEach, expect, test } from "bun:test";
import { testBoard } from "../board/test-board.ts";
import { runCheck } from "../check.ts";
import { startJob } from "../chat/jobs.ts";
import { setting } from "../chat/test-chats.ts";
import { household, ownTurn, press, tool, until } from "../chat/test-lifecycle.ts";
import { machineSlots, readSettings, saveMachineSlots } from "../settings/settings.ts";
import { doneAll, onDone } from "../test-home.ts";
import { slotsTicker } from "./memory.ts";
import { FakeProbe } from "./probe.ts";
import { slotCount, slotsFrom } from "./slots.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll, 60_000);

test("[CO27][SL11] council reservations set the same minimum for admission, Board and check", async () => {
  const { h, mara } = await household({ start: false });
  setting(h, { machines: { [h.t.machine]: { maxWorking: 2, fewest: 2, spare: 1 } } });
  slotsFrom(h.t.machine, h.t.home.settings);
  onDone(async () => slotsFrom(h.t.machine, null));
  for (const name of ["Garden", "Dinner"]) {
    const c = await h.chat(mara.id, "discord", name);
    await h.sql`insert into councils (chat, asker, label, question, started_at, checkpoint_at, state) values (${c.id}, ${mara.id}, ${name}, 'Plan it', ${h.t.clock.now()}, ${h.t.clock.now()}, 'running')`;
  }
  expect(await slotCount(h.sql, readSettings(h.t.home.settings), h.t.machine)).toMatchObject({ set: 2, total: 3, minimum: 3, kept: 0, shared: 1 });
  const job = () => startJob(h.sql, { chat: mara.discord!.id, kind: "worker", label: "work", machine: h.t.machine, at: h.t.clock.now() }, () => {});
  expect(await job()).not.toBeNull();
  expect(await job()).toBeNull();
  const checked = await runCheck({ ...h.t });
  expect(checked.findings.find((f) => f.kind === "slots-below-minimum")!.what.slots).toMatchObject({ set: 2, least: 3 });
  const b = await testBoard(h.t);
  expect((await b.get("/settings/machines")).text).toContain("3");
  expect((await b.get("/settings/machines")).text).toContain("below");
  // A kept-running council chat reserves only once.
  await h.sql`update chats set kept = true where name = 'Garden'`;
  expect((await slotCount(h.sql, readSettings(h.t.home.settings), h.t.machine)).minimum).toBe(3);
}, 120_000);

test("[SL10][X08][AP19] a chat can propose its machine's maximum and only the asker's current approval changes it", async () => {
  const { h, mara } = await household();
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  const maximum = () => machineSlots(readSettings(h.t.home.settings), h.t.machine).maxWorking;
  const ask = (to: string) => tool(ctx, "ask", { action: { kind: "machine-setting", name: "maxWorking", to } });
  const first = ask("3");
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'machine-setting' and platform_id is not null`).length > 0)).toBe(true);
  expect(maximum()).toBe(5);
  expect((await h.sql`select shows from questions where kind = 'machine-setting'`)[0].shows).toContain(line("questionMachineMaximum", { machine: `${h.t.machine} from 5 to 3` }));
  await press(h, "machine-setting", "✅ Approve");
  await until(h, () => maximum() === 3);
  await h.run(2);
  expect((await first).refused).toBe(false);
  expect(maximum()).toBe(3);
  const second = ask("4");
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'machine-setting' and state = 'open' and platform_id is not null`).length > 0)).toBe(true);
  saveMachineSlots(h.t.home.settings, readSettings(h.t.home.settings).version, h.t.machine, { maxWorking: "2" });
  await press(h, "machine-setting", "✅ Approve");
  await h.run(2);
  await second;
  expect(maximum()).toBe(2);
  expect((await h.sql`select state from questions order by id desc limit 1`)[0].state).toBe("stale");
}, 120_000);


test("[SL21][X19] council reservations do not announce a shortage caused by kept-running chats", async () => {
  const { h, mara } = await household({ start: false });
  setting(h, { machines: { [h.t.machine]: { maxWorking: 2, fewest: 1, spare: 0 } } });
  slotsFrom(h.t.machine, h.t.home.settings);
  onDone(async () => slotsFrom(h.t.machine, null));
  for (const name of ["Garden", "Dinner"]) {
    const c = await h.chat(mara.id, "discord", name);
    await h.sql`insert into councils (chat, asker, label, question, started_at, checkpoint_at, state) values (${c.id}, ${mara.id}, ${name}, 'Plan it', ${h.t.clock.now()}, ${h.t.clock.now()}, 'running')`;
  }
  const chat = mara.discord!.id;
  const [m] = await h.sql`insert into messages (chat, platform_id, person, text, received_at) values (${chat}, 'waiting', ${mara.id}, 'Hello', ${h.t.clock.now()}) returning id`;
  expect(await startJob(h.sql, { chat, kind: "turn", label: "answer", machine: h.t.machine, at: h.t.clock.now(), waiter: { message: Number(m.id), person: true, since: h.t.clock.now() } }, () => {})).toBeNull();
  const tick = slotsTicker({ sql: h.sql, clock: h.t.clock, machine: h.t.machine, settingsFile: h.t.home.settings, probe: new FakeProbe(), apps: {}, signal: new AbortController().signal });
  const notices = () => h.sql`select * from posts where kind = 'lineSlotsKeptFull'`;
  await tick();
  expect((await h.sql`select pressure from slot_state`)[0].pressure).toBe(false);
  expect(await notices()).toHaveLength(0);
  // The actual cause still tells once, clears when room returns, and can tell again.
  await h.sql`update councils set state = 'done'`;
  await h.sql`update chats set kept = true where name in ('Garden', 'Dinner')`;
  await tick();
  await tick();
  expect(await notices()).toHaveLength(1);
  await h.sql`update chats set kept = false where name = 'Dinner'`;
  await tick();
  await h.sql`update chats set kept = true where name = 'Dinner'`;
  await tick();
  expect(await notices()).toHaveLength(2);
}, 120_000);
