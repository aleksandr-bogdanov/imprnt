import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { textOf } from "../board/test-board.ts";
import { runCheck } from "../check.ts";
import { engineHome } from "../engines/driver.ts";
import { fakeLogin } from "../engines/test-engine.ts";
import { warnings } from "../store/store.ts";
import { doneAll, onDone } from "../test-home.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { removeSecret, setSecret, writeValue } from "./store.ts";
import { twoMachines, type Household } from "../machines/test-machines.ts";
import { said } from "../text/said.ts";
import { handOut } from "./handover.ts";
import { machineHeaders } from "../machines/request.ts";
import { copiesOf, holds, madeUp } from "./test-secrets.ts";
import { OPUS, setting } from "../chat/test-chats.ts";
import { DEFAULT_PRESET, presetId } from "../engines/presets.ts";
import { line as catalogLine } from "../text/catalog.ts";

// Page 219 on two machines: what the Hub makes when a machine joins (SE05), a value typed on the Board handed to every
// machine that holds it (SE03, decision 2), and what a retire and a retire as gone do with what a machine held (SE16 SE20).

afterEach(doneAll);

const SLOW = 180_000;

/** The Secrets page's row for one secret on one machine, as a person reads it, with what its row's markup offers. */
async function rowOf(x: Household, starts: string): Promise<{ text: string; html: string } | null> {
  const html = (await x.board.get("/secrets")).html;
  const li = html.split("<li>").find((r) => textOf(r).startsWith(starts));
  return li ? { text: textOf(li), html: li } : null;
}

/** A household of two machines, with a per-token key typed on the Board after the attic joined, and fetched by it. */
async function keyed(): Promise<{ x: Household; key: string }> {
  const x = await twoMachines();
  await x.joined();
  // A setup that pays with OpenRouter's key, which the Board then asks for.
  setting(x.h, { presets: [OPUS, DEFAULT_PRESET], household: presetId(OPUS) });
  const key = madeUp("sk-or-v1-");
  expect((await x.board.post("/secrets/set", { name: "keys/openrouter", value: key })).text).toContain("Saved the openrouter key");
  expect(await x.until(() => holds(join(x.a.home.keys, "openrouter"), key))).toBe(true);
  return { x, key };
}

/** The attic's machine key, read only to prove itself as the attic does. */
const atticKey = (x: Household) => readFileSync(join(x.a.home.root, "key"), "utf8").trim();

/** A plan login the attic's Codex keeps in its own engine home, listed on the main machine as signed in there. */
async function atticPlan(x: Household): Promise<string> {
  const home = engineHome(x.a.home, "codex", "household");
  fakeLogin(home, "codex");
  await x.h.sql`insert into logins (provider, login, machine, state, worked, account, since) values ('codex', 'household', 'attic', 'works', true, 'sam@example.test', ${x.h.t.clock.now()})`;
  return home;
}

test("[SE05] what the Hub can make, it makes: each machine's database password and its key for the vault copies are listed as set by the install or the join, with no form to type one", async () => {
  const x = await twoMachines();
  await x.joined();
  const main = await rowOf(x, "Database password · Household · on " + x.h.t.machine);
  expect(main!.text).toContain("by setup");
  const attic = await rowOf(x, "Database password · Household · on Attic");
  expect(attic!.text).toMatch(/· Set .+ by machine setup · Used by the Hub's programs on Attic/);
  const key = await rowOf(x, `${catalogLine("secretMachineKeyName")} · Household · on Attic`);
  expect(key!.text).toMatch(/· Set .+ by machine setup ·/);
  // The attic's password stays on the attic: the main machine keeps no copy of it and lists none there (SE03 SR24).
  expect(await rowOf(x, `${catalogLine("secretPasswordOf", { machine: "Attic" })} · Household · on ${x.h.t.machine}`)).toBeNull();
  expect(existsSync(join(x.h.t.home.passwords, "hub_attic"))).toBe(false);
  // Nobody types or copies one: their rows offer no field for a value, and the attic made its own key itself.
  for (const r of [main!, attic!, key!]) expect(r.html).not.toContain('name="value"');
  expect(/^[0-9a-f]{64}$/.test(atticKey(x))).toBe(true);
  // The main machine keeps only the key's hash, never the key (IH22).
  expect(JSON.stringify(await x.h.sql`select * from machines`).includes(atticKey(x))).toBe(false);
}, SLOW);

test("[SE03] a key typed on the Board is held only where the list says: one row per machine that holds it, the added machine fetches it with its key, and the main machine keeps no copy for it after", async () => {
  const { x } = await keyed();
  const rows = (await x.h.sql`select holder, set_by from secrets where name = 'keys/openrouter' order by holder`).map((r: any) => `${r.holder} ${r.set_by}`);
  expect(rows.sort()).toEqual([`${x.h.t.machine} board`, "attic board"].sort());
  // The handover goes from the main machine once the attic's next fetch says it has it.
  expect(await x.until(() => readdirSync(join(x.h.t.home.secrets, "outbox", "attic")).length === 0)).toBe(true);
  // Set and removed on the Board, it goes from the attic too: held nowhere the list does not say.
  await x.board.post("/secrets/remove", { name: "keys/openrouter", yes: "yes" });
  expect(await x.until(() => !existsSync(join(x.a.home.keys, "openrouter")))).toBe(true);
  expect((await x.h.sql`select count(*)::int as n from secrets where name = 'keys/openrouter' and set_at is not null`)[0].n).toBe(0);
}, SLOW);

test("[SE03][SE14] a handover whose answer is lost is handed again: the attic, off while the key changed, takes the newest at its next fetch, and only then does the outbox let it go", async () => {
  const { x, key } = await keyed();
  await x.atticServices.stop("chats");
  const second = madeUp("sk-or-v1-");
  await x.board.post("/secrets/set", { name: "keys/openrouter", value: second });
  // A fetch whose answer never reaches the attic: the main machine hands the new key, and keeps it waiting.
  const lost = await handOut(x.h.t.home, x.h.sql, { machine: "attic", key: atticKey(x), have: {} });
  expect(lost !== null && "handed" in lost && lost.handed.length === 1).toBe(true);
  expect(readdirSync(join(x.h.t.home.secrets, "outbox", "attic")).length).toBe(1);
  expect([holds(join(x.a.home.keys, "openrouter"), key), holds(join(x.a.home.keys, "openrouter"), second)]).toEqual([true, false]);
  // Back on, the attic fetches again and takes it; the next fetch says so, and the main machine lets it go.
  await x.atticServices.start("chats");
  expect(await x.until(() => holds(join(x.a.home.keys, "openrouter"), second))).toBe(true);
  expect(await x.until(() => readdirSync(join(x.h.t.home.secrets, "outbox", "attic")).length === 0)).toBe(true);
  expect(holds(join(x.a.home.keys, "openrouter"), key)).toBe(false);
}, SLOW);

test("[SE16] retiring an added machine while it runs removes every secret listed for it: on the main machine its login, its key and its password; on the machine its values, its plan login by its engine's own sign-out, and its key last", async () => {
  const { x } = await keyed();
  const plan = await atticPlan(x);
  const r = await x.board.post("/machines/retire", { machine: "attic" });
  expect(r.text).toContain(catalogLine("secretAfterRetire", { machine: "Attic", secrets: "the openrouter key and the Codex plan account" }));
  // On the main machine: nothing listed on it or for it, its login, its key and its password gone (IH31).
  expect((await x.h.sql`select count(*)::int as n from secrets where holder = 'attic' or name = 'passwords/hub_attic'`)[0].n).toBe(0);
  expect((await x.h.sql`select 1 from pg_roles where rolname = 'hub_attic'`).length).toBe(0);
  expect((await x.h.sql`select key_hash from machines where machine = 'attic'`)[0].key_hash).toBeNull();
  expect(existsSync(join(x.h.t.home.passwords, "hub_attic"))).toBe(false);
  expect((await x.board.get("/secrets")).text).not.toContain("on Attic");
  // On the machine, while it is still there: it asks, is told it is retired, and ends what it held.
  expect(await x.until(() => !existsSync(join(x.a.home.root, "key")))).toBe(true);
  expect(existsSync(join(x.a.home.keys, "openrouter"))).toBe(false);
  expect(existsSync(join(x.a.home.passwords, "hub_attic"))).toBe(false);
  // Its plan login, signed out by the engine itself in its own home; the Hub never read it.
  expect(existsSync(join(plan, "auth.json"))).toBe(false);
  expect(x.a.engines.calls().filter((c) => c.engine === "codex" && c.args.join(" ") === "logout").map((c) => c.env.CODEX_HOME)).toEqual([plan]);
}, SLOW);

test("[SE16] a machine retired while it was off ends what it held at its next start, before anything that needs the database it can no longer reach", async () => {
  const { x } = await keyed();
  const plan = await atticPlan(x);
  await x.atticServices.stop("chats");
  expect((await x.board.post("/machines/retire", { machine: "attic" })).text).toContain("Attic is retired");
  expect(existsSync(join(x.a.home.root, "key"))).toBe(true);
  // Only its own key, recorded when it retired, has it told so: another key for its name is not let in at all.
  const ask = async (key: string) => {
    const res = await fetch(`http://127.0.0.1:${x.board.port}/secrets/fetch`, { method: "POST", headers: machineHeaders({ machine: "attic", key }), body: JSON.stringify({ machine: "attic", key }) });
    return [res.status, res.status === 200 ? await res.json() : null];
  };
  expect(await ask("5".repeat(64))).toEqual([404, null]);
  // It is refused before its body is read: a body promised and never sent gets its answer at once.
  const { connect: socket } = await import("node:net");
  const peer = socket({ host: "127.0.0.1", port: x.board.port });
  try {
    const answer = new Promise<string>((resolve) => peer.on("data", (bytes) => resolve(bytes.toString())));
    await new Promise<void>((resolve) => peer.once("connect", resolve));
    const headers = Object.entries(machineHeaders({ machine: "attic", key: "5".repeat(64) })).map(([k, v]) => `${k}: ${v}\r\n`).join("");
    peer.write(`POST /secrets/fetch HTTP/1.1\r\nHost: 127.0.0.1:${x.board.port}\r\n${headers}Content-Length: 100\r\n\r\n`);
    expect(await Promise.race([answer, Bun.sleep(2000).then(() => catalogLine("councilSeatFailed"))])).toStartWith("HTTP/1.1 404");
  } finally { peer.destroy(); }
  expect(await handOut(x.h.t.home, x.h.sql, { machine: "attic", key: "5".repeat(64) })).toBeNull();
  expect(await ask(atticKey(x))).toEqual([200, { retired: true }]);
  // Its chats start as its service starts them: the Hub's own program, on its own home.
  const started = await x.a.cliBeside(["chats"]);
  expect([started.code, started.out.trim()]).toEqual([0, catalogLine("chatsRetired")]);
  for (const gone of [join(x.a.home.keys, "openrouter"), join(x.a.home.passwords, "hub_attic"), join(plan, "auth.json"), join(x.a.home.root, "key")]) expect([gone, existsSync(gone)]).toEqual([gone, false]);
}, SLOW);

test("[SE20] a machine retired as gone gets one warning on the Board and one line in each person's General, naming everything it held, what the Hub already ended and what to do; it stays through a check until Seen, and nothing else changes by itself", async () => {
  const { x, key } = await keyed();
  await atticPlan(x);
  const sam = await x.h.person("Sam Okafor", { discord: "222" });
  await x.board.post("/machines/gone", { machine: "attic" });
  const r = await x.board.post("/machines/retire-gone", { machine: "attic" });
  expect(r.text).toContain("Attic has been removed");
  const line = `Attic was retired as lost while holding ${catalogLine("secretMachineKey")}, the openrouter key, ${catalogLine("secretPassword")} and the Codex plan account. ` +
    catalogLine("secretGoneTodo", { todo: catalogLine("goneTodoEnded", { secrets: `${catalogLine("secretMachineKey")} and ${catalogLine("secretPassword")}, ${catalogLine("goneTodoKey", { secret: "the openrouter key" })} and ${catalogLine("goneTodoLogin", { secret: catalogLine("secretPlanLogin", { engine: "Codex" }) })}` }) });
  const shown = (await warnings(x.h.sql)).filter((w) => w.kind === "secrets-gone");
  expect(shown.map((w) => `${said(w.what)} ${said(w.todo)}`)).toEqual([line]);
  const page = (await x.board.get("/")).text;
  expect(page).toContain("Secrets on Attic: machine missing Anyone who has it could use them");
  expect(page).toContain(line.split(". Anyone")[0]!);
  // One line in each person's General.
  const generalLine = `Attic was retired as lost and held ${catalogLine("secretMachineKey")}, the openrouter key, ${catalogLine("secretPassword")} and the Codex plan account. ` +
    `Whoever has it may use them: ${catalogLine("goneTodoEnded", { secrets: `${catalogLine("secretMachineKey")} and ${catalogLine("secretPassword")}, ${catalogLine("goneTodoKey", { secret: "the openrouter key" })} and ${catalogLine("goneTodoLogin", { secret: catalogLine("secretPlanLogin", { engine: "Codex" }) })}` })}.`;
  await x.run(3);
  for (const person of [x.mara.id, sam.id]) {
    const general = (await x.h.sql`select place from chats where person = ${person} and general and platform = 'discord'`)[0].place;
    expect((await x.h.said("discord", general)).filter((l) => l.includes("retired as lost"))).toEqual([expect.stringContaining(generalLine)]);
  }
  // Nothing else changed by itself: the main machine's own key stays as it was.
  expect(holds(join(x.h.t.home.keys, "openrouter"), key)).toBe(true);
  // It stays through a whole check, until someone presses Seen.
  const check = await runCheck({ home: x.h.t.home, tailscale: x.h.t.tailscale, clock: x.h.t.clock, machine: x.h.t.machine, log: x.h.t.log, programs: x.h.t.programs });
  expect(check.finished).toBe(true);
  expect((await warnings(x.h.sql)).filter((w) => w.kind === "secrets-gone").length).toBe(1);
  await x.board.post("/seen", { key: shown[0]!.key });
  expect((await warnings(x.h.sql)).filter((w) => w.kind === "secrets-gone")).toEqual([]);
}, SLOW);

/** The attic's Claude login on its way, started from the Board: its row once it waits for the person. */
async function atticClaudeLogin(x: Household): Promise<{ id: number }> {
  await x.board.post("/providers/claude-code/login", { machine: "attic", login: "household" });
  expect(await x.until(async () => (await x.h.sql`select state from plan_logins where machine = 'attic'`)[0]?.state === "waiting")).toBe(true);
  return (await x.h.sql`select id from plan_logins where machine = 'attic'`)[0];
}

test("[SE04][SE02] a code pasted on the Board for an added machine's Claude login waits in the main machine's store and goes over the machine channel to the login: the attic keeps no copy, and nothing is left of it once taken", async () => {
  const { x } = await keyed();
  x.a.engines.script({ login: { link: "https://claude.ai/oauth/authorize?code=true", paste: true, then: "finish" } });
  const row = await atticClaudeLogin(x);
  const code = madeUp("code-");
  await x.board.post("/providers/claude-code/code", { id: String(row.id), code });
  expect(await x.until(async () => (await x.h.sql`select state from plan_logins where id = ${row.id}`)[0].state === "done")).toBe(true);
  expect(readFileSync(join(x.a.engines.dir, "pasted"), "utf8")).toBe("received");
  expect((await x.h.sql`select count(*)::int as n from secrets where name like 'codes/%'`)[0].n).toBe(0);
  expect(await copiesOf(x.h.t.root, [x.h.t.home, x.a.home], x.h.sql, code)).toEqual([]);
}, SLOW);

test("[SE16] a retire ends a plan sign-in still on its way on the machine before its sign-out, so approving it in the browser afterwards brings no login back", async () => {
  const { x } = await keyed();
  const claude = engineHome(x.a.home, "claude-code", "household");
  const approve = join(x.h.t.root, "approved");
  x.a.engines.script({ login: { link: "https://claude.ai/oauth/authorize?code=true", then: "finish", after: approve } });
  await atticClaudeLogin(x);
  expect((await x.board.post("/machines/retire", { machine: "attic" })).text).toContain("Attic is retired");
  expect(await x.until(() => !existsSync(join(x.a.home.root, "key")))).toBe(true);
  expect(existsSync(join(claude, ".credentials.json"))).toBe(false);
  // The person approves the old link only now: nothing is there to finish it.
  writeFileSync(approve, "");
  await Bun.sleep(1500);
  expect(existsSync(join(claude, ".credentials.json"))).toBe(false);
}, SLOW);

test("[SE16] a retire that cannot end every secret says why and keeps the machine's key, and the next start ends the rest", async () => {
  const { x } = await keyed();
  const plan = await atticPlan(x);
  await x.atticServices.stop("chats");
  expect((await x.board.post("/machines/retire", { machine: "attic" })).text).toContain("Attic is retired");
  // Codex is gone from the attic, so its login cannot be signed out by its own engine.
  const codex = join(x.a.bin, "codex");
  renameSync(codex, `${codex}.away`);
  const failed = await x.a.cliBeside(["chats"]);
  expect([failed.code, failed.out]).toEqual([2, ""]);
  expect(failed.err).toContain(`${catalogLine("chatsRetireUnfinished", { why: catalogLine("turnNoProgram", { program: "Codex" }) })} [RETIRE_UNFINISHED]`);
  expect(existsSync(join(x.a.home.root, "key"))).toBe(true);
  renameSync(`${codex}.away`, codex);
  const again = await x.a.cliBeside(["chats"]);
  expect([again.code, again.out.trim()]).toEqual([0, catalogLine("chatsRetired")]);
  for (const gone of [join(plan, "auth.json"), join(x.a.home.root, "key")]) expect([gone, existsSync(gone)]).toEqual([gone, false]);
}, SLOW);

test("[SE14][SE15] a Set and a Remove of one key at the same moment, over two connections, end with every holder agreeing: the main machine's file, every row of the list, and the attic's handover", async () => {
  const { x } = await keyed();
  await x.atticServices.stop("chats");
  const name = "keys/openrouter";
  const [one, two] = [connect(x.h.t.home, machineLogin(x.h.t.machine), undefined, 1), connect(x.h.t.home, machineLogin(x.h.t.machine), undefined, 1)];
  onDone(async () => { await one.close(); await two.close(); });
  let entered = () => {};
  const inWrite = new Promise<void>((r) => { entered = r; });
  let go = () => {};
  const gate = new Promise<void>((r) => { go = r; });
  // The Set writes its file, then waits there, inside its transaction, while the Remove starts on the other connection.
  const set = setSecret(one, x.h.t.home, x.h.t.machine, name, async () => { writeValue(x.h.t.home, name, madeUp("sk-or-v1-")); entered(); await gate; }, "board", x.h.t.clock.now());
  await inWrite;
  let removed = false;
  const remove = removeSecret(two, x.h.t.home, x.h.t.machine, name).then(() => { removed = true; });
  for (let i = 0; i < 250 && !removed && !(await x.h.sql`select 1 from pg_locks where locktype = 'advisory' and not granted`).length; i++) await Bun.sleep(20);
  go();
  await Promise.all([set, remove]);
  // The Remove came last: no value here, no row set, every row on one version, and the attic told to remove it at that version.
  const rows = await x.h.sql`select holder, set_at, version from secrets where name = ${name} order by holder` as { holder: string; set_at: Date | null; version: number | string }[];
  const versions = new Set(rows.map((r) => Number(r.version)));
  const handed = JSON.parse(readFileSync(join(x.h.t.home.secrets, "outbox", "attic", "keys~openrouter"), "utf8")) as { remove?: true; value?: string; version: number };
  expect({ file: existsSync(join(x.h.t.home.keys, "openrouter")), set: rows.filter((r) => r.set_at !== null).length, holders: rows.length, versions: versions.size, handed: [handed.remove === true, "value" in handed, versions.has(handed.version)] })
    .toEqual({ file: false, set: 0, holders: 2, versions: 1, handed: [true, false, true] });
}, SLOW);
