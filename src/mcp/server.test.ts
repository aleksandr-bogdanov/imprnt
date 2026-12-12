import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseNote, valuesOf } from "../notes/note.ts";
import { slug } from "../notes/slug.ts";
import { VAULT_BRIEF } from "../rules/brief.ts";
import { walk } from "../vault/records.ts";
import { plain } from "../save/test-vault.ts";
import { setup } from "../setup/setup.ts";
import { gitOut } from "../test-scratch.ts";
import { machineFile } from "../vault/locate.ts";
import { sandbox, server, type Sandbox } from "../cli/test-cli.ts";

const EIGHT = ["save", "search", "rules", "check", "harvest", "documents", "undo", "maintenance"];
const MARA = "[[people/mara-lind]]";
const CARD = `---\ntype: document\nsummary: "The passport of Mara Lind."\ntags: [passport]\nowner: "[[people/mara-lind]]"\nissuer: "The city office"\nissued: "2024-03-01"\n---\n\n# Passport\n\nThe passport of ${MARA}.\n`;

let box: Sandbox;
let vault: string;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.done());

const made = () => (vault = setup({ fullName: "Mara Lind" }).vault);
const subjects = (n = 1) => gitOut(vault, "log", `-${n}`, "--format=%s").trim().split("\n");

test("[SU16][SU09] with no vault on the machine the server makes ~/imprnt as setup does, says so, and offers exactly the 8 tools, none of which makes a vault", async () => {
  const srv = server(box);
  const init = await srv.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  expect(init.result.serverInfo.name).toBe("imprnt");
  const list = await srv.request("tools/list");
  expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(EIGHT);
  const { err } = await srv.close();
  const home = join(box.s.home, "imprnt");
  expect(err).toContain(`no vault on this machine, so made one at ${home}.`);
  expect(existsSync(join(home, ".imprnt", "settings.json"))).toBe(true);
  expect(existsSync(join(home, "README.md"))).toBe(true);
  expect(readFileSync(machineFile(), "utf8").trim()).toBe(home);
  for (const t of list.result.tools) expect(`${t.name} ${t.description}`).not.toMatch(/\b(setup|make a vault|create a vault|new vault)\b/i);
});

test("[SU16][SU09] --vault naming a folder with no vault writes one line and exits, and makes nothing; so does a machine file that names a gone folder", async () => {
  made();
  const missing = join(box.s.root, "nowhere");
  const r = box.cli(["mcp", "--vault", missing]);
  expect(r.code).not.toBe(0);
  expect(r.err).toBe(`no vault at ${missing}. [NO_VAULT]\n`);
  expect(r.out).toBe("");
  expect(existsSync(missing)).toBe(false);
  writeFileSync(machineFile(), `${join(box.s.root, "gone")}\n`);
  const g = box.cli(["mcp"]);
  expect(g.err).toBe(`no vault at ${join(box.s.root, "gone")}. [NO_VAULT]\n`);
  expect(existsSync(join(box.s.root, "gone"))).toBe(false);
});

test("[SU16] the server serves the machine's vault, or the one --vault names for that start", async () => {
  made();
  writeFileSync(join(vault, "wiki", "boiler.md"), plain("Boiler", `The boiler of ${MARA}.`));
  const other = setup({ fullName: "Mara Lind", vault: join(box.s.root, "second"), unsafeMultipleVaults: true }).vault;
  const a = server(box);
  expect((await a.tool("search", { question: "boiler" })).answer.total).toBe(1);
  await a.close();
  const b = server(box, ["--vault", other]);
  expect((await b.tool("search", { question: "boiler" })).answer.total).toBe(0);
  await b.close();
});

test("[RL02] a session starts with the Vault Brief as the server's instructions, and none of the Vault Rules", async () => {
  made();
  const srv = server(box);
  const init = await srv.request("initialize", { protocolVersion: "2025-06-18" });
  expect(init.result.instructions).toBe(VAULT_BRIEF);
  const rules = readFileSync(join(vault, ".imprnt", "rules.md"), "utf8");
  const ruleLines = rules.split("\n").filter((l) => l.trim().length > 30);
  expect(ruleLines.length).toBeGreaterThan(3);
  const list = JSON.stringify((await srv.request("tools/list")).result);
  for (const l of ruleLines) {
    expect(init.result.instructions).not.toContain(l.trim());
    expect(list).not.toContain(l.trim());
  }
  await srv.close();
});

test("[IG01][SU19][RC01][RL05][RL10][RL08] through the tools alone a model reads the rules, the whole file as it holds them, saves a note and finds it with the next search, and opens it whole", async () => {
  made();
  const srv = server(box);
  const first = await srv.tool("save", { notes: [{ text: plain("Boiler", `The boiler of ${MARA} was serviced.`), area: "life" }] });
  expect(first.answer.status).toBe("refused");
  expect(first.answer.reasons[0].code).toBe("RULES_FIRST");
  // The vault's own part and core's part, byte for byte as the file holds them, an edit of core's part too.
  writeFileSync(join(vault, ".imprnt", "rules.md"), readFileSync(join(vault, ".imprnt", "rules.md"), "utf8").replace("Search the vault first", "Search the vault first, always") + "\n## Our own\n\n- Keep receipts.\n");
  const rules = await srv.tool("rules");
  expect(rules.answer.rules).toBe(readFileSync(join(vault, ".imprnt", "rules.md"), "utf8"));
  const s = await srv.tool("save", { notes: [{ text: plain("Boiler", `The boiler of ${MARA} was serviced.`), area: "life" }], message: "The boiler's service" });
  expect(s.answer.status).toBe("saved");
  expect(subjects()).toEqual(["The boiler's service"]);
  const found = await srv.tool("search", { question: "boiler serviced" });
  expect(found.answer.hits[0].id).toBe("life/boiler");
  const opened = await srv.tool("search", { open: "life/boiler" });
  expect(opened.answer.text).toBe(readFileSync(join(vault, "wiki", "life", "boiler.md"), "utf8"));
  await srv.close();
});

test("[IG38] the Save tool takes at most one source and refuses an empty one", async () => {
  made();
  const srv = server(box);
  await srv.tool("rules");
  const two = await srv.tool("save", { notes: [{ text: plain("Car"), area: "life" }], source: [{ what: "a", text: "x" }, { what: "b", text: "y" }] });
  expect(two.isError).toBe(true);
  expect(two.answer.error.code).toBe("BAD_ARGUMENTS");
  expect(two.answer.error.message).toContain("source");
  const empty = await srv.tool("save", { notes: [{ text: plain("Car"), area: "life" }], source: { what: "a pasted text", text: "  " } });
  expect(empty.answer.status).toBe("refused");
  expect(empty.answer.reasons.map((r: { code: string }) => r.code)).toContain("BAD_SOURCE");
  expect(existsSync(join(vault, "wiki", "life", "car.md"))).toBe(false);
  await srv.close();
});

test("[SU16] a writing call first commits what was written around core, marked as written outside the Save tool", async () => {
  made();
  const srv = server(box);
  await srv.tool("rules");
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "by-hand.md"), plain("By hand", "Links [[people/nobody]]."));
  const s = await srv.tool("save", { notes: [{ text: plain("Bike"), area: "life" }], message: "The bike" });
  expect(s.answer.status).toBe("saved");
  expect(subjects(2)).toEqual(["The bike", "Written outside the Save tool"]);
  expect(s.answer.around.broken.map((b: { note: string }) => b.note)).toEqual(["life/by-hand"]);
  writeFileSync(join(vault, "wiki", "life", "by-hand.md"), plain("By hand", `Links ${MARA}.`));
  const u = await srv.tool("undo", { commit: s.answer.commit });
  expect(u.isError).toBe(false);
  expect(subjects(2)[1]).toBe("Written outside the Save tool");
  expect(u.answer.around.commit).toBe(gitOut(vault, "rev-parse", "HEAD~1").trim());
  await srv.close();
});

test("[VC01][VC04] the check tool and imprnt check give the same findings in the same words; the tool answers them as a success, the CLI ends with an error code", async () => {
  made();
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "a.md"), plain("Alpha", "Links [[people/nobody]]."));
  writeFileSync(join(vault, "wiki", "life", "b.md"), "---\ntype: note\nsummary: \"B.\"\ntags: []\n---\n\n# Beta\n\nNo links.\n");
  gitOut(vault, "add", "-A");
  gitOut(vault, "commit", "-qm", "by hand");
  const srv = server(box);
  const t = await srv.tool("check");
  await srv.close();
  expect(t.isError).toBe(false);
  const words = t.answer.findings.map((f: { words: string }) => f.words);
  expect(words.length).toBeGreaterThanOrEqual(3);
  const r = box.cli(["check"]);
  expect(r.code).toBe(1);
  expect(r.out).toBe(words.join("\n") + "\n");
  gitOut(vault, "rm", "-q", "wiki/life/a.md", "wiki/life/b.md");
  gitOut(vault, "commit", "-qm", "clean");
  const clean = box.cli(["check"]);
  expect(clean.code).toBe(0);
  expect(clean.out).toBe("Vault Check found nothing.\n");
});

test("[RC02] the Search tool and imprnt search give the same hits in the same order with the same scores", async () => {
  made();
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "insurance.md"), plain("Car insurance", `The car insurance of ${MARA}.`));
  writeFileSync(join(vault, "wiki", "life", "car.md"), plain("Car", `The car. Its insurance is paid by ${MARA}.`));
  writeFileSync(join(vault, "wiki", "life", "bike.md"), plain("Bike", `A bike, no car, of ${MARA}.`));
  const srv = server(box);
  const t = (await srv.tool("search", { question: "car insurance" })).answer;
  await srv.close();
  expect(t.hits.length).toBe(3);
  const r = box.cli(["search", "car", "insurance"]);
  expect(r.code).toBe(0);
  const cli = [...r.out.matchAll(/^score (\S+): (\S+)$/gm)].map((m) => [Number(m[1]), m[2]]);
  expect(cli).toEqual(t.hits.map((h: { score: number; id: string }) => [h.score, h.id]));
});

test("[VC07] Vault Check never runs by itself: a save and a search leave no check commit, and the check runs when asked", async () => {
  made();
  const before = gitOut(vault, "log", "--format=%s");
  const srv = server(box);
  await srv.tool("rules");
  await srv.tool("save", { notes: [{ text: plain("Bike"), area: "life" }], message: "The bike" });
  await srv.tool("search", { question: "bike" });
  const log = gitOut(vault, "log", "--format=%s");
  expect(log).toBe(`The bike\n${before}`);
  expect(log).not.toContain("Vault Check");
  expect(existsSync(join(vault, ".imprnt", "index.md"))).toBe(false);
  await srv.tool("check");
  expect(subjects()[0]).toMatch(/^Vault Check: \d+ findings$/);
  await srv.close();
});

test("[X05] a tool that refuses answers with its stable code and its real reason, and a wrong argument is named with what it takes", async () => {
  made();
  const srv = server(box);
  const u = await srv.tool("undo", { commit: "0123456789abcdef" });
  expect(u.isError).toBe(true);
  expect(u.answer.error.code).toBe("UNKNOWN_COMMIT");
  expect(u.answer.error.message).toContain("is not a commit of this vault's history");
  const s = await srv.tool("search", { question: "x", hits: 99 });
  expect(s.answer.error).toEqual({ code: "BAD_ARGUMENTS", message: "hits: must be 50 or less." });
  const p = await srv.tool("search", { question: "x", paragraphs: 0 });
  expect(p.answer.error.code).toBe("BAD_ARGUMENTS");
  expect(p.answer.error.message).toStartWith("paragraphs:");
  const w = await srv.tool("search", { question: "x", colour: "red" });
  expect(w.answer.error.code).toBe("BAD_ARGUMENTS");
  expect(w.answer.error.message).toContain("there is no colour");
  const n = await srv.tool("search", { question: "the of" });
  expect(n.isError).toBe(false);
  await srv.close();
});

test("[SU19][VU02] without the hub a model harvests, keeps a document and tidies, all through the tools, the run named by its id as start answered it", async () => {
  made();
  const srv = server(box);
  await srv.tool("rules");
  const h = (await srv.tool("harvest", { action: "start" })).answer;
  expect(h.status).toBe("started");
  expect(h.text).toContain("Harvest steps");
  const hs = (await srv.tool("save", { harvest: h.harvest, notes: [{ text: plain("Boat", `The boat of ${MARA}.`), area: "life" }] })).answer;
  expect(hs.status).toBe("saved");
  const f = (await srv.tool("harvest", { action: "finish", harvest: h.harvest })).answer;
  expect(f.status).toBe("saved");
  expect(f.notes.map((n: { id: string }) => n.id)).toEqual(["life/boat"]);
  expect(existsSync(join(vault, "wiki", "life", "boat.md"))).toBe(true);

  const scan = join(box.s.root, "passport.jpg");
  writeFileSync(scan, new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x10]));
  const d = (await srv.tool("documents", { action: "add", parts: [{ file: scan, document: "yes", card: CARD, area: "life" }] })).answer;
  expect(d.status, JSON.stringify(d.reasons)).toBe("saved");
  expect(d.kept.length).toBe(1);
  expect((await srv.tool("documents", { action: "find", question: "passport" })).answer.hits[0].id).toBe(d.kept[0].card);

  // The run is named by its id alone, as start answered it, and the vault's path never reaches the model.
  const m = (await srv.tool("maintenance", { action: "start" })).answer;
  expect([m.status, typeof m.run, JSON.stringify(m).includes(vault)]).toEqual(["running", "string", false]);
  expect((await srv.tool("maintenance", { action: "end", run: m.run })).answer.status).toBe("done");
  await srv.close();
});

test("[DC13][DC02][DC20] a bundle the model made is added naming its documents: code records them in order, refuses one that is no card, and Undo removes its card; the tool builds none", async () => {
  made();
  const srv = server(box);
  await srv.tool("rules");
  const fileOf = (name: string) => { const f = join(box.s.root, `${slug(name)}.pdf`); writeFileSync(f, `%PDF ${name}`); return f; };
  const cardOf = (name: string) => CARD.replace("# Passport", `# ${name}`).replace('"The passport of Mara Lind."', `"The ${name} of Mara Lind."`);
  const ids: string[] = [];
  for (const name of ["Cover letter", "Payslip", "Lease"]) {
    ids.push((await srv.tool("documents", { action: "add", parts: [{ file: fileOf(name), document: "yes", card: cardOf(name), area: "life" }] })).answer.kept[0].card);
  }
  const pack = { file: fileOf("Flat application"), document: "yes", card: cardOf("Flat application") };
  const at = join(vault, "wiki", "documents", "bundles", "flat-application.md");
  const before = subjects(1)[0];
  const filesBefore = walk(vault, "files");
  for (const madeFrom of [[ids[0], "documents/life/nothing"], [ids[0], "people/mara-lind"], []]) {
    const r = (await srv.tool("documents", { action: "add", parts: [{ ...pack, madeFrom }] })).answer;
    expect(r.reasons.map((x: { code: string }) => x.code)).toEqual(["NOT_A_CARD"]);
  }
  expect([subjects(1)[0], existsSync(at), walk(vault, "files")]).toEqual([before, false, filesBefore]);
  const order = [ids[2]!, ids[0]!, ids[1]!];
  const a = (await srv.tool("documents", { action: "add", parts: [{ ...pack, madeFrom: order }] })).answer;
  expect(a.kept.map((k: { card: string }) => k.card)).toEqual(["documents/bundles/flat-application"]);
  const fields = parseNote(readFileSync(at, "utf8")).fields;
  expect(valuesOf(fields.parts)).toEqual(order.map((id) => `[[${id}]]`));
  expect(valuesOf(fields.bundle)).toEqual(["yes"]);
  expect(subjects(1)).toEqual(["Kept Flat application, made from 3 documents"]);
  expect((await srv.tool("undo", { commit: a.commit })).isError).toBe(false);
  expect(existsSync(at)).toBe(false);
  // The Documents tool builds no bundle.
  expect((await srv.tool("documents", { action: "bundle", cards: order })).isError).toBe(true);
  await srv.close();
});

test("[SU19] a harvest reads its own writes: search, open and the documents' find and open see its working copy", async () => {
  made();
  const srv = server(box);
  await srv.tool("rules");
  const h = (await srv.tool("harvest", { action: "start" })).answer;
  await srv.tool("save", { harvest: h.harvest, notes: [{ text: plain("Boat", `The boat of ${MARA}.`), area: "life" }] });
  expect((await srv.tool("search", { question: "boat" })).answer.total).toBe(0);
  expect((await srv.tool("search", { question: "boat", harvest: h.harvest })).answer.hits[0].id).toBe("life/boat");
  const opened = (await srv.tool("search", { open: "life/boat", harvest: h.harvest })).answer;
  const upd = await srv.tool("save", { harvest: h.harvest, notes: [{ id: "life/boat", read: opened.fingerprint, text: opened.text.replace("The boat of", "The red boat of") }] });
  expect(upd.answer.status).toBe("saved");
  expect((await srv.tool("search", { open: "life/boat", harvest: h.harvest })).answer.text).toContain("The red boat of");
  const scan = join(box.s.root, "passport.jpg");
  writeFileSync(scan, new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x11]));
  const d = (await srv.tool("documents", { harvest: h.harvest, action: "add", parts: [{ file: scan, document: "yes", card: CARD, area: "life" }] })).answer;
  expect(d.status, JSON.stringify(d)).toBe("saved");
  expect((await srv.tool("documents", { harvest: h.harvest, action: "find", question: "passport" })).answer.hits[0].id).toBe(d.kept[0].card);
  expect((await srv.tool("documents", { harvest: h.harvest, action: "open", id: d.kept[0].card })).answer.present).toBe(true);
  expect((await srv.tool("harvest", { action: "finish", harvest: h.harvest })).answer.status).toBe("saved");
  await srv.close();
});

test("[HV34] a harvest's documents remove is left out with the answer a removal through save gets, and the harvest still saves", async () => {
  made();
  const srv = server(box);
  await srv.tool("rules");
  const scan = join(box.s.root, "passport.jpg");
  writeFileSync(scan, new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x13]));
  const card = (await srv.tool("documents", { action: "add", parts: [{ file: scan, document: "yes", card: CARD, area: "life" }] })).answer.kept[0].card;
  const h = (await srv.tool("harvest", { action: "start" })).answer;
  const bySave = (await srv.tool("save", { harvest: h.harvest, notes: [{ id: card, remove: true, yes: true }] })).answer;
  const byDocuments = (await srv.tool("documents", { harvest: h.harvest, action: "remove", id: card, yes: true })).answer;
  expect(bySave.reasons.map((r: { code: string }) => r.code)).toEqual(["HARVEST_NO_DELETE"]);
  expect(byDocuments).toEqual(bySave);
  expect((await srv.tool("harvest", { action: "finish", harvest: h.harvest })).answer.status).toBe("saved");
  expect(existsSync(join(vault, "wiki", `${card}.md`))).toBe(true);
  await srv.close();
});

test("[SU19] a harvest save the door cannot prepare counts as refused and fails the harvest unless redone; a corrected retry clears it", async () => {
  made();
  const srv = server(box);
  await srv.tool("rules");
  const note = { text: plain("Boat", `The boat of ${MARA}.`), area: "life" };
  const a = (await srv.tool("harvest", { action: "start" })).answer;
  const bad = await srv.tool("save", { harvest: a.harvest, notes: [note], source: { what: "a transcript", file: join(box.s.root, "missing.txt") } });
  expect(bad.isError).toBe(true);
  const failed = (await srv.tool("harvest", { action: "finish", harvest: a.harvest })).answer;
  expect(failed.status).toBe("failed");
  expect(existsSync(join(vault, "wiki", "life", "boat.md"))).toBe(false);

  const b = (await srv.tool("harvest", { action: "start" })).answer;
  expect((await srv.tool("save", { harvest: b.harvest, notes: [note], source: { what: "a transcript", file: join(box.s.root, "missing.txt") } })).isError).toBe(true);
  expect((await srv.tool("save", { harvest: b.harvest, notes: [note] })).answer.status).toBe("saved");
  const scan = join(box.s.root, "passport.jpg");
  writeFileSync(scan, new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x12]));
  const card = (await srv.tool("documents", { harvest: b.harvest, action: "add", parts: [{ file: scan, document: "yes", card: CARD, area: "life" }] })).answer.kept[0].card;
  expect((await srv.tool("documents", { harvest: b.harvest, action: "sent", id: card, to: " ", chat: "the family chat" })).answer.status).toBe("refused");
  expect((await srv.tool("documents", { harvest: b.harvest, action: "sent", id: card, to: "Dr Rossi", chat: "the family chat" })).answer.status).toBe("saved");
  const ok = (await srv.tool("harvest", { action: "finish", harvest: b.harvest })).answer;
  expect(ok.status, JSON.stringify(ok.reasons)).toBe("saved");
  expect(existsSync(join(vault, "wiki", "life", "boat.md"))).toBe(true);
  await srv.close();
});

test("[IG01][X05] a source file of text is kept in the raw records, in git; only a binary goes to files/, and a file that cannot be read says why", async () => {
  made();
  const srv = server(box);
  await srv.tool("rules");
  const talk = join(box.s.root, "talk.txt");
  writeFileSync(talk, "We talked about the boat.\n");
  const t = (await srv.tool("save", { notes: [{ text: plain("Boat", `The boat of ${MARA}.`), area: "life" }], source: { what: "a transcript", file: talk } })).answer;
  expect(t.status).toBe("saved");
  expect(t.kept[0]).toStartWith("raw/");
  expect(readFileSync(join(vault, t.kept[0]), "utf8")).toBe("We talked about the boat.\n");
  const audio = join(box.s.root, "voice.ogg");
  writeFileSync(audio, new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0xff]));
  const v = (await srv.tool("save", { notes: [{ text: plain("Kayak", `The kayak of ${MARA}.`), area: "life" }], source: { what: "a voice note", file: audio, text: "The kayak is yellow." } })).answer;
  expect(v.status).toBe("saved");
  expect(v.kept.some((k: string) => k.startsWith("files/"))).toBe(true);
  expect(v.kept.some((k: string) => k.startsWith("raw/"))).toBe(true);
  const missing = await srv.tool("save", { notes: [{ text: plain("Car", `The car of ${MARA}.`), area: "life" }], source: { what: "a letter", file: box.s.root } });
  expect(missing.answer.error).toEqual({ code: "BAD_SOURCE", message: `${box.s.root} is a folder, not a file. Name the file itself.` });
  await srv.close();
});

test("[VU02] through the Maintenance tool the person's yes applies a proposal and their no changes nothing; any other answer is refused", async () => {
  made();
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  for (const [f, title, tag] of [["a", "Alpha", "garden"], ["b", "Beta", "gardens"], ["c", "Gamma", "contact"], ["d", "Delta", "contract"]]) {
    writeFileSync(join(vault, "wiki", "life", `${f}.md`), plain(title!, `About ${MARA}.`, { tags: [tag!] }));
  }
  const srv = server(box);
  await srv.tool("check");
  const tags = () => readFileSync(join(vault, ".imprnt", "tags.md"), "utf8");
  const m = (await srv.tool("maintenance", { action: "start" })).answer;
  const judged = (await srv.tool("maintenance", { action: "answer", run: m.run, judgements: [
    { candidate: "tags:garden|gardens", same: true, keep: "garden" },
    { candidate: "tags:contact|contract", same: true, keep: "contact" },
  ] })).answer;
  const [join1, join2] = judged.proposals;
  expect(judged.proposals.length).toBe(2);
  const bad = await srv.tool("maintenance", { action: "answer", run: m.run, answers: [{ proposal: join1.id, answer: "maybe" }] });
  expect(bad.answer.error).toEqual({ code: "BAD_ARGUMENTS", message: "answer: must be one of yes, no." });
  const wrong = await srv.tool("maintenance", { action: "answer", run: m.run, judgements: [{ candidate: "tags:garden|gardens", same: "yes" }] });
  expect(wrong.answer.error.code).toBe("BAD_ARGUMENTS");
  const before = tags();
  await srv.tool("maintenance", { action: "answer", run: m.run, answers: [{ proposal: join1.id, answer: "yes" }, { proposal: join2.id, answer: "no" }] });
  expect((await srv.tool("maintenance", { action: "end", run: m.run })).answer.status).toBe("done");
  await srv.close();
  expect(tags()).not.toBe(before);
  expect(tags()).toContain(join1.what.includes("garden") ? "- garden = gardens" : "- contact = contract");
  expect(tags()).not.toContain(join1.what.includes("garden") ? "contact =" : "garden =");
});

test("[SU19] a harvest another session started saves from this one once it called the Rules tool", async () => {
  made();
  const a = server(box);
  const h = (await a.tool("harvest", { action: "start" })).answer;
  await a.close();
  const b = server(box);
  const before = (await b.tool("save", { harvest: h.harvest, notes: [{ text: plain("Kayak", `The kayak of ${MARA}.`), area: "life" }] })).answer;
  expect(before.reasons[0].code).toBe("RULES_FIRST");
  await b.tool("rules");
  expect((await b.tool("save", { harvest: h.harvest, notes: [{ text: plain("Kayak", `The kayak of ${MARA}.`), area: "life" }] })).answer.status).toBe("saved");
  expect((await b.tool("harvest", { action: "finish", harvest: h.harvest })).answer.status).toBe("saved");
  await b.close();
  expect(existsSync(join(vault, "wiki", "life", "kayak.md"))).toBe(true);
});

test("[X37] a fresh session finds the change to undo: the Undo tool lists recent changes with their time, words and notes, one note's alone when asked", async () => {
  made();
  const a = server(box);
  await a.tool("rules");
  const d = (await a.tool("save", { notes: [{ text: plain("Dentist", `The dentist of ${MARA} is on Friday.`), area: "health" }], message: "The dentist's appointment" })).answer;
  await a.tool("save", { notes: [{ text: plain("Bike", `The bike of ${MARA}.`), area: "life" }], message: "The bike" });
  await a.close();
  const b = server(box);
  const all = (await b.tool("undo", { limit: 2 })).answer;
  expect(all.map((c: { words: string; notes: string[] }) => [c.words, c.notes])).toEqual([["The bike", ["life/bike"]], ["The dentist's appointment", ["health/dentist"]]]);
  expect(all[1].at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  const dentist = (await b.tool("undo", { note: "health/dentist" })).answer;
  expect(dentist.map((c: { commit: string }) => c.commit)).toEqual([d.commit]);
  expect((await b.tool("undo", { commit: dentist[0].commit })).isError).toBe(false);
  expect(existsSync(join(vault, "wiki", "health", "dentist.md"))).toBe(false);
  expect(existsSync(join(vault, "wiki", "life", "bike.md"))).toBe(true);
  await b.close();
});

test("[RL03] a Brief size a vault holds below the least Core takes now is read as that least with one warning, in Vault Check and in the settings list, and setting the least mends it", () => {
  made();
  const file = join(vault, ".imprnt/settings.json");
  const least = VAULT_BRIEF.length;
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), vaultBriefChars: least - 38 }, null, 2) + "\n");
  gitOut(vault, "commit", "-qam", "an older Core's least");
  expect(box.cli(["search", "boiler"]).err).toBe("");
  const listed = box.cli(["settings"]);
  expect(listed.code).toBe(0);
  expect(listed.out).toContain(`vaultBriefChars: ${least} (the settings file says ${least - 38}, below the least Core takes now, so ${least} is used; set it to ${least} or more)\n`);
  const warned = `The setting vaultBriefChars is ${least - 38} in the settings file, below the least Core takes now, so ${least} is used. Set it to ${least} or more.`;
  expect(box.cli(["check"]).out.split("\n").filter((l) => l === warned)).toHaveLength(1);
  // A value still below is refused; the least itself is written, though it reads the same as before.
  expect(box.cli(["settings", "vaultBriefChars", String(least - 1)]).code).toBe(2);
  expect(box.cli(["settings", "vaultBriefChars", String(least)]).out).toBe(`vaultBriefChars is now ${least}.\n`);
  expect(JSON.parse(readFileSync(file, "utf8")).vaultBriefChars).toBe(least);
  expect(box.cli(["check"]).out).not.toContain("vaultBriefChars");
  expect(box.cli(["settings"]).out).toContain(`vaultBriefChars: ${least}\n`);
  // Nothing below the least is a refusal of every read, 0 and a negative number included; a fraction still is.
  for (const was of [0, -5]) {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), vaultBriefChars: was }, null, 2) + "\n");
    expect(box.cli(["settings"]).out).toContain(`vaultBriefChars: ${least} (the settings file says ${was},`);
  }
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), vaultBriefChars: 600.5 }, null, 2) + "\n");
  expect(box.cli(["settings"]).err).toContain(`vaultBriefChars must be a whole number, ${least} or more.`);
});

test("[RL03] the Brief ceiling refuses smaller settings and bounds the server instructions", async () => {
  made();
  const refused = box.cli(["settings", "vaultBriefChars", "300"]);
  expect(refused.code).toBe(2);
  expect(refused.err.trim().split("\n")).toHaveLength(1);
  expect(refused.err).toContain(`vaultBriefChars must be a whole number, ${VAULT_BRIEF.length} or more.`);
  expect(box.cli(["settings", "vaultBriefChars", String(VAULT_BRIEF.length)]).code).toBe(0);
  const srv = server(box);
  try {
    const init = await srv.request("initialize", { protocolVersion: "2025-06-18" });
    expect(init.result.instructions).toBe(VAULT_BRIEF);
    expect(init.result.instructions.length).toBeLessThanOrEqual(VAULT_BRIEF.length);
  } finally { await srv.close(); }
});

test("[X37] MCP starts with unparseable settings and Undo repairs the hand edit", async () => {
  made();
  const path = join(vault, ".imprnt", "settings.json");
  const original = readFileSync(path, "utf8");
  writeFileSync(path, "{");
  gitOut(vault, "add", ".imprnt/settings.json");
  gitOut(vault, "commit", "-qm", "Broken hand edit");
  const broken = gitOut(vault, "rev-parse", "HEAD").trim();
  // A closed-input start fails promptly if startup validation prevents recovery.
  expect(box.cli(["mcp", "--vault", vault]).code).toBe(0);
  const srv = server(box, ["--vault", vault]);
  try {
    expect((await srv.request("initialize")).result.instructions).toBe(VAULT_BRIEF);
    expect((await srv.tool("undo", { commit: broken })).isError).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(original);
    expect((await srv.tool("rules")).isError).toBe(false);
  } finally { await srv.close(); }
});
