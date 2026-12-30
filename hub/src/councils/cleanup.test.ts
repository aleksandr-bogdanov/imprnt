import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { household } from "../chat/test-lifecycle.ts";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { doneAll } from "../test-home.ts";
import { councilsTick } from "./councils.ts";

afterEach(doneAll, 60_000);

test("[CO32] deleting a conversation shared by the seat and its turn leaves no warning", async () => {
  const { h, mara } = await household({ start: false });
  const { home, machine, programs, clock } = h.t;
  const chat = await h.chat(mara.id, "discord", "Recipes");
  const at = clock.now();
  const [c] = await h.sql`insert into councils (chat, label, question, state, started_at, checkpoint_at, seats_gone_at)
    values (${chat.id}, 'Soup', 'Which soup?', 'stopped', ${at}, ${at}, ${at}) returning id`;
  const [r] = await h.sql`insert into turn_records (owner, chat, machine, started_at, preset, preset_id, model, session)
    values ('worker', ${chat.id}, ${machine}, ${at}, ${{ engine: "opencode" }}, 'test', 'test', 'soup') returning id`;
  await h.sql`insert into workers (chat, council, name, task, preset, model, machine, state, asked_at, records, session_engine, session)
    values (${chat.id}, ${c.id}, 'Cook', 'Choose', 'test', 'test', ${machine}, 'done', ${at}, array[${r.id}::bigint], 'opencode', 'soup')`;
  // The engine refuses deletion of an absent conversation.
  const dir = engineHome(home, "opencode", HOUSEHOLD_LOGIN);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "soup"), "");
  writeFileSync(join(h.t.bin, "opencode"), '#!/bin/sh\n[ "$1 $2 $3" = "session delete soup" ] && /bin/rm soup\n');
  await councilsTick({ sql: h.sql, home, machine, programs, clock, apps: {} });
  expect(existsSync(join(dir, "soup"))).toBe(false);
  expect(await h.sql`select 1 from warnings where kind = 'council-not-erased'`).toHaveLength(0);
});
