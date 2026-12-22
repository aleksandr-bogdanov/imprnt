import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testBoard, type TestBoard } from "../board/test-board.ts";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import type { Preset } from "../engines/presets.ts";
import { DEFAULTS } from "../settings/settings.ts";
import { CLI, doneAll, onDone, testHome } from "../test-home.ts";
import { startChats } from "../chat/runtime.ts";
import { writeScript } from "../engines/test-engine.ts";
import { chatHome, OPUS, runUntil, setting, type ChatHome } from "../chat/test-chats.ts";
import { closeLogins, endedCodes, endLogins, handPasted, linkIn, loginEnded, machineLogins, ownLink } from "./command.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { copiesOf, holds, madeUp } from "../secrets/test-secrets.ts";
import { fakeLogin } from "../engines/test-engine.ts";
import { line as catalogLine } from "../text/catalog.ts";

// A plan login from the phone (LG03 to LG07 LG10 LG26): a press on the provider's Board page, the engine's own login run
// on that machine in the login's own engine home, its link and code in General and on the Board, Cancel and the link's
// life ending it with nothing kept.

afterEach(doneAll, 60_000);

const SLOW = 180_000;
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };

const lines = async (h: ChatHome, place: string) => (await h.said("discord", place)).map((l) => l.replace(/^-# /, ""));

/** Moves the clock a second at a time, letting the login's own process write meanwhile, until `ok` holds. */
async function until(h: ChatHome, ok: () => Promise<boolean>, most = 60): Promise<boolean> {
  for (let i = 0; i < most; i++) {
    if (await ok()) return true;
    await h.run(1);
    await Bun.sleep(50);
  }
  return await ok();
}

/** A household on one plan whose login on this machine is gone, its chats running, and its Board. */
async function setUp(preset: Preset): Promise<{ h: ChatHome; b: TestBoard; general: string }> {
  const h = await chatHome({ preset });
  rmSync(engineHome(h.t.home, preset.engine, HOUSEHOLD_LOGIN), { recursive: true, force: true });
  const { discord } = await h.person("Mara Lind", { discord: "111" });
  const b = await testBoard(h.t);
  await h.start();
  await h.run(1);
  return { h, b, general: discord!.place };
}

const loginRows = (h: ChatHome) => h.sql`select * from plan_logins order by id` as Promise<any[]>;

/** The fake engine's login runs that are still alive, and the commands each started, by the process ids their records name. */
function aliveLogins(dir: string): number[] {
  const children = existsSync(join(dir, "login-children")) ? readFileSync(join(dir, "login-children"), "utf8").split("\n").filter(Boolean).map(Number) : [];
  return [...readdirSync(join(dir, "calls")).filter((n) => n.endsWith("-login.json")).map((n) => Number(n.split("-")[1])), ...children]
    .filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
}

/** Waits a little for processes just killed to be gone. */
async function gone(dir: string): Promise<number[]> {
  for (let i = 0; i < 50 && aliveLogins(dir).length; i++) await Bun.sleep(20);
  return aliveLogins(dir);
}

test("[LG10][LG03][LG04] a provider's page lists every machine that can hold its login, from the settings: one without a login offers Log in; the press runs the engine's own login on that machine, in its own engine home, and its link and code reach General and the Board", async () => {
  const { h, b, general } = await setUp(CODEX);
  setting(h, { logins: [{ engine: "codex", machines: [h.t.machine, "attic"] }] });
  const page = await b.get("/providers/codex");
  expect(page.text).toContain(`${h.t.machine}: Signed out`);
  // A machine out of touch offers Log in too: the login waits for it, and the row says it is offline.
  expect(page.text).toContain(`attic: ${catalogLine("loginRowOffline")} Sign in Chats`);
  // Only a machine and login the page lists can be pressed for: nothing typed names a folder of its own.
  expect((await b.post("/providers/codex/login", { machine: h.t.machine, login: "../../elsewhere" })).status).toBe(404);
  expect((await b.post("/providers/codex/login", { machine: "cellar", login: "household" })).status).toBe(404);
  h.script({ login: { link: "https://auth.openai.com/codex/device", code: "WXYZ-QRSTU", then: "wait" } });
  const pressed = await b.post("/providers/codex/login", { machine: h.t.machine, login: "household" });
  expect(pressed.text).toContain(`${h.t.machine}: Starting sign-in`);
  const line = catalogLine("lineLoginLinkCode", { provider: "ChatGPT", machine: h.t.machine, link: "https://auth.openai.com/codex/device", code: "WXYZ-QRSTU" });
  expect(await until(h, async () => (await lines(h, general)).includes(line))).toBe(true);
  const shown = (await b.get("/providers/codex")).text;
  expect(shown).toContain(catalogLine("loginRowWaiting"));
  expect(shown).toContain("https://auth.openai.com/codex/device");
  expect(shown).toContain("Code: WXYZ-QRSTU");
  // The engine's own login, on this machine, its home the login's own engine home there.
  const call = h.t.engines.calls().find((c) => c.args[0] === "login")!;
  expect(call.args).toEqual(["login", "-c", 'cli_auth_credentials_store="file"', "-c", 'forced_login_method="chatgpt"', "--device-auth"]);
  expect(call.env.CODEX_HOME).toBe(engineHome(h.t.home, "codex", HOUSEHOLD_LOGIN));
  expect(call.env.HOME).toBe(h.t.fakeHome);
}, SLOW);

test("[LG05][LG09] a Claude login finishes when the browser sign-in does: the code its approval page shows is pasted on the Board and written to the login; it reads \"not verified yet\" until a real reply proves it, then \"logged in\"", async () => {
  const { h, b, general } = await setUp(OPUS);
  h.script({ login: { link: "https://claude.ai/oauth/authorize?code=true&state=abc", paste: true, then: "finish" } });
  // Until the machine has the link, the page reads itself again.
  expect((await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" })).html).toContain(`http-equiv="refresh" content="3; url=/providers/claude-code"`);
  const line = catalogLine("lineLoginLinkPaste", { provider: "Claude", machine: h.t.machine, link: "https://claude.ai/oauth/authorize?code=true&state=abc", address: `http://${h.t.machine}:${b.port}` });
  expect(await until(h, async () => (await lines(h, general)).includes(line))).toBe(true);
  const [row] = await loginRows(h);
  const waits = await b.get("/providers/claude-code");
  expect(waits.text).toContain(catalogLine("loginPasteLabel"));
  // With a code to paste, the page's script watches the sign-in instead, so nothing typed is lost.
  const watch = `data-watch="${row.id}:waiting"`;
  expect(waits.html).toContain(watch);
  expect(waits.html).not.toContain("http-equiv=\"refresh\"");
  const code = madeUp("pasted-");
  const sent = await b.post("/providers/claude-code/code", { id: String(row.id), code });
  expect(sent.text).toContain(catalogLine("loginRowChecking"));
  expect(sent.html).toContain(watch);
  expect(sent.text).not.toContain(catalogLine("loginPasteLabel"));
  expect(await until(h, async () => (await loginRows(h))[0].state === "done")).toBe(true);
  // The login got a code; which one, the test of the hand-over shows, as no record of the fake's holds it.
  expect(readFileSync(join(h.t.engines.dir, "pasted"), "utf8")).toBe("received");
  // Nothing of the login is kept: no link, no code, and the pasted code nowhere, its file and its row gone (SE04).
  expect((await loginRows(h)).map((r) => [r.link, r.code])).toEqual([[null, null]]);
  expect((await h.sql`select count(*)::int as n from secrets where name like 'codes/%'`)[0].n).toBe(0);
  expect(await copiesOf(h.t.root, [h.t.home], h.sql, code)).toEqual([]);
  expect(existsSync(join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), ".credentials.json"))).toBe(true);
  const done = await b.get("/providers/claude-code");
  expect(done.text).toContain(`${h.t.machine}: ${catalogLine("loginRowUnverified")}`);
  expect(done.html).not.toContain("data-watch");
  h.script({});
  const m = h.discord.say(general, "111", "hello");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await b.get("/providers/claude-code")).text).toContain(`${h.t.machine}: Signed in, checked`);
}, SLOW);

test("[LG41] a plan login shows the account its engine's status names, with Change to start a new login; an engine whose status names none says the account is not known", async () => {
  const { h, b } = await setUp(OPUS);
  h.script({ login: { link: "https://claude.ai/oauth/authorize?code=true&state=abc", then: "finish" }, account: "mara@example.test" });
  await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => (await loginRows(h))[0]?.state === "done")).toBe(true);
  expect((await b.get("/providers/claude-code")).text).toContain(`${h.t.machine}: ${catalogLine("loginRowUnverified")} · Signed in as mara@example.test Change`);
  // The status the Hub read is the engine's own, in the login's own engine home.
  const status = h.t.engines.calls().find((c) => c.args.join(" ") === "auth status");
  expect(status?.env.CLAUDE_CONFIG_DIR).toBe(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN));
  // Change starts a new login, for another account.
  h.script({ login: { link: "https://claude.ai/oauth/authorize?code=true&state=def", then: "finish" }, account: "mara.work@example.test" });
  expect((await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" })).text).toContain(catalogLine("loginRowAsked"));
  expect(await until(h, async () => (await loginRows(h))[1]?.state === "done")).toBe(true);
  expect((await b.get("/providers/claude-code")).text).toContain(`${h.t.machine}: ${catalogLine("loginRowUnverified")} · Signed in as mara.work@example.test Change`);
}, SLOW);

test("[LG41][LG04] a Claude login's account is the email of its status object, read while the login is still this machine's: a slow status still ends the login as done, and an email-shaped folder the status names is no account", async () => {
  const { h, b } = await setUp(OPUS);
  // The status answers only after a few of the machine's passes.
  h.script({ login: { link: "https://claude.ai/oauth/authorize?code=true&state=abc", then: "finish" }, account: "mara@example.test", statusDelay: 3000 });
  await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => ["done", "failed", "cancelled", "expired"].includes((await loginRows(h))[0]?.state), 400)).toBe(true);
  expect((await loginRows(h))[0].state).toBe("done");
  expect((await b.get("/providers/claude-code")).text).toContain(`${h.t.machine}: ${catalogLine("loginRowUnverified")} · Signed in as mara@example.test Change`);
  // A status whose email is null names no account, whatever its folders are called.
  h.script({ login: { link: "https://claude.ai/oauth/authorize?code=true&state=def", then: "finish" }, projectsDirectory: "/srv/sam@example.test/projects" });
  await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => (await loginRows(h))[1]?.state === "done")).toBe(true);
  expect((await b.get("/providers/claude-code")).text).toContain(`${h.t.machine}: ${catalogLine("loginRowUnverified")} · Unknown account Change`);
}, SLOW);

test("[LG06] Cancel pressed while a finished login's account is read ends that status too: nothing of it keeps running and nothing is kept", async () => {
  const { h, b } = await setUp(OPUS);
  h.script({ login: { link: "https://claude.ai/oauth/authorize?code=true&state=abc", then: "finish" }, account: "mara@example.test", statusDelay: 60_000 });
  await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" });
  const statusPid = () => {
    const f = readdirSync(join(h.t.engines.dir, "calls")).find((n) => n.endsWith("-status.json"));
    return f ? Number(f.split("-")[1]) : null;
  };
  expect(await until(h, async () => statusPid() !== null)).toBe(true);
  const credential = join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), ".credentials.json");
  expect(existsSync(credential)).toBe(true);
  const [row] = await loginRows(h);
  await b.post("/providers/claude-code/cancel", { id: String(row.id) });
  expect(await until(h, async () => (await loginRows(h))[0].state === "cancelled")).toBe(true);
  expect(existsSync(credential)).toBe(false);
  const alive = () => { try { process.kill(statusPid()!, 0); return true; } catch { return false; } };
  for (let i = 0; i < 50 && alive(); i++) await Bun.sleep(20);
  expect(alive()).toBe(false);
  expect(await h.sql`select * from logins where account is not null`).toEqual([]);
}, SLOW);

test("[LG41] Codex's login status names no account: its plan login reads account not known, with Change", async () => {
  const { h, b } = await setUp(CODEX);
  h.script({ login: { link: "https://auth.openai.com/codex/device", code: "WXYZ-QRSTU", then: "finish" }, account: "mara@example.test" });
  await b.post("/providers/codex/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => (await loginRows(h))[0]?.state === "done")).toBe(true);
  expect((await b.get("/providers/codex")).text).toContain(`${h.t.machine}: ${catalogLine("loginRowUnverified")} · Unknown account Change`);
}, SLOW);

test("[LG06] Cancel stops a login on its way: its process group ends and nothing of it is kept", async () => {
  const { h, b } = await setUp(CODEX);
  h.script({ login: { link: "https://auth.openai.com/codex/device", code: "WXYZ-QRSTU", then: "wait" } });
  await b.post("/providers/codex/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => (await loginRows(h))[0]?.state === "waiting")).toBe(true);
  // The login and the command it started, one process group.
  expect(aliveLogins(h.t.engines.dir).length).toBe(2);
  const [row] = await loginRows(h);
  await b.post("/providers/codex/cancel", { id: String(row.id) });
  expect(await until(h, async () => (await loginRows(h))[0].state === "cancelled")).toBe(true);
  expect((await loginRows(h)).map((r) => [r.link, r.code])).toEqual([[null, null]]);
  expect(await gone(h.t.engines.dir)).toEqual([]);
  expect(existsSync(join(engineHome(h.t.home, "codex", HOUSEHOLD_LOGIN), "auth.json"))).toBe(false);
  expect((await b.get("/providers/codex")).text).toContain(`${h.t.machine}: Signed out`);
  // A login asked of a machine that is off ends at Cancel, though that machine never started it.
  setting(h, { logins: [{ engine: "codex", machines: [h.t.machine, "attic"] }] });
  await b.post("/providers/codex/login", { machine: "attic", login: "household" });
  const asked = (await loginRows(h)).find((r) => r.machine === "attic")!;
  expect(asked.state).toBe("asked");
  await b.post("/providers/codex/cancel", { id: String(asked.id) });
  expect((await loginRows(h)).find((r) => r.machine === "attic")!.state).toBe("cancelled");
}, SLOW);

releaseTest("[LG07] a login link and its code work for Login link life, 15 minutes by default: then the login ends and nothing of it is kept", async () => {
  expect(DEFAULTS().loginLinkLife).toBe(15);
  const { h, b } = await setUp(CODEX);
  h.script({ login: { link: "https://auth.openai.com/codex/device", code: "WXYZ-QRSTU", then: "wait" } });
  await b.post("/providers/codex/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => (await loginRows(h))[0]?.state === "waiting")).toBe(true);
  await h.run(14 * 60);
  expect((await loginRows(h))[0].state).toBe("waiting");
  await h.run(60);
  expect(await until(h, async () => (await loginRows(h))[0].state === "expired")).toBe(true);
  expect((await loginRows(h)).map((r) => [r.link, r.code])).toEqual([[null, null]]);
  expect(await gone(h.t.engines.dir)).toEqual([]);
}, SLOW);

test("[LG26] a login link is shown only when it points to the provider's own site: one to another host ends the login, reaches no chat and shows no link", async () => {
  expect(ownLink("codex", "https://auth.openai.com/codex/device")).toBe(true);
  expect(ownLink("codex", "https://auth.openai.com.evil.example/codex/device")).toBe(false);
  expect(ownLink("claude-code", "https://claude.ai/oauth/authorize")).toBe(true);
  expect(ownLink("claude-code", "http://claude.ai/oauth/authorize")).toBe(false);
  expect(ownLink("claude-code", "https://evil.example/?claude.ai")).toBe(false);
  expect(linkIn("1. Open this link\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mABCD-12345\u001b[0m\n"))
    .toEqual({ link: "https://auth.openai.com/codex/device", code: "ABCD-12345" });
  // What a pipe hands over in pieces is read only once whole: a link cut before its end, a code before its line ends.
  expect(linkIn("If the browser didn't open, visit: https://claude.ai/oauth/authorize?code=tr")).toBeNull();
  expect(linkIn("If the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&state=abc\n")).toEqual({ link: "https://claude.ai/oauth/authorize?code=true&state=abc", code: null });
  expect(linkIn("1. Open this link\n   https://auth.openai.com/codex/device\n\n2. Enter this one-time code\n   ABCD")!.code).toBeNull();
  expect(linkIn("1. Open this link\n   https://auth.openai.com/codex/device\n\n2. Enter this one-time code\n   ABCD-12345\n")!.code).toBe("ABCD-12345");
  const { h, b, general } = await setUp(CODEX);
  h.script({ login: { link: "https://auth.openai.example.com/codex/device", code: "WXYZ-QRSTU", then: "wait" } });
  await b.post("/providers/codex/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => (await loginRows(h))[0]?.state === "failed")).toBe(true);
  expect((await loginRows(h))[0].why).toBe(catalogLine("loginLinkForeign", { host: "auth.openai.example.com", provider: "ChatGPT" }));
  await h.run(3);
  expect((await lines(h, general)).filter((l) => l.includes("login"))).toEqual([]);
  const failedPage = await b.get("/providers/codex");
  expect(failedPage.text).toContain("Sign-in failed: the sign-in link pointed to auth.openai.example.com");
  expect(failedPage.html).not.toContain('href="https://auth.openai.example.com');
}, SLOW);

test("[LG08][LG13] a missing login is noticed by itself at a start: the engine refuses the first reply, every person who uses it is told it has no login, and the Board's provider shows it", async () => {
  const { h, b, general } = await setUp(OPUS);
  const m = h.discord.say(general, "111", "hello");
  const line = catalogLine("lineLoginMissing", { provider: "Claude", machine: h.t.machine, address: `http://${h.t.machine}:${b.port}`, button: "Sign in" });
  expect(await until(h, async () => (await lines(h, general)).includes(line))).toBe(true);
  expect((await h.message(m.id)).held).toBe("login");
  expect((await b.get("/providers/claude-code")).text).toContain(`${h.t.machine}: Stopped working 30 Nov 2026 at 09:00: ${catalogLine("turnNotLoggedIn", { program: "Claude Code" })} Sign in Chats`);
  expect((await b.get("/")).text).toContain(catalogLine("loginBrokenWhat", { provider: "Claude", machine: h.t.machine, why: catalogLine("turnNotLoggedIn", { program: "Claude Code" }) }));
  // The first login: once a real reply on it works, those told hear it is logged in and works (LG13).
  fakeLogin(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  h.t.clock.advance(5 * 60_000);
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect(await until(h, async () => (await lines(h, general)).includes(catalogLine("lineLoginFirst", { provider: "Claude", machine: h.t.machine })))).toBe(true);
}, SLOW);


test("[LG04] the press runs the engine's own login on the machine it names and only there, in that machine's own engine home", async () => {
  const { h, b, general } = await setUp(CODEX);
  setting(h, { logins: [{ engine: "codex", machines: [h.t.machine, "attic"] }] });
  // A second machine, "attic", with its own Hub home and its own engine programs, its chats running beside this one's.
  const far = testHome();
  mkdirSync(far.home.root, { recursive: true });
  copyFileSync(h.t.home.settings, far.home.settings);
  const attic = startChats({ home: far.home, sql: h.sql, clock: h.t.clock, machine: "attic", log: h.t.log, apps: {}, parts: { read: false, post: false, turns: true },
    turn: { home: far.home, programs: far.programs, sql: h.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: far.work } });
  onDone(() => attic.stop({ endTurns: true }));
  writeScript(far.engines.dir, { login: { link: "https://auth.openai.com/codex/device", code: "ATTI-C1234", then: "wait" } });
  h.script({ login: { link: "https://auth.openai.com/codex/device", code: "HERE-00000", then: "wait" } });
  await b.post("/providers/codex/login", { machine: "attic", login: "household" });
  const line = catalogLine("lineLoginLinkCode", { provider: "ChatGPT", machine: "attic", link: "https://auth.openai.com/codex/device", code: "ATTI-C1234" });
  expect(await until(h, async () => (await lines(h, general)).includes(line))).toBe(true);
  const ran = far.engines.calls().filter((c) => c.args[0] === "login");
  expect(ran.map((c) => c.env.CODEX_HOME)).toEqual([engineHome(far.home, "codex", HOUSEHOLD_LOGIN)]);
  expect(h.t.engines.calls().filter((c) => c.args[0] === "login")).toEqual([]);
  await attic.stop({ endTurns: true });
  expect(await gone(far.engines.dir)).toEqual([]);
}, SLOW);

test("[LG06] a login is taken once: two starts of one asked login run one command, and the chats' stop ends every login they started, the commands it started too", async () => {
  const { h, b } = await setUp(CODEX);
  h.script({ login: { link: "https://auth.openai.com/codex/device", code: "WXYZ-QRSTU", then: "wait" } });
  await h.stop();
  await b.post("/providers/codex/login", { machine: h.t.machine, login: "household" });
  // Two processes of this machine find the same asked login at once: one takes it, whichever.
  const other = testHome();
  mkdirSync(other.home.root, { recursive: true });
  copyFileSync(h.t.home.settings, other.home.settings);
  // Whatever the test meets, both homes' logins end before their folders go, and their processes are gone first.
  onDone(async () => { endLogins(h.t.home); endLogins(other.home); await gone(h.t.engines.dir); });
  const deps = (home: typeof h.t.home) => ({ sql: h.sql, clock: h.t.clock, machine: h.t.machine, home, programs: h.t.programs });
  await Promise.all([machineLogins(deps(h.t.home)), machineLogins(deps(other.home))]);
  for (let i = 0; i < 50 && h.t.engines.calls().filter((c) => c.args[0] === "login").length < 1; i++) await Bun.sleep(20);
  await Bun.sleep(200);
  expect(h.t.engines.calls().filter((c) => c.args[0] === "login").length).toBe(1);
  // Each process's teardown ends the logins it started, and only those: together they leave none.
  expect(await until(h, async () => (await loginRows(h))[0].state === "waiting")).toBe(true);
  expect(aliveLogins(h.t.engines.dir).length).toBe(2);
  endLogins(other.home);
  endLogins(h.t.home);
  expect(await gone(h.t.engines.dir)).toEqual([]);
}, SLOW);

test("[LG06] the chats' stop ends every login they started, the commands it started too", async () => {
  const { h, b } = await setUp(CODEX);
  h.script({ login: { link: "https://auth.openai.com/codex/device", code: "WXYZ-QRSTU", then: "wait" } });
  onDone(async () => { endLogins(h.t.home); await gone(h.t.engines.dir); });
  await b.post("/providers/codex/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => (await loginRows(h))[0]?.state === "waiting")).toBe(true);
  expect(aliveLogins(h.t.engines.dir).length).toBe(2);
  await h.stop();
  expect(await gone(h.t.engines.dir)).toEqual([]);
}, SLOW);

test("[LG06] a Cancel accepted before the login ended wins: a command that finishes after it ends as cancelled and logs nothing in", async () => {
  const { h, b } = await setUp(CODEX);
  await h.stop();
  setting(h, { logins: [{ engine: "codex", machines: [h.t.machine, "attic"] }] });
  await b.post("/providers/codex/login", { machine: "attic", login: "household" });
  const [row] = await loginRows(h);
  // Its machine started it and it showed its link; the Cancel is accepted; then the command ends well before the next pass.
  await h.sql`update plan_logins set state = 'waiting', link = 'https://auth.openai.com/codex/device', started_at = ${h.t.clock.now()} where id = ${row.id}`;
  await b.post("/providers/codex/cancel", { id: String(row.id) });
  await loginEnded({ sql: h.sql, clock: h.t.clock, machine: "attic", home: h.t.home, programs: h.t.programs }, row, 0);
  expect((await loginRows(h)).map((r) => [r.state, r.link])).toEqual([["cancelled", null]]);
  expect(await h.sql`select * from logins where machine = 'attic'`).toEqual([]);
}, SLOW);

test("[LG05][SE04][SE02] a code pasted on the Board waits in the main machine's store, listed and never in the database; one pasted again before it is handed on is the one the login gets; it goes once taken, and with a login cancelled or expired", async () => {
  const { h, b } = await setUp(OPUS);
  await h.stop();
  const d = { sql: h.sql, clock: h.t.clock, machine: h.t.machine, home: h.t.home, programs: h.t.programs };
  const waiting = async () => {
    await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" });
    const row = (await loginRows(h)).at(-1);
    await h.sql`update plan_logins set state = 'waiting', link = 'https://claude.ai/oauth/authorize', started_at = ${h.t.clock.now()}, link_at = ${h.t.clock.now()} where id = ${row.id}`;
    return { row, file: join(h.t.home.secrets, "codes", "claude-code", "household", String(row.id)), name: `codes/claude-code/household/${row.id}` };
  };
  const listed = async (name: string) => (await h.sql`select holder, set_by from secrets where name = ${name}`).map((r: any) => `${r.holder} ${r.set_by}`);
  const { row, file, name } = await waiting();
  const first = madeUp("code-");
  const second = madeUp("code-");
  await b.post("/providers/claude-code/code", { id: String(row.id), code: first });
  // In its one file on this, the main machine, listed as typed on the Board; nowhere else, the database included.
  expect(holds(file, first)).toBe(true);
  expect(await listed(name)).toEqual([`${h.t.machine} board`]);
  expect(await copiesOf(h.t.root, [h.t.home], h.sql, first, [file])).toEqual([]);
  // A person pastes a corrected one before it is handed on: that one is written to the login, once.
  await b.post("/providers/claude-code/code", { id: String(row.id), code: second });
  const sent: string[] = [];
  const login = { send: (text: string) => { sent.push(text); } };
  await handPasted(d, row, login);
  await handPasted(d, row, login);
  expect(sent.map((t) => t === `${second}\n`)).toEqual([true]);
  expect([existsSync(file), (await listed(name)).length]).toEqual([false, 0]);
  for (const v of [first, second]) expect(await copiesOf(h.t.root, [h.t.home], h.sql, v)).toEqual([]);
  // A code pasted for a login then cancelled goes at once, on this machine, its own machine never asked; one pasted
  // after the Cancel is refused and kept nowhere.
  const third = madeUp("code-");
  await b.post("/providers/claude-code/code", { id: String(row.id), code: third });
  expect(holds(file, third)).toBe(true);
  await b.post("/providers/claude-code/cancel", { id: String(row.id) });
  expect([existsSync(file), (await listed(name)).length]).toEqual([false, 0]);
  const afterCancel = madeUp("code-");
  expect((await b.post("/providers/claude-code/code", { id: String(row.id), code: afterCancel })).text).toContain(catalogLine("macLoginBroken"));
  expect(existsSync(file)).toBe(false);
  // One pasted for a login whose link ran out goes at the main machine's next pass, its own machine never asked; and
  // neither a paste nor a take is accepted for it then.
  await machineLogins(d);
  const late = await waiting();
  const fourth = madeUp("code-");
  await b.post("/providers/claude-code/code", { id: String(late.row.id), code: fourth });
  h.t.clock.advance(16 * 60_000);
  const sent2: string[] = [];
  await handPasted(d, late.row, { send: (text: string) => { sent2.push(text); } });
  expect(sent2.length).toBe(0);
  await endedCodes(h.sql, h.t.home, h.t.clock.now());
  expect([existsSync(late.file), (await listed(late.name)).length]).toEqual([false, 0]);
  expect((await b.post("/providers/claude-code/code", { id: String(late.row.id), code: madeUp("code-") })).text).toContain(catalogLine("macLoginBroken"));
  expect(existsSync(late.file)).toBe(false);
  for (const v of [third, fourth, afterCancel]) expect(await copiesOf(h.t.root, [h.t.home], h.sql, v)).toEqual([]);
}, SLOW);

test("[SE16][LG04] a login whose start was claimed while its machine's retire closed its logins never starts: no engine login runs and no credential comes back", async () => {
  const { h, b } = await setUp(OPUS);
  await h.stop();
  h.script({ login: { link: "https://claude.ai/oauth/authorize?code=true", then: "finish" } });
  await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" });
  const [row] = await loginRows(h);
  const d = { sql: h.sql, clock: h.t.clock, machine: h.t.machine, home: h.t.home, programs: h.t.programs };
  // Another connection holds the row, so the machine's claim of it waits; the retire closes this machine's logins
  // meanwhile, and then the claim goes through.
  const [other, look] = [connect(h.t.home, machineLogin(h.t.machine), undefined, 1), connect(h.t.home, machineLogin(h.t.machine), undefined, 1)];
  onDone(async () => { await other.close(); await look.close(); });
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  let locked = () => {};
  const inLock = new Promise<void>((r) => { locked = r; });
  const holding = other.begin(async (tx) => { await tx`select id from plan_logins where id = ${row.id} for update`; locked(); await held; });
  await inLock;
  const pass = machineLogins(d);
  for (let i = 0; i < 250 && !(await look`select 1 from pg_locks where locktype = 'transactionid' and not granted`).length; i++) await Bun.sleep(20);
  await closeLogins(h.t.home);
  release();
  await holding;
  await pass;
  await Bun.sleep(500);
  expect((await loginRows(h))[0].state).toBe("running");
  expect(h.t.engines.calls().filter((c) => c.args[0] === "auth" && c.args[1] === "login").length).toBe(0);
  expect(existsSync(join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), ".credentials.json"))).toBe(false);
}, SLOW);

releaseTest("[LG10] a press for a machine that is off waits for it, however long: the login's life starts when that machine starts it", async () => {
  const { h, b, general } = await setUp(CODEX);
  setting(h, { logins: [{ engine: "codex", machines: [h.t.machine, "attic"] }] });
  await b.post("/providers/codex/login", { machine: "attic", login: "household" });
  // An hour passes with "attic" off: the press is still there.
  await h.run(60 * 60);
  expect((await loginRows(h)).map((r) => r.state)).toEqual(["asked"]);
  const far = testHome();
  mkdirSync(far.home.root, { recursive: true });
  copyFileSync(h.t.home.settings, far.home.settings);
  writeScript(far.engines.dir, { login: { link: "https://auth.openai.com/codex/device", code: "ATTI-C1234", then: "wait" } });
  const attic = startChats({ home: far.home, sql: h.sql, clock: h.t.clock, machine: "attic", log: h.t.log, apps: {}, parts: { read: false, post: false, turns: true },
    turn: { home: far.home, programs: far.programs, sql: h.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: far.work } });
  onDone(async () => { await attic.stop({ endTurns: true }); endLogins(far.home); await gone(far.engines.dir); });
  const line = catalogLine("lineLoginLinkCode", { provider: "ChatGPT", machine: "attic", link: "https://auth.openai.com/codex/device", code: "ATTI-C1234" });
  expect(await until(h, async () => (await lines(h, general)).includes(line))).toBe(true);
  expect((await loginRows(h)).map((r) => r.state)).toEqual(["waiting"]);
  await attic.stop({ endTurns: true });
  expect(await gone(far.engines.dir)).toEqual([]);
}, SLOW);

test("[LG09][LG02] a login that finished counts as held on its machine by the Hub's own records, with no credentials file: Claude Code keeps it in the keychain, which the Hub never reads", async () => {
  const { h, b, general } = await setUp(OPUS);
  const published = async () => ((await h.sql`select logins from in_touch where machine = ${h.t.machine}`)[0]?.logins ?? []) as string[];
  expect(await published()).not.toContain("claude-code");
  h.script({ login: { link: "https://claude.ai/oauth/authorize?code=true&state=abc", then: "finish", keychain: true } });
  await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => (await loginRows(h))[0].state === "done")).toBe(true);
  expect(existsSync(join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), ".credentials.json"))).toBe(false);
  expect(await until(h, async () => (await published()).includes("claude-code"))).toBe(true);
  h.script({});
  const m = h.discord.say(general, "111", "hello");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
}, SLOW);


test("[X42][LG06] Cancel refuses a linked login home without signing out an external credential", async () => {
  const { h, b } = await setUp(OPUS);
  await h.stop();
  const at = engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN);
  rmSync(at, { recursive: true, force: true });
  const outside = join(h.t.fakeHome, "outside-login");
  mkdirSync(outside);
  const credential = join(outside, ".credentials.json");
  writeFileSync(credential, "fixture credential");
  symlinkSync(outside, at);
  await h.sql`insert into plan_logins (engine, login, machine, asked_at, started_at, state, cancel)
              values ('claude-code', 'household', ${h.t.machine}, ${h.t.clock.now()}, ${h.t.clock.now()}, 'running', true)`;
  await machineLogins({ sql: h.sql, home: h.t.home, machine: h.t.machine, clock: h.t.clock, programs: h.t.programs });
  expect(existsSync(credential)).toBe(true);
  expect(readFileSync(credential, "utf8")).toBe("fixture credential");
  expect(h.t.engines.calls().filter((c) => c.args.includes("logout"))).toEqual([]);
  expect((await loginRows(h))[0].why).not.toBeNull();
  expect((await loginRows(h))[0].state).toBe("failed");
  expect((await b.get("/providers/claude-code")).text).toContain(catalogLine("loginCancelFailed", { why: catalogLine("secretSignOutFailed", { engine: "Claude Code" }) }));
}, SLOW);

test("[LG06] a login with no executable ends and Cancel cannot block the next login", async () => {
  const { h, b } = await setUp(OPUS);
  await h.stop();
  const at = engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN);
  rmSync(at, { recursive: true, force: true });
  mkdirSync(at, { recursive: true });
  rmSync(join(h.t.bin, "claude"));
  await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" });
  const d = { sql: h.sql, home: h.t.home, machine: h.t.machine, clock: h.t.clock, programs: h.t.programs };
  await machineLogins(d);
  const [row] = await loginRows(h);
  expect(row.state).toBe("failed");
  expect(row.started_at).toBeNull();
  await b.post("/providers/claude-code/cancel", { id: String(row.id) });
  await machineLogins(d);
  await b.post("/providers/claude-code/login", { machine: h.t.machine, login: "household" });
  expect((await loginRows(h)).map((r) => r.state)).toEqual(["failed", "asked"]);
  expect(h.t.engines.calls().filter((c) => c.args.includes("logout"))).toEqual([]);
}, SLOW);


test("[LG06][X05] failed sign-out ends Cancel with a visible reason and permits a subsequent login", async () => {
  const { h, b } = await setUp(CODEX);
  h.script({ login: { link: "https://auth.openai.com/codex/device", code: "WXYZ-QRSTU", then: "wait" } });
  onDone(async () => { endLogins(h.t.home); await gone(h.t.engines.dir); });
  await b.post("/providers/codex/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => (await loginRows(h))[0]?.state === "waiting")).toBe(true);
  const [row] = await loginRows(h);
  const at = engineHome(h.t.home, "codex", HOUSEHOLD_LOGIN);
  fakeLogin(at, "codex");
  // The actual logout subprocess refuses; preflight and the login command itself both succeeded.
  const executable = join(h.t.bin, "codex");
  const original = readFileSync(executable, "utf8");
  writeFileSync(executable, `#!${process.execPath}\nprocess.exit(1);\n`);
  await b.post("/providers/codex/cancel", { id: String(row.id) });
  await machineLogins({ sql: h.sql, home: h.t.home, machine: h.t.machine, clock: h.t.clock, programs: h.t.programs });
  const [failed] = await loginRows(h);
  expect(failed.state).toBe("failed");
  expect(failed.ended_at).not.toBeNull();
  expect([failed.link, failed.code]).toEqual([null, null]);
  expect(await gone(h.t.engines.dir)).toEqual([]);
  expect(existsSync(join(at, "auth.json"))).toBe(true);
  const reason = catalogLine("loginCancelFailed", { why: catalogLine("secretSignOutFailed", { engine: "Codex" }) });
  for (const url of ["/providers/codex", "/"]) {
    const page = (await b.get(url)).text;
    expect(page).toContain(reason);
    expect(page).not.toContain(catalogLine("loginRowWaiting"));
    expect(page).not.toContain("WXYZ-QRSTU");
  }
  writeFileSync(executable, original);
  await b.post("/providers/codex/login", { machine: h.t.machine, login: "household" });
  expect(await until(h, async () => (await loginRows(h))[1]?.state === "waiting")).toBe(true);
  const next = (await loginRows(h))[1];
  await b.post("/providers/codex/cancel", { id: String(next.id) });
  expect(await until(h, async () => (await loginRows(h))[1]?.state === "cancelled")).toBe(true);
  expect(existsSync(join(at, "auth.json"))).toBe(false);
}, SLOW);
