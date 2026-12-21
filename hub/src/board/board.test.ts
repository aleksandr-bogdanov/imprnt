import { afterEach, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { ADMIN_LOGIN } from "../home.ts";
import { DEFAULTS, readSettings, saveSettings, SETTING_KEYS, SETTINGS } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { raiseWarning, recordCheck } from "../store/store.ts";
import { line, shownProblems } from "../text/catalog.ts";
import { doneAll, onDone, sources, testHome, type TestHome } from "../test-home.ts";
import { CHECK_KINDS, runCheck } from "../check.ts";
import { boardAddresses, widerParts } from "../listen.ts";
import { PinnedClock } from "../clock.ts";
import { bindOnly, startBoard } from "./server.ts";
import { testBoard, type TestBoard } from "./test-board.ts";
import { settingHelp } from "./settings/fields.ts";

afterEach(doneAll);

const SLOW = 60_000;
const PAGES = ["/", "/chats", "/workers", "/watchers", "/backup", "/settings"];

/** An installed home with its Board running and its first check done. */
async function ready(): Promise<{ t: TestHome; b: TestBoard }> {
  const t = testHome();
  const r = await t.install();
  if (r.code !== 0) throw new Error(r.said.join("\n"));
  const b = await testBoard(t);
  await b.get("/");
  await b.settle();
  return { t, b };
}

const versionOf = (html: string) => html.match(/name="version" value="([^"]+)"/)![1]!;
const fieldOf = (html: string, name: string) => html.match(new RegExp(`name="${name}"[^>]* value="([^"]*)"`))?.[1];
/** The tabs of Settings that hold settings, read as one page. */
const SETTING_TABS = ["/settings/chats", "/settings/household", "/settings/advanced"];
const allSettings = async (b: { get(path: string): Promise<{ html: string; text: string }> }) => {
  const pages = await Promise.all(SETTING_TABS.map((p) => b.get(p)));
  return { html: pages.map((p) => p.html).join("\n"), text: pages.map((p) => p.text).join("\n") };
};

/** The addresses this process really listens on at a port, as the system reports them. */
function bound(port: number): string[] {
  const r = Bun.spawnSync(["lsof", "-nP", "-a", "-p", String(process.pid), `-iTCP:${port}`, "-sTCP:LISTEN", "-Fn"], { stdout: "pipe", stderr: "ignore" });
  return r.stdout.toString().split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1)).sort();
}

test("[BD01][X30] the Board listens only on the machine's Tailscale address and the machine itself, and nobody signs in", async () => {
  const { t, b } = await ready();
  // The sockets the system holds for the Board, and what the Board says of its own servers, which the check judges.
  if (Bun.which("lsof")) expect(bound(b.port)).toEqual([`127.0.0.1:${b.port}`]);
  expect(b.board.addresses).toEqual(["127.0.0.1"]);
  expect(boardAddresses(null, "100.64.0.9")).toEqual(["100.64.0.9", "127.0.0.1"]);
  // A Board bound to every address is wider, even though Bun calls such a server "localhost".
  expect(widerParts({ board: ["localhost"], database: [] }, "100.64.0.9").board).toEqual(["localhost"]);
  // No server is opened on an address not named outright and allowed: a missing name would bind every address.
  const opened: string[] = [];
  for (const bad of [undefined, "", "0.0.0.0", "::", "100.64.0.50"]) {
    expect(() => bindOnly(bad, ["100.64.0.9", "127.0.0.1"], (h) => opened.push(h))).toThrow("wider than this machine's Tailscale address and the machine itself (rule IH20).");
  }
  expect(opened).toEqual([]);
  expect(bindOnly("100.64.0.9", ["100.64.0.9", "127.0.0.1"], (h) => h)).toBe("100.64.0.9");
  for (const path of PAGES) {
    const r = await b.get(path);
    expect(r.status).toBe(200);
    expect(r.html).not.toMatch(/type="password"|sign in|log in/i);
  }
  // Anyone on the network changes a setting, with no sign-in.
  const page = await b.settings();
  const saved = await b.post("/settings", { version: versionOf(page.html), checkEvery: "30" });
  expect(saved.text).toContain("Saved");
  expect(readSettings(t.home.settings).settings.checkEvery).toBe(30);
  await b.stop();
}, SLOW);

test("[BD02] the Board answers on port 1337 unless the settings name another", async () => {
  expect(DEFAULTS().port).toBe(1337);
  const { b } = await ready();
  expect(b.board.port).toBe(b.port);
  expect(b.board.url).toBe(`http://127.0.0.1:${b.port}`);
  expect((await b.get("/")).status).toBe(200);
  await b.stop();
}, SLOW);

test("[BD03] a request under another host name, or a press another website sent, gets not found and changes nothing", async () => {
  const { t, b } = await ready();
  const before = readFileSync(t.home.settings, "utf8");
  const page = await b.settings();
  const version = versionOf(page.html);
  const foreign = await b.get("/", { host: "rebound.example:" + b.port });
  expect(foreign.status).toBe(404);
  expect(foreign.text).toContain("Not found");
  expect((await b.get("/", { host: `127.0.0.1:${b.port + 1}` })).status).toBe(404);
  // A link to a page, opened from another site such as a chat, opens it: only a press is fenced.
  expect((await b.get("/", { "sec-fetch-site": "cross-site" })).status).toBe(200);
  for (const headers of <Record<string, string>[]>[
    { origin: "http://evil.example" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site", origin: `http://127.0.0.1:${b.port + 1}` },
    { origin: "null", "sec-fetch-site": "cross-site" },
    { host: "rebound.example" },
  ]) {
    const r = await b.post("/settings", { version, checkEvery: "5" }, headers);
    expect(r.status).toBe(404);
    expect((await b.post("/check", {}, headers)).status).toBe(404);
  }
  expect(readFileSync(t.home.settings, "utf8")).toBe(before);
  // A press from another website cannot even be a read with a followed link's word: a POST says none and is refused.
  expect((await b.post("/settings", { version, checkEvery: "5" }, { "sec-fetch-site": "none" })).status).toBe(404);
  expect(readFileSync(t.home.settings, "utf8")).toBe(before);
  await b.stop();
}, SLOW);

test("[BD04] a press from the Board's own machine counts like any other press, under its address or one of its other names", async () => {
  const { t, b } = await ready();
  let page = await b.settings();
  const r = await b.post("/settings", { version: versionOf(page.html), freshCheckAfter: "20" });
  expect(r.status).toBe(200);
  expect(r.text).toContain("Saved");
  expect(readSettings(t.home.settings).settings.freshCheckAfter).toBe(20);
  // A name the settings list works like the address, page and press alike.
  const read = readSettings(t.home.settings);
  saveSettings(t.home.settings, { otherNames: "hub-box" }, read.version);
  const host = `hub-box:${b.port}`;
  expect((await b.get("/", { host })).status).toBe(200);
  page = await b.get("/settings", { host });
  const pressed = await b.post("/settings", { version: versionOf(page.html), freshCheckAfter: "25" }, { host, origin: `http://${host}` });
  expect(pressed.text).toContain("Saved");
  expect(readSettings(t.home.settings).settings.freshCheckAfter).toBe(25);
  await b.stop();
}, SLOW);

test("[BD06] the Board has a page for Status, Chats, Workers, Watchers, Dashboards and Backup and Settings; Dashboards only with Grafana set up", async () => {
  const { t, b } = await ready();
  const status = await b.get("/");
  for (const name of ["Status", "Chats", "Workers", "Watchers", "Backup", "Settings"]) expect(status.html).toContain(`>${name}</a>`);
  expect(status.html).not.toContain(">Dashboards</a>");
  expect((await b.get("/dashboards")).status).toBe(404);
  expect((await b.get("/chats")).text).toContain("No chats yet.");
  expect((await b.get("/workers")).text).toContain("No workers yet.");
  expect((await b.get("/watchers")).text).toContain("Watchers are not in this version of the Hub yet.");
  expect((await b.get("/backup")).text).toContain("No backup is set up yet.");
  const page = await b.settings();
  await b.post("/settings", { version: versionOf(page.html), dashboards: "http://grafana.local:3000" });
  expect((await b.get("/")).html).toContain(`<a href="/dashboards">Dashboards</a>`);
  const dash = await b.get("/dashboards");
  expect(dash.status).toBe(200);
  expect(dash.html).toContain(`<a href="http://grafana.local:3000">Open the dashboards</a>`);
  await b.stop();
}, SLOW);

test("[BD08] every page and every button works from a phone's browser: a viewport, no fixed width, no script, every button a plain form", async () => {
  const { b, t } = await ready();
  await b.post("/settings", { version: versionOf((await b.settings()).html), dashboards: "http://grafana.local:3000" });
  for (const path of [...PAGES, "/dashboards", "/nowhere"]) {
    const { html } = await b.get(path);
    expect(html).toContain(`<meta name="viewport" content="width=device-width, initial-scale=1">`);
    expect(html).not.toMatch(/(?<![-\w])width\s*:\s*\d/);
    // Settings loads one small script that only adds to forms that already work without it.
    expect(html.replace(/<script src="\/settings\.js\?v=\w+" defer><\/script>/, "")).not.toMatch(/<script|<table|onclick=/i);
    const buttons = html.match(/<button/g)?.length ?? 0;
    const inForms = [...html.matchAll(/<form method="post" action="[^"]+"[^>]*>[\s\S]*?<\/form>/g)].reduce((n, m) => n + (m[0].match(/<button/g)?.length ?? 0), 0);
    expect(inForms).toBe(buttons);
  }
  await b.stop();
}, SLOW);

test("[BD10] every page shows its times in the household's time zone and names the zone", async () => {
  const { b } = await ready();
  for (const path of PAGES) expect((await b.get(path)).text).toContain(`Times are ${DEFAULTS().timeZone}`);
  await b.post("/settings", { version: versionOf((await b.settings()).html), timeZone: "Pacific/Auckland" });
  const status = await b.get("/");
  expect(status.text).toContain("Times are Pacific/Auckland");
  // The check ended at the pinned 09:00 UTC, which is 22:00 in Auckland.
  expect(status.text).toContain("Checked 30 Nov 2026 at 22:00");
  for (const path of PAGES) expect((await b.get(path)).text).toContain("Times are Pacific/Auckland");
  await b.stop();
}, SLOW);

test("[BD14] a saved setting works from the next request, with no restart", async () => {
  const { t, b } = await ready();
  await b.post("/settings", { version: versionOf((await b.settings()).html), timeZone: "Asia/Tokyo", logLevel: "debug" });
  expect((await b.get("/")).text).toContain("Times are Asia/Tokyo");
  // The history's level follows at once too: the check's own debug entry now shows.
  expect((await b.get("/")).text).toContain("The check ran and found 0 warnings.");
  await b.stop();
}, SLOW);

test("[BD15][BD16] Status shows the last check's time with Check again, then Warnings, Providers and Machines, in that order", async () => {
  const { b } = await ready();
  const { html, text } = await b.get("/");
  expect(text).toContain(`Checked 30 Nov 2026`);
  expect(html).toContain(`<form method="post" action="/check"><button type="submit">Check again</button></form>`);
  const at = (h: string) => html.indexOf(`<h2 class="lab"><span>${h}</span>`);
  expect(at("Warnings")).toBeGreaterThan(html.indexOf("Check again"));
  expect(at("Providers")).toBeGreaterThan(at("Warnings"));
  expect(at("Machines")).toBeGreaterThan(at("Providers"));
  expect(text).toContain("No warnings.");
  // The household's default setup pays with OpenRouter's key: its provider shows with its spend (LG17).
  expect(text).toContain("Providers OpenRouter key Spent, 7 days: no price recorded");
  await b.stop();
}, SLOW);

test("[BD17] Check again answers at once and never holds the Board; Status says Checking now until the check ends, and says when it did not finish", async () => {
  const { t, b } = await ready();
  const admin = connect(t.home, ADMIN_LOGIN);
  // Every read of the warnings waits, and so does Tailscale's answer, until the test lets go.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const tx = admin.begin(async (q) => {
    await q`lock table warnings in access exclusive mode`;
    locked();
    await held;
  });
  await isLocked;
  t.tailscale.held = held;
  const blockedStatus = b.get("/");
  const press = b.post("/check", {});
  try {
    // The press is answered while both still wait; an answer held by either would lose this race.
    const pressed = await Promise.race([press, Bun.sleep(2000).then(() => null)]);
    expect(pressed).not.toBeNull();
    expect(pressed!.status).toBe(200);
    expect(pressed!.text).toContain("Checking. It takes about half a minute.");
    expect(pressed!.text).toContain("Checking now");
    expect(b.board.checking()).toBe(true);
    expect((await b.settings()).status).toBe(200);
  } finally {
    // Let go whatever happened, so a failure leaves nothing waiting behind it.
    t.tailscale.held = null;
    release();
    await tx;
    await press;
  }
  expect((await blockedStatus).status).toBe(200);
  await b.settle();
  const after = await b.get("/");
  expect(after.text).not.toContain("Checking now");
  expect(after.text).toContain("Checked 30 Nov 2026");
  // A check that cannot record what it found did not finish, and Status says so; the next press starts a new one.
  await admin`drop table checks cascade`;
  await b.post("/check", {});
  await b.settle();
  expect(b.board.checking()).toBe(false);
  expect((await b.get("/")).text).toContain("The check did not finish. Try again.");
  await admin.close();
  // Nothing the Board's check runs waits on a program by blocking the Board: Tailscale's answer included.
  const board = sources().filter((f) => ["tailscale.ts", "check.ts", "listen.ts", "machine.ts"].includes(f.name) || f.name.startsWith("board/"));
  expect(board.filter((f) => /\b(spawnSync|execSync|execFileSync)\b/.test(f.text)).map((f) => f.name)).toEqual([]);
}, SLOW);

test("[BD18] the check also runs by itself every Check every minutes, read at each run", async () => {
  const { t, b } = await ready();
  const admin = connect(t.home, ADMIN_LOGIN);
  const runs = async () => Number((await admin`select count(*)::int as n from checks`)[0].n);
  expect(await runs()).toBe(1);
  t.clock.advance(59 * 60_000);
  await b.settle();
  expect(await runs()).toBe(1);
  t.clock.advance(60_000);
  await b.settle();
  expect(await runs()).toBe(2);
  await b.post("/settings", { version: versionOf((await b.settings()).html), checkEvery: "5", freshCheckAfter: "1000" });
  t.clock.advance(5 * 60_000);
  await b.settle();
  expect(await runs()).toBe(3);
  await admin.close();
  await b.stop();
}, SLOW);

test("[BD44] a Status page opened on a check older than Fresh check after starts a new check", async () => {
  const { t, b } = await ready();
  t.clock.advance(9 * 60_000);
  expect((await b.get("/")).text).not.toContain("Checking now");
  expect(b.board.checking()).toBe(false);
  t.clock.advance(60_000);
  const r = await b.get("/");
  expect(r.text).toContain("Checking now");
  await b.settle();
  expect((await b.get("/")).text).toContain("Checked 30 Nov 2026");
  await b.stop();
}, SLOW);

test("[BD16][BD44] Status reads the last check's time from the store each time, so a check run from the CLI shows and counts as fresh", async () => {
  const { t, b } = await ready();
  writeFileSync(t.home.settings, JSON.stringify({ port: b.port, timeZone: "UTC" }));
  // Another process, as the CLI is, checks at 09:30 by its own clock.
  const cli = new PinnedClock("2026-11-30T09:30:00Z");
  expect((await runCheck({ home: t.home, tailscale: t.tailscale, clock: cli, machine: t.machine, log: t.log, programs: t.programs })).recorded).toBe(true);
  t.clock.advance(35 * 60_000);
  const page = await b.get("/");
  expect(page.text).toContain("Checked 30 Nov 2026 at 09:30");
  // Five minutes old by the Board's clock: younger than Fresh check after, so opening Status starts nothing.
  expect(page.text).not.toContain("Checking now");
  expect(b.board.checking()).toBe(false);
}, SLOW);

test("[BD21][X06] look at Status: every warning says what is wrong and what to do, with its facts", async () => {
  const { t, b } = await ready();
  const admin = connect(t.home, ADMIN_LOGIN);
  await admin.unsafe("alter system set listen_addresses = '*'");
  await admin.close();
  writeFileSync(t.home.settings, "{ not json");
  t.tailscale.current = null;
  await b.post("/check", {});
  await b.settle();
  // Each named by its thing and its state, then what to do; its whole line is in its details.
  const want: [string, string, string][] = [
    ["The Hub's settings: cannot be read", "Fix the settings file on the main machine: the Board cannot open it yet.", "The Hub's settings cannot be read. Automatic repairs are paused."],
    [`Tailscale on ${t.machine}: not up`, `Start Tailscale on ${t.machine}: the Board has no button for it.`, `Tailscale is not up on ${t.machine}, so the other machines cannot reach the Hub.`],
    ["The Hub's database: listens wider than Tailscale", "Set it to listen only on the machine's Tailscale address and the machine itself: the Board cannot change that yet.", "The Hub's database listens on *, wider than Tailscale and the machine itself, so the Hub will not start."],
  ];
  let page = await b.get("/");
  const items = () => [...page.html.matchAll(/<li><h3>(.*?)<\/h3><p class="st-todo">([^<]*)<\/p>/g)].map((m) => `${m[1]!.replace(/<[^>]+>/g, "")} ${m[2]}`.replace(/&#39;|&amp;#39;/g, "'").replace(/&amp;/g, "&"));
  expect(items().length).toBe(3);
  for (const [name, todo, whole] of want) {
    expect(items()).toContain(`${name} ${todo}`);
    expect(page.text).toContain(whole);
  }
  expect(page.text).toContain("Automatic repairs are paused. Why: the settings file cannot be read");
  expect(page.text).toContain("Listens on: *");
  // While the database does not answer, Status still says what is wrong and what to do.
  writeFileSync(t.home.settings, JSON.stringify({ port: b.port }));
  t.tailscale.current = "127.0.0.1";
  await t.services.stop("database");
  await b.post("/check", {});
  await b.settle();
  page = await b.get("/");
  expect(items()).toContain("The Hub's database: not answering Start the Hub's database on the main machine: the Board has no button for it yet.");
  expect(page.text).toContain("Why: it is not running");
  await t.services.start("database");
  const reset = connect(t.home, ADMIN_LOGIN);
  await reset.unsafe("alter system reset listen_addresses");
  await reset.close();
  await b.stop();
}, SLOW);

test("[BD23][X06] a warning stays until a check sees its cause gone: no timer, restart or dismissal removes it; Seen exists only for a lost message or a gone machine", async () => {
  const { t, b: first } = await ready();
  const port = first.port;
  writeFileSync(t.home.settings, "{ not json");
  await first.post("/check", {});
  await first.settle();
  await first.stop();
  const admin = connect(t.home, ADMIN_LOGIN);
  const kinds = async () => (await admin`select kind from warnings order by kind`).map((r: any) => r.kind);
  expect(await kinds()).toEqual(["settings-unreadable"]);
  // A restart, and a month of the Board running by itself: the cause is still there, so the warning is too.
  writeFileSync(t.home.settings, JSON.stringify({ port }));
  const raised = async () => (await admin`select raised_at from warnings`).map((r: any) => new Date(r.raised_at).toISOString());
  const first_raised = await raised();
  const board = await startBoard({ home: t.home, tailscale: t.tailscale, clock: t.clock, machine: t.machine, log: t.log, programs: t.programs });
  onDone(() => board.stop());
  writeFileSync(t.home.settings, "{ not json");
  expect(await raised()).toEqual(first_raised);
  t.clock.advance(30 * 24 * 3600_000);
  await board.pending();
  // Still the same warning, raised once: nothing took it away to be raised again.
  expect(await kinds()).toEqual(["settings-unreadable"]);
  expect(await raised()).toEqual(first_raised);
  expect(Number((await admin`select count(*)::int as n from history where what->>'key' = 'historyRaised'`)[0].n)).toBe(1);
  const base = `http://127.0.0.1:${port}`;
  const press = (path: string, form: Record<string, string> = {}) => fetch(base + path, { method: "POST", body: new URLSearchParams(form), headers: { origin: base, "sec-fetch-site": "same-origin" } });
  const page = async () => await (await fetch(base + "/")).text();
  // No Seen for it, and a Seen sent anyway is refused and changes nothing.
  expect(await page()).not.toContain(">Seen</button>");
  const key = (await admin`select key from warnings`)[0].key;
  expect((await press("/seen", { key })).status).toBe(404);
  expect(await kinds()).toEqual(["settings-unreadable"]);
  // The check sees the cause gone (the settings parse again), and only then is it removed, said in the history.
  writeFileSync(t.home.settings, JSON.stringify({ port }));
  await (await press("/check")).text();
  await board.pending();
  expect(await kinds()).toEqual([]);
  expect(await page()).toContain(`<b class="st-kind">Cleared:</b> The Hub's settings: cannot be read`);
  // A lost message's warning and a gone machine's, whose causes code can never see go, raised by their own code: the
  // check owns neither, so ordinary checks, the CLI's and the Board's, leave both; each has Seen, and Seen removes it.
  expect(CHECK_KINDS).not.toContain("lost-message");
  await raiseWarning(admin, t.machine, { kind: "lost-message", subject: "m1", what: { key: "lostWhat", slots: { kind: "A voice note", person: "Mara", chat: "kitchen", how: "lost" } }, todo: { key: "noWorkers" }, facts: [] }, t.clock.now());
  await raiseWarning(admin, t.machine, { kind: "machine-gone", subject: "pantry-pi", what: { key: "secretGoneWhat", slots: { machine: "pantry-pi", secrets: "none" } }, todo: { key: "noBackups" }, facts: [] }, t.clock.now());
  expect(t.cli(["check"]).code).toBe(0);
  t.clock.advance(60 * 60_000);
  await board.pending();
  await (await press("/check")).text();
  await board.pending();
  expect(await kinds()).toEqual(["lost-message", "machine-gone"]);
  expect((await page()).match(/>Seen<\/button>/g)?.length).toBe(2);
  const keyOf = async (kind: string) => (await admin`select key from warnings where kind = ${kind}`)[0].key;
  expect((await press("/seen", { key: await keyOf("lost-message") })).status).toBe(200);
  expect(await kinds()).toEqual(["machine-gone"]);
  expect((await press("/seen", { key: await keyOf("machine-gone") })).status).toBe(200);
  expect(await kinds()).toEqual([]);
  const after = await page();
  expect(after).toContain(`<b class="st-kind">Marked seen:</b> A voice note from Mara in kitchen: lost`);
  expect(after).toContain(`<b class="st-kind">Marked seen:</b> Secrets on pantry-pi: machine lost`);
  await admin.close();
}, SLOW);

test("[BD24][BD35][X18] Machines shows each machine's health, each share used and left of its total, and a value nothing records says not recorded", async () => {
  const { b } = await ready();
  const { text } = await b.get("/");
  const machines = text.slice(text.indexOf("Machines"), text.indexOf("History"));
  for (const label of ["Runner", "Memory", "Agents running", "Load", "Disk", "Temperature", "Last report"]) expect(machines).toContain(label);
  // Each share says how much is used and how much is left, with its total (X18).
  expect(machines).toMatch(/Memory [\d.]+ GB used, [\d.]+ GB left, of [\d.]+ GB/);
  expect(machines).toMatch(/Disk [\d.]+ GB used, [\d.]+ GB left, of [\d.]+ GB/);
  expect(machines).toMatch(/Load [\d.]+ programs waiting, on average over the last minute/);
  expect(machines).toContain("Runner not recorded");
  expect(machines).toContain("Agents running not recorded");
  expect(machines).toContain("Temperature not recorded");
  expect(machines).toContain("Last report 30 Nov 2026");
  await b.stop();
}, SLOW);

test("[X19] the Board shows only what is true: every value says when it was read, and one older than its page's limit says as of", async () => {
  const { t, b } = await ready();
  const admin = connect(t.home, ADMIN_LOGIN);
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const tx = admin.begin(async (q) => { await q`select * from machine_reports for update`; locked(); await held; });
  await isLocked;
  try {
    t.clock.advance(11 * 60_000);
    const { text } = await b.get("/");
    const machines = text.slice(text.indexOf("Machines"), text.indexOf("History"));
    expect(machines).toMatch(/Last report as of 30 Nov 2026 at \d\d:\d\d/);
  } finally {
    // Let go whatever happened, so the check waiting on the lock ends and the Board stops.
    release();
    await tx;
  }
  await b.settle();
  expect((await b.get("/")).text.match(/Last report (as of )?/)![0]).toBe("Last report ");
  await admin.close();
  // A page that cannot read the store says so, section by section, and never that there are no warnings.
  await t.services.stop("database");
  const down = (await b.get("/")).text;
  expect(down).not.toContain("No warnings.");
  expect(down).not.toContain("Nothing has happened yet");
  // Warnings, the cut-off turns waiting, each chat's cost, providers, machines and history.
  expect(down.match(/Cannot show this now: the Hub's database is not answering/g)?.length).toBe(6);
  expect(down).toContain("How often steps the Board could not do for you were shown cannot be read now.");
  await t.services.start("database");
  await b.stop();
}, SLOW);

test("[X19] a warning the Board holds from its own check that could not record goes once the store holds a newer check", async () => {
  const { t, b } = await ready();
  await t.services.stop("database");
  t.clock.advance(60_000);
  await b.post("/check", {});
  await b.settle();
  expect((await b.get("/")).text).toContain("The Hub's database does not answer");
  await t.services.start("database");
  // A check run elsewhere, later, reaches the database and records: its warnings are the current ones.
  const later = await runCheck({ home: t.home, tailscale: t.tailscale, clock: new PinnedClock("2026-11-30T09:02:00Z"), machine: t.machine, log: t.log, programs: t.programs });
  expect(later.recorded).toBe(true);
  const { text } = await b.get("/");
  expect(b.board.checking()).toBe(false);
  expect(text).toContain("No warnings.");
  expect(text.split("History")[0]).not.toContain("The Hub's database does not answer");
  await b.stop();
}, SLOW);

test("[BD25] Status has a history list: a warning raised and a warning gone are written to it, newest first", async () => {
  const { t, b } = await ready();
  t.tailscale.current = null;
  t.clock.advance(60_000);
  await b.post("/check", {});
  await b.settle();
  t.tailscale.current = "127.0.0.1";
  t.clock.advance(60_000);
  await b.post("/check", {});
  await b.settle();
  const { text } = await b.get("/");
  const history = text.slice(text.indexOf("History"));
  const gone = history.indexOf(`Cleared: Tailscale on ${t.machine}: not up`);
  const raised = history.indexOf(`Warning: Tailscale on ${t.machine}: not up`);
  expect(gone).toBeGreaterThan(0);
  expect(raised).toBeGreaterThan(gone);
  // A stored line this catalog no longer words as stored, or never had, shows as from another Hub version, and the
  // page around it still shows.
  const admin = connect(t.home, ADMIN_LOGIN); onDone(() => admin.close());
  await admin`insert into history (at, level, what) values (${t.clock.now()}, 'info', ${{ key: "historyRaised", slots: { what: { key: "harvestBehindWarning", slots: { age: "3 days" } } } }})`;
  await admin`insert into history (at, level, what) values (${t.clock.now()}, 'info', ${{ key: "lineFromANewerHub", slots: { chat: "kitchen" } }})`;
  const after = (await b.get("/")).text;
  const rows = after.slice(after.indexOf("History"));
  expect(rows).toContain(line("storedLineOther"));
  expect(rows).not.toMatch(/\{\w+\}/);
  expect(rows).toContain(`Cleared: Tailscale on ${t.machine}`);
  await b.stop();
}, SLOW);

test("[X29] the log level setting decides what the logs record and what the Board's history shows; warnings always show", async () => {
  const { t, b } = await ready();
  const log = () => readFileSync(`${t.home.logs}/hub.log`, "utf8");
  expect(log()).toContain(" info The Board started on port ");
  expect(log()).not.toContain(" debug ");
  expect((await b.get("/")).text).not.toContain("The check ran and found");
  await b.post("/settings", { version: versionOf((await b.settings()).html), logLevel: "debug" });
  t.clock.advance(60_000);
  await b.post("/check", {});
  await b.settle();
  expect(log()).toContain(" debug A check started.");
  expect((await b.get("/")).text).toContain("The check ran and found 0 warnings.");
  await b.post("/settings", { version: versionOf((await b.settings()).html), logLevel: "error" });
  const before = log();
  t.tailscale.current = null;
  t.clock.advance(60_000);
  await b.post("/check", {});
  await b.settle();
  // At error, neither the check's start nor its warning end reaches the log, and the history shows no warning line.
  expect(log()).toBe(before);
  const page = await b.get("/");
  expect(page.text.slice(page.text.indexOf("History"))).toContain("Nothing has happened yet at this log level.");
  // The warning itself always shows on Status.
  expect(page.text).toContain(`Tailscale is not up on ${t.machine}`);
  await b.stop();
}, SLOW);

test("[BD43] each setting says in plain words what it does", async () => {
  const { b } = await ready();
  const { text } = await allSettings(b);
  // The backup's own settings say it on the Backup page (page 214).
  for (const key of SETTING_KEYS.filter((k) => SETTINGS[k].where !== "backup")) {
    expect(text).toContain(line(SETTINGS[key].label));
    expect(text).toContain(line(settingHelp(key)));
  }
  await b.stop();
}, SLOW);

test("[BD46][BD56] a save from a page opened before another change is refused, what was typed stays, and Show current values puts it next to the saved settings", async () => {
  const { t, b } = await ready();
  const phoneA = await b.get("/settings/advanced");
  const phoneB = await b.get("/settings/advanced");
  expect((await b.post("/settings", { version: versionOf(phoneA.html), tab: "advanced", checkEvery: "15" })).text).toContain("Saved");
  const refused = await b.post("/settings", { version: versionOf(phoneB.html), tab: "advanced", checkEvery: "45", freshCheckAfter: "12" });
  expect(refused.text).toContain("Not saved: someone changed these settings after you opened the page");
  expect(fieldOf(refused.html, "checkEvery")).toBe("45");
  expect(fieldOf(refused.html, "freshCheckAfter")).toBe("12");
  expect(refused.html).toMatch(/<button type="submit"[^>]*>Show current values<\/button>/);
  expect(readSettings(t.home.settings).settings.checkEvery).toBe(15);
  // Show current values: the saved values in the fields, what was typed next to them.
  const shown = await b.post("/settings/current", { tab: "advanced", checkEvery: "45", freshCheckAfter: "12" });
  expect(shown.text).toContain("Someone saved these settings after you opened the page. What you typed is shown beside each one: copy what you still want, then save");
  expect(fieldOf(shown.html, "checkEvery")).toBe("15");
  expect(shown.text).toContain("You typed: 45");
  expect(shown.text).toContain("You typed: 12");
  const again = await b.post("/settings", { version: versionOf(shown.html), checkEvery: "45" });
  expect(again.text).toContain("Saved");
  expect(readSettings(t.home.settings).settings.checkEvery).toBe(45);
  // A save over a settings file that does not parse is refused too, rather than writing the defaults over it.
  writeFileSync(t.home.settings, "{ not json");
  const unread = await b.post("/settings", { version: versionOf((await b.settings()).html), checkEvery: "50" });
  expect(unread.text).toContain("Not saved: the settings file cannot be read, and saving now would overwrite everything in it");
  expect(readFileSync(t.home.settings, "utf8")).toBe("{ not json");
  await b.stop();
}, SLOW);

test("[BD47] a Board on an added machine, whose settings are a copy, shows them and saves nothing", async () => {
  const { t, b } = await ready();
  const settings = JSON.parse(readFileSync(t.home.settings, "utf8"));
  writeFileSync(t.home.settings, JSON.stringify({ ...settings, copy: true, checkEvery: 20 }));
  const before = readFileSync(t.home.settings, "utf8");
  const page = await b.get("/settings/advanced");
  expect(page.text).toContain("This is a copy. Settings are changed on the main machine's Board");
  expect(fieldOf(page.html, "checkEvery")).toBe("20");
  const r = await b.post("/settings", { version: versionOf(page.html), checkEvery: "5" });
  expect(r.text).toContain("Not saved: settings are changed on the main machine's Board");
  expect(readFileSync(t.home.settings, "utf8")).toBe(before);
  expect(saveSettings(t.home.settings, { checkEvery: "5" }, readSettings(t.home.settings).version)).toMatchObject({ ok: false, why: "copy" });
  await b.stop();
}, SLOW);

test("[BD45] a warning from an added machine says as of that machine's last check, with its time", async () => {
  const { t, b } = await ready();
  const admin = connect(t.home, ADMIN_LOGIN);
  const at = new Date("2026-11-30T08:30:00Z");
  await recordCheck(admin, {
    machine: "pantry-pi", startedAt: at, endedAt: at, owns: CHECK_KINDS,
    findings: [{ kind: "tailscale-down", subject: "", what: { key: "tailscaleDownWhat", slots: { machine: "pantry-pi" } }, todo: { key: "tailscaleDownTodo", slots: { machine: "pantry-pi" } }, facts: [] }],
    health: { runner: null, memoryUsedGb: 1, memoryFreeGb: 3, memoryTotalGb: 4, chatsLoaded: null, load: 0.1, diskUsedGb: 20, diskFreeGb: 10, diskTotalGb: 30, temperature: null },
  });
  await admin.close();
  writeFileSync(t.home.settings, JSON.stringify({ port: b.port, timeZone: "UTC" }));
  t.tailscale.current = null;
  await b.post("/check", {});
  await b.settle();
  const { text } = await b.get("/");
  expect(text).toContain("Tailscale on pantry-pi: not up Start Tailscale on pantry-pi: the Board has no button for it. Checked: as of pantry-pi's last check, 30 Nov 2026 at 08:30");
  // This machine's warning also carries the time of its own observation (X19).
  expect(text).toContain(`Checked: as of ${t.machine}'s last check, 30 Nov 2026 at 09:00`);
  await b.stop();
}, SLOW);

test("[X03] no line on any page or warning holds a command, a flag, a service's name, an id or a file path; a gap line adds one to the gap count", async () => {
  const { t, b } = await ready();
  const gaps = async () => Number((await b.get("/")).text.match(/were shown (\d+) times/)![1]);
  const none = await gaps();
  writeFileSync(t.home.settings, "{ not json");
  t.tailscale.current = null;
  // The scheduled check, so no page is drawn while it runs.
  t.clock.advance(60 * 60_000);
  await b.settle();
  // Two gap lines on the page: the settings warning's and Tailscale's "what to do".
  const shown = await gaps();
  expect(shown).toBe(none + 2);
  // The count is kept: the next open adds the two it shows again.
  expect(await gaps()).toBe(shown + 2);
  writeFileSync(t.home.settings, JSON.stringify({ port: b.port, dashboards: "http://grafana.local:3000" }));
  for (const path of [...PAGES, "/dashboards", "/nowhere"]) {
    const { text } = await b.get(path);
    expect(shownProblems(text)).toEqual([]);
    for (const inner of [t.home.root, "PGSQL", "hub_admin", "settings.json"]) expect(text).not.toContain(inner);
  }
  await b.stop();
}, SLOW);

test("[X16][BD10] settings keep defaults in code, save changes and the household zone, and the Board changes every setting but its own address", async () => {
  const t = testHome();
  expect(readSettings(t.home.settings)).toMatchObject({ settings: DEFAULTS(), copy: false, version: "none" });
  await t.install();
  // Only a setting's own name is a setting: one that names a part of every object is unknown, and the file unreadable.
  writeFileSync(t.home.settings, JSON.stringify({ constructor: 1 }));
  let problem = "";
  expect(() => { problem = String(readSettings(t.home.settings).problem); }).not.toThrow();
  expect(problem).toBe("the settings file cannot be read: The settings include an unknown setting");
  rmSync(t.home.settings);
  const b = await testBoard(t);
  const page = await allSettings(b);
  for (const key of SETTING_KEYS) {
    // A setting made of two controls names each after it, so one taken in parts counts as its field.
    const input = new RegExp(`<(input|select|textarea)[^>]*name="${key}(-[a-z0-9]+)?"`).test(page.html);
    expect([key, input]).toEqual([key, SETTINGS[key].where === "board"]);
  }
  expect(SETTING_KEYS.filter((k) => SETTINGS[k].where === "file")).toEqual(["address", "port", "otherNames", "zoneFolder"]);
  await b.post("/settings", { version: versionOf(page.html), checkEvery: "90", timeZone: DEFAULTS().timeZone, logLevel: "info", dashboards: "", freshCheckAfter: "10" });
  expect(JSON.parse(readFileSync(t.home.settings, "utf8"))).toEqual({ port: b.port, checkEvery: 90, timeZone: DEFAULTS().timeZone });
  await b.stop();
}, SLOW);
