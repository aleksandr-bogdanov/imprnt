import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { syncedCopies } from "../sync/copies.ts";
import { syncRun } from "../sync/run.ts";
import { ZONE } from "../sync/test-sync.ts";
import { copyNow } from "./copy.ts";
import { readRecovery } from "./keys.ts";
import { backupTick } from "./loop.ts";
import { backupRig, openSealedFile, restoreInto, snapshotsAt } from "./test-backup.ts";

afterEach(doneAll);

releaseTest("[BK02][BK37] every person's shared binaries survive daily and full copies, including a chats-only machine with no unsent note commits", async () => {
  const r = await backupRig();
  const people = [await r.person("Mara Lind", "4242", true), await r.person("Ivo Reed", "4343", true)];
  await syncRun(r.main);
  const attic = await r.addedBackup("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  await backupTick(attic.deps, { lastProbe: 0 });
  for (const d of [r.deps, attic.deps]) {
    const files = people.map((p) => join(d.home.people, String(p), "vault", ZONE, "_files", "plan.png"));
    for (const [i, file] of files.entries()) {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, `${d.machine} plan ${i}`);
    }
    expect(await copyNow(d)).toMatchObject({ daily: "ok", full: "ok" });
    const snapshot = snapshotsAt(r.deps, r.dest, "notes", d.machine).at(-1)!;
    const back = restoreInto(r.deps, r.dest, "notes", snapshot.id, r.h.t.root);
    const full = join(r.dest, "imprnt-hub-backup", "full", d.machine, "notes");
    const key = readRecovery(r.h.t.home)!.match(/^notes key: (\S+)$/m)![1]!;
    for (const [i, file] of files.entries()) {
      expect(readFileSync(join(back, file.slice(1)), "utf8")).toBe(`${d.machine} plan ${i}`);
      const opened = await openSealedFile(key, join(full, readdirSync(full)[0]!), ["-x", "-O", "-f", "-", file.slice(1)]);
      expect(opened.codes).toEqual([0, 0]);
      expect(opened.out).toBe(`${d.machine} plan ${i}`);
    }
  }
}, 240_000);
