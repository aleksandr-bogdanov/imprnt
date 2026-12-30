import { afterEach, expect } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { answer } from "../mcp/server.ts";
import { doneAll } from "../test-home.ts";
import { twoMachines, type Household } from "../machines/test-machines.ts";
import { vaultPath } from "../home.ts";
import { commit, put, read, sh, ZONE } from "./test-sync.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

const SLOW = 240_000;

/** Mara's vault on the main machine, with the shared zone in it, made before the attic joins and fetches its copies. */
function maraVault(x: Household): string {
  const v = vaultPath(x.h.t.home, x.mara.id);
  mkdirSync(v, { recursive: true });
  sh(v, "init", "-q", "-b", "main");
  put(v, ".imprnt/settings.json", JSON.stringify({ sharedFolders: [ZONE] }) + "\n");
  put(v, "wiki/people/mara-lind.md", "# Mara Lind\n");
  sh(v, "add", "-A");
  sh(v, "commit", "-q", "-m", "Set up the vault");
  const z = join(v, ZONE);
  mkdirSync(z, { recursive: true });
  sh(z, "init", "-q", "-b", "main");
  commit(z, "house/boiler.md", "# Boiler\n");
  return v;
}

/** A turn on `machine` whose engine waits while the test writes in the vault, as Core commits a write the agent asked for. */
async function turnThatWrites(x: Household, machine: "main" | "attic", write: () => void): Promise<void> {
  const t = machine === "main" ? x.h.t : x.a;
  const flag = join(t.root, `go-${Math.random().toString(36).slice(2)}`);
  t.engines.script({ steps: [{ wait: flag }] });
  const c = await x.h.chat(x.mara.id, "discord", `Loft ${machine} ${Math.random().toString(36).slice(2, 8)}`);
  if (machine === "attic") await x.h.sql`update chats set machine = 'attic' where id = ${c.id}`;
  const before = t.engines.calls().length;
  const m = x.h.discord.say(c.place, "111", "note the garden");
  expect(await x.until(() => t.engines.calls().length > before)).toBe(true);
  write();
  writeFileSync(flag, JSON.stringify([{ text: "Saved." }]));
  expect(await x.until(async () => (await x.h.message(m.id))?.delivered_at != null)).toBe(true);
}

releaseTest("[SY02][SY22][SY01] every machine syncs by itself; a turn that commits to a vault syncs it at once, and the main machine nudges every other machine, so a note reaches it within seconds", async () => {
  const x = await twoMachines({ realCopies: true });
  const main = maraVault(x);
  // The main machine's first run makes the zone's reference, which the attic's copies are cloned from.
  await x.run(2);
  await x.joined();
  const attic = vaultPath(x.a.home, x.mara.id);
  expect(read(attic, "wiki/people/mara-lind.md")).toBe("# Mara Lind\n");
  expect(read(join(attic, ZONE), "house/boiler.md")).toBe("# Boiler\n");
  // No person added a sync: each machine's runs by itself.
  expect(await x.until(async () => (await x.h.sql`select machine from sync_runs`).length === 2)).toBe(true);
  // A note written from a chat on the attic is on the main machine within a minute.
  const start = x.h.t.clock.now().getTime();
  await turnThatWrites(x, "attic", () => commit(attic, "wiki/life/garden.md", "# Garden\n"));
  expect(await x.until(() => read(main, "wiki/life/garden.md") !== null, 60)).toBe(true);
  expect(x.h.t.clock.now().getTime() - start).toBeLessThan(60_000);
  // A note written from a chat on the main machine reaches the attic by the nudge, long before the 15 minutes.
  const at = x.h.t.clock.now().getTime();
  const asked = Number((await x.h.sql`select coalesce(max(id), 0) as n from sync_requests`)[0].n);
  await turnThatWrites(x, "main", () => commit(main, "wiki/life/car.md", "# Car\n"));
  expect(await x.until(() => read(attic, "wiki/life/car.md") !== null, 60)).toBe(true);
  expect(x.h.t.clock.now().getTime() - at).toBeLessThan(60_000);
  expect((await x.h.sql`select 1 from sync_requests where machine = 'attic' and copy = ${`vault:${x.mara.id}`} and id > ${asked}`).length).toBeGreaterThan(0);
  // A shared note changed on the attic is in every copy of the zone within a minute; the Board shows no sync warning.
  const zoneAt = x.h.t.clock.now().getTime();
  await turnThatWrites(x, "attic", () => commit(join(attic, ZONE), "house/roof.md", "# Roof\n"));
  expect(await x.until(() => read(join(main, ZONE), "house/roof.md") !== null, 60)).toBe(true);
  expect(x.h.t.clock.now().getTime() - zoneAt).toBeLessThan(60_000);
  expect((await x.board.get("/")).text).not.toContain(line("syncFailedValue"));
}, SLOW);

releaseTest("[IH30] with the sync's own copies, Retire machine counts the added machine's copies fresh on that machine: a change made after its last run that worked, which nothing asked to sync, is counted", async () => {
  const x = await twoMachines({ realCopies: true });
  maraVault(x);
  await x.joined();
  const attic = vaultPath(x.a.home, x.mara.id);
  expect(await x.until(async () => (await x.h.sql`select ok from sync_copies where machine = 'attic' and copy = ${`vault:${x.mara.id}`}`)[0]?.ok === true)).toBe(true);
  // After that run the copy names a program, so the sync will not go into it, and holds a note no request is made for.
  sh(attic, "config", "filter.x.clean", "cat");
  put(attic, "wiki/life/shed.md", "# Shed\n");
  let said: string | null = null;
  void x.board.post("/machines/retire", { machine: "attic" }).then((r) => { said = r.text; });
  expect(await x.until(() => said !== null, 120)).toBe(true);
  expect(said!).toContain(line("retireRefused", { machine: "Attic", left: line("leftCopy", { count: "1" }) }));
  expect((await x.h.sql`select state from machines where machine = 'attic'`)[0].state).toBe("joined");
}, SLOW);

releaseTest("[SY23] the Sync tool in a chat on an added machine syncs that machine now and says what it sent and took", async () => {
  const x = await twoMachines({ realCopies: true });
  const main = maraVault(x);
  await x.run(2);
  await x.joined();
  const attic = vaultPath(x.a.home, x.mara.id);
  expect(await x.until(async () => (await x.h.sql`select ok from sync_copies where machine = 'attic' and copy = ${`vault:${x.mara.id}`}`)[0]?.ok === true)).toBe(true);
  const tools = await answer({ jsonrpc: "2.0", id: 0, method: "tools/list" }) as { result: { tools: { name: string }[] } };
  expect(tools.result.tools.map((t) => t.name)).toContain("sync");
  const c = await x.h.chat(x.mara.id, "discord", "Loft tool");
  await x.h.sql`update chats set machine = 'attic' where id = ${c.id}`;
  // A note no turn's end asks the attic to sync.
  put(attic, "wiki/life/garden.md", "# Garden\n");
  const asked = Number((await x.h.sql`select coalesce(max(id), 0) as n from sync_requests`)[0].n);
  let text: string | null = null;
  const call = answer({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "sync", arguments: {} } }, { home: x.a.home, chat: Number(c.id), clock: x.h.t.clock }) as Promise<{ result: { content: { text: string }[] } }>;
  void call.then((r) => { text = r.result.content[0]!.text; });
  expect(await x.until(() => text !== null)).toBe(true);
  expect(text!).toBe(line("syncToolDone", { sent: "1", taken: "0" }));
  expect(read(main, "wiki/life/garden.md")).toBe("# Garden\n");
  expect((await x.h.sql`select machine from sync_requests where id > ${asked} and copy is null`).map((q: { machine: string }) => q.machine)).toEqual(["attic"]);
}, SLOW);
