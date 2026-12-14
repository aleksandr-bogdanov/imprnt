import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { testBoard } from "../board/test-board.ts";
import { chatData } from "../board/chats.ts";
import { readSettings } from "../settings/settings.ts";
import { doneAll } from "../test-home.ts";
import { openApps } from "../chat/runtime.ts";
import { copyNow } from "../backup/copy.ts";
import { readRecovery } from "../backup/keys.ts";
import { restoreWhole } from "../backup/restore.ts";
import { backupRig, openSealedFile, restoreInto, snapshotsAt } from "../backup/test-backup.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import { keepShows, pressShow } from "./chat.ts";
import { writeValue } from "./store.ts";
import { madeUp } from "./test-secrets.ts";

afterEach(doneAll);

releaseTest("[SE13][SE17][BD40] a pressed secret stays in that chat's history and both backups with secrets off, even after its value changes and the platform message is lost", async () => {
  const r = await backupRig();
  const person = await r.person("Mara Lind", "4242");
  const chat = await r.h.chat(person, "discord", "boiler");
  const home = r.h.t.home;
  const value = madeUp("shown-"), next = madeUp("next-");
  writeValue(home, "keys/openrouter", value);
  const id = (await r.h.sql`insert into secret_shows (chat, name, asked_at) values (${chat.id}, 'keys/openrouter', ${r.h.t.clock.now()}) returning id`)[0].id;
  const deps = { sql: r.h.sql, clock: r.h.t.clock, log: r.h.t.log, settingsFile: home.settings, apps: await openApps(home, r.h.sql) };
  await keepShows(deps, chat.id);
  expect((await r.h.sql`select id from posts where kind = 'secretShown'`).length).toBe(0);
  const asked = r.h.discord.messages.find((m) => m.channel_id === chat.place && m.content === "the openrouter key:")!;
  await pressShow(r.h.sql, id, person, { place: chat.place!, message: asked.id });
  await keepShows(deps, chat.id);
  expect(r.h.discord.messages.find((m) => m.id === asked.id)!.content === `the openrouter key: ${value}`).toBe(true);
  writeValue(home, "keys/openrouter", next);
  // Retry an edit after a lost response: the already recorded text is used, not the new value.
  await r.h.sql`update secret_shows set shown = 'asked' where id = ${id}`;
  await keepShows(deps, chat.id);
  const history = await r.h.sql`select chat, text from posts where kind = 'secretShown'`;
  expect(history.length).toBe(1);
  expect(history[0].chat).toBe(chat.id);
  expect(history[0].text === `the openrouter key: ${value}`).toBe(true);
  const settings = readSettings(home.settings).settings;
  const visible = await chatData(r.h.sql, chat.id, null, settings, r.h.t.clock.now());
  expect(visible!.history.some((m) => m.text === `the openrouter key: ${value}`)).toBe(true);
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok", full: "ok" });
  for (const archive of ["notes", "chats"] as const) {
    const snapshot = snapshotsAt(r.deps, r.dest, archive).at(-1)!;
    const back = restoreInto(r.deps, r.dest, archive, snapshot.id, r.h.t.root);
    const db = join(home.root, "backup/stage", `${archive}-database.sql`).slice(1);
    const daily = readFileSync(join(back, db), "utf8");
    const full = join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, archive);
    const key = readRecovery(home)!.match(new RegExp(`^${archive} key: (\\S+)$`, "m"))![1]!;
    const opened = await openSealedFile(key, join(full, readdirSync(full)[0]!), ["-x", "-O", "-f", "-", db]);
    expect(opened.codes).toEqual([0, 0]);
    for (const bytes of [daily, opened.out]) expect([bytes.includes(value), bytes.includes(next)]).toEqual([archive === "chats", false]);
  }
  r.h.discord.messages.splice(r.h.discord.messages.findIndex((m) => m.id === asked.id), 1);
  await r.h.sql`delete from posts where kind = 'secretShown'`;
  expect(await restoreWhole({ ...r.deps, machine: null, recovery: readRecovery(home)!, services: r.h.t.services, address: "127.0.0.1" })).toMatchObject({ ok: true });
  const sql = connect(home, machineLogin(r.h.t.machine), undefined, 1);
  try {
    // The real reader combines posts and messages, including colliding IDs and equal timestamps.
    for (let i = 0; i < 21; i++) await sql`insert into messages (chat, platform_id, person, text, received_at) values (${chat.id}, ${`later-${i}`}, ${person}, ${`later ${i}`}, ${r.h.t.clock.now()})`;
    const first = (await chatData(sql, chat.id, null, settings, r.h.t.clock.now()))!;
    expect(first.history).toHaveLength(20);
    expect(first.more).toBe(true);
    const older = (await chatData(sql, chat.id, first.history.at(-1)!.id, settings, r.h.t.clock.now()))!;
    expect(older.history.filter((m) => m.text === `the openrouter key: ${value}`)).toHaveLength(1);
    expect(new Set([...first.history, ...older.history].map((m) => m.id)).size).toBe(22);
    const afterSecret = (await chatData(sql, chat.id, older.history.at(-1)!.id, settings, r.h.t.clock.now()))!;
    expect(afterSecret.history).toHaveLength(0);
    const board = await testBoard(r.h.t);
    const page = await board.get(`/chats/${chat.id}?before=${first.history.at(-1)!.id}`);
    expect(page.status).toBe(200);
    expect(page.text.includes(value)).toBe(true);
    const after = await board.get(`/chats/${chat.id}?before=${older.history.at(-1)!.id}`);
    expect(after.status).toBe(200);
    expect(after.text.includes("later 20")).toBe(false);
  } finally { await sql.close(); }
}, 120_000);
