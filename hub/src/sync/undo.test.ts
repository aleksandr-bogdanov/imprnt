import { afterEach, expect, test } from "bun:test";
import { household } from "../chat/test-lifecycle.ts";
import { ask, decide, follow, keepQuestions } from "../chat/questions.ts";
import { openApps } from "../chat/runtime.ts";
import { doneAll } from "../test-home.ts";
import "./clash.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll, 60_000);

test("[SY24][AP15] a second person's Undo replaces an already delivered Undoing card with Undone", async () => {
  const { h, mara } = await household({ start: false });
  const sam = await h.person("Sam Okafor", { discord: "222" });
  const deps = { sql: h.sql, settingsFile: h.t.home.settings, clock: h.t.clock };
  const proposal = { shows: "Merged Boiler.", copy: "zone:1", commit: "invented-merge", notes: [] };
  const first = await ask(deps, { chat: mara.discord!.id, person: mara.id, kind: "sync-merge", proposal }, h.t.clock.now());
  await h.sql`update questions set snapshot = 'undone', state = 'approved', done_at = ${h.t.clock.now()} where id = ${first}`;
  const second = await ask(deps, { chat: sam.discord!.id, person: sam.id, kind: "sync-merge", proposal }, h.t.clock.now());
  const result = await decide(deps, second, 1, 0, sam.id, h.t.clock.now());
  expect(result.decided).toBe(true);
  const delivery = { ...deps, log: h.t.log, apps: await openApps(h.t.home, h.sql) };
  await keepQuestions(delivery, sam.discord!.id);
  const row = async () => (await h.sql`select * from questions where id = ${second}`)[0];
  expect((await row()).shown).toBe("approved:1");
  const pending = await row();
  expect(h.discord.messages.find(m => m.id === String(pending.platform_id))?.content).toContain("Undoing");
  if (result.decided) await follow(deps, result.row);
  await keepQuestions(delivery, sam.discord!.id);
  const ended = await row();
  expect(ended.shown).toBe("approved:2");
  const words = h.discord.messages.find(m => m.id === String(ended.platform_id))?.content;
  expect(words).toContain(line("leadUndone"));
  expect(words).not.toContain("Undoing");
}, 60_000);
