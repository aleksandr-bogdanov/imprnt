import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { household, until } from "../chat/test-lifecycle.ts";
import { eraseSession } from "../chat/lifecycle.ts";
import { engineHome, HOUSEHOLD_LOGIN } from "./driver.ts";

afterEach(doneAll, 60_000);

test("[CH25] Codex deletion names every database and sidecar its pinned version keeps", async () => {
  const { h } = await household({ start: false });
  const home = engineHome(h.t.home, "codex", HOUSEHOLD_LOGIN);
  mkdirSync(home, { recursive: true });
  const databases = ["state_5.sqlite", "logs_2.sqlite", "goals_1.sqlite", "memories_1.sqlite", "memories_v2_1.sqlite", "queue_1.sqlite", "thread_history_1.sqlite"];
  for (const name of databases) { writeFileSync(join(home, name), ""); writeFileSync(join(home, `${name}-wal`), ""); }
  const left = (await eraseSession(h.t.home, "codex", "invented-session")).join("\n");
  for (const name of databases) { expect(left).toContain(join(home, name)); expect(left).toContain(join(home, `${name}-wal`)); }
}, 120_000);

test("[CH23] OpenCode deletion uses its standalone session command and removes only that conversation", async () => {
  const { h, mara } = await household({ preset: { engine: "opencode", model: "qwen/qwen3-coder:free", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" } });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ text: "Soup." }] });
  h.discord.say(chat.place, "111", "Hello");
  expect(await until(h, async () => !!(await h.sql`select session from chats where id = ${chat.id}`)[0].session)).toBe(true);
  await h.stop();
  const session = (await h.sql`select session from chats where id = ${chat.id}`)[0].session;
  const file = join(h.t.engines.dir, "sessions", "opencode", `${session}.json`);
  const other = join(h.t.engines.dir, "sessions", "opencode", "another.json");
  writeFileSync(other, "{}");
  expect(existsSync(file)).toBe(true);
  expect(await eraseSession(h.t.home, "opencode", session, { programs: h.t.programs, clock: h.t.clock })).toEqual([]);
  expect(existsSync(file)).toBe(false);
  expect(existsSync(other)).toBe(true);
}, 120_000);


test("[CH23][CH25] OpenCode deletion rejects linked data directories, database leaves and sidecars", async () => {
  const { h } = await household({ start: false });
  const home = engineHome(h.t.home, "opencode", HOUSEHOLD_LOGIN);
  mkdirSync(home, { recursive: true });
  const outside = join(h.t.root, "outside");
  mkdirSync(outside);
  const sentinel = join(outside, "database");
  writeFileSync(sentinel, "keep this");
  for (const name of ["data", "data/opencode", "data/opencode/opencode.db", "data/opencode/opencode.db-wal", "data/opencode/opencode.db-shm"]) {
    rmSync(join(home, "data"), { recursive: true, force: true });
    const path = join(home, name);
    mkdirSync(join(path, ".."), { recursive: true });
    symlinkSync(name.endsWith("data") || name.endsWith("opencode") ? outside : sentinel, path);
    const before = h.t.engines.calls().length;
    expect((await eraseSession(h.t.home, "opencode", "invented-session", { programs: h.t.programs, clock: h.t.clock })).length).toBeGreaterThan(0);
    expect(h.t.engines.calls().length).toBe(before);
    expect(readFileSync(sentinel, "utf8")).toBe("keep this");
  }
}, 120_000);
