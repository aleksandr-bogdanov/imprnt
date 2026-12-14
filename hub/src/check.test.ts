import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startBoard } from "./board/server.ts";
import { testBoard } from "./board/test-board.ts";
import { runCheck } from "./check.ts";
import { PinnedClock } from "./clock.ts";
import { ADMIN_LOGIN, machineLogin } from "./home.ts";
import { listening, wider, widerParts } from "./listen.ts";
import { readSettings, saveSettings } from "./settings/settings.ts";
import { connect } from "./store/postgres.ts";
import { checkLockKey } from "./store/store.ts";
import { FakeTailscale } from "./tailscale.ts";
import { doneAll, freePort, onDone, testHome, type TestHome } from "./test-home.ts";

afterEach(doneAll);

const SLOW = 60_000;

test("[IH20] the check refuses to start the Hub when the Board or the database would listen wider than Tailscale and the machine itself, or before Tailscale is up, and names the rule", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const deps = { home: t.home, tailscale: t.tailscale, clock: t.clock, machine: t.machine, log: t.log, programs: t.programs };
  expect(wider(["0.0.0.0", "*", "::", "100.64.0.9", "127.0.0.1", "", "192.168.1.4"], "100.64.0.9")).toEqual(["0.0.0.0", "*", "::", "192.168.1.4"]);
  saveSettings(t.home.settings, { port: String(freePort()) }, readSettings(t.home.settings).version);

  // The Board on an address that is neither Tailscale's nor the machine's own.
  saveSettings(t.home.settings, { address: "100.64.0.50" }, readSettings(t.home.settings).version);
  await expect(startBoard(deps)).rejects.toThrow("imprnt hub: refusing to start the Hub: The Board would listen on 100.64.0.50, wider than this machine's Tailscale address and the machine itself (rule IH20).");
  saveSettings(t.home.settings, { address: "" }, readSettings(t.home.settings).version);

  // The database set to listen on every address.
  const admin = connect(t.home, ADMIN_LOGIN);
  await admin.unsafe("alter system set listen_addresses = '*'");
  await expect(startBoard(deps)).rejects.toThrow("imprnt hub: refusing to start the Hub: The Hub's database would listen on *, wider than this machine's Tailscale address and the machine itself (rule IH20).");
  const cli = t.cli(["board"]);
  expect(cli.code).toBe(2);
  expect(cli.err).toContain("(rule IH20). [LISTENS_WIDE]");
  await admin.unsafe("alter system reset listen_addresses");
  await admin.close();

  // Nothing starts before Tailscale is up.
  t.tailscale.current = null;
  await expect(startBoard(deps)).rejects.toThrow("Tailscale is not up on this machine, and the Board and the database start only after it (rule IH20).");
  t.tailscale.current = "127.0.0.1";
  // A running database that cannot be asked where it listens is refused, not judged by its files.
  const file = join(t.home.passwords, machineLogin(t.machine));
  const password = readFileSync(file, "utf8");
  writeFileSync(file, "not-the-password\n");
  try {
    await expect(startBoard(deps)).rejects.toThrow("imprnt hub: refusing to start the Hub: the Hub's database may be running and would not say where it listens, so nothing shows it listens only on Tailscale and the machine itself (rule IH20).");
  } finally { writeFileSync(file, password); }
  // A stopped one listens where its files say at its next start.
  await t.services.stop("database");
  const stopped = await startBoard(deps);
  onDone(() => stopped.stop());
  await stopped.stop();
  await t.services.start("database");
  const board = await startBoard(deps);
  onDone(() => board.stop());
  expect(board.addresses).toEqual(["127.0.0.1"]);
  await board.stop();
  // One inspection answers for the check and the Board's start: the database's running value and its files' value both
  // count, so a server still running wide after its file was edited back is wider too. The test's own cluster never
  // listens wide, so the running value is taken as the server gives it, and the decision is shown on that answer.
  const sql = connect(t.home, ADMIN_LOGIN);
  expect((await listening(t.home, "127.0.0.1", sql)).database).toEqual(["127.0.0.1", ""]);
  await sql.close();
  expect(widerParts({ board: ["127.0.0.1"], database: ["127.0.0.1", "*"] }, "127.0.0.1")).toEqual({ board: [], database: ["*"] });

  // The check itself reports a Board set to listen on every address, without starting anything.
  writeFileSync(t.home.settings, JSON.stringify({ address: "0.0.0.0" }));
  const check = t.cli(["check"]);
  expect(check.code).toBe(1);
  expect(check.out).toContain("check: The Board listens on 0.0.0.0, wider than Tailscale and the machine itself, so the Hub will not start.");
}, SLOW);

/** The check as one process runs it, by its own clock: the CLI's, or a Board's. */
const checkOf = (t: TestHome, at: string) => runCheck({ home: t.home, tailscale: t.tailscale, clock: new PinnedClock(at), machine: t.machine, log: t.log, programs: t.programs });

class CountedTailscale extends FakeTailscale {
  asked = 0;
  override async address() { this.asked++; return await super.address(); }
}

test("[X06] one check of a machine at a time, from observation to record: a second check cannot observe while the first holds the check, and the warnings left match the later observation", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const deps = { home: t.home, machine: t.machine, log: t.log, programs: t.programs };
  // The first check sees good settings, then waits on its own Tailscale while it holds the check.
  const first = new CountedTailscale();
  let letFirst!: () => void;
  first.held = new Promise<void>((r) => { letFirst = r; });
  const second = new CountedTailscale();
  const a = runCheck({ ...deps, tailscale: first, clock: new PinnedClock("2026-11-30T09:01:00Z") });
  let b: ReturnType<typeof runCheck> | null = null;
  let secondEnded = false;
  try {
    while (first.asked === 0) await Bun.sleep(10);
    // The settings break after the first looked: the second check, later, would see that.
    writeFileSync(t.home.settings, "{ not json");
    b = runCheck({ ...deps, tailscale: second, clock: new PinnedClock("2026-11-30T09:02:00Z") });
    void b.then(() => { secondEnded = true; });
    await Bun.sleep(500);
    expect(second.asked).toBe(0);
    expect(secondEnded).toBe(false);
  } finally {
    letFirst();
  }
  const results = await Promise.all([a, b!]);
  expect(results.map((r) => [r.finished, r.recorded, r.findings.map((f) => f.kind)])).toEqual([[true, true, []], [true, true, ["settings-unreadable"]]]);
  const admin = connect(t.home, ADMIN_LOGIN);
  expect((await admin`select kind from warnings`).map((r: any) => r.kind)).toEqual(["settings-unreadable"]);
  await admin.close();
}, SLOW);

test("[X06] two checks of one machine at once, behind another holder of its check, keep exactly one warning, raised once", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  t.tailscale.current = null;
  const admin = connect(t.home, ADMIN_LOGIN);
  // Both wait behind the same lock, which the test holds, then run back to back.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const tx = admin.begin(async (q) => { await q`select pg_advisory_xact_lock(hashtext(${checkLockKey(t.machine)}))`; locked(); await held; });
  await isLocked;
  let ended = 0;
  const both = Promise.all([checkOf(t, "2026-11-30T09:01:00Z"), checkOf(t, "2026-11-30T09:01:00Z")].map((c) => c.then((r) => { ended++; return r; })));
  // While another process holds this machine's check, neither records.
  await Bun.sleep(500);
  expect(ended).toBe(0);
  release();
  await tx;
  const results = await both;
  expect(results.map((r) => [r.finished, r.recorded])).toEqual([[true, true], [true, true]]);
  expect((await admin`select kind from warnings`).map((r: any) => r.kind)).toEqual(["tailscale-down"]);
  expect(Number((await admin`select count(*)::int as n from history where what->>'key' = 'historyRaised'`)[0].n)).toBe(1);
  await admin.close();
}, SLOW);

test("[BD25][X06] after a database outage, the first check that reaches it writes the outage and its end to the history, once, with the times the checks saw", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const b = await testBoard(t);
  writeFileSync(t.home.settings, JSON.stringify({ port: b.port, timeZone: "UTC" }));
  await t.services.stop("database");
  // The outage, seen at 09:05 by one check and later by another, which keeps the first time.
  expect((await checkOf(t, "2026-11-30T09:05:00Z")).recorded).toBe(false);
  expect((await checkOf(t, "2026-11-30T09:06:00Z")).recorded).toBe(false);
  await t.services.start("database");
  // A check whose record does not commit leaves the outage for the next one: nothing of it was written.
  const admin = connect(t.home, ADMIN_LOGIN);
  await admin.unsafe("alter table checks rename to checks_away");
  try {
    expect((await checkOf(t, "2026-11-30T09:08:00Z")).finished).toBe(false);
  } finally {
    await admin.unsafe("alter table checks_away rename to checks");
  }
  // Two checks reach it at once; only one writes the outage.
  await Promise.all([checkOf(t, "2026-11-30T09:10:00Z"), checkOf(t, "2026-11-30T09:10:00Z")]);
  const rows = (await admin`select at, what->>'key' as key from history where what->'slots'->'what'->>'key' = 'databaseSilentWhat' order by at, id`)
    .map((r: any) => [new Date(r.at).toISOString(), r.key]);
  expect(rows).toEqual([["2026-11-30T09:05:00.000Z", "historyRaised"], ["2026-11-30T09:10:00.000Z", "historyGone"]]);
  await admin.close();
  const history = (await b.get("/")).text.split("History")[1]!;
  expect(history).toContain("30 Nov 2026 at 09:10 Cleared: The Hub's database does not answer, so nothing new is recorded.");
  expect(history).toContain("30 Nov 2026 at 09:05 Warning: The Hub's database does not answer, so nothing new is recorded.");
  expect(history.indexOf("09:10 Cleared")).toBeLessThan(history.indexOf("09:05 Warning"));
}, SLOW);

test("[BD21] imprnt hub check runs the same check and prints the same warnings: what is wrong, what to do, and the facts", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  expect(t.cli(["check"])).toEqual({ code: 0, out: "check: no warnings.\n", err: "" });
  writeFileSync(t.home.settings, "{ not json");
  const broken = t.cli(["check"]);
  expect(broken.code).toBe(1);
  expect(broken.out).toStartWith("check: The Hub's settings cannot be read. Automatic repairs are paused. Fix the settings file on the main machine: the Board cannot open it yet.\n  Why: the settings file cannot be read: ");
  writeFileSync(t.home.settings, "{}");
  await t.services.stop("database");
  const silent = t.cli(["check"]);
  expect(silent.out).toBe("check: The Hub's database does not answer, so nothing new is recorded. Start the Hub's database on the main machine: the Board has no button for it yet.\n  Why: it is not running\n");
  await t.services.start("database");
  // A login the database refuses is repaired by a new password, not by starting the database.
  const file = join(t.home.passwords, machineLogin(t.machine));
  const password = readFileSync(file, "utf8");
  writeFileSync(file, "not-the-password\n");
  const refused = t.cli(["check"]);
  writeFileSync(file, password);
  expect(refused.out).toBe("check: The Hub's database does not answer, so nothing new is recorded. Run the Hub's install again on the machine whose login was refused, which gives it a new password: the Board has no button for it yet.\n  Why: it refused this machine's login\n");
  // A setting whose value is neither a word nor a number is a settings warning, never a crash.
  writeFileSync(t.home.settings, JSON.stringify({ timeZone: { toString: 1 } }));
  const kind = t.cli(["check"]);
  expect([kind.code, kind.err]).toEqual([1, ""]);
  expect(kind.out).toContain("  Why: the settings file cannot be read: Time zone: its value is neither a word nor a number\n");
  writeFileSync(t.home.settings, JSON.stringify({ otherNames: [{ toString: 1 }] }));
  expect(t.cli(["check"]).out).toContain("  Why: the settings file cannot be read: Other Board names: its value is neither a word nor a number\n");
  // The warnings the CLI printed are the ones the Board shows once the database answers again.
  writeFileSync(t.home.settings, "{ not json");
  expect(t.cli(["check"]).code).toBe(1);
  const admin = connect(t.home, ADMIN_LOGIN);
  expect((await admin`select kind from warnings`).map((r: any) => r.kind)).toEqual(["settings-unreadable"]);
  await admin.close();
}, SLOW);

test("[X27] after an install no log line, page or CLI output holds a password, not even one generated and later replaced", async () => {
  const t = testHome();
  const outputs: string[] = [];
  const generated = new Set<string>();
  // Every password the install writes, gathered after each run, before a later run can replace it.
  const collect = () => { for (const n of readdirSync(t.home.passwords)) generated.add(readFileSync(join(t.home.passwords, n), "utf8").trim()); };
  const run = (args: string[], stdin = "") => { const r = t.cli(args, stdin); outputs.push(r.out, r.err); collect(); return r; };
  expect(run(["install"], "main\nLog detail\ndebug\n\n").code).toBe(0);
  run(["install"], "main\n\n");
  run(["install", "database"], "main\n");
  run(["check"]);
  // The server now writes every statement, slow or failed, to its log: setting a password must still leave no trace there.
  const admin = connect(t.home, ADMIN_LOGIN);
  await admin.unsafe("alter system set log_statement = 'all'");
  await admin.unsafe("alter system set log_min_duration_statement = 0");
  await admin`select pg_reload_conf()`;
  await admin.close();
  // A login whose password file went missing gets a new one; that run prints no password either.
  const login = readdirSync(t.home.passwords).find((n) => n !== ADMIN_LOGIN)!;
  rmSync(join(t.home.passwords, login));
  run(["install", "database"], "main\n");
  // The error paths: the database stopped, and a wrong login, which the next install replaces again.
  await t.services.stop("database");
  run(["check"]);
  await t.services.start("database");
  writeFileSync(join(t.home.passwords, login), "not-the-password\n");
  run(["check"]);
  generated.delete("not-the-password");
  run(["install", "database"], "main\n");
  const b = await testBoard(t);
  for (const path of ["/", "/chats", "/workers", "/watchers", "/backup", "/settings"]) outputs.push((await b.get(path)).html);
  await b.stop();
  // The admin's and three of the machine login's: the first, the one after its file went, the one after the wrong one.
  expect(generated.size).toBe(4);
  const database = readFileSync(join(t.home.logs, "database.log"), "utf8");
  // Statement logging was on when the install set the passwords: the very statement that turns it off for that session shows.
  expect(database).toContain("statement: set log_statement = 'none'");
  const kept = [
    readFileSync(join(t.home.logs, "hub.log"), "utf8"),
    database,
    readFileSync(t.home.settings, "utf8"),
    ...readdirSync(t.home.services).map((n) => readFileSync(join(t.home.services, n), "utf8")),
  ];
  expect(kept[0]).toContain(" debug ");
  // Which text holds which password, by their places only, so a failing test never prints a password.
  const pws = [...generated];
  expect([...outputs, ...kept].flatMap((text, i) => pws.flatMap((pw, j) => text.includes(pw) ? [[i, j]] : []))).toEqual([]);
}, SLOW);

test("[X03] a gap line the CLI shows adds one to the gap count, as one the Board shows does", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const admin = connect(t.home, ADMIN_LOGIN);
  const count = async () => Number((await admin`select coalesce(sum(shown), 0)::int as n from gaps`)[0].n);
  const before = await count();
  writeFileSync(t.home.settings, "{ not json");
  // One gap line: the settings warning's "what to do".
  expect(t.cli(["check"]).out).toContain("Fix the settings file on the main machine: the Board cannot open it yet.");
  expect(await count()).toBe(before + 1);
  expect(t.cli(["check"]).code).toBe(1);
  expect(await count()).toBe(before + 2);
  await admin.close();
}, SLOW);
