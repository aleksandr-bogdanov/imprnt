import { machineHeaders } from "./request.ts";
import { connect as socket } from "node:net";
import { scramVerifier } from "./verifier.ts";
import { keysOf, recoveryProof, writeKeys } from "../backup/keys.ts";
import { afterEach, expect, test } from "bun:test";
import { cpSync, existsSync, readFileSync, statSync } from "node:fs";
import { fakePlatforms } from "../chat/test-chats.ts";
import { join } from "node:path";
import { doneAll, onDone } from "../test-home.ts";
import { connect } from "../store/postgres.ts";
import { answers } from "../store/postgres.ts";
import { keyHash } from "./machines.ts";
import { runCheck } from "../check.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { machineLogin } from "../home.ts";
import { FakeVaultCopies } from "./vault-copies.ts";
import { twoMachines } from "./test-machines.ts";

afterEach(doneAll);

const SLOW = 180_000;

/** A join request as a machine's install posts it to the Board. */
let joinAs: (machine: string, key: string) => Promise<unknown>;

test("[IH22][IH14] an added machine asks for the main machine's address and sends a join request with its name and a key; the Board shows it wants to join and asks its name; Yes makes its own login and lets its key in", async () => {
  const x = await twoMachines();
  joinAs = async (machine, key) => await (await fetch(`http://127.0.0.1:${x.board.port}/join`, { method: "POST", headers: machineHeaders({ machine, key }), body: JSON.stringify({ machine, key }) })).json();
  let asked = "";
  const r = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => {
    // While it waits, the Board shows the request with Yes and a name field.
    asked = (await x.board.get("/settings")).text;
    // The request is kept as it was shown: another key for its name, or a name whose login is another machine's or
    // the cluster's administrator, is refused, and the Yes approves the attic's own key.
    expect(await joinAs("attic", "2".repeat(64))).toEqual({ state: "refused" });
    expect(await joinAs("Attic", "3".repeat(64))).toEqual({ state: "refused" });
    expect(await joinAs("admin", "4".repeat(64))).toEqual({ state: "refused" });
    return await x.yes("Attic upstairs").then(() => "");
  }]);
  expect(r.said).toContain("install: the main machine's Tailscale address, with a colon and its Board's port after it when that is not the usual one:");
  expect(r.said).toContain(`install: attic asked to join. Press Yes for it on the Board at 127.0.0.1:${x.board.port}, then press Enter here:`);
  expect(asked).toContain("attic wants to join Its name Yes");
  expect(r.code).toBe(0);
  expect(r.said).toContain(`install: attic joined the household at 127.0.0.1:${x.board.port}. It has the settings and 1 vault copies, and runs its own chats.`);
  // Its own login and password file, and its key's hash in the store, never the key itself.
  const key = readFileSync(join(x.a.home.root, "key"), "utf8").trim();
  expect(statSync(join(x.a.home.root, "key")).mode & 0o777).toBe(0o600);
  const row = (await x.h.sql`select * from machines where machine = 'attic'`)[0];
  expect({ state: row.state, name: row.name, login: row.login, hashed: row.key_hash === keyHash(key) }).toEqual({ state: "joined", name: "Attic upstairs", login: "hub_attic", hashed: true });
  expect(JSON.stringify(await x.h.sql`select * from machines`).includes(key)).toBe(false);
  expect((await x.h.sql`select machine from machines where kind = 'added'`).map((m: { machine: string }) => m.machine)).toEqual(["attic"]);
  // It got the settings the main machine had at the Yes, though no tick of the main machine had published them yet.
  expect(readSettings(x.a.home.settings)).toMatchObject({ copy: true, settings: { port: x.board.port } });
  expect(statSync(join(x.a.home.passwords, "hub_attic")).mode & 0o777).toBe(0o600);
  // The login reaches the store over the "Tailscale" address: the added machine holds no database of its own.
  expect(existsSync(x.a.home.data)).toBe(false);
  const own = connect(x.a.home, "hub_attic", undefined, 1);
  expect((await answers(own)).ok).toBe(true);
  expect((await own`select current_user as u`)[0].u).toBe("hub_attic");
  await own.close();
  // Its access line on the main machine.
  expect(readFileSync(join(x.h.t.home.data, "pg_hba.conf"), "utf8")).toContain("host imprnt_hub hub_attic 127.0.0.1/32 scram-sha-256");
  // Another machine whose name gives the same login is refused: each machine has a login of its own.
  expect(await joinAs("Attic", "1".repeat(64))).toEqual({ state: "refused" });
  expect((await x.h.sql`select count(*)::int as n from machines where lower(machine) = 'attic'`)[0].n).toBe(1);
  // The name can be changed on the Board later; the machine's own name stays what its chats hold.
  const renamed = await x.board.post("/machines/name", { machine: "attic", name: "Loft" });
  expect(renamed.text).toContain("The machine is called Loft now.");
  expect((await x.h.sql`select machine, name from machines where machine = 'attic'`)[0]).toEqual({ machine: "attic", name: "Loft" });
}, SLOW);

test("[IH22] an added machine whose request gets no Yes does not join: no login, no settings, no services; run again after the Yes, it joins with the same key", async () => {
  const x = await twoMachines();
  const r = await x.join(["added", `127.0.0.1:${x.board.port}`]);
  expect(r.code).toBe(2);
  expect(r.said.at(-1)).toBe("install: attic is not joined: it waits for the Yes on the Board. Run the install again after the Yes.");
  expect((await x.h.sql`select state from machines where machine = 'attic'`)[0]).toEqual({ state: "asking" });
  expect((await x.h.sql`select 1 from pg_roles where rolname = 'hub_attic'`).length).toBe(0);
  expect(existsSync(x.a.home.settings)).toBe(false);
  expect(existsSync(join(x.a.home.passwords, "hub_attic"))).toBe(false);
  expect(await x.atticServices.running("chats")).toBe(false);
  expect(x.copies.fetched).toEqual([]);
  // A call with another key learns nothing of the request.
  const status = await fetch(`http://127.0.0.1:${x.board.port}/join/status`, { method: "POST", headers: machineHeaders({ machine: "attic", key: "0".repeat(64) }), body: JSON.stringify({ machine: "attic", key: "0".repeat(64) }) });
  expect(await status.json()).toEqual({ state: "refused" });
  // Yes, then the install again: the same key, now let in.
  const key = readFileSync(join(x.a.home.root, "key"), "utf8");
  await x.yes();
  const again = await x.join(["added", `127.0.0.1:${x.board.port}`]);
  expect(again.code).toBe(0);
  expect(readFileSync(join(x.a.home.root, "key"), "utf8") === key).toBe(true);
  expect((await x.h.sql`select name from machines where machine = 'attic'`)[0].name).toBe("attic");
}, SLOW);

test("[IH06][IH12] a joined machine's install fetches the settings and asks the vault copies for every vault by itself, only after the Yes", async () => {
  const x = await twoMachines();
  // A setting the main machine has, which the added machine gets without anyone copying the file.
  await x.board.post("/settings", { timeZone: "Europe/Berlin", version: (await import("../settings/settings.ts")).readSettings(x.h.t.home.settings).version });
  await x.run(1);
  // One vault does not come: the install names it, and the machine joins all the same.
  x.copies = new FakeVaultCopies(() => ({ copied: ["1"], failed: [{ vault: "2", path: "/srv/people/2/vault", cause: "the main machine refused the copy", found: "nothing" }] }));
  let before: string[] = [];
  const r = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { before = [...x.copies.fetched]; await x.yes(); return ""; }]);
  expect(r.code).toBe(0);
  expect(before).toEqual([]);
  expect(x.copies.fetched).toEqual(["attic"]);
  expect(r.said).toContain("install: the vault 2 at /srv/people/2/vault was not made (the main machine refused the copy): nothing.");
  const copy = JSON.parse(readFileSync(x.a.home.settings, "utf8"));
  expect(copy.timeZone).toBe("Europe/Berlin");
  expect(copy.copy).toBe(true);
}, SLOW);

test("[IH10][IH22] the main machine reads the chat apps, posts and serves the Board; an added machine runs its own chats' turns, and a chat there answers after its Yes", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  x.a.engines.script({ steps: [{ text: "Answered from the attic." }] });
  const m = x.h.discord.say(loft.place, "111", "Where are you?");
  expect(await x.until(async () => (await x.h.message(m.id))?.delivered_at != null)).toBe(true);
  expect(x.h.discord.messages.some((p) => p.channel_id === loft.place && p.content.includes("Answered from the attic."))).toBe(true);
  // The attic's engine ran the turn, the main machine's did not.
  expect(x.a.engines.calls().length).toBe(1);
  expect(x.h.t.engines.calls().length).toBe(0);
  // The attic reads no chat app and posts nothing, and serves no Board.
  expect(x.a.home.root).not.toBe(x.h.t.home.root);
  const { partsOf } = await import("./runtime.ts");
  expect(partsOf(x.a.home)).toEqual({ read: false, post: false, turns: true });
  expect(partsOf(x.h.t.home)).toEqual({ read: true, post: true, turns: true });
  const { startBoard } = await import("../board/server.ts");
  // A Board that started all the same is stopped at the end, so the test leaves nothing running.
  const started = startBoard({ home: x.a.home, tailscale: x.a.tailscale, clock: x.a.clock, machine: "attic", log: x.a.log, programs: x.a.programs })
    .then((b) => { onDone(() => b.stop()); return b; });
  await expect(started).rejects.toThrow("board: the Board runs on the main machine only. This machine runs its own chats.");
}, SLOW);

test("[IH11] while the main machine is down no chat works, and the added machine takes nothing over", async () => {
  const x = await twoMachines();
  // Even with the bots' tokens on its disk, the attic does not read or post for the main machine.
  cpSync(x.h.t.home.bots, x.a.home.bots, { recursive: true });
  fakePlatforms(x.a, x.h.discord, x.h.telegram);
  await x.joined();
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  x.a.engines.script({ steps: [{ text: "Answered from the attic." }] });
  // The main machine's chats stop: nothing reads Discord or posts.
  await x.services.stop("chats");
  const m = x.h.discord.say(loft.place, "111", "Anyone?");
  await x.run(20);
  expect(await x.h.message(m.id)).toBeUndefined();
  expect(x.a.engines.calls().length).toBe(0);
  expect(await x.atticServices.running("chats")).toBe(true);
  // Back up, the main machine reads the message, and the attic answers it.
  await x.services.start("chats");
  expect(await x.until(async () => (await x.h.message(m.id))?.delivered_at != null)).toBe(true);
}, SLOW);

test("[IH22] two Yes presses at once make one login and one password file that works", async () => {
  const x = await twoMachines();
  // Another Yes for the attic's login holds its lock: neither press makes anything until it lets go.
  const holder = connect(x.h.t.home, machineLogin(x.h.t.machine), undefined, 1);
  onDone(() => holder.close());
  await holder`select pg_advisory_lock(hashtext('machine-login:hub_attic'))`;
  const r = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => {
    const presses = [x.yes("Attic"), x.yes("Attic")];
    await Bun.sleep(500);
    expect((await x.h.sql`select 1 from pg_roles where rolname = 'hub_attic'`).length).toBe(0);
    expect(existsSync(join(x.h.t.home.passwords, "hub_attic"))).toBe(false);
    await holder`select pg_advisory_unlock(hashtext('machine-login:hub_attic'))`;
    const said = await Promise.all(presses);
    expect(said.filter((t) => t.includes("Attic joined the household.")).length).toBe(1);
    return "";
  }]);
  expect(r.code).toBe(0);
  expect((await x.h.sql`select 1 from pg_roles where rolname = 'hub_attic'`).length).toBe(1);
  const own = connect(x.a.home, "hub_attic", undefined, 1);
  expect((await answers(own)).ok).toBe(true);
  await own.close();
}, SLOW);

test("[IH22] the added machine takes only an answer for its own login, and starts its chats only on a settings copy it holds", async () => {
  const x = await twoMachines();
  // A main machine that answers with another login writes nothing on the added machine and gets no connection.
  const hostile = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => Response.json(new URL(req.url).pathname === "/join" ? { state: "asking" } : { state: "joined", login: "../../escaped", password: "p" }) });
  onDone(async () => { await hostile.stop(true); });
  const refused = await x.join(["added", `127.0.0.1:${hostile.port}`]);
  expect(refused.code).toBe(2);
  expect(refused.said.at(-1)).toBe(`install: the main machine at 127.0.0.1:${hostile.port} answered with a login that is not attic's own, so attic did not join. Nothing more was changed.`);
  expect(existsSync(join(x.a.home.passwords, "../../escaped"))).toBe(false);
  expect(existsSync(join(x.a.home.root, "household.json"))).toBe(false);
  // The store has no settings for it when it fetches: it joins, but its chats do not start.
  const r = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); await x.h.sql`delete from settings_versions`; return ""; }]);
  expect(r.code).toBe(2);
  expect(r.said.at(-1)).toBe(`install: attic found no settings to copy from the main machine at 127.0.0.1:${x.board.port}, so its chats did not start. Run the install again.`);
  expect(await x.atticServices.running("chats")).toBe(false);
}, SLOW);

test("[IH10] a photo sent to a chat on the added machine reaches its turn as a file on that machine, fetched from the main machine's Board with its key", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  x.a.engines.script({ steps: [{ text: "A fine plant." }] });
  const m = x.h.discord.say(loft.place, "111", "look", { files: [{ name: "plant.jpg", type: "image/jpeg", bytes: "the plant" }] });
  expect(await x.until(async () => (await x.h.message(m.id))?.delivered_at != null)).toBe(true);
  // The main machine saved it in its own home; the attic's turn read its own copy, in the attic's home.
  const [f] = await x.h.sql`select id, path, copy_path from files`;
  expect(f.path).toStartWith(`${x.h.t.home.files}/`);
  const here = f.copy_path;
  expect(here).toStartWith(`${join(x.a.home.files, String(loft.id))}/`);
  expect(readFileSync(here, "utf8")).toBe("the plant");
  const call = JSON.stringify(x.a.engines.calls());
  expect(call).toContain(here);
  expect(call).not.toContain(x.h.t.home.files);
  // A voice note's audio comes the same way, and so does the photo of a message a reply points to.
  x.a.engines.script({ steps: [{ text: "Heard you." }] });
  const note = x.h.discord.say(loft.place, "111", "", { voice: true, files: [{ name: "voice-message.ogg", type: "audio/ogg", bytes: "the note" }] });
  expect(await x.until(async () => (await x.h.message(note.id))?.delivered_at != null)).toBe(true);
  x.a.engines.script({ steps: [{ text: "Still a fine plant." }] });
  const reply = x.h.discord.say(loft.place, "111", "and this one?", { replyTo: m.id });
  expect(await x.until(async () => (await x.h.message(reply.id))?.delivered_at != null)).toBe(true);
  const [v] = await x.h.sql`select copy_path from files where kind = 'voice'`;
  const audio = v.copy_path;
  expect(audio).toStartWith(`${join(x.a.home.files, String(loft.id))}/`);
  expect(readFileSync(audio, "utf8")).toBe("the note");
  const [, heard, replied] = x.a.engines.calls().map((c) => c.stdin);
  expect(heard).toContain(audio);
  expect(replied).toContain(here);
  expect(JSON.stringify(x.a.engines.calls())).not.toContain(x.h.t.home.files);
  // Without the attic's key, or for a chat it does not run, the Board sends nothing.
  const ask = async (machine: string, key: string) => (await fetch(`http://127.0.0.1:${x.board.port}/files`, { method: "POST", headers: machineHeaders({ machine, key, file: Number(f.id) }), body: JSON.stringify({ machine, key, file: Number(f.id) }) })).status;
  const key = readFileSync(join(x.a.home.root, "key"), "utf8").trim();
  expect(await ask("attic", key)).toBe(200);
  expect(await ask("attic", "0".repeat(64))).toBe(404);
  await x.h.sql`update chats set machine = ${x.h.t.machine} where id = ${loft.id}`;
  expect(await ask("attic", key)).toBe(404);
}, SLOW);

test("[IH10] the added machine's check judges the database by the main machine's Tailscale address, and looks for no Board of its own", async () => {
  // The main machine's database listens on its Tailscale address too, which here only the store's answer names.
  const x = await twoMachines({ listen: "127.0.0.1,100.64.0.9", tailscale: "100.64.0.9" });
  await x.joined();
  x.a.tailscale.current = "100.64.0.2";
  // The Board's Address is the main machine's Tailscale address, and the attic's copy of the settings carries it.
  expect(saveSettings(x.h.t.home.settings, { address: "100.64.0.9" }, readSettings(x.h.t.home.settings).version).ok).toBe(true);
  expect(await x.until(() => readSettings(x.a.home.settings).settings.address === "100.64.0.9", 5)).toBe(true);
  const r = await runCheck({ home: x.a.home, tailscale: x.a.tailscale, clock: x.h.t.clock, machine: "attic", log: x.a.log, programs: x.a.programs });
  expect(r.recorded).toBe(true);
  expect(r.findings.filter((f) => f.kind === "listens-wide")).toEqual([]);
}, SLOW);


test("[IH22] a lost pending key expires on its own and Remove on the Board frees the name, without removing joined machines or a replacement request", async () => {
  const x = await twoMachines();
  const { scramVerifier } = await import("./verifier.ts");
  const verifier = scramVerifier("invented-password");
  const ask = async (key: string, machine = "lost") => (await fetch(`http://127.0.0.1:${x.board.port}/join`, {
    method: "POST", headers: machineHeaders({ machine, key, verifier }), body: JSON.stringify({ machine, key, verifier }),
  })).json();
  const first = "1".repeat(64), second = "2".repeat(64);
  expect(await ask(first)).toEqual({ state: "asking" });
  const firstCard = (await x.board.get("/settings")).html.match(/name="request" value="([^"]+)"/)![1]!;
  expect(await ask(second)).toEqual({ state: "refused" });
  const settings = readSettings(x.h.t.home.settings);
  expect((await x.board.post("/settings", { version: settings.version, joinKeyLife: "1" })).status).toBe(200);
  expect(readSettings(x.h.t.home.settings).settings.joinKeyLife).toBe(1);
  // Changing the lifetime applies to new requests; this key keeps the fifteen minutes it started with.
  x.h.t.clock.advance(60_000); await x.board.settle();
  expect(await ask(second)).toEqual({ state: "refused" });
  for (let minute = 0; minute < 16; minute++) { x.h.t.clock.advance(60_000); await x.board.settle(); }
  expect((await x.h.sql`select 1 from machines where machine = 'lost'`).length).toBe(0);
  expect(await ask(second)).toEqual({ state: "asking" });
  expect((await x.board.post("/machines/remove-pending", { machine: "lost", request: firstCard })).status).toBe(404);
  const card = await x.board.get("/settings");
  const secondCard = card.html.match(/name="request" value="([^"]+)"/)![1]!;
  expect(card.text).toContain("Remove pending join");
  expect(card.html).toContain(`name="request" value="${secondCard}"`);
  expect((await x.board.post("/machines/yes", { machine: "lost", name: "Lost", request: firstCard })).status).toBe(404);
  expect((await x.board.post("/machines/remove-pending", { machine: "lost", request: secondCard })).text).toContain("Its name is free again.");
  expect(await ask(first)).toEqual({ state: "asking" });
  const thirdCard = (await x.board.get("/settings")).html.match(/name="request" value="([^"]+)"/)![1]!;
  await x.board.post("/machines/yes", { machine: "lost", name: "Lost", request: thirdCard });
  expect((await x.board.post("/machines/remove-pending", { machine: "lost", request: firstCard })).status).toBe(404);
  for (let minute = 0; minute < 16; minute++) { x.h.t.clock.advance(60_000); await x.board.settle(); }
  expect((await x.h.sql`select state from machines where machine = 'lost'`)[0].state).toBe("joined");
  expect(await ask(first, "brief")).toEqual({ state: "asking" });
  x.h.t.clock.advance(60_000);
  await x.board.settle();
  const expired = await fetch(`http://127.0.0.1:${x.board.port}/join/status`, { method: "POST", headers: machineHeaders({ machine: "brief", key: first }), body: JSON.stringify({ machine: "brief", key: first }) });
  expect(await expired.json()).toEqual({ state: "refused" });
  expect(await ask(second, "brief")).toEqual({ state: "asking" });
}, SLOW);

for (const action of ["yes", "remove-pending"]) test(`[IH22] stale ${action} cannot act on a replacement join reusing the same key`, async () => {
  const x = await twoMachines();
  const { scramVerifier } = await import("./verifier.ts");
  const ask = () => fetch(`http://127.0.0.1:${x.board.port}/join`, {
    method: "POST", headers: machineHeaders({ machine: "retry", key: "a".repeat(64), verifier: scramVerifier("invented-password") }),
    body: JSON.stringify({ machine: "retry", key: "a".repeat(64), verifier: scramVerifier("invented-password") }),
  }).then(r => r.json());
  const card = async () => (await x.board.get("/settings")).html.match(/name="request" value="([^"]+)"/)![1]!;
  expect(await ask()).toEqual({ state: "asking" });
  const old = await card();
  x.h.t.clock.advance(16 * 60_000); await x.board.settle();
  expect(await ask()).toEqual({ state: "asking" });
  expect((await x.board.post(`/machines/${action}`, { machine: "retry", name: "Retry", request: old })).status).toBe(404);
  expect((await x.h.sql`select state from machines where machine = 'retry'`)[0]?.state).toBe("asking");
  const replacement = await card();
  expect(replacement).not.toBe(old);
  expect((await x.board.post(`/machines/${action}`, { machine: "retry", name: "Retry", request: replacement })).status).toBe(200);
}, SLOW);

test("[IH22][X19] while the main machine's database is down, every machine route answers try again, never refused or not found, and a waiting join keeps waiting", async () => {
  const x = await twoMachines();
  // Backup keys on the main machine, so a recovery proof can be made for the attic.
  if (!keysOf(x.h.t.home)) writeKeys(x.h.t.home, { notes: "a".repeat(64), chats: "b".repeat(64) });
  const during: Record<string, number> = {};
  let request = "";
  const r = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => {
    request = (await x.h.sql`select request_id from machines where machine = 'attic'`)[0].request_id;
    await x.h.t.services.stop("database");
    const key = readFileSync(join(x.a.home.root, "key"), "utf8").trim();
    const proof = { machine: "attic", key };
    for (const path of ["/join/status", "/secrets/fetch", "/secrets/tool", "/secrets/signin", "/logins/code", "/backup/keys", "/files"]) {
      during[path] = (await fetch(`http://127.0.0.1:${x.board.port}${path}`, { method: "POST", headers: machineHeaders(proof), body: JSON.stringify({ ...proof, file: 1 }) })).status;
    }
    const basic = `Basic ${Buffer.from(`attic:${key}`).toString("base64")}`;
    during["/git/"] = (await fetch(`http://127.0.0.1:${x.board.port}/git/zone/info/refs?service=git-upload-pack`, { headers: { authorization: basic } })).status;
    // A join request, and the two routes a recovery proof opens, ask the database behind no gate of their own.
    during["/join"] = (await fetch(`http://127.0.0.1:${x.board.port}/join`, { method: "POST", headers: machineHeaders({ machine: "cellar", key: "6".repeat(64) }), body: JSON.stringify({ machine: "cellar", key: "6".repeat(64), verifier: scramVerifier("cellar password") }) })).status;
    const recovery = recoveryProof(keysOf(x.h.t.home)!, "attic");
    for (const path of ["/backup/rejoin", "/backup/reading"]) {
      during[path] = (await fetch(`http://127.0.0.1:${x.board.port}${path}`, { method: "POST", headers: machineHeaders({ machine: "attic", proof: recovery }), body: JSON.stringify({ machine: "attic", key, proof: recovery, verifier: scramVerifier("attic password") }) })).status;
    }
    // Both ways of a worker's file socket: the upgrade's own answer, read off the wire.
    for (const [way, extra] of [["/files in", { "x-imprnt-worker": "1", "x-imprnt-name": "out.txt" }], ["/files out", { "x-imprnt-worker-file": "1" }]] as const) {
      const headers = { ...machineHeaders(proof), ...extra, upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" };
      const peer = socket({ host: "127.0.0.1", port: x.board.port });
      try {
        const answer = new Promise<string>((resolve) => peer.on("data", (bytes) => resolve(bytes.toString())));
        await new Promise<void>((resolve) => peer.once("connect", resolve));
        peer.write(`GET /files HTTP/1.1\r\nHost: 127.0.0.1:${x.board.port}\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
        during[way] = Number((await Promise.race([answer, Bun.sleep(5000).then(() => "")])).split(" ")[1]);
      } finally { peer.destroy(); }
    }
    return "";
  }, async () => {
    await x.h.t.services.start("database");
    await x.board.post("/machines/yes", { machine: "attic", name: "Attic", request });
    return "";
  }]);
  expect(during).toEqual({ "/join/status": 503, "/secrets/fetch": 503, "/secrets/tool": 503, "/secrets/signin": 503, "/logins/code": 503, "/backup/keys": 503, "/files": 503, "/git/": 503,
    "/join": 503, "/backup/rejoin": 503, "/backup/reading": 503, "/files in": 503, "/files out": 503 });
  const waiting = `install: attic asked to join. Press Yes for it on the Board at 127.0.0.1:${x.board.port}, then press Enter here:`;
  expect(r.said.filter((l) => l === waiting)).toHaveLength(2);
  expect(r.code).toBe(0);
  expect(r.said.at(-1)).toContain("install: attic joined the household");
}, SLOW);

test("[IH22][X19] a join request sent while the main machine's database is down is told to try again, never that the Board did not answer, and joins once it is sent again", async () => {
  const x = await twoMachines();
  const main = `127.0.0.1:${x.board.port}`;
  const r = await x.join(["added", async () => { await x.h.t.services.stop("database"); return main; }, async () => { await x.h.t.services.start("database"); return ""; }, async () => { await x.yes("Attic"); return ""; }]);
  const busy = `install: the main machine at ${main} answered, but cannot take the join request right now. Press Enter to send it again:`;
  expect(r.said.filter((l) => l === busy)).toHaveLength(1);
  expect(r.said.some((l) => l.includes("did not answer"))).toBe(false);
  expect(r.said).toContain(`install: attic asked to join. Press Yes for it on the Board at ${main}, then press Enter here:`);
  expect(r.code).toBe(0);
  expect(r.said.at(-1)).toContain("install: attic joined the household");
}, SLOW);
