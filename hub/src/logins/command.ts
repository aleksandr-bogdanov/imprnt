import { engineProgram } from "../engines/installed.ts";
import type { SQL } from "bun";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import { engineHome } from "../engines/driver.ts";
import { ENGINE_NAMES } from "../engines/presets.ts";
import { linkFree, type Home } from "../home.ts";
import { keyHash } from "../machines/machines.ts";
import { askMain, joinedTo } from "../machines/joined.ts";
import type { Machine } from "../prerequisites.ts";
import { runProgram, startProgram, type Running } from "../runner.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { kindOf, setSecret, takeSecret, writeValue } from "../secrets/store.ts";
import { providerName } from "./state.ts";

// A plan login, run on the machine that keeps it (LG03 to LG07 LG26): a press on the Board leaves a row, and that
// machine's chats run the engine's own login there, in the login's own engine home, so the login lands where that
// machine keeps it and is never copied. Its link and code are read from what the command writes; a Claude login's code
// from its approval page, pasted on the Board, waits in the main machine's secret store until the login's machine takes
// it, and is written to the login's input; Cancel and the end of the link's life end it and keep nothing of it.

type PlanEngine = "claude-code" | "codex";

/**
 * Each engine's own login, as its help shows it (Claude Code 2.1.332: `claude auth login --claudeai`; codex-cli 0.163.0:
 * `codex login --device-auth`), with Codex kept to its ChatGPT login in a file of its home as its turns are, and the
 * variable that names the login's home. The hosts its link may point to are the provider's own: Claude's sign-in at
 * claude.ai and claude.com and the Console's at platform.claude.com (Claude Code docs, Authentication), Codex's at the
 * issuer auth.openai.com (codex-rs/login/src/server.rs, DEFAULT_ISSUER; rust-v0.163.0).
 */
const LOGINS: Record<PlanEngine, { program: string; args: string[]; home: string; hosts: string[] }> = {
  "claude-code": { program: "claude", args: ["auth", "login", "--claudeai"], home: "CLAUDE_CONFIG_DIR", hosts: ["claude.ai", "claude.com", "platform.claude.com"] },
  codex: { program: "codex", args: ["login", "-c", 'cli_auth_credentials_store="file"', "-c", 'forced_login_method="chatgpt"', "--device-auth"], home: "CODEX_HOME", hosts: ["auth.openai.com"] },
};

/**
 * Each engine's own sign-out (Claude Code docs, CLI reference: `claude auth logout`; codex-rs/cli/src/main.rs, the
 * `logout` subcommand), run in the login's own engine home, so the engine ends what it keeps and the Hub never reads it.
 */
const LOGOUTS: Record<PlanEngine, string[]> = { "claude-code": ["auth", "logout"], codex: ["logout"] };

/** How long an engine's sign-out may take. */
const LOGOUT_WAIT_MS = 15_000;

/**
 * Signs out every plan login this machine holds, each by its engine's own sign-out in its engine home, as a retired
 * machine does (SE16 LG04). Null when every one of them signed out; else why one did not (X05).
 */
export async function signOutPlans(home: Home, programs: Machine, clock: Clock): Promise<Line | null> {
  let why: Line | null = null;
  for (const engine of Object.keys(LOGOUTS) as PlanEngine[]) {
    const dir = join(home.engines, engine);
    if (linkFree(home.root, dir) !== "ok") continue;
    for (const login of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
      const failed = await signOutPlan(home, programs, clock, engine, login);
      why ??= failed;
    }
  }
  return why;
}

/** Ends one engine-owned credential without reading or copying it (LG04 LG06). */
async function signOutPlan(home: Home, programs: Machine, clock: Clock, engine: PlanEngine, login: string): Promise<Line | null> {
  const at = engineHome(home, engine, login);
  const checked = linkFree(home.root, at);
  if (checked === "absent") return null;
  if (checked === "refused") return line("secretSignOutFailed", { engine: line(ENGINE_NAMES[engine]) });
  const program = engineProgram(home, programs, engine);
  if (!program) return line("turnNoProgram", { program: line(ENGINE_NAMES[engine]) });
  const r = await runProgram([program, ...LOGOUTS[engine]], {
    cwd: at, clock, withinMs: LOGOUT_WAIT_MS,
    env: { PATH: programs.path, HOME: programs.home, LANG: "C.UTF-8", [LOGINS[engine].home]: at, DISABLE_AUTOUPDATER: "1" },
  });
  return r?.code === 0 ? null : line("secretSignOutFailed", { engine: line(ENGINE_NAMES[engine]) });
}

/** How long an engine's login status may take before the login is kept with no account. */
const STATUS_WAIT_MS = 15_000;

/**
 * The account a login is signed in to, where its engine's own status names one (LG41). Claude Code 2.1.332's `claude
 * auth status` writes one JSON object (its default output, `--json`) and exits 0 only when logged in; for a claude.ai
 * login the object's `email` is the account, or null (published package @anthropic-ai/claude-code-linux-x64 2.1.332,
 * the `auth status` command). The status runs as the login did, in its engine home; one that fails, writes no such
 * object, or does not answer in time leaves the account not known. Codex's `codex login status` names only how it is
 * logged in (codex-rs/cli/src/login.rs, rust-v0.163.0), so a Codex login's account is not known.
 */
async function accountOf(d: CommandDeps, r: { id: number; engine: string; login: string }): Promise<string | null> {
  if (r.engine !== "claude-code") return null;
  const spec = LOGINS["claude-code"];
  const program = engineProgram(d.home, d.programs, r.engine as PlanEngine);
  if (!program) return null;
  const home = engineHome(d.home, "claude-code", r.login);
  const running = startProgram([program, "auth", "status"], { cwd: home, env: { PATH: d.programs.path, HOME: d.programs.home, LANG: "C.UTF-8", [spec.home]: home, DISABLE_AUTOUPDATER: "1" } });
  // The status is the login's process now, so Cancel and the chats' stop end it as they would the login.
  const key = keyOf(d, Number(r.id));
  if (RUNNING.has(key)) RUNNING.set(key, running);
  const limit = setTimeout(() => running.end(), STATUS_WAIT_MS);
  try {
    const [said = ""] = await Promise.all(running.output.map((o) => new Response(o).text().catch(() => "")));
    if ((await running.exited) !== 0) return null;
    const text = said.replace(ANSI, "");
    const status = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as { email?: unknown };
    return typeof status.email === "string" && status.email ? status.email : null;
  } catch { return null; } finally { clearTimeout(limit); running.end(); }
}

/** Whether a link points to the provider's own site: its host is one of the engine's, exactly (LG26). */
export function ownLink(engine: PlanEngine, link: string): boolean {
  try {
    const u = new URL(link);
    return u.protocol === "https:" && LOGINS[engine].hosts.includes(u.hostname);
  } catch { return false; }
}

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/**
 * The link and code in what a login wrote so far, each only once it is written whole: a link once something that ends
 * it follows, a code once its line ends, as a pipe may hand either over in pieces. Codex prints its link, then its code
 * on the line after the one that names the one-time code (codex-rs/login/src/device_code_auth.rs,
 * device_code_prompt); Claude Code prints its link and asks for the code its approval page shows (Claude Code docs,
 * Authentication: "Paste code here if prompted").
 */
export function linkIn(text: string): { link: string; code: string | null } | null {
  const plain = text.replace(ANSI, "");
  const link = plain.match(/https?:\/\/[^\s"'<>\u001b]+(?=[\s"'<>])/)?.[0];
  if (!link) return null;
  const lines = plain.split("\n").slice(0, -1).map((l) => l.trim());
  const at = lines.findIndex((l) => /one-time code/i.test(l));
  const code = at >= 0 ? lines.slice(at + 1).find((l) => l.length > 0) ?? null : null;
  return { link, code: code && /^[A-Za-z0-9-]{4,}$/.test(code) ? code : null };
}

export interface CommandDeps { sql: SQL; clock: Clock; machine: string; home: Home; programs: Machine }

interface PlanLoginRow { id: number; engine: PlanEngine; login: string; machine: string; state: string; link: string | null; code: string | null; asked_at: Date; started_at: Date | null; link_at: Date | null; cancel: boolean }

/** The logins this process runs, by home and row. */
const RUNNING = new Map<string, Running>();
const keyOf = (d: CommandDeps, id: number) => `${d.home.root}#${id}`;
/** The homes whose machine is retired: no login starts there again (SE16). */
const CLOSED = new Set<string>();

/** The code pasted for a login, by its name in the secret store (SE02). */
export const codeName = (r: { id: number | string; engine: string; login: string }): string => `codes/${r.engine}/${r.login}/${Number(r.id)}`;

/**
 * Ends a login and keeps nothing of it: its process group, its link and its code (LG06 LG07); a code pasted for it goes
 * from the main machine's store at its next pass (endedCodes). A Cancel already accepted wins over completion;
 * if sign-out fails instead, report that failure rather than claiming nothing remains.
 */
const ENDING = new Map<string, Promise<void>>();
async function endLogin(d: CommandDeps, id: number, state: string, why: string | null = null): Promise<void> {
  const key = keyOf(d, id);
  const pending = ENDING.get(key);
  if (pending) return await pending;
  const done = finishLogin(d, id, state, why).finally(() => ENDING.delete(key));
  ENDING.set(key, done);
  await done;
}

async function finishLogin(d: CommandDeps, id: number, state: string, why: string | null): Promise<void> {
  const running = RUNNING.get(keyOf(d, id));
  RUNNING.delete(keyOf(d, id));
  running?.end();
  await running?.exited;
  const row = (await d.sql`select * from plan_logins where id = ${id} and state in ('asked', 'running', 'waiting')` as PlanLoginRow[])[0];
  if (!row) return;
  // The command can already have written a credential while its account is still being
  // read. Reap it before signing out, and report cancellation only after nothing remains.
  const failed = row.started_at ? await signOutPlan(d.home, d.programs, d.clock, row.engine, row.login)
    .catch(() => line("secretSignOutFailed", { engine: line(ENGINE_NAMES[row.engine]) })) : null;
  // Failed cleanup is terminal too: it releases the request, but must never claim cancellation succeeded.
  await d.sql`update plan_logins set state = case when ${failed}::text is not null then 'failed' when cancel then 'cancelled' else ${state} end,
              why = case when ${failed}::text is not null then ${failed} when cancel then null else ${why} end,
              link = null, code = null, ended_at = ${d.clock.now()} where id = ${id} and state in ('asked', 'running', 'waiting')`;
}

/** One pass over the logins asked of this machine: start, cancel, expire, and hand on a pasted code. */
export async function machineLogins(d: CommandDeps): Promise<void> {
  const rows = await d.sql`select * from plan_logins where machine = ${d.machine} and state in ('asked', 'running', 'waiting') order by id` as PlanLoginRow[];
  const life = readSettings(d.home.settings).settings.loginLinkLife * 60_000;
  const now = d.clock.now().getTime();
  for (const r of rows) {
    const id = Number(r.id);
    if (r.cancel) { await endLogin(d, id, "cancelled"); continue; }
    // A press waits for its machine, however long it is off: the login's life starts when the machine starts it (LG10).
    if (r.state === "asked") { await start(d, r); continue; }
    // The link and its code work for Login link life; a login that never showed one ends after as long.
    if (now - new Date(r.link_at ?? r.started_at ?? r.asked_at).getTime() >= life) { await endLogin(d, id, "expired"); continue; }
    const running = RUNNING.get(keyOf(d, id));
    // A login this process holds nothing of was left by a process that ended, which ended it with it.
    if (!running) { await endLogin(d, id, "failed", line("loginFailedWhy")); continue; }
    if (r.engine === "claude-code" && r.state === "waiting") await handPasted(d, r, running);
  }
}

/**
 * Writes the code pasted on the Board to the login's input (LG05), once the list says one waits for it. The main
 * machine takes it from its own store under the code's lock, so a code pasted again meanwhile is the one written and
 * none is taken twice; an added machine has it taken there and handed over its machine channel (IH22), and keeps no
 * copy of its own (SE04).
 */
export async function handPasted(d: Pick<CommandDeps, "sql" | "home" | "clock">, r: { id: number; engine: string; login: string }, running: Pick<Running, "send">): Promise<void> {
  const name = codeName(r);
  if (!(await d.sql`select 1 from secrets where name = ${name}`).length) return;
  const code = joinedTo(d.home) ? (await askMain<{ code: string }>(d.home, "/logins/code", { id: Number(r.id) }))?.code ?? null
    : await takeSecret(d.sql, d.home, name, (tx) => waitsForCode(tx, d.home, Number(r.id), d.clock.now()));
  if (code) running.send(`${code}\n`);
}

/**
 * Whether a login still waits for the code pasted for it: waiting, not cancelled, and its link not past Login link life
 * (LG06 LG07). Asked under the code's lock, so a paste, a take and a Cancel or the end of its life never cross.
 */
async function waitsForCode(tx: SQL, home: Home, id: number, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - readSettings(home.settings).settings.loginLinkLife * 60_000);
  return (await tx`select 1 from plan_logins where id = ${id} and state = 'waiting' and not cancel and coalesce(link_at, started_at, asked_at) > ${since}`).length > 0;
}

/**
 * The main machine's side of an added machine's ask for a code pasted for its login: a machine proving itself with its
 * key gets the code of a login of its own that waits for one, taken from the store; else null.
 */
export async function codeFor(sql: SQL, home: Home, clock: Clock, body: { machine?: unknown; key?: unknown; id?: unknown }): Promise<{ code: string } | null> {
  if (typeof body.machine !== "string" || typeof body.key !== "string" || typeof body.id !== "number") return null;
  if (!(await sql`select 1 from machines where machine = ${body.machine} and kind = 'added' and state = 'joined' and key_hash = ${keyHash(body.key)}`).length) return null;
  const r = (await sql`select id, engine, login from plan_logins where id = ${body.id} and machine = ${body.machine} and state = 'waiting'` as { id: number; engine: string; login: string }[])[0];
  const code = r ? await takeSecret(sql, home, codeName(r), (tx) => waitsForCode(tx, home, Number(r.id), clock.now())) : null;
  return code === null ? null : { code };
}

/**
 * A code pasted on the Board for a login that waits for one, kept in the main machine's store until its machine takes
 * it (LG05 SE02); false, keeping nothing, for one cancelled or past its life meanwhile.
 */
export async function pasteCode(sql: SQL, home: Home, main: string, r: { id: number; engine: string; login: string }, code: string, at: Date): Promise<boolean> {
  const name = codeName(r);
  const closed = new Error("closed");
  try {
    await setSecret(sql, home, main, name, async (tx) => { if (!(await waitsForCode(tx, home, Number(r.id), at))) throw closed; writeValue(home, name, code); }, "board", at);
    return true;
  } catch (e) { if (e === closed) return false; throw e; }
}

/**
 * The main machine's pass over the codes it holds: one whose login is no longer waiting for it, cancelled, past its
 * life, failed or finished, goes with its row, whether or not that login's machine has ended it yet (LG06 LG07 SE04).
 */
export async function endedCodes(sql: SQL, home: Home, now: Date): Promise<void> {
  const since = new Date(now.getTime() - readSettings(home.settings).settings.loginLinkLife * 60_000);
  const open = new Set((await sql`select id, engine, login from plan_logins where state in ('asked', 'running', 'waiting') and not cancel
                                   and (state = 'asked' or coalesce(link_at, started_at, asked_at) > ${since})` as { id: number; engine: string; login: string }[]).map(codeName));
  const listed = (await sql`select distinct name from secrets where name like 'codes/%'` as { name: string }[]).map((r) => r.name);
  const dir = join(home.secrets, "codes");
  const held: string[] = [];
  const walk = (at: string, name: string, depth: number) => {
    if (linkFree(home.root, at) !== "ok") return;
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (e.isDirectory() && depth > 0) walk(join(at, e.name), `${name}/${e.name}`, depth - 1);
      else if (e.isFile() && depth === 0) held.push(`${name}/${e.name}`);
    }
  };
  walk(dir, "codes", 2);
  for (const name of new Set([...listed, ...held])) {
    if (open.has(name) || kindOf(name) !== "code") continue;
    await takeSecret(sql, home, name);
  }
}

async function start(d: CommandDeps, r: PlanLoginRow): Promise<void> {
  const id = Number(r.id);
  if (CLOSED.has(d.home.root)) return;
  const spec = LOGINS[r.engine];
  const program = engineProgram(d.home, d.programs, r.engine as PlanEngine);
  if (!program) { await endLogin(d, id, "failed", line("turnNoProgram", { program: line(ENGINE_NAMES[r.engine]) })); return; }
  let home: string;
  try { home = engineHome(d.home, r.engine, r.login); } catch { await endLogin(d, id, "failed", line("loginFailedWhy")); return; }
  if (linkFree(d.home.root, home) === "refused") { await endLogin(d, id, "failed", line("loginFailedWhy")); return; }
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // Only a command that can start may need sign-out. Claim after preflight, still letting Cancel win (LG06).
  if (!(await d.sql`update plan_logins set state = 'running', started_at = ${d.clock.now()} where id = ${id} and state = 'asked' and not cancel returning id`).length) return;
  if (CLOSED.has(d.home.root)) return;
  let running: Running;
  try { running = startProgram([program, ...spec.args], {
    cwd: home,
    env: { PATH: d.programs.path, HOME: d.programs.home, LANG: "C.UTF-8", [spec.home]: home, ...(r.engine === "claude-code" ? { DISABLE_AUTOUPDATER: "1" } : {}) },
  }); } catch {
    // Spawn failed before a child existed; it cannot have left a credential to sign out.
    await d.sql`update plan_logins set started_at = null where id = ${id}`;
    await endLogin(d, id, "failed", line("loginFailedWhy"));
    return;
  }
  RUNNING.set(keyOf(d, id), running);
  let said = "";
  let shown = false;
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true as const }));
      if (done) return;
      said += decoder.decode(value, { stream: true });
      const found = shown ? null : linkIn(said);
      // Codex prints its code after its link: the link waits for it.
      if (!found || (r.engine === "codex" && !found.code)) continue;
      shown = true;
      if (!ownLink(r.engine, found.link)) {
        let host = found.link;
        try { host = new URL(found.link).hostname; } catch { /* shown as written */ }
        await endLogin(d, id, "failed", line("loginLinkForeign", { host, provider: String(providerName(readSettings(d.home.settings).agents, r.engine)) }));
        return;
      }
      await d.sql`update plan_logins set state = 'waiting', link = ${found.link}, code = ${found.code}, link_at = ${d.clock.now()} where id = ${id} and state = 'running'`;
    }
  };
  void (async () => {
    await Promise.all(running.output.map(read));
    const code = await running.exited;
    // Whatever the login left running in its group ends with it.
    running.end();
    if (!RUNNING.has(keyOf(d, id))) return;
    // The login stays this process's until its account is read and it is finished, so a pass meanwhile never takes it
    // for one an ended process left behind.
    try { await loginEnded(d, r, code); } finally { RUNNING.delete(keyOf(d, id)); }
  })().catch(() => {});
}

/**
 * A login command that ended by itself. Logged in, but not verified: only a real reply proves it (LG09), and every
 * message it held is tried now. A login cancelled or expired meanwhile stays ended, and one whose Cancel was accepted
 * before it ended ends as cancelled, holding nothing of it (LG06).
 */
export async function loginEnded(d: CommandDeps, r: { id: number; engine: string; login: string; machine: string }, code: number): Promise<void> {
  const id = Number(r.id);
  if (code !== 0) { await endLogin(d, id, "failed", line("loginFailedWhy")); return; }
  const account = await accountOf(d, r).catch(() => null);
  const at = d.clock.now();
  const finished = await d.sql.begin(async (tx) => {
    if (!(await tx`update plan_logins set state = 'done', link = null, code = null, ended_at = ${at} where id = ${id} and state in ('running', 'waiting') and not cancel returning id`).length) return false;
    await tx`insert into logins (provider, login, machine, state, retry_at, account) values (${r.engine}, ${r.login}, ${r.machine}, 'unverified', ${at}, ${account})
             on conflict (provider, login, machine) do update set state = 'unverified', retry_at = ${at}, why = null, account = ${account}`;
    // Signed in again: one a restore listed as not set is held by its engine once more (SE18).
    await tx`delete from secrets where name = ${`plan/${r.engine}/${r.login}`} and holder = ${r.machine}`;
    return true;
  });
  if (!finished) await endLogin(d, id, "cancelled");
}

/** Ends every login this process runs for a home: the chats' stop, so no login outlives them. */
export function endLogins(home: Home): void {
  for (const [k, r] of RUNNING) if (k.startsWith(`${home.root}#`)) { r.end(); RUNNING.delete(k); }
}

/**
 * A retired machine's logins (SE16): none starts again in this process, and each one running, its status read
 * included, is ended and waited for, so nothing it runs can bring a credential back after the sign-out.
 */
export async function closeLogins(home: Home): Promise<void> {
  CLOSED.add(home.root);
  const ending: Promise<number>[] = [];
  for (const [k, r] of RUNNING) if (k.startsWith(`${home.root}#`)) { r.end(); ending.push(r.exited); RUNNING.delete(k); }
  await Promise.all(ending.map((e) => e.catch(() => 0)));
}
