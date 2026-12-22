import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { testBoard } from "../board/test-board.ts";
import { line } from "../text/catalog.ts";
import { SETTING_KEYS, SETTINGS } from "../settings/settings.ts";
import { copyNow, rclone } from "./copy.ts";
import { addSections, keysOf, needed, parseRecovery, readRecovery, recoveryText, sections } from "./keys.ts";
import { destinationList, setUp } from "./destinations.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import { askNow } from "./loop.ts";
import { checkArchives, removeOld } from "./keep.ts";
import { backupTick } from "./loop.ts";
import { backupRig, localRemote, refusing, snapshotsAt, toolInstaller, withTools, type BackupRig } from "./test-backup.ts";
import type { Runner } from "../runner.ts";
import { warnings } from "../store/store.ts";
import { said } from "../text/said.ts";

afterEach(doneAll);

const SLOW = 180_000;
const versionOf = (html: string) => html.match(/action="\/backup\/settings#settings"><input type="hidden" name="version" value="([^"]+)"/)![1]!;
/** Each request on a connection of its own: a test's long work between two requests outlasts the Board's idle time. */
const CLOSE = { connection: "close" };
const tick = (r: BackupRig, deps = r.deps) => backupTick(deps, { lastProbe: 0 });

/**
 * rclone's own authorize for Yandex Disk, standing in for the one step that needs Yandex (rclone docs, "Remote Setup"):
 * it listens on the machine itself, prints its link, sends a browser on to Yandex from it, and once the address
 * Yandex sends the browser back to reaches it, prints the token and ends. It never ends before that.
 */
function fakeAuthorize(r: BackupRig): void {
  const real = Bun.which("rclone", { PATH: process.env.PATH })!;
  const script = join(r.h.t.root, "authorize.ts");
  writeFileSync(script, `
const state = "test-state";
let done: (code: string) => void = () => {};
const got = new Promise<string>((resolve) => { done = resolve; });
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
  const u = new URL(req.url);
  if (u.pathname === "/auth") return Response.redirect("https://oauth.yandex.example/authorize?state=" + u.searchParams.get("state"), 302);
  if (u.searchParams.get("state") === state && u.searchParams.get("code")) { done(u.searchParams.get("code")!); return new Response("Success"); }
  return new Response("bad", { status: 400 });
} });
console.error("NOTICE: If your browser doesn't open automatically go to the following link: http://127.0.0.1:" + server.port + "/auth?state=" + state);
console.error("NOTICE: Log in and authorize rclone for access");
const code = await got;
// Its answer to the browser goes out before it ends, as rclone's own does.
await Bun.sleep(200);
console.log("Paste the following into your remote machine --->");
console.log(JSON.stringify({ access_token: "ya-" + code, token_type: "OAuth" }));
console.log("<---End paste");
server.stop();
process.exit(0);
`);
  rmSync(join(r.h.t.bin, "rclone"));
  writeFileSync(join(r.h.t.bin, "rclone"), `#!/bin/sh\nif [ "$1" = authorize ]; then exec '${process.execPath}' '${script}'; fi\nexec '${real}' "$@"\n`, { mode: 0o755 });
}

/** The attempt a failed work's Retry on the page names, or null when the page shows none. */
const attemptOn = (html: string, machine: string, work: string) => html.match(new RegExp(`name="machine" value="${machine}"><input type="hidden" name="work" value="${work}"><input type="hidden" name="attempt" value="([^"]+)"`))?.[1] ?? null;

/** Asks the page until `ok` holds of it, a step at a time; what it showed last. */
async function pageUntil(r: BackupRig, ok: (text: string, html: string) => boolean): Promise<{ text: string; html: string }> {
  let page = await r.board.get("/backup", CLOSE);
  for (let i = 0; i < 200 && !ok(page.text, page.html); i++) { await Bun.sleep(50); page = await r.board.get("/backup", CLOSE); }
  return page;
}

async function yandexDone(r: BackupRig, address: string) {
  const page = await r.board.get("/backup", CLOSE);
  const signin = page.html.match(/name="signin" value="([^"]+)"/)?.[1] ?? "";
  return await r.board.post("/backup/yandex-done", { address, signin }, CLOSE);
}

test("[BK18] the destination is picked from a list of the Hub's own remotes and Yandex Disk, nothing typed; Yandex signs in from a browser on any machine through the Board", async () => {
  const r = await backupRig({ setUp: false });
  // A person's own rclone config is never read.
  mkdirSync(join(r.h.t.fakeHome, ".config", "rclone"), { recursive: true });
  writeFileSync(join(r.h.t.fakeHome, ".config", "rclone", "rclone.conf"), "[personal]\ntype = local\n");
  const page = await r.board.get("/backup", CLOSE);
  expect(page.text).toContain("No backups set up yet.");
  expect(page.html).toContain(`name="destination" value="testdest"`);
  expect(page.html).not.toContain("personal");
  expect(page.html).not.toMatch(/<input[^>]*type="text"/);
  expect((await r.board.post("/backup/setup", { destination: "personal" }, CLOSE)).text).toContain("That location is not in the list.");
  let wrongHits = 0;
  const wrong = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { wrongHits++; return new Response("wrong"); } });
  onDone(async () => { await wrong.stop(true); });
  fakeAuthorize(r);
  expect(page.text).toContain(line("backupYandexStart"));
  await r.board.post("/backup/yandex", {}, CLOSE);
  const waiting = await pageUntil(r, (_t, html) => html.includes(`href="/backup/yandex/auth"`));
  expect(waiting.html).toContain(`<a href="/backup/yandex/auth">${line("backupYandexOpen")}</a>`);
  // The link works from another machine's browser: the Board asks rclone on its own machine and sends the browser on.
  const sent = await fetch(`http://127.0.0.1:${r.board.port}/backup/yandex/auth`, { redirect: "manual", headers: { "sec-fetch-site": "none" } });
  expect([sent.status, sent.headers.get("location")]).toEqual([302, "https://oauth.yandex.example/authorize?state=test-state"]);
  // Yandex sends that browser back to an address on its own machine, which reaches nothing; the Board hands it on.
  expect((await yandexDone(r, `http://127.0.0.1:${wrong.port}/?state=test-state&code=from-yandex`)).text).toContain(line("backupYandexSent"));
  expect(wrongHits).toBe(0);
  const shown = await pageUntil(r, (text) => text.includes(line("backupYandexDone")));
  expect(shown.text).toContain("Yandex Disk is connected. Choose it to start using it.");
  expect(shown.html).toContain(`name="destination" value="yandex"`);
  expect(readFileSync(join(r.h.t.home.root, "backup", "rclone.conf"), "utf8").includes(`token = {"access_token":"ya-from-yandex","token_type":"OAuth"}`)).toBe(true);
}, SLOW);

test("[BK18][X42] an rclone config that is a link is never used: the person's remotes stay out of reach", async () => {
  const r = await backupRig({ setUp: false });
  const theirs = join(r.h.t.fakeHome, ".config", "rclone", "rclone.conf");
  mkdirSync(join(theirs, ".."), { recursive: true });
  writeFileSync(theirs, "[personal]\ntype = local\n");
  const conf = join(r.h.t.home.root, "backup", "rclone.conf");
  rmSync(conf);
  symlinkSync(theirs, conf);
  expect(destinationList(r.deps).map((c) => c.remote)).toEqual(["yandex"]);
  await expect(rclone(r.deps, ["listremotes"])).rejects.toThrow();
  expect((await r.board.get("/backup", CLOSE)).html).not.toContain("personal");
}, SLOW);

releaseTest("[BK20][BK39][BK40] one press installs the tools it needs before anything else, makes the keys and archives and ends by showing the recovery file, which Show recovery file shows again; an added machine installs its own", async () => {
  const r = await backupRig({ setUp: false });
  await r.person("Mara Lind", "4242");
  rmSync(join(r.h.t.bin, "restic"));
  rmSync(join(r.h.t.bin, "rclone"));
  const runner = toolInstaller(r.h.t);
  const b = await testBoard(r.h.t, { runner });
  // The list needs no tool: it is the Hub's own config.
  expect((await b.get("/backup", CLOSE)).html).toContain(`name="destination" value="testdest"`);
  const done = await b.post("/backup/setup", { destination: "testdest" }, CLOSE);
  expect(runner.ran).toEqual([process.platform === "darwin" ? ["brew", "install", "restic", "rclone"] : ["sudo", "--non-interactive", "apt-get", "install", "--yes", "restic", "rclone"]]);
  expect(readdirSync(join(r.dest, "imprnt-hub-backup")).sort()).toEqual(["chats", "notes"]);
  const recovery = readRecovery(r.h.t.home)!;
  // Yes or no about the recovery file and the pages, which hold its keys, so a failing test never prints one.
  expect(/^notes key: [A-Z2-7]{40}$/m.test(recovery)).toBe(true);
  expect(done.text.includes(line("backupKeepRecovery"))).toBe(true);
  expect(done.text.includes(recovery.split("\n")[1]!)).toBe(true);
  const page = await b.get("/backup", CLOSE);
  expect(page.text.includes(recovery.split("\n")[1]!)).toBe(false);
  expect(page.text.includes("Show recovery key")).toBe(true);
  const again = await b.post("/backup/recovery", {}, CLOSE);
  expect(again.html.includes(`<textarea readonly rows="12" cols="80">${recovery.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")}</textarea>`)).toBe(true);
  // An added machine with none of the tools gets them with its first copy.
  const attic = await r.addedBackup("attic", { tools: false });
  const its = toolInstaller(attic.t);
  await askNow(r.deps);
  await tick(r, { ...attic.deps, runner: its });
  expect(its.ran.length).toBe(1);
  expect(snapshotsAt(r.deps, r.dest, "chats", "attic").length).toBe(1);
}, SLOW);

test("[BK20][SR16][IH24] on Linux the tools install tries sudo only without a password; when sudo says one is required, the setup and a machine's copy name the command to run by hand", async () => {
  const r = await backupRig({ setUp: false });
  await r.person("Mara Lind", "4242");
  rmSync(join(r.h.t.bin, "restic"));
  rmSync(join(r.h.t.bin, "rclone"));
  const ran: string[][] = [];
  // sudo -n's own words when it may not ask for a password (sudo(8)); never a prompt, as no terminal is there.
  const runner: Runner = { async run(command, o) {
    ran.push(command);
    if (o?.interactive) throw new Error("the backup never runs a command that prompts");
    o?.errors?.("sudo: a password is required\n");
    return 1;
  } };
  const b = await testBoard(r.h.t, { runner, platform: "linux" });
  const byHand = "run sudo apt-get install --yes restic rclone by hand on this machine, then retry, as the Board has no button for it";
  const failed = await b.post("/backup/setup", { destination: "testdest" }, CLOSE);
  expect(ran).toEqual([["sudo", "--non-interactive", "apt-get", "install", "--yes", "restic", "rclone"]]);
  expect(failed.text).toContain(`Could not set up backup: installing the backup tools needs the administrator password: ${byHand}`);
  expect((await b.get("/backup", CLOSE)).text).toContain(byHand);
  // An added machine's first copy, in the background, says the same in its warning.
  const attic = await r.addedBackup("attic", { tools: false });
  withTools(r.h.t);
  expect((await setUp(r.deps, "testdest")).ok).toBe(true);
  await askNow(r.deps);
  await tick(r, { ...attic.deps, runner, platform: "linux" });
  const warned = (await warnings(r.h.sql)).filter((w) => w.kind === "backup-failed" && w.machine === "attic").map((w) => said(w.what));
  expect(warned.length).toBe(2);
  for (const w of warned) expect(w).toContain("needs the administrator password: run sudo apt-get install --yes restic rclone openssl tar by hand on this machine, then retry, as the Board has no button for it");
}, SLOW);

test("[BK19][BK22] a key the machine lost comes back from its recovery file, the other is never replaced; two presses at once leave one destination active and one on trial", async () => {
  const r = await backupRig();
  const keys = keysOf(r.h.t.home)!;
  rmSync(join(r.h.t.home.root, "backup", "keys", "chats"));
  localRemote(r.h.t, "second", join(r.h.t.root, "second"));
  localRemote(r.h.t, "third", join(r.h.t.root, "third"));
  const [a, b] = [connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1), connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1)];
  try {
    const both = await Promise.all([setUp({ ...r.deps, sql: a }, "second"), setUp({ ...r.deps, sql: b }, "third")]);
    expect(both.map((x) => x.ok)).toEqual([true, true]);
  } finally { await a.close(); await b.close(); }
  expect(JSON.stringify(keysOf(r.h.t.home)) === JSON.stringify(keys)).toBe(true);
  expect((await r.h.sql`select state from backup_destinations where state in ('active', 'trial') order by state`).map((x: { state: string }) => x.state)).toEqual(["active", "trial"]);
}, SLOW);

test("[BK21] a failed setup stays on the page with its Retry, which presses it again", async () => {
  const r = await backupRig({ setUp: false });
  addSections(r.h.t.home, new Map([["deaddest", "[deaddest]\ntype = alias\nremote = nowhere:\n"]]));
  const failed = await r.board.post("/backup/setup", { destination: "deaddest" }, CLOSE);
  expect(failed.text).toContain("Could not set up backup: the backup location could not be reached");
  const said = `${r.h.t.machine} · setup: the backup location could not be reached (failed 1 times`;
  const page = await r.board.get("/backup", CLOSE);
  expect(page.text).toContain(said);
  localRemote(r.h.t, "deaddest", join(r.h.t.root, "alive"));
  const pressed = await r.board.post("/backup/retry", { machine: r.h.t.machine, work: "setup", attempt: attemptOn(page.html, r.h.t.machine, "setup")! }, CLOSE);
  expect(pressed.text).toContain(line("backupKeepRecovery"));
  expect(pressed.text).not.toContain(said);
  expect(readdirSync(join(r.h.t.root, "alive", "imprnt-hub-backup")).sort()).toEqual(["chats", "notes"]);
}, SLOW);

test("[BK06][BK12][BK08] the page says the counts it keeps and when both copies are off; its settings are its own; Back up now asks every machine", async () => {
  const r = await backupRig();
  await r.person("Mara Lind", "4242");
  let page = await r.board.get("/backup", CLOSE);
  expect(page.text).toContain("Keeps the latest 365 daily backups and 12 full backups.");
  expect(page.text).not.toContain("Both copies are off");
  for (const k of SETTING_KEYS.filter((k) => SETTINGS[k].where === "backup")) {
    expect(page.text).toContain(line(SETTINGS[k].label));
    expect(page.text).toContain(line(SETTINGS[k].about));
  }
  // The two copies and Back up secrets are switches: a box not ticked is off.
  for (const k of ["backupDaily", "backupFull", "backupSecrets"]) expect(page.html).toMatch(new RegExp(`<input type="checkbox" id="${k}" name="${k}" value="on"`));
  page = await r.board.post("/backup/settings", { version: versionOf(page.html), backupDailyKeep: "30", backupFullKeep: "6" }, CLOSE);
  expect(page.text).toContain("Daily and full backups are both off, so nothing is backed up.");
  expect(page.text).toContain("Keeps the latest 30 daily backups and 6 full backups.");
  // With both off, the daily time asks nothing.
  r.h.t.clock.advance(2 * 86_400_000);
  await tick(r);
  expect((await r.h.sql`select count(*)::int as n from backup_requests`)[0].n).toBe(0);
  await r.addedBackup("attic");
  await r.board.post("/backup/now", {}, CLOSE);
  expect((await r.h.sql`select machine from backup_requests order by machine`).map((q: { machine: string }) => q.machine)).toEqual(["attic", r.h.t.machine].sort());
}, SLOW);

releaseTest("[BK21] a failed action stays on the page with its Retry until someone presses it or the same work succeeds", async () => {
  const r = await backupRig();
  await r.person("Mara Lind", "4242");
  setting(r.h, { backupFull: "off" });
  const undo = refusing(join(r.h.t.home.root, "backup", "keys", "notes"), 0);
  expect((await copyNow(r.deps)).daily).toBe("failed");
  const said = `${r.h.t.machine} · daily backup: the backup could not be saved (failed 1 times, last at 30 Nov 2026 at 09:00)`;
  const shown = await r.board.get("/backup", CLOSE);
  expect(shown.text).toContain(`${said} Retry`);
  const first = attemptOn(shown.html, r.h.t.machine, "daily")!;
  // The same work failed and worked once more since: a Retry of the first failure is not one of a later failure.
  undo();
  r.h.t.clock.advance(60_000);
  await copyNow(r.deps);
  const later = refusing(join(r.h.t.home.root, "backup", "keys", "notes"), 0);
  r.h.t.clock.advance(60_000);
  await copyNow(r.deps);
  later();
  const now = `${r.h.t.machine} · daily backup: the backup could not be saved (failed 1 times, last at 30 Nov 2026 at 09:02)`;
  expect((await r.board.post("/backup/retry", { machine: r.h.t.machine, work: "daily", attempt: first }, CLOSE)).text).toContain(now);
  const pressed = await r.board.post("/backup/retry", { machine: r.h.t.machine, work: "daily", attempt: attemptOn((await r.board.get("/backup", CLOSE)).html, r.h.t.machine, "daily")! }, CLOSE);
  expect(pressed.text).not.toContain(now);
  await tick(r);
  expect(snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine).length).toBe(2);
  // The same work succeeding takes a failure away too.
  const again = refusing(join(r.h.t.home.root, "backup", "keys", "notes"), 0);
  r.h.t.clock.advance(60_000);
  await copyNow(r.deps);
  expect((await r.board.get("/backup", CLOSE)).text).toContain("daily copy: the backup could not be saved (failed 1 times");
  again();
  r.h.t.clock.advance(60_000);
  await copyNow(r.deps);
  expect((await r.board.get("/backup", CLOSE)).text).not.toContain("daily copy: the backup program");
  // Each morning: a good copy of every archive of every machine, and the copies kept.
  await checkArchives(r.deps);
  const morning = (await r.board.get("/backup", CLOSE)).text;
  expect(morning).toContain(`${r.h.t.machine}: notes and chats last backed up 30 Nov 2026 at 09:04.`);
  expect(morning).toContain(`Copies kept: ${(await r.h.sql`select count(distinct run)::int as n from backup_copies where kind = 'daily'`)[0].n} daily and 0 full.`);
}, SLOW);

releaseTest("[BK22][BK35] a new destination runs beside the old one until it has a good copy of every archive from every machine, then the old one stops and keeps its copies; one that does not answer keeps the switch waiting workers", async () => {
  const r = await backupRig();
  await r.person("Mara Lind", "4242");
  setting(r.h, { backupFull: "off", backupDailyKeep: 1 });
  const attic = await r.addedBackup("attic");
  await tick(r, attic.deps);
  await copyNow(r.deps);
  await copyNow(attic.deps);
  const fresh = join(r.h.t.root, "fresh");
  localRemote(r.h.t, "newdest", fresh);
  const picked = await r.board.post("/backup/setup", { destination: "newdest" }, CLOSE);
  expect(picked.text.includes("Switching to newdest: waiting for the first complete backup of every archive. testdest stays active until then.")).toBe(true);
  r.h.t.clock.advance(86_400_000);
  await tick(r, attic.deps);
  await copyNow(r.deps);
  await checkArchives(r.deps);
  await tick(r);
  // The attic has no copy at the new destination yet: the old one keeps running.
  expect((await r.board.get("/backup", CLOSE)).text).toContain("Switching to newdest");
  await copyNow(attic.deps);
  await checkArchives(r.deps);
  // The attic's last run held its unsent shared changes in the notes archive too: the switch waits for those as well.
  await r.h.sql`update backup_runs set run = run || 'n' where machine = 'attic'`;
  await tick(r);
  expect((await r.board.get("/backup", CLOSE)).text).toContain("Switching to newdest");
  await r.h.sql`update backup_runs set run = left(run, -1) where machine = 'attic'`;
  await tick(r);
  expect((await r.board.get("/backup", CLOSE)).text).toContain("Switched to newdest. testdest is no longer used, though its existing backups remain there.");
  // The recovery file now opens the new destination first.
  expect(readRecovery(r.h.t.home)!.match(/^destination: (.+)$/m)![1]).toBe("newdest:imprnt-hub-backup");
  const old = snapshotsAt(r.deps, r.dest, "notes").length;
  r.h.t.clock.advance(86_400_000);
  await copyNow(r.deps);
  await copyNow(r.deps);
  expect(await removeOld(r.deps)).toBe("ok");
  // Nothing more goes to the old destination, and nothing there is removed.
  expect(snapshotsAt(r.deps, r.dest, "notes").length).toBe(old);
  expect(snapshotsAt(r.deps, fresh, "notes", r.h.t.machine).length).toBe(1);
  // A destination that does not answer: its section names a remote that is not there, and the switch waits.
  const dead = join(r.h.t.root, "dead");
  localRemote(r.h.t, "deaddest", dead);
  await r.board.post("/backup/setup", { destination: "deaddest" }, CLOSE);
  addSections(r.h.t.home, new Map([["deaddest", "[deaddest]\ntype = alias\nremote = nowhere:\n"]]));
  r.h.t.clock.advance(86_400_000);
  expect((await copyNow(r.deps)).daily).toBe("failed");
  await checkArchives(r.deps);
  await tick(r);
  expect(snapshotsAt(r.deps, fresh, "notes", r.h.t.machine).length).toBe(1);
  expect((await r.board.get("/backup", CLOSE)).text).toContain("Switching to deaddest: waiting for the first complete backup of every archive. newdest stays active until then.");
  expect(existsSync(join(dead, "imprnt-hub-backup", "notes"))).toBe(true);
}, SLOW);


test("[BK39] the recovery file holds every rclone section its destinations lean on, a union's upstream in quotes among them, and a remote's name with a space reads back", () => {
  const all = sections("[my dest]\ntype = alias\nremote = inner:folder\n\n[inner]\ntype = union\nupstreams = \"base:folder with spaces\" spare:\n\n[base]\ntype = crypt\nremote = disk:sealed\npassword = abc\n\n[disk]\ntype = local\n\n[spare]\ntype = local\n\n[other]\ntype = local\n");
  const text = recoveryText({ keys: { notes: "N", chats: "C" }, main: "kitchen", board: "100.64.0.1:1337", destinations: ["my dest:imprnt-hub-backup"], config: needed(all, ["my dest"]).join("\n") });
  const back = parseRecovery(text)!;
  expect(back.destinations).toEqual(["my dest:imprnt-hub-backup"]);
  expect([...sections(back.config).keys()].sort()).toEqual(["base", "disk", "inner", "my dest", "spare"]);
  expect([back.main, back.board, back.keys.notes === "N" && back.keys.chats === "C"]).toEqual(["kitchen", "100.64.0.1:1337", true]);
});

releaseTest("[BK21] a failed restore of a file, on this machine or another, and a failed Yandex sign-in stay on the page through a refresh with their Retry, which does the same work again", async () => {
  const r = await backupRig();
  const v = r.vault(await r.person("Mara Lind", "4242"));
  setting(r.h, { backupFull: "off" });
  const attic = await r.addedBackup("attic");
  await tick(r, attic.deps);
  mkdirSync(join(attic.t.home.files, "9"), { recursive: true });
  writeFileSync(join(attic.t.home.files, "9", "note.ogg"), "voice note on the attic");
  await copyNow(r.deps);
  await copyNow(attic.deps);
  const copyOf = async (machine: string, archive: string) => Number((await r.h.sql`select id from backup_copies where machine = ${machine} and archive = ${archive} order by id desc limit 1`)[0].id);
  // Each file's place is a link when it is restored: neither is written, and each failure stays.
  const people = join(v, "wiki", "people");
  const note = join(people, "mara-lind.md");
  rmSync(people, { recursive: true });
  symlinkSync(join(r.h.t.root), people);
  const voice = join(attic.t.home.files, "9");
  rmSync(voice, { recursive: true });
  symlinkSync(join(attic.t.root), voice);
  await r.board.post("/backup/restore", { copy: String(await copyOf(r.h.t.machine, "notes")), file: note }, CLOSE);
  await r.board.post("/backup/restore", { copy: String(await copyOf("attic", "chats")), file: join(voice, "note.ogg") }, CLOSE);
  await tick(r, attic.deps);
  const ours = `${r.h.t.machine} · restore of a file: the file could not be restored (failed 1 times`;
  const theirs = "Attic · restore of a file: the file could not be restored (failed 1 times";
  await r.board.get("/backup", CLOSE);
  const page = await r.board.get("/backup", CLOSE);
  expect(page.text).toContain(ours);
  expect(page.text).toContain(theirs);
  // Their places are folders again: each Retry restores its own file.
  rmSync(people);
  rmSync(voice);
  expect((await r.board.post("/backup/retry", { machine: r.h.t.machine, work: "restore", attempt: attemptOn(page.html, r.h.t.machine, "restore")! }, CLOSE)).text).toContain(line("backupRestoredName"));
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n");
  expect((await r.board.post("/backup/retry", { machine: "attic", work: "restore", attempt: attemptOn(page.html, "attic", "restore")! }, CLOSE)).text).toContain("Attic will restore the file within a minute.");
  await tick(r, attic.deps);
  expect(readFileSync(join(voice, "note.ogg"), "utf8")).toBe("voice note on the attic");
  const after = (await r.board.get("/backup", CLOSE)).text;
  expect(after).not.toContain(ours);
  expect(after).not.toContain(theirs);
  // Yandex refuses the sign-in: the address the browser ends on holds no code.
  let wrongHits = 0;
  const wrong = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { wrongHits++; return new Response("wrong"); } });
  onDone(async () => { await wrong.stop(true); });
  fakeAuthorize(r);
  await r.board.post("/backup/yandex", {}, CLOSE);
  await pageUntil(r, (_t, html) => html.includes(`href="/backup/yandex/auth"`));
  await yandexDone(r, `http://127.0.0.1:${wrong.port}/?state=test-state&error=access_denied`);
  const denied = `${r.h.t.machine} · Yandex Disk sign-in: sign-in did not finish (failed 1 times`;
  await r.board.get("/backup", CLOSE);
  const refreshed = await r.board.get("/backup", CLOSE);
  expect(refreshed.text).toContain(denied);
  await r.board.post("/backup/retry", { machine: r.h.t.machine, work: "yandex", attempt: attemptOn(refreshed.html, r.h.t.machine, "yandex")! }, CLOSE);
  await pageUntil(r, (_t, html) => html.includes(`href="/backup/yandex/auth"`));
  expect((await yandexDone(r, `http://127.0.0.1:${wrong.port}/?state=test-state&code=from-yandex`)).text).toContain(line("backupYandexSent"));
  const done = await pageUntil(r, (text) => text.includes(line("backupYandexDone")) && !text.includes(denied));
  expect(done.text).toContain(line("backupYandexDone"));
  expect(done.text).not.toContain(denied);
}, SLOW);

releaseTest("[BK22] the switch waits for one whole run of every machine: a notes copy of one run and a chats copy of another never stop the old destination", async () => {
  const r = await backupRig();
  await r.person("Mara Lind", "4242");
  setting(r.h, { backupFull: "off" });
  localRemote(r.h.t, "newdest", join(r.h.t.root, "fresh"));
  await r.board.post("/backup/setup", { destination: "newdest" }, CLOSE);
  // One run lands only the notes, the next only the chats.
  for (const [notes, chats] of [[true, false], [false, true]]) {
    await r.h.sql`insert into backup_ticks (machine, notes, chats, settings) values (${r.h.t.machine}, ${notes}, ${chats}, ${notes})
                  on conflict (machine) do update set notes = excluded.notes, chats = excluded.chats, settings = excluded.settings`;
    r.h.t.clock.advance(60_000);
    await copyNow(r.deps);
  }
  await r.h.sql`update backup_ticks set notes = true, chats = true, settings = true`;
  await checkArchives(r.deps, true);
  await tick(r);
  expect((await r.board.get("/backup", CLOSE)).text).toContain("Switching to newdest");
  // One run with both: it switches.
  r.h.t.clock.advance(60_000);
  await copyNow(r.deps);
  await checkArchives(r.deps, true);
  await tick(r);
  expect((await r.board.get("/backup", CLOSE)).text).toContain("Switched to newdest.");
}, SLOW);

test("[BK22] a new setup press interleaved with switching is revalidated under the setup lock", async () => {
  const r = await backupRig(); await r.person("Mara Lind", "4242");
  setting(r.h, { backupFull: "off" });
  localRemote(r.h.t, "second", join(r.h.t.root, "second"));
  localRemote(r.h.t, "third", join(r.h.t.root, "third"));
  await setUp(r.deps, "second"); await copyNow(r.deps); await checkArchives(r.deps, true);
  const own = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
  const lock = 214_022;
  await own`select pg_advisory_lock(${lock})`;
  let press: Promise<unknown> | null = null; let switching: Promise<unknown> | null = null;
  try {
    press = r.board.post("/backup/setup", { destination: "third" }, CLOSE);
    const waiting = async (count: number) => {
      for (let i = 0; i < 3000; i++) {
        if ((await own`select count(*)::int as n from pg_locks where locktype = 'advisory' and objid = ${lock} and not granted`)[0].n >= count) return;
        await Bun.sleep(10);
      }
      throw new Error("setup lock was not reached");
    };
    await waiting(1);
    switching = tick(r); await waiting(2);
  } finally { await own`select pg_advisory_unlock(${lock})`; await Promise.all([press, switching]); await own.close(); }
  expect((await r.h.sql`select name, state from backup_destinations where state in ('active', 'trial') order by id`).map((d: { name: string; state: string }) => `${d.name}:${d.state}`)).toEqual(["testdest:active", "third:trial"]);
}, SLOW);

test("[BK21] a later Yandex sign-in succeeds without settling an earlier action's failure", async () => {
  const r = await backupRig({ setUp: false }); fakeAuthorize(r);
  const wrong = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("wrong") });
  onDone(async () => { await wrong.stop(true); });
  await r.board.post("/backup/yandex", {}, CLOSE);
  await pageUntil(r, (_text, html) => html.includes(`href="/backup/yandex/auth"`));
  await yandexDone(r, `http://127.0.0.1:${wrong.port}/?error=denied`);
  const first = (await r.h.sql`select action from backup_work where work = 'yandex' and due`)[0].action;
  await r.board.post("/backup/yandex", {}, CLOSE);
  await pageUntil(r, (_text, html) => html.includes(`href="/backup/yandex/auth"`));
  await r.board.post("/backup/yandex-done", { signin: first, address: `http://127.0.0.1:${wrong.port}/?error=late-denial` }, CLOSE);
  expect((await r.h.sql`select action from backup_work where work = 'yandex' and due`).map((w: { action: string }) => w.action)).toEqual([first]);
  await yandexDone(r, `http://127.0.0.1:${wrong.port}/?state=test-state&code=second`);
  await pageUntil(r, (text) => text.includes(line("backupYandexDone")));
  expect((await r.h.sql`select action from backup_work where work = 'yandex' and due`).map((w: { action: string }) => w.action)).toEqual([first]);
  expect(attemptOn((await r.board.get("/backup", CLOSE)).html, r.h.t.machine, "yandex")).not.toBeNull();
}, SLOW);

test("[BK20] Board stop awaits the Yandex process and its recorded outcome", async () => {
  const r = await backupRig({ setUp: false }); fakeAuthorize(r);
  await r.board.post("/backup/yandex", {}, CLOSE);
  await pageUntil(r, (_text, html) => html.includes(`href="/backup/yandex/auth"`));
  const own = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
  let release!: () => void, ready!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const locked = new Promise<void>((resolve) => { ready = resolve; });
  const transaction = own.begin(async (tx) => { await tx`lock table backup_work in access exclusive mode`; ready(); await held; });
  await locked;
  let ended = false;
  const stopping = r.board.stop().then(() => { ended = true; });
  try {
    let waiting = false;
    for (let i = 0; i < 400; i++) {
      waiting = (await r.h.sql`select 1 from pg_locks where relation = 'backup_work'::regclass and not granted`).length > 0;
      if (waiting) break;
      await Bun.sleep(10);
    }
    expect(waiting).toBe(true);
    await Bun.sleep(50);
    expect(ended).toBe(false);
  } finally {
    release(); await transaction; await stopping;
    // Even a mutant that failed to await the callback finishes before its home goes.
    for (let i = 0; i < 400 && !(await r.h.sql`select 1 from backup_work where work = 'yandex' and due`).length; i++) await Bun.sleep(10);
    await own.close();
  }
  expect((await r.h.sql`select due from backup_work where work = 'yandex'`)[0].due).toBe(true);
}, SLOW);
