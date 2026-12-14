import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, testHome } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { line } from "../text/catalog.ts";
import { copyNow } from "./copy.ts";
import { readRecovery } from "./keys.ts";
import { filesIn, restoreFile, restoreWhole } from "./restore.ts";
import { backupRig, withTools } from "./test-backup.ts";

afterEach(doneAll);

// Daily only: a whole restore from full copies is proven in restore.test.ts, and what this test adds is the same for both kinds.
for (const kind of ["daily"] as ("daily" | "full")[]) releaseTest(`[BK15][BK16] ${kind} recovery identifies the archived home below files, logs and engines ancestors, at the same home and after moving`, async () => {
  const parent = testHome();
  const inside = join(parent.root, "files/logs/engines");
  mkdirSync(inside, { recursive: true });
  const r = await backupRig({ inside });
  const person = await r.person("Mara Lind", "4242");
  const note = join(r.vault(person), "wiki/people/mara-lind.md");
  const photo = join(r.h.t.home.files, "7", "plan.txt");
  mkdirSync(join(photo, ".."), { recursive: true }); writeFileSync(photo, "attachment bytes");
  setting(r.h, { backupDaily: kind === "daily" ? "on" : "off", backupFull: kind === "full" ? "on" : "off", backupFullPeriod: "1 day" });
  expect(await copyNow(r.deps)).toMatchObject({ [kind]: "ok" });
  for (const [archive, file, bytes] of [["notes", note, "# Mara Lind\n"], ["chats", photo, "attachment bytes"]]) {
    const id = (await r.h.sql`select id from backup_copies where archive = ${archive!} and kind = ${kind}`)[0].id;
    rmSync(file!);
    expect(await restoreFile(r.deps, id, file!)).toBe(line("backupRestoredName"));
    expect(readFileSync(file!, "utf8")).toBe(bytes!);
    expect(await filesIn(r.deps, id)).toContain(file!);
    expect(await restoreFile(r.deps, id, file!)).toBe(line("backupRestoredDated"));
    expect(readFileSync(file!, "utf8")).toBe(bytes!);
  }
  // The next copy carries the first copy's catalog; remove home metadata to exercise older archives too.
  r.h.t.clock.advance(86_400_000);
  expect(await copyNow(r.deps)).toMatchObject({ [kind]: "ok" });
  const runs = join(r.dest, "imprnt-hub-backup/runs", r.h.t.machine);
  for (const name of readdirSync(runs)) {
    const file = join(runs, name), parts = JSON.parse(readFileSync(file, "utf8"));
    for (const part of Object.values(parts) as { home?: string }[]) delete part.home;
    writeFileSync(file, JSON.stringify(parts));
  }
  const replacement = testHome({ inside: parent.root }); withTools(replacement);
  expect(await restoreWhole({ home: replacement.home, programs: replacement.programs, machine: null, clock: r.h.t.clock,
    recovery: readRecovery(r.h.t.home)!, services: replacement.services, address: "127.0.0.1" })).toMatchObject({ ok: true });
  const sql = connect(replacement.home, machineLogin(r.h.t.machine), undefined, 1);
  try {
    const deps = { ...r.deps, home: replacement.home, programs: replacement.programs, sql };
    for (const [archive, file, bytes] of [["notes", note, "# Mara Lind\n"], ["chats", photo, "attachment bytes"]]) {
      const target = join(replacement.home.root, file!.slice(r.h.t.home.root.length + 1));
      expect(readFileSync(target, "utf8")).toBe(bytes!);
      rmSync(target);
      const id = (await sql`select id from backup_copies where archive = ${archive!} and kind = ${kind} order by id limit 1`)[0].id;
      expect(await filesIn(deps, id)).toContain(file!);
      expect(await restoreFile(deps, id, file!)).toBe(line("backupRestoredName"));
      expect(readFileSync(target, "utf8")).toBe(bytes!);
    }
  } finally { await sql.close(); }
}, 120_000);
