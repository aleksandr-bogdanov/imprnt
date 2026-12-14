import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decide, follow } from "../chat/questions.ts";
import { doneAll } from "../test-home.ts";
import { warnings } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import { keepsAll } from "./clash.ts";
import { vaultPath } from "../home.ts";
import { syncedCopies } from "./copies.ts";
import { said, syncRun } from "./run.ts";
import { clashed, commit, put, read, sh, syncRig, ZONE } from "./test-sync.ts";

afterEach(doneAll);

const SLOW = 120_000;

const shown = async (sql: Parameters<typeof warnings>[0]) => (await warnings(sql)).map((w) => `${said(w.what)} ${said(w.todo)}`);

test("[SY24] code refuses a merge that lost a number, an ID, a table row with or without its leading pipe, or a number's sign", () => {
  const ours = "# Car\n\nPlate KA-123, 40000 km.\n\n| part | due |\n| --- | --- |\n| oil | 2026 |\n\nwhat | cost\n--- | ---\ntyres | 300\n\nBalance -25.\n";
  const theirs = "# Car\n\nPlate KB-123, 40000 km.\n\n| part | due |\n| --- | --- |\n| oil | 2026 |\n| brakes | 2027 |\n\nwhat | cost\n--- | ---\ntyres | 300\nwipers | 20\n\nBalance -25.\n";
  const whole = "# Car\n\nPlate KA-123, now KB-123, 40000 km.\n\n| part | due |\n|---|---|\n| oil | 2026 |\n| brakes | 2027 |\n\n| what | cost |\n| --- | --- |\n| tyres | 300 |\n| wipers | 20 |\n\nBalance -25.\n";
  expect(keepsAll(ours, theirs, whole)).toBe(true);
  // A lost number: the mileage.
  expect(keepsAll(ours, theirs, whole.replace(", 40000 km", ""))).toBe(false);
  // A lost ID whose digits the other plate still holds.
  expect(keepsAll(ours, theirs, whole.replace("KA-123, now ", ""))).toBe(false);
  // A lost table row of a table with leading pipes, its numbers kept elsewhere.
  expect(keepsAll(ours, theirs, whole.replace("| brakes | 2027 |\n", "") + "Brakes by 2027.\n")).toBe(false);
  // A lost table row of a table without leading pipes, its number kept elsewhere.
  expect(keepsAll(ours, theirs, whole.replace("| wipers | 20 |\n", "") + "Wipers cost 20.\n")).toBe(false);
  // A flipped sign.
  expect(keepsAll(ours, theirs, whole.replace("Balance -25.", "Balance 25."))).toBe(false);
});

test("[SY24] code refuses a merge that flipped a fraction's sign, dropped it, lost an ID in another alphabet, or lost a row of a table in a quote or a list", () => {
  const same = (t: string, merged: string) => keepsAll(t, t, merged);
  expect(same("Dose -.5 ml.\n", "Dose -.5 ml.\n")).toBe(true);
  // A fraction written without its whole part keeps its sign.
  expect(same("Dose -.5 ml.\n", "Dose +.5 ml.\n")).toBe(false);
  expect(same("Rate +0,5.\n", "Rate 0,5.\n")).toBe(false);
  // An ID in letters beyond A to Z.
  expect(same("Plate MÜ-123.\n", "Plate MÜ-123.\n")).toBe(true);
  expect(same("Plate MÜ-123.\n", "Plate 123.\n")).toBe(false);
  // A table inside a block quote (GFM: a block quote holds blocks, a table among them).
  const quoted = "> | part | due |\n> | --- | --- |\n> | oil | 2026 |\n> | brakes | 2027 |\n";
  expect(same(quoted, quoted)).toBe(true);
  expect(same(quoted, quoted.replace("> | brakes | 2027 |\n", "") + "\nBrakes 2027.\n")).toBe(false);
  // A table inside a list item, its rows indented under the item.
  const listed = "- parts:\n\n  | part | due |\n  | --- | --- |\n  | oil | 2026 |\n  | brakes | 2027 |\n";
  expect(same(listed, listed)).toBe(true);
  expect(same(listed, listed.replace("  | brakes | 2027 |\n", "") + "\nBrakes 2027.\n")).toBe(false);
});

test("[SY24] code refuses a merge that lost a number written in another script's digits, or a row of a quoted table inside a numbered list item", () => {
  const same = (t: string, merged: string) => keepsAll(t, t, merged);
  // Digits of another script are digits too (Unicode, "Nd").
  expect(same("Dose \u0662\u0665 mg.\n", "Dose \u0662\u0665 mg.\n")).toBe(true);
  expect(same("Dose \u0662\u0665 mg.\n", "Dose unknown.\n")).toBe(false);
  // A table in a block quote inside a list item, four spaces in, its year kept in prose.
  const nested = "10. Parts:\n\n    > | part | due |\n    > | --- | --- |\n    > | oil | 2026 |\n    > | brakes | 2027 |\n";
  expect(same(nested, nested)).toBe(true);
  expect(same(nested, nested.replace("    > | brakes | 2027 |\n", "") + "\nBrakes 2027.\n")).toBe(false);
});

releaseTest("[SY24] a vault's own attributes never merge two versions of a note without the agent: only the index, tag list and review list keep both sides' lines by themselves", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  commit(r.vault(mara), ".gitattributes", "* -text\n*.md merge=union\n");
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n\nPlate KA-123.\n");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n\nPlate KA-124.\n");
  commit(r.vault(mara), ".imprnt/index.md", "# Index\n\n- people/mara-lind\n- life/car\n");
  commit(mine, "wiki/life/car.md", "# Car\n\nPlate KA-125.\n");
  commit(mine, ".imprnt/index.md", "# Index\n\n- people/mara-lind\n- life/garden\n");
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }] });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  expect(attic.t.engines.calls().length).toBe(1);
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-125, changed from KA-124.\n");
  expect(read(r.vault(mara), ".imprnt/index.md")).toBe("# Index\n\n- people/mara-lind\n- life/garden\n- life/car\n");
  expect(await r.h.sql`select 1 from questions where kind = 'sync-merge'`).toHaveLength(1);
}, SLOW);

releaseTest("[SY12][SY13] a note this machine changed and the other deleted stays, with a file beside it that says so; the sync stays stopped until a person keeps or deletes the note", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n\nPlate KA-123.\n");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  sh(r.vault(mara), "rm", "-q", "wiki/life/car.md");
  sh(r.vault(mara), "commit", "-q", "-m", "Deleted the car");
  commit(mine, "wiki/life/car.md", "# Car\n\nPlate KA-125.\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/car.other-machine.md"] });
  expect(read(mine, "wiki/life/car.md")).toBe("# Car\n\nPlate KA-125.\n");
  expect(read(mine, "wiki/life/car.other-machine.md")).toBe(line("syncDeletedThere") + "\n");
  expect(attic.t.engines.calls().length).toBe(0);
  // Nobody kept one yet: the next run stops there too, and nothing is sent.
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncTwoVersions" } });
  expect(read(r.vault(mara), "wiki/life/car.md")).toBeNull();
  // A person keeps the note: the next run sends it.
  rmSync(join(mine, "wiki/life/car.other-machine.md"));
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-125.\n");
  expect(read(r.vault(mara), "wiki/life/car.other-machine.md")).toBeNull();
}, SLOW);

releaseTest("[SY24] an agent's merge is offered for Undo only once it is sent to the main machine, never while another note stops the sync", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n\nPlate KA-123.\n");
  commit(r.vault(mara), "wiki/life/boat.md", "# Boat\n\nLength 7 m.\n");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n\nPlate KA-124.\n");
  commit(r.vault(mara), "wiki/life/boat.md", "# Boat\n\nLength 8 m.\n");
  commit(mine, "wiki/life/car.md", "# Car\n\nPlate KA-125.\n");
  commit(mine, "wiki/life/boat.md", "# Boat\n\nLength 9 m.\n");
  // The one answer merges the car note; for the boat note code refuses it, which lost both lengths.
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }] });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/boat.md"] });
  expect(attic.t.engines.calls().length).toBe(2);
  expect(sh(mine, "log", "-1", "--format=%s")).toBe("Merged two versions of Car\n");
  expect(await r.h.sql`select 1 from questions where kind = 'sync-merge'`).toEqual([]);
  // A person merges the boat note: the next run sends both, and only then is the car's merge offered, its commit on the main machine.
  put(mine, "wiki/life/boat.md", "# Boat\n\nLength 9 m, was 8 m.\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  const asked = await r.h.sql`select subject->>'commit' as commit from questions where kind = 'sync-merge'`;
  expect(asked).toHaveLength(1);
  expect(sh(r.vault(mara), "log", "-1", "--format=%s", asked[0].commit)).toBe("Merged two versions of Car\n");
}, SLOW);

releaseTest("[SY04][SY12] a binary file both copies changed keeps both versions, the other one beside it, stops the sync on that vault and names it; once one is left, the sync carries on", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const bytes = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, n]);
  put(r.vault(mara), "wiki/life/plan.png", "");
  writeFileSync(join(r.vault(mara), "wiki/life/plan.png"), bytes(1));
  sh(r.vault(mara), "add", "-A");
  sh(r.vault(mara), "commit", "-q", "-m", "plan");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  writeFileSync(join(r.vault(mara), "wiki/life/plan.png"), bytes(2));
  sh(r.vault(mara), "commit", "-qam", "theirs");
  writeFileSync(join(mine, "wiki/life/plan.png"), bytes(3));
  sh(mine, "commit", "-qam", "ours");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/plan.other-machine.png"] });
  expect([...await Bun.file(join(mine, "wiki/life/plan.png")).bytes()]).toEqual([...bytes(3)]);
  expect([...await Bun.file(join(mine, "wiki/life/plan.other-machine.png")).bytes()]).toEqual([...bytes(2)]);
  expect(attic.t.engines.calls().length).toBe(0);
  expect(sh(mine, "status", "--porcelain")).toBe("");
  // Nothing was sent: the main machine's version is its own.
  expect([...await Bun.file(join(r.vault(mara), "wiki/life/plan.png")).bytes()]).toEqual([...bytes(2)]);
  expect(await shown(r.h.sql)).toContain("Mara Lind's vault: two versions of plan.png Ask an agent on Attic to merge the two versions of plan.png in Mara Lind's vault. The next sync sends it.");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/plan.other-machine.png"] });
  // A person kept one: the next run sends it.
  rmSync(join(mine, "wiki/life/plan.other-machine.png"));
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  expect([...await Bun.file(join(r.vault(mara), "wiki/life/plan.png")).bytes()]).toEqual([...bytes(3)]);
}, SLOW);

releaseTest("[SY04] the other machine's version of a binary file never takes the place of a file there already: it gets the next free name, and the sync waits on that one", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const bytes = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, n]);
  put(r.vault(mara), "wiki/life/plan.png", "");
  writeFileSync(join(r.vault(mara), "wiki/life/plan.png"), bytes(1));
  sh(r.vault(mara), "add", "-A");
  sh(r.vault(mara), "commit", "-q", "-m", "plan");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  // A file of a person's own already has the first such name.
  commit(mine, "wiki/life/plan.other-machine.png", "kept by Mara\n");
  writeFileSync(join(r.vault(mara), "wiki/life/plan.png"), bytes(2));
  sh(r.vault(mara), "commit", "-qam", "theirs");
  writeFileSync(join(mine, "wiki/life/plan.png"), bytes(3));
  sh(mine, "commit", "-qam", "ours");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/plan.other-machine-2.png"] });
  expect(read(mine, "wiki/life/plan.other-machine.png")).toBe("kept by Mara\n");
  expect([...await Bun.file(join(mine, "wiki/life/plan.other-machine-2.png")).bytes()]).toEqual([...bytes(2)]);
  rmSync(join(mine, "wiki/life/plan.other-machine-2.png"));
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  expect(read(r.vault(mara), "wiki/life/plan.other-machine.png")).toBe("kept by Mara\n");
}, SLOW);

test("[SY11] the index keeps both sides' lines even where the vault's own attributes say not to merge it", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  commit(r.vault(mara), ".gitattributes", "* -text\n/.imprnt/index.md -merge\n");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  commit(mine, ".imprnt/index.md", "# Index\n\n- people/mara-lind\n- life/garden\n");
  commit(r.vault(mara), ".imprnt/index.md", "# Index\n\n- people/mara-lind\n- life/car\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", taken: 1 });
  for (const v of [mine, r.vault(mara)]) expect(read(v, ".imprnt/index.md")).toBe("# Index\n\n- people/mara-lind\n- life/garden\n- life/car\n");
  // Nothing of it is written into the vault's own files.
  expect(read(mine, ".gitattributes")).toBe("* -text\n/.imprnt/index.md -merge\n");
  expect(existsSync(join(mine, ".git", "info", "attributes"))).toBe(false);
}, SLOW);

test("[SY11] when two copies changed the review list, both sides' lines are kept whole, with no clash", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  commit(r.vault(mara), ".imprnt/review.md", "# Review\n\n- people/mara-lind\n");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  commit(mine, ".imprnt/review.md", "# Review\n\n- people/mara-lind\n- life/garden: no source\n");
  commit(r.vault(mara), ".imprnt/review.md", "# Review\n\n- people/mara-lind\n- life/car: no link\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", taken: 1 });
  for (const v of [mine, r.vault(mara)]) expect(read(v, ".imprnt/review.md")).toBe("# Review\n\n- people/mara-lind\n- life/garden: no source\n- life/car: no link\n");
  expect(attic.t.engines.calls().length).toBe(0);
  expect(await r.h.sql`select 1 from questions`).toEqual([]);
}, SLOW);

releaseTest("[SY04] the merge runs with the vault to itself: while another writer holds it, nothing is merged or written there, and the next run merges", async () => {
  const { r, mara, attic, mine } = await clashed();
  const lock = join(mine, ".git", "imprnt.lock");
  writeFileSync(lock, String(process.pid));
  const head = sh(mine, "rev-parse", "HEAD");
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }] });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "skipped" });
  expect(sh(mine, "rev-parse", "HEAD")).toBe(head);
  expect(read(mine, "wiki/life/car.md")).toBe("# Car\n\nPlate KA-125.\n");
  expect(sh(mine, "status", "--porcelain")).toBe("");
  expect(attic.t.engines.calls().length).toBe(0);
  rmSync(lock);
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-125, changed from KA-124.\n");
}, SLOW);

releaseTest("[SY24][SY04] the agent's merge is written only with the vault to itself; while another holds it, nothing is written and the next run asks again", async () => {
  const { r, mara, attic, mine } = await clashed();
  const flag = join(attic.t.root, "go");
  attic.t.engines.script({ steps: [{ wait: flag }] });
  const running = syncRun(attic.deps);
  for (let i = 0; i < 300 && !attic.t.engines.calls().length; i++) await Bun.sleep(20);
  // Another writer takes the vault while the agent merges, as Core does for each of its writes.
  const lock = join(mine, ".git", "imprnt.lock");
  writeFileSync(lock, String(process.pid));
  writeFileSync(flag, JSON.stringify([{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }]));
  expect((await running).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/car.md"] });
  const note = read(mine, "wiki/life/car.md")!;
  expect(note).toContain("Plate KA-124.");
  expect(note).toContain("Plate KA-125.");
  expect(read(lock, "")).toBe(String(process.pid));
  rmSync(lock);
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }] });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  expect(attic.t.engines.calls().length).toBe(2);
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-125, changed from KA-124.\n");
}, SLOW);

releaseTest("[SY24][SY04] Undo names the agent's own merge commit, read while the vault is still held, never a commit another writer made after it", async () => {
  const { attic, mine, r } = await clashed();
  const git = Bun.which("git")!;
  // Another writer that respects the vault's hold commits the moment the hold is gone after the agent's merge.
  rmSync(join(attic.t.bin, "git"), { force: true });
  writeFileSync(join(attic.t.bin, "git"), [
    "#!/bin/sh",
    `case "$*" in *"Merged two versions"*) : > '${mine}/.git/merged.flag' ;; esac`,
    `if [ "$1 $2" = "rev-parse HEAD" ] && [ -e '${mine}/.git/merged.flag' ] && [ ! -e '${mine}/.git/imprnt.lock' ]; then`,
    `  rm -f '${mine}/.git/merged.flag'; '${git}' -C '${mine}' commit -q --allow-empty -m "Another writer"`,
    "fi",
    `exec '${git}' "$@"`,
  ].join("\n") + "\n", { mode: 0o755 });
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }] });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  const [q] = await r.h.sql`select subject->>'commit' as commit from questions where kind = 'sync-merge'`;
  expect(sh(mine, "log", "-1", "--format=%s", q.commit)).toBe("Merged two versions of Car\n");
}, SLOW);

releaseTest("[SY24][SY04] a note changed while the agent merges it is never overwritten by the merge", async () => {
  const { r, mara, attic, mine } = await clashed();
  const flag = join(attic.t.root, "go");
  attic.t.engines.script({ steps: [{ wait: flag }] });
  const running = syncRun(attic.deps);
  for (let i = 0; i < 300 && !attic.t.engines.calls().length; i++) await Bun.sleep(20);
  expect(attic.t.engines.calls().length).toBe(1);
  // A person's agent writes the note meanwhile, with one version.
  put(mine, "wiki/life/car.md", "# Car\n\nPlate KA-126, the new one.\n");
  writeFileSync(flag, JSON.stringify([{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }]));
  expect((await running).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/car.md"] });
  expect(read(mine, "wiki/life/car.md")).toBe("# Car\n\nPlate KA-126, the new one.\n");
  // The note holds one version now: the next run sends the person's.
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-126, the new one.\n");
}, SLOW);

test("[SY12] an answer that is not a merge in the agreed shape is no merge: both versions stay and the sync stops on the vault", async () => {
  const { r, mara, attic, mine } = await clashed("# Car\n\nGrey.\n", "# Car\n\nRed.\n", "# Car\n\nBlue.\n");
  attic.t.engines.script({ steps: [{ text: "I cannot merge these versions." }] });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/car.md"] });
  const note = read(mine, "wiki/life/car.md")!;
  expect(note).toContain("Red.");
  expect(note).toContain("Blue.");
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nRed.\n");
  // An answer saying it cannot is that too, and the next run asks no agent.
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/car.md"] });
  expect(attic.t.engines.calls().length).toBe(1);
}, SLOW);

releaseTest("[SY24] the merge is a job of the person's General through the gate every engine run passes: a held plan holds it, and the next run asks once the hold is gone", async () => {
  const { r, mara, attic } = await clashed();
  const resets = new Date(r.h.t.clock.now().getTime() + 60 * 60_000);
  await r.h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${resets}, ${r.h.t.clock.now()})`;
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }] });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/car.md"] });
  expect(attic.t.engines.calls().length).toBe(0);
  r.h.t.clock.advance(61 * 60_000);
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  expect(attic.t.engines.calls().length).toBe(1);
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-125, changed from KA-124.\n");
  const jobs = await r.h.sql`select j.kind, j.machine, j.stopped_at, c.person, c.general from jobs j join chats c on c.id = j.chat`;
  expect(jobs.map((j: { kind: string; machine: string; person: number; general: boolean; stopped_at: Date | null }) => [j.kind, j.machine, Number(j.person), j.general, j.stopped_at !== null])).toEqual([["merge", "attic", mara, true, true]]);
}, SLOW);

releaseTest("[SY24][SY04] Undo never goes into a copy with a change half done or one whose settings name a program: it says it could not, and leaves it as it is", async () => {
  const { r, mara, attic } = await clashed();
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }] });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  const [q] = await r.h.sql`select * from questions where kind = 'sync-merge'`;
  const deps = { sql: r.h.sql, settingsFile: r.h.t.home.settings, clock: r.h.t.clock };
  const main = r.vault(mara);
  const head = sh(main, "rev-parse", "HEAD");
  // A revert someone left half done.
  writeFileSync(join(main, ".git", "REVERT_HEAD"), head);
  const o = await decide(deps, Number(q.id), Number(q.version), 0, mara, r.h.t.clock.now());
  if (o.decided) await follow(deps, o.row);
  expect((await r.h.sql`select state from questions where id = ${q.id}`)[0].state).toBe("failed");
  expect(existsSync(join(main, ".git", "REVERT_HEAD"))).toBe(true);
  expect(sh(main, "rev-parse", "HEAD")).toBe(head);
  rmSync(join(main, ".git", "REVERT_HEAD"));
  // A copy whose settings name a program: Undo runs nothing in it.
  const ran = join(r.h.t.root, "ran");
  const monitor = join(r.h.t.root, "monitor.sh");
  writeFileSync(monitor, `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
  sh(main, "config", "core.fsmonitor", monitor);
  await r.h.sql`update questions set state = 'open', done_at = null, decided_at = null where id = ${q.id}`;
  const again = await decide(deps, Number(q.id), Number((await r.h.sql`select version from questions where id = ${q.id}`)[0].version), 0, mara, r.h.t.clock.now());
  if (again.decided) await follow(deps, again.row);
  expect((await r.h.sql`select state from questions where id = ${q.id}`)[0].state).toBe("failed");
  expect(existsSync(ran)).toBe(false);
  expect(sh(main, "rev-parse", "HEAD")).toBe(head);
}, SLOW);

releaseTest("[SY24] Undo of a merge of a shared note, asked of every person: a press that could not revert stops no other person's, the first that does reverts it once, and every press after it finds it done", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true);
  const sam = await r.person("Sam Okafor", "222", true);
  await r.person("Lee Brandt", "333", true);
  await syncRun(r.main);
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  commit(join(r.vault(mara), ZONE), "house/boiler.md", "# Boiler\n\nServiced in 2027.\n");
  commit(join(vaultPath(attic.t.home, sam), ZONE), "house/boiler.md", "# Boiler\n\nServiced in 2028.\n");
  await syncRun(r.main);
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Boiler\n\nServiced in 2028, after 2027.\n" }] });
  await syncRun(attic.deps);
  await syncRun(r.main);
  const qs = await r.h.sql`select q.id, q.version, c.person from questions q join chats c on c.id = q.chat where q.kind = 'sync-merge' order by c.person`;
  expect(qs.length).toBe(3);
  const deps = { sql: r.h.sql, settingsFile: r.h.t.home.settings, clock: r.h.t.clock };
  const press = async (q: { id: number; version: number; person: number }) => {
    const o = await decide(deps, Number(q.id), Number(q.version), 0, Number(q.person), r.h.t.clock.now());
    if (o.decided) await follow(deps, o.row);
  };
  const zone = join(r.vault(sam), ZONE);
  const reverts = () => sh(zone, "log", "--format=%s").split("\n").filter((l) => l.startsWith("Revert")).length;
  // Mara presses while a revert is half done in the copy: hers cannot revert.
  writeFileSync(join(zone, ".git", "REVERT_HEAD"), sh(zone, "rev-parse", "HEAD"));
  await press(qs[0]);
  expect(reverts()).toBe(0);
  rmSync(join(zone, ".git", "REVERT_HEAD"));
  // Sam's press reverts it, once.
  await press(qs[1]);
  expect(reverts()).toBe(1);
  const note = read(zone, "house/boiler.md")!;
  expect(note).toContain("Serviced in 2027.");
  expect(note).toContain("Serviced in 2028.");
  // A person merges the note again; Lee's press, after it, finds the Undo done and changes nothing.
  commit(zone, "house/boiler.md", "# Boiler\n\nServiced in 2027 and in 2028.\n");
  await press(qs[2]);
  expect(reverts()).toBe(1);
  expect(read(zone, "house/boiler.md")).toBe("# Boiler\n\nServiced in 2027 and in 2028.\n");
  expect((await r.h.sql`select state from questions where kind = 'sync-merge' order by id`).map((q: { state: string }) => q.state)).toEqual(["failed", "approved", "approved"]);
}, SLOW);
