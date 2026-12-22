import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { testBoard } from "../board/test-board.ts";
import { voiceStage } from "../voice/install.ts";
import { install, upgradeStore } from "../install.ts";
import { ADMIN_LOGIN } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { doneAll, onDone, testHome, CLI } from "../test-home.ts";
import { publishSettings, fetchSettings } from "../machines/settings-copy.ts";
import { superPass } from "../repair/runtime.ts";
import { SETTING_KEYS, allowed, readSettings, saveSettings, underSettingsLock } from "./settings.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

test("[X08] unreadable settings never authorize repairs or direct permission readers", async () => {
  const t = testHome();
  await t.install();
  await t.services.stop("database");
  for (const body of ['{', JSON.stringify({ ownPrograms: "off", installSteps: "off", checkEvery: "bad" })]) {
    writeFileSync(t.home.settings, body);
    expect(allowed(t.home.settings, "ownPrograms")).toBe(false);
    expect(readSettings(t.home.settings).settings.installSteps).toBe("off");
    await superPass({ ...t, db: async () => null }, { since: t.clock.now(), checkedAt: null, dbTries: [], slow: null });
    expect(await t.services.running("database")).toBe(false);
  }
}, 60_000);

test("[IH12][BD10] accepting the main machine zone carries it to a machine with another default", async () => {
  const t = testHome();
  await t.install();
  const sql = connect(t.home, ADMIN_LOGIN);
  onDone(() => sql.close());
  const read = readSettings(t.home.settings);
  expect(JSON.parse(readFileSync(t.home.settings, "utf8")).timeZone).toBe(read.settings.timeZone);
  const added = testHome({ inside: t.root, machine: "extra" });
  mkdirSync(added.home.root);
  await publishSettings(sql, t.home, t.machine, t.clock.now());
  await fetchSettings(sql, added.home, added.machine);
  const code = `import { readSettings } from ${JSON.stringify(import.meta.dir + "/settings.ts")}; console.log(readSettings(process.argv[1]).settings.timeZone)`;
  const p = Bun.spawn([process.execPath, "-e", code, added.home.settings], { env: { HOME: added.fakeHome, TZ: "Pacific/Honolulu", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT ?? "", IMPRNT_HUB_FAKES: "1" }, stdout: "pipe", stderr: "pipe" });
  expect((await new Response(p.stdout).text()).trim()).toBe(read.settings.timeZone);
  expect(await p.exited).toBe(0);
}, 60_000);

test("[BD46] installer waits for the Board settings lock and refuses its stale edit", async () => {
  const t = testHome();
  await t.install();
  const sql = connect(t.home, ADMIN_LOGIN);
  onDone(() => sql.close());
  let release!: () => void;
  let locked!: () => void;
  const ready = new Promise<void>(r => { locked = r; });
  const gate = new Promise<void>(r => { release = r; });
  let boardSave: Promise<unknown> | undefined;
  let valueAsked!: () => void;
  const asked = new Promise<void>(r => { valueAsked = r; });
  const words: string[] = [];
  let count = 0;
  const installing = install({ ...t, platform: "darwin", hub: { bun: process.execPath, cli: CLI }, say: (...s) => words.push(...s), ask: async () => {
    count++;
    if (count === 1) return "main";
    if (count === 2) return "checkEvery";
    if (count === 3) {
      boardSave = underSettingsLock(sql, async () => { locked(); await gate; return saveSettings(t.home.settings, { freshCheckAfter: "20" }, readSettings(t.home.settings).version); });
      await ready;
      valueAsked();
      return "30";
    }
    return "";
  } });
  await asked;
  try {
    await Bun.sleep(50);
    expect(readSettings(t.home.settings).settings.checkEvery).toBe(60);
  } finally { release(); await boardSave; await installing; }
  expect(readSettings(t.home.settings).settings.freshCheckAfter).toBe(20);
  expect(readSettings(t.home.settings).settings.checkEvery).toBe(60);
  expect(words.join("\n")).toContain(line("settingsStale"));
}, 60_000);


test("[BD46] voice and Backup saves wait for the settings lock and refuse stale input", async () => {
  const t = testHome();
  await t.install();
  const b = await testBoard(t);
  const sql = connect(t.home, ADMIN_LOGIN);
  const observer = connect(t.home, ADMIN_LOGIN);
  onDone(async () => { await sql.close(); await observer.close(); });
  for (const writer of ["voice", "backup"]) {
    const version = readSettings(t.home.settings).version;
    let release!: () => void;
    let locked!: () => void;
    const ready = new Promise<void>(r => { locked = r; });
    const gate = new Promise<void>(r => { release = r; });
    const held = underSettingsLock(sql, async () => {
      locked(); await gate;
      return saveSettings(t.home.settings, { freshCheckAfter: writer === "voice" ? "21" : "22" }, version);
    });
    await ready;
    const words: string[] = [];
    const answers = ["parakeet", "y"];
    let finished = false;
    const saving = (writer === "voice"
      ? voiceStage({ ...t, platform: "darwin", hub: { bun: process.execPath, cli: CLI }, say: (...s) => words.push(...s), ask: async () => answers.shift() ?? "" })
      : b.post("/backup/settings", { version, backupDaily: "on", backupFull: "on", backupDailyKeep: "17" }).then(p => { words.push(p.text); }))
      .finally(() => { finished = true; });
    try {
      for (let i = 0; i < 200 && !finished; i++) {
        if ((await observer`select 1 from pg_stat_activity where wait_event = 'advisory' and query like '%imprnt-hub-settings%'`).length) break;
        await Bun.sleep(10);
      }
      expect(finished).toBe(false);
      expect((await observer`select 1 from pg_stat_activity where wait_event = 'advisory' and query like '%imprnt-hub-settings%'`).length).toBeGreaterThan(0);
    } finally { release(); await held; await saving; }
    expect(words.join("\n")).toContain(line("settingsStale"));
    expect(readSettings(t.home.settings).settings.recognizer).toBe("none");
    expect(readSettings(t.home.settings).settings.backupDailyKeep).not.toBe(17);
  }
}, 60_000);

test("[IH12][BD10] startup upgrades and publication pin a legacy household zone before replication", async () => {
  const t = testHome();
  await t.install();
  const sql = connect(t.home, ADMIN_LOGIN);
  onDone(() => sql.close());
  const added = testHome({ inside: t.root, machine: "extra" });
  mkdirSync(added.home.root);
  for (const upgrade of [true, false]) {
    writeFileSync(t.home.settings, "{}");
    const zone = readSettings(t.home.settings).settings.timeZone;
    if (upgrade) {
      await upgradeStore(t.home, t.machine);
      expect(JSON.parse(readFileSync(t.home.settings, "utf8")).timeZone).toBe(zone);
    }
    await publishSettings(sql, t.home, t.machine, t.clock.now());
    const pinned = readSettings(t.home.settings);
    expect(JSON.parse(pinned.text).timeZone).toBe(zone);
    const row = (await sql`select version, body from settings_versions order by id desc limit 1`)[0];
    expect(row.version).toBe(pinned.version);
    expect(row.body).toBe(pinned.text);
    await fetchSettings(sql, added.home, added.machine);
    const code = `import { readSettings } from ${JSON.stringify(import.meta.dir + "/settings.ts")}; console.log(readSettings(process.argv[1]).settings.timeZone)`;
    const p = Bun.spawn([process.execPath, "-e", code, added.home.settings], { env: { HOME: added.fakeHome, TZ: "Pacific/Honolulu", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT ?? "", IMPRNT_HUB_FAKES: "1" }, stdout: "pipe", stderr: "pipe" });
    expect((await new Response(p.stdout).text()).trim()).toBe(zone);
    expect(await p.exited).toBe(0);
  }
}, 60_000);


test("[X08][IH17] a retired Network key is ignored and absent from Board settings", async () => {
  const t = testHome();
  await t.install();
  const raw = JSON.parse(readFileSync(t.home.settings, "utf8"));
  writeFileSync(t.home.settings, JSON.stringify({ ...raw, network: "on", checkEvery: 37 }));
  const read = readSettings(t.home.settings);
  expect(read.problem).toBeUndefined();
  expect(read.settings.checkEvery).toBe(37);
  expect(SETTING_KEYS as string[]).not.toContain("network");
  expect(read.settings).not.toHaveProperty("network");
  const board = await testBoard(t);
  expect((await board.settings()).html).not.toContain('name="network"');
});

test("[X08][X19] the Board shows no Moved chats switch, since moving a chat is not built, and a settings file that holds it is read with nothing refused", async () => {
  const t = testHome();
  await t.install();
  const raw = JSON.parse(readFileSync(t.home.settings, "utf8"));
  writeFileSync(t.home.settings, JSON.stringify({ ...raw, movedChats: "on", checkEvery: 37 }));
  const read = readSettings(t.home.settings);
  expect(read.problem).toBeUndefined();
  expect(read.settings.checkEvery).toBe(37);
  expect(SETTING_KEYS as string[]).not.toContain("movedChats");
  expect(read.settings).not.toHaveProperty("movedChats");
  const page = (await (await testBoard(t)).settings()).html;
  expect(page).not.toContain('name="movedChats"');
  expect(page).not.toContain("Moved chats");
});

test("[LG27][GF02] a settings file that still holds how often the ChatGPT windows are read, or an address for Grafana, is read with nothing refused, and neither is a setting", async () => {
  const t = testHome();
  await t.install();
  const raw = JSON.parse(readFileSync(t.home.settings, "utf8"));
  writeFileSync(t.home.settings, JSON.stringify({ ...raw, chatgptReading: 5, grafanaAddress: "100.64.0.9", checkEvery: 37 }));
  const read = readSettings(t.home.settings);
  expect(read.problem).toBeUndefined();
  expect(read.settings.checkEvery).toBe(37);
  for (const gone of ["chatgptReading", "grafanaAddress"]) {
    expect(SETTING_KEYS as string[]).not.toContain(gone);
    expect(read.settings).not.toHaveProperty(gone);
  }
});
