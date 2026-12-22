import { machineHeaders } from "../machines/request.ts";
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { homeAt, machineLogin } from "../home.ts";
import { copyNow } from "./copy.ts";
import { removeOld } from "./keep.ts";
import { backupTick } from "./loop.ts";
import { parseRecovery, recoveryProof, readRecovery, writeRecovery } from "./keys.ts";
import { restoreWhole } from "./restore.ts";
import { backupRig, pausing } from "./test-backup.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);
const SLOW = 240_000;

async function added(kind: "daily" | "full") {
  const r = await backupRig({ listen: "127.0.0.1" });
  await r.h.sql`update machines set address = '127.0.0.1' where kind = 'main'`;
  setting(r.h, { backupDaily: kind === "daily" ? "on" : "off", backupFull: kind === "full" ? "on" : "off" });
  const attic = await r.addedBackup("attic");
  await r.h.sql`update machines set login = ${machineLogin("attic")} where machine = 'attic'`;
  await backupTick(attic.deps, { lastProbe: 0 });
  mkdirSync(join(attic.t.home.files, "9"), { recursive: true });
  writeFileSync(join(attic.t.home.files, "9", "note.txt"), "an archived attachment\n");
  expect(await copyNow(attic.deps)).toMatchObject({ [kind]: "ok" });
  await writeRecovery(r.h.t.home, r.h.sql);
  const home = homeAt(join(attic.t.root, "replacement"));
  mkdirSync(home.root);
  const whole = { home, programs: attic.t.programs, machine: "attic", clock: r.h.t.clock,
    recovery: readRecovery(r.h.t.home)!, address: "127.0.0.1", services: attic.t.services };
  return { r, attic, whole };
}

for (const kind of ["full", "daily"] as const)
test(`[BK33][BK26] stopping the main Board cancels an added-machine ${kind} archive read`, async () => {
  const { r, attic, whole } = await added(kind);
  const before = (await r.h.sql`select * from machines where machine = 'attic'`)[0];
  const paused = pausing(attic.t, kind === "full" ? "rclone" : "restic", kind === "full" ? "copyto" : "check");
  const recovery = restoreWhole(whole);
  try {
    for (let i = 0; i < 400 && !paused.reached(); i++) await Bun.sleep(25);
    expect(paused.reached()).toBe(true);
    expect(await removeOld(r.deps)).toBe("waiting");
    await r.board.stop();
    // The paused reader must end on loss of protection, without needing its archive operation released.
    const result = await Promise.race([recovery, Bun.sleep(5000).then(() => "still reading")]);
    expect(result).toMatchObject({ ok: false, step: line("restoreStepHousehold") });
    expect((await r.h.sql`select * from machines where machine = 'attic'`)[0]).toEqual(before);
    expect((await r.h.sql`select bad from backup_copies where machine = 'attic'`).every((c: { bad: boolean }) => !c.bad)).toBe(true);
    expect(existsSync(join(whole.home.files, "9", "note.txt"))).toBe(false);
    expect(readdirSync(join(whole.home.root, "backup/tmp"))).toEqual([]);
    expect(await removeOld(r.deps)).toBe("ok");
  } finally { paused.go(); await recovery; }
}, SLOW);

for (const outcome of ["exhausted", "scratch", "extraction"] as const)
test(`[BK26][BK34] an added-machine read records its bad copy before ${outcome} refusal without rejoining`, async () => {
  const { r, attic, whole } = await added("full");
  if (outcome !== "exhausted") {
    r.h.t.clock.advance(86_400_000);
    expect(await copyNow(attic.deps, { manual: true })).toMatchObject({ full: "ok" });
  }
  const copies = await r.h.sql`select c.id, c.ref, t.remote from backup_copies c join backup_destinations t on t.id = c.destination
    where c.machine = 'attic' and c.kind = 'full' order by c.run desc`;
  const broken = copies[0]!;
  const folder = join(r.dest, "imprnt-hub-backup", "full", "attic", "chats");
  writeFileSync(join(folder, broken.ref.split("/").at(-1)!), "unreadable sealed copy");
  const before = (await r.h.sql`select * from machines where machine = 'attic'`)[0];
  let scratchChecks = 0;
  const result = await restoreWhole({ ...whole, freeSpace: (dir) => {
    if (dir === whole.home.root) return outcome === "extraction" ? 0 : Number.MAX_SAFE_INTEGER;
    // Preflight and the broken candidate fit; a later candidate's scratch check may refuse.
    return outcome === "scratch" && ++scratchChecks >= 3 ? 0 : Number.MAX_SAFE_INTEGER;
  } });
  expect(result).toMatchObject({ ok: false });
  if (!result.ok && outcome !== "exhausted") expect(result.reason).toMatch(lineLike("backupNoSpace"));
  expect((await r.h.sql`select bad from backup_copies where id = ${broken.id}`)[0].bad).toBe(true);
  if (copies[1]) expect((await r.h.sql`select bad from backup_copies where id = ${copies[1].id}`)[0].bad).toBe(false);
  expect((await r.h.sql`select * from machines where machine = 'attic'`)[0]).toEqual(before);
  expect(existsSync(join(whole.home.passwords, machineLogin("attic")))).toBe(false);
  expect(existsSync(join(whole.home.files, "9", "note.txt"))).toBe(false);
  expect(await removeOld(r.deps)).toBe("ok");
}, SLOW);

test("[BK26] recovery proof can report unreadable copies only for its own added machine", async () => {
  const { r, whole } = await added("full");
  expect(await copyNow(r.deps)).toMatchObject({ full: "ok" });
  const copies = await r.h.sql`select c.ref, t.remote from backup_copies c join backup_destinations t on t.id = c.destination`;
  const report = async (proof: string, unread: unknown) => {
    const response = await fetch(`http://127.0.0.1:${r.board.port}/backup/reading`, {
      method: "POST", headers: machineHeaders({ machine: "attic", proof, unread }),
      body: JSON.stringify({ machine: "attic", proof, unread }),
    });
    await response.text();
    return response.status;
  };
  const proof = recoveryProof(parseRecovery(whole.recovery)!.keys, "attic");
  expect(await report("invalid", copies)).toBe(404);
  expect(await report(proof, [{ remote: 1, ref: "invalid" }])).toBe(404);
  expect((await r.h.sql`select 1 from backup_copies where bad`).length).toBe(0);
  expect(await report(proof, copies)).toBe(200);
  expect((await r.h.sql`select machine, bad from backup_copies`).every((c: { machine: string; bad: boolean }) => c.bad === (c.machine === "attic"))).toBe(true);
}, SLOW);
