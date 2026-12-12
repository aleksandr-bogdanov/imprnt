import { permissions } from "../test-permissions.ts";
import { spawnSync } from "node:child_process";
import { expect, test } from "bun:test";
import { closeSync, openSync, ftruncateSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { harvestAdd, newNoteItem } from "../harvest/calls.ts";
import { finish } from "../harvest/finish.ts";
import { start } from "../harvest/start.ts";
import { endRun, startRun } from "../maintenance/run.ts";
import { MARA, note, NOW, plain, testVault } from "../save/test-vault.ts";
import { gitOut, refusal } from "../test-scratch.ts";
import { vaultBytes } from "./test-bytes.ts";
import { branchesDir } from "./branch.ts";
import { writeVault } from "./write.ts";

const reason = (path: string) => `${path} cannot be read. Restore read permissions and try again`;
const closed = (vault: string) => {
  expect(gitOut(vault, "branch", "--list", "imprnt-*").trim()).toBe("");
  expect(gitOut(vault, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  expect(existsSync(join(vault, ".git/imprnt.lock"))).toBe(false);
};
const retry = (vault: string) => {
  const h = start(vault, { now: NOW });
  expect(h.status).toBe("started");
  if (h.status !== "started") throw new Error(h.text);
  expect(finish(h.harvest, { now: NOW }).status).toBe("saved");
  expect(endRun(startRun(vault, { now: NOW }).run, { now: NOW }).status).toBe("done");
  closed(vault);
};

for (const harvest of [true, false]) test.skipIf(process.getuid?.() === 0)(`[HV21][HV22][VU30] an unreadable folder in the ${harvest ? "harvest" : "Maintenance"} working copy preserves the refusal and is removed`, () => {
  const t = testVault(), path = "wiki/life", original = "files/original.pdf";
  let locked = "";
  try {
    writeVault(t.vault, [
      { path: original, bytes: "Original bytes." },
      { path: `${path}/headings.md`, bytes: plain("Headings", `${MARA} [[${original}]]\n\n# Details\nKeep these details.`) },
    ], "Original and note");
    const h = harvest ? start(t.vault, { now: NOW }) : null;
    if (h && h.status !== "started") throw new Error(h.text);
    const r = harvest ? null : startRun(t.vault, { now: NOW });
    const id = h?.status === "started" ? h.harvest.id : r!.run.id;
    const copy = join(branchesDir(t.vault), id), tree = join(copy, "tree");
    const before = vaultBytes(t.vault), head = t.head(), mode = statSync(join(t.vault, original)).mode;
    expect(statSync(join(tree, original)).ino).toBe(statSync(join(t.vault, original)).ino);
    locked = join(tree, path);
    mkdirSync(join(locked, "nested"));
    permissions(join(locked, "nested"), 0o000);
    permissions(locked, 0o000);
    const result = h?.status === "started" ? finish(h.harvest, { now: NOW }) : endRun(r!.run, { now: NOW });
    expect(result.status).toBe("failed");
    if (result.status !== "failed") throw new Error(result.text);
    expect(result.reasons).toEqual([reason(path)]);
    expect(existsSync(copy)).toBe(false);
    expect(t.head()).toBe(head);
    expect(vaultBytes(t.vault)).toEqual(before);
    expect(statSync(join(t.vault, original)).mode).toBe(mode);
    closed(t.vault);
    retry(t.vault);
  } finally {
    if (locked && existsSync(locked)) {
      permissions(locked, 0o755);
      if (existsSync(join(locked, "nested"))) permissions(join(locked, "nested"), 0o755);
    }
    t.s.done();
  }
});

for (const during of [false, true]) test.skipIf(process.getuid?.() === 0)(`[HV21][HV22][HV33][DC26] a document harvest refuses an unreadable destination ${during ? "at finish" : "at start"}`, () => {
  const t = testVault(), path = "files/2026/11";
  const folder = join(t.vault, path);
  mkdirSync(folder, { recursive: true });
  const before = vaultBytes(t.vault), head = t.head();
  try {
    const h = during ? start(t.vault, { now: NOW }) : null;
    permissions(folder, 0o000);
    let result;
    if (h?.status === "started") {
      const added = harvestAdd(h.harvest, () => ({ rulesRead: h.rulesStamp, now: NOW, parts: [{ file: Buffer.from("new original"), ext: ".pdf", document: "yes", area: "life", card: note({ type: "document", summary: "Receipt.", tags: ["papers"], owner: MARA, issuer: "City of Lindau", issued: "2024-03-01" }, "Receipt", `Receipt for ${MARA}.`) }] }), [newNoteItem("Receipt")]);
      expect(added.status).toBe("saved");
      result = finish(h.harvest, { now: NOW });
    } else result = start(t.vault, { now: NOW });
    expect(result.status).toBe("failed");
    if (result.status !== "failed") throw new Error(result.text);
    expect(result.reasons).toEqual([reason(path)]);
    expect(result.text).not.toContain("\n");
    expect(t.head()).toBe(head);
    expect(() => readdirSync(folder)).toThrow();
    closed(t.vault);
    permissions(folder, 0o755);
    expect(vaultBytes(t.vault)).toEqual(before);
    retry(t.vault);
  } finally { permissions(folder, 0o755); t.s.done(); }
});

for (const path of ["raw/texts/attic.md", "stray/record.txt", ".imprnt/index.md"]) test.skipIf(process.getuid?.() === 0)(`[HV21][VU30] both writers refuse an unreadable vault file at start: ${path}`, () => {
  const t = testVault();
  mkdirSync(dirname(join(t.vault, path)), { recursive: true });
  writeFileSync(join(t.vault, path), "Unreadable content.\n");
  const before = vaultBytes(t.vault), head = t.head();
  permissions(join(t.vault, path), 0o000);
  try {
    const h = start(t.vault, { now: NOW });
    expect(h.status).toBe("failed");
    if (h.status !== "failed") throw new Error(h.text);
    expect(h.reasons).toEqual([reason(path)]);
    const error = refusal(() => startRun(t.vault, { now: NOW }));
    expect(error.code).toBe("VAULT_UNREADABLE");
    expect(error.message).toBe(reason(path));
    expect(t.head()).toBe(head);
    closed(t.vault);
    permissions(join(t.vault, path), 0o644);
    expect(vaultBytes(t.vault)).toEqual(before);
    retry(t.vault);
  } finally { permissions(join(t.vault, path), 0o644); t.s.done(); }
});

for (const during of [false, true]) test.skipIf(process.getuid?.() === 0)(`[HV21][VU30] an unreadable control folder refuses both writers ${during ? "at finish" : "at start"}`, () => {
  const t = testVault(), path = ".imprnt", full = join(t.vault, path);
  const h = during ? start(t.vault, { now: NOW }) : null;
  const r = during ? startRun(t.vault, { now: NOW }) : null;
  const before = vaultBytes(t.vault), head = t.head();
  permissions(full, 0o000);
  try {
    const result = h?.status === "started" ? finish(h.harvest, { now: NOW }) : start(t.vault, { now: NOW });
    expect(result.status).toBe("failed");
    if (result.status !== "failed") throw new Error(result.text);
    expect(result.reasons).toEqual([reason(path)]);
    if (r) {
      const end = endRun(r.run, { now: NOW });
      expect(end.status).toBe("failed");
      if (end.status !== "failed") throw new Error(end.text);
      expect(end.reasons).toEqual([reason(path)]);
    } else expect(refusal(() => startRun(t.vault, { now: NOW })).message).toBe(reason(path));
    expect(t.head()).toBe(head);
    closed(t.vault);
    permissions(full, 0o755);
    expect(vaultBytes(t.vault)).toEqual(before);
    retry(t.vault);
  } finally { permissions(full, 0o755); t.s.done(); }
});

test("[HV21][VU30] Node writers accept a readable original of two GiB without loading it", () => {
  const t = testVault();
  try {
    mkdirSync(join(t.vault, "files"), { recursive: true });
    const full = join(t.vault, "files/large.mp4");
    const fd = openSync(full, "w");
    try { ftruncateSync(fd, 2 ** 31); } finally { closeSync(fd); }
    const entry = join(t.s.root, "large.ts"), bundle = join(t.s.root, "large.mjs");
    writeFileSync(entry, `import { start } from ${JSON.stringify(join(import.meta.dir, "../harvest/start.ts"))};
import { finish } from ${JSON.stringify(join(import.meta.dir, "../harvest/finish.ts"))};
import { startRun, endRun } from ${JSON.stringify(join(import.meta.dir, "../maintenance/run.ts"))};
const vault = process.argv[2];
const h = start(vault);
if (h.status !== "started") throw new Error(h.text);
if (finish(h.harvest).status !== "saved") throw new Error("Harvest failed");
if (endRun(startRun(vault).run).status !== "done") throw new Error("Maintenance failed");
console.log("saved and done");`);
    const build = spawnSync(process.execPath, ["build", entry, "--target=node", `--outfile=${bundle}`], { encoding: "utf8" });
    expect(build.status).toBe(0);
    const run = spawnSync("node", [bundle, t.vault], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout.trim()).toBe("saved and done");
    expect(statSync(full).size).toBe(2 ** 31);
  } finally { t.s.done(); }
});
