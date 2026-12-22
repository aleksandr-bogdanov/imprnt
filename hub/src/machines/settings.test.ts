import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { publishSettings } from "./settings-copy.ts";
import { doneAll } from "../test-home.ts";
import { twoMachines } from "./test-machines.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

const SLOW = 180_000;

const older = line("settingsOlderCopy", { machine: "Attic" });

test("[IH12] change a setting on the Board: it reaches the added machine by itself, and within a minute no machine shows an older copy", async () => {
  const x = await twoMachines();
  await x.joined();
  const saved = await x.board.post("/settings", { checkEvery: "30", version: readSettings(x.h.t.home.settings).version });
  expect(saved.text).toContain(line("settingsSaved"));
  // The moment after the save, the attic still holds the copy it had.
  expect(readSettings(x.a.home.settings).settings.checkEvery).toBe(60);
  let seconds = 0;
  expect(await x.until(async () => { seconds++; return readSettings(x.a.home.settings).settings.checkEvery === 30; }, 60)).toBe(true);
  expect(seconds).toBeLessThanOrEqual(60);
  await x.run(1);
  expect((await x.board.settings()).text).not.toContain("has an older copy of the settings");
  // Nobody copied the file: the attic's is a copy of its own, which nothing there saves over.
  const copy = readSettings(x.a.home.settings);
  expect(copy.copy).toBe(true);
  expect(copy.settings.port).toBe(x.board.port);
}, SLOW);

test("[IH21] a settings copy changed on the added machine is never merged: the machine waits, and the Board says it runs an older copy", async () => {
  const x = await twoMachines();
  await x.joined();
  // Someone edits the attic's copy by hand: that alone is a copy that is not the main machine's.
  const edited = { ...JSON.parse(readFileSync(x.a.home.settings, "utf8")), logLevel: "debug" };
  writeFileSync(x.a.home.settings, JSON.stringify(edited));
  await x.run(2);
  expect((await x.board.settings()).text).toContain(older);
  const saved = await x.board.post("/settings", { checkEvery: "30", version: readSettings(x.h.t.home.settings).version });
  expect(saved.text).toContain(line("settingsSaved"));
  await x.run(5);
  // The attic keeps what it has: neither the main machine's change nor a merge of the two.
  expect(JSON.parse(readFileSync(x.a.home.settings, "utf8"))).toEqual(edited);
  expect(readSettings(x.a.home.settings).settings.checkEvery).toBe(60);
  expect((await x.board.settings()).text).toContain(older);
  expect((await x.h.sql`select settings_changed from machines where machine = 'attic'`)[0].settings_changed).toBe(true);
}, SLOW);

test("[IH12] the settings version the store holds and its body come from one read of the file", async () => {
  const x = await twoMachines();
  const read = readSettings(x.h.t.home.settings);
  // Publication reads under the settings lock, so the latest file and its version travel together.
  const saved = saveSettings(x.h.t.home.settings, { checkEvery: "30" }, read.version);
  expect(saved.ok).toBe(true);
  await publishSettings(x.h.sql, x.h.t.home, x.h.t.machine, x.h.t.clock.now());
  expect((await x.h.sql`select version, body from settings_versions order by id desc limit 1`)[0]).toEqual({ version: readSettings(x.h.t.home.settings).version, body: readSettings(x.h.t.home.settings).text });
}, SLOW);
