import { afterEach, expect, test } from "bun:test";
import type { SQL } from "bun";
import { machineLogin } from "../../home.ts";
import { machineSlots, readSettings } from "../../settings/settings.ts";
import { connect } from "../../store/postgres.ts";
import { raiseWarning } from "../../store/store.ts";
import { askToJoin } from "../../machines/join.ts";
import { scramVerifier } from "../../machines/verifier.ts";
import { line } from "../../text/catalog.ts";
import { doneAll, freePort, onDone, testHome, type TestHome } from "../../test-home.ts";
import { NOW, startDemo } from "../demo-seed.ts";
import { testBoard, textOf, type TestBoard } from "../test-board.ts";
import type { Answer, ChatView, StatusView, Summary } from "./types.ts";

afterEach(doneAll);

const SLOW = 240_000;

interface Got { status: number; headers: Headers; text: string; json: any }

/** A program's request to the API: no Origin, no Sec-Fetch-Site, no cookies, the Board's own address. */
const caller = (base: string) => {
  const answer = async (res: Response): Promise<Got> => {
    const text = await res.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { /* an HTML answer stays text */ }
    return { status: res.status, headers: res.headers, text, json };
  };
  return {
    get: async (path: string, headers: Record<string, string> = {}) => answer(await fetch(`${base}/api/v1${path}`, { headers })),
    post: async (path: string, fields: Record<string, string[]> = {}, headers: Record<string, string> = {}) =>
      answer(await fetch(`${base}/api/v1${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ fields }) })),
    html: async (path: string) => { const r = await fetch(base + path, { headers: { "sec-fetch-site": "none" } }); return { status: r.status, html: await r.text() }; },
  };
};

/** The seeded demo Board, its store, and its API. */
async function demo() {
  const t = testHome({ machine: "pi", start: NOW });
  const { board, base } = await startDemo(t, freePort());
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  onDone(() => sql.close());
  const id = async (name: string) => Number((await sql`select id from chats where name = ${name}` as { id: number }[])[0]!.id);
  return { t, board, base, sql, id, ...caller(base) };
}

/** A plain installed Board with its first check done. */
async function plain(): Promise<{ t: TestHome; b: TestBoard; base: string; sql: SQL } & ReturnType<typeof caller>> {
  const t = testHome();
  const r = await t.install();
  if (r.code !== 0) throw new Error(r.said.join("\n"));
  const b = await testBoard(t);
  await b.get("/");
  await b.settle();
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const base = `http://127.0.0.1:${b.port}`;
  return { t, b, base, sql, ...caller(base) };
}

const stranger = (machine: string) => ({ kind: "stranger", subject: "telegram:99", what: { key: "strangerWhat" as const, slots: { platform: { key: "platformTelegram" as const }, name: "Quinn" } }, todo: { key: "strangerTodo" as const }, facts: [] });

// ---- The two-way test (BD62): the presses and the lines of a page and of its API answer ----

/** One press as a request would send it: its route, its fields (a field a person fills in is *), its label, and whether it is off. */
const request = (path: string, fields: Record<string, string>, label: string, disabled: boolean) =>
  JSON.stringify([path.split("#")[0], Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)), label.trim(), disabled]);

const unescape = (v: string) => v.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const attr = (tag: string, name: string) => { const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`)); return m ? unescape(m[1]!) : undefined; };

/** Every press a page's forms send, one per submit button. */
function htmlPresses(html: string): string[] {
  const out: string[] = [];
  for (const f of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)) {
    const action = attr(f[1]!, "action") ?? "";
    const fields: Record<string, string> = {};
    for (const i of f[2]!.matchAll(/<input\b[^>]*>/g)) {
      const name = attr(i[0], "name");
      if (name) fields[name] = attr(i[0], "type") === "hidden" ? attr(i[0], "value") ?? "" : "*";
    }
    for (const s of f[2]!.matchAll(/<(?:select|textarea)\b[^>]*>/g)) { const name = attr(s[0], "name"); if (name) fields[name] = "*"; }
    for (const b of f[2]!.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
      const name = attr(b[0], "name");
      out.push(request(attr(b[1]!, "formaction") ?? action, { ...fields, ...(name ? { [name]: attr(b[1]!, "value") ?? "" } : {}) }, textOf(b[2]!), /\sdisabled(\s|>|$)/.test(b[1]!)));
    }
  }
  return out;
}

/** Every press an API answer offers, the presses its forms send, and the Board paths it opens in the browser. */
function apiPresses(v: unknown, out = { presses: [] as string[], browser: [] as string[] }) {
  if (Array.isArray(v)) { for (const x of v) apiPresses(x, out); return out; }
  if (!v || typeof v !== "object") return out;
  const o = v as Record<string, any>;
  if (o.type === "press") out.presses.push(request(o.path, Object.fromEntries(Object.entries(o.fields as Record<string, string[]>).map(([k, x]) => [k, x[0]!])), o.label, !!o.disabled));
  if (o.type === "link" && o.browser) out.browser.push(String(o.path).split("#")[0]!);
  const form = Array.isArray(o.inputs) && o.submit;
  if (form && o.pick) {
    const input = o.inputs[0];
    for (const c of input.choices) out.presses.push(request(o.submit.path, { [input.name]: c.value }, c.label, input.value[0] === c.value));
  } else if (form) {
    out.presses.push(request(o.submit.path, { ...Object.fromEntries(o.inputs.map((i: { name: string }) => [i.name, "*"])), ...Object.fromEntries(Object.entries(o.submit.fields as Record<string, string[]>).map(([k, x]) => [k, x[0]!])) }, o.submit.label, !!o.submit.disabled));
  }
  for (const [k, x] of Object.entries(o)) if (!(form && k === "submit") && k !== "inputs") apiPresses(x, out);
  return out;
}

/** The keys whose strings a person reads; a message's own words are its text, light Markdown kept, and are left out. */
const LINE_KEYS = new Set(["label", "title", "subtitle", "stateLine", "line", "what", "todo", "asOf", "value", "hint", "pill", "about", "empty", "unread", "infoTitle", "total",
  "words", "times", "checkedLine", "failed", "pressedLine", "foot", "headAbout", "now", "took", "nothing", "cutMark", "help", "time", "day", "who", "lastLine", "runsOn", "switching", "zoneLine", "person", "platform", "server", "name"]);
const LINE_LISTS = new Set(["lines", "facts", "runsOnMore", "list"]);
function apiLines(v: unknown, out: string[] = [], key = ""): string[] {
  if (typeof v === "string") { if (LINE_KEYS.has(key) || LINE_LISTS.has(key)) out.push(v); return out; }
  if (Array.isArray(v)) { for (const x of v) apiLines(x, out, LINE_LISTS.has(key) ? key : ""); return out; }
  if (!v || typeof v !== "object") return out;
  for (const [k, x] of Object.entries(v)) if (k !== "suggestions" && k !== "inputs" && k !== "fields") apiLines(x, out, k);
  // A form's inputs: their labels, help and choices are on the page; what is typed in them is a value.
  for (const i of ((v as { inputs?: { label: string; help?: string; choices?: { label: string }[] }[] }).inputs ?? [])) out.push(i.label, ...(i.help ? [i.help] : []), ...(i.choices ?? []).map((c) => c.label));
  return out;
}

/** The page and its answer offer the same presses both ways, and every line of the answer is on the page (BD62). */
function sameBothWays(html: string, view: unknown) {
  const page = htmlPresses(html);
  const { presses, browser } = apiPresses(view);
  // A press of a part the API opens in the browser (a provider's page, the person's tools) is covered by that link.
  const covered = (p: string) => { const path = JSON.parse(p)[0] as string; return browser.some((b) => path.startsWith(`${b}/`)) || (path.startsWith("/tools/") && browser.some((b) => b.startsWith("/settings/people/"))); };
  expect(page.filter((p) => !presses.includes(p) && !covered(p))).toEqual([]);
  expect(presses.filter((p) => !page.includes(p))).toEqual([]);
  // Each page holds presses and lines, so an empty side never passes by having nothing to compare.
  expect(page.length).toBeGreaterThan(0);
  expect(apiLines(view).length).toBeGreaterThan(5);
  const text = textOf(html);
  expect(apiLines(view).map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l && !text.includes(l))).toEqual([]);
}

test("[BD61][BD62][BD64][BD67] a seeded Board's Status, Chats and every chat answer as data with the page's own presses and lines, both ways", async () => {
  const d = await demo();
  // What the API is: its version, the Hub's, the main machine, the zone, and the menu with which pages it has (BD67).
  const meta = await d.get("/meta");
  expect(meta.status).toBe(200);
  expect(meta.json).toMatchObject({ api: 1, machine: "pi", zone: "Europe/Berlin" });
  expect(meta.json.nav.filter((n: { native: boolean }) => n.native).map((n: { path: string }) => n.path)).toEqual(["/", "/chats"]);
  expect(meta.json.settings.map((s: { id: string }) => s.id)).toEqual(["agents", "people", "chats", "machines", "keys", "household", "advanced"]);
  // Every kind of warning whose card offers a press or a link of its own, beside the seeded ones.
  const council = (await d.sql`select id from councils where state = 'running'` as { id: number }[])[0]!.id;
  const warn = (machine: string, kind: string, subject: string) =>
    raiseWarning(d.sql, machine, { kind, subject, what: { key: "strangerWhat", slots: { platform: { key: "platformTelegram" }, name: subject } }, todo: { key: "strangerTodo" }, facts: [{ key: "notRecorded" }] }, d.t.clock.now());
  await warn("pi", "council-stuck", String(council));
  await warn("pi", "grafana-no-docker", "");
  await warn("pi", "secret-not-set", "keys/openrouter");
  await warn("pi", "secret-not-set", "tool-keys/1/recipes");
  await warn("pi", "backup-failed", "remove");
  await warn("pi", "vault-broken", "1");
  await d.sql`insert into backup_work (machine, work, action, attempt, args) values ('pi', 'setup', '', 'demo-attempt', '{}'::jsonb)`;
  await warn("pi", "backup-failed", "setup");
  const chats = (await d.sql`select id from chats order by id` as { id: number }[]).map((c) => `/chats/${c.id}`);
  for (const path of ["/", "/chats", ...chats]) {
    const html = await d.html(path);
    const api = await d.get(path === "/" ? "/?refresh=1" : path);
    // A seeded route that answers not found fails here, on either side.
    expect([path, html.status, api.status]).toEqual([path, 200, 200]);
    expect(api.headers.get("content-type")).toContain("application/json");
    expect((api.json as Answer).type).toBe("page");
    sameBothWays(html.html, (api.json as { page: unknown }).page);
  }
  // A page of older history from a cursor that is a value the Hub revealed, whose post has a negative id (BD40).
  const recipes = await d.id("Recipes");
  const post = (await d.sql`select id, stored_at from posts where chat = ${recipes} and kind = 'secretShown'` as { id: number; stored_at: Date }[])[0]!;
  const newest = (await d.get(`/chats/${recipes}`)).json.page as ChatView;
  expect(newest.history.messages.find((m) => m.message === -post.id)).toMatchObject({ id: `msg:-${post.id}`, hub: true });
  const older = (await d.get(`/chats/${recipes}?before=-${post.id}`)).json.page as ChatView;
  expect(older.history.newest).toBe(false);
  expect(older.history.messages.length).toBeGreaterThan(0);
  expect(older.history.messages.every((m) => new Date(m.at) < new Date(post.stored_at))).toBe(true);
  // The two-way test bites: a press the page has and the answer lacks, and a line the page does not show.
  const status = (await d.get("/?refresh=1")).json.page as StatusView;
  const html = (await d.html("/")).html;
  const fewer = { ...status, warnings: { ...status.warnings!, act: status.warnings!.act.slice(1) } };
  expect(() => sameBothWays(html, fewer)).toThrow();
  expect(() => sameBothWays(html, { ...status, foot: line("notFound") + "x" })).toThrow();
}, SLOW);

test("[BD61][BD63][BD64] every press the API has runs the Board's own handler, with the same fields and the same effect", async () => {
  const d = await demo();
  const { sql, t } = d;
  const ids = { recipes: await d.id("Recipes"), bike: await d.id("Bike repair"), piano: await d.id("Piano practice"), lisbon: await d.id("Lisbon trip"), tax: await d.id("Tax return 2026"), garden: await d.id("Garden plans") };
  const one = async <T>(q: Promise<unknown>) => ((await q) as T[])[0]!;
  const page = (g: Got) => { expect(g.status).toBe(200); expect(g.json.type).toBe("page"); return g.json.page; };
  const said = (g: Got) => { expect(g.status).toBe(200); expect(g.json.type).toBe("said"); return g.json.notice; };

  // Status's presses.
  const lost = (await one<{ key: string }>(sql`select key from warnings where kind = 'lost-message'`)).key;
  expect(page(await d.post("/seen", { key: [lost] })).notice).toEqual({ code: "done", said: line("statusSeenDone"), stays: false });
  expect((await sql`select 1 from warnings where key = ${lost}`).length).toBe(0);
  expect(page(await d.post("/sync")).notice.said).toBe(line("statusSyncAsked"));
  await raiseWarning(sql, "pi", { kind: "sync-failed", subject: "notes", what: { key: "strangerWhat", slots: { platform: { key: "platformTelegram" }, name: "Quinn" } }, todo: { key: "strangerTodo" }, facts: [] }, t.clock.now());
  expect(page(await d.post("/fix", { key: ["pi/sync-failed:notes"] })).notice.said).toBe(line("repairFixAsked"));
  const settings = readSettings(t.home.settings);
  const used = page(await d.post("/machines/slots-use", { machine: ["pi"], fits: ["4"], version: [settings.version], from: ["status"] }));
  expect(used.type).toBe("status");
  expect(machineSlots(readSettings(t.home.settings), "pi").maxWorking).toBe(4);
  // A press over a newer change is refused whole and said stale (BD46 BD64).
  expect(said(await d.post("/machines/slots-use", { machine: ["mac"], fits: ["2"], version: [settings.version], from: ["status"] }))).toMatchObject({ code: "stale", stays: true });
  const retry = await one<{ attempt: string }>(sql`select attempt from backup_work where machine = 'mac' and attempt is not null`);
  // A Retry whose answer is a value shown once is the Backup page's: not found here, before anything runs (MA15).
  expect((await d.post("/backup/retry", { machine: ["mac"], work: ["setup"], attempt: [retry.attempt] })).status).toBe(404);
  expect((await sql`select 1 from backup_work where machine = 'mac' and attempt = ${retry.attempt}`).length).toBe(1);
  expect(said(await d.post("/backup/retry", { machine: ["mac"], work: ["daily"], attempt: [retry.attempt] })).said).toBe(line("backupRetried"));
  expect((await sql`select 1 from backup_work where machine = 'mac' and attempt = ${retry.attempt}`).length).toBe(0);
  const council = await one<{ id: number }>(sql`select id from councils where state = 'running'`);
  expect(said(await d.post(`/councils/${council.id}/finish`)).said).toBe(line("councilFinishNotStarted"));
  const join = await one<{ machine: string; request_id: string }>(sql`select machine, request_id from machines where state = 'asking'`);
  expect(said(await d.post("/machines/remove-pending", { machine: [join.machine], request: [join.request_id] }))).toMatchObject({ code: "done", said: line("machinePendingRemoved", { machine: join.machine }) });
  expect((await sql`select 1 from machines where machine = ${join.machine} and state = 'asking'`).length).toBe(0);
  await askToJoin(sql, { machine: "loft", key: "6".repeat(64), verifier: scramVerifier("loft-password"), address: null }, t.clock.now());
  const loft = await one<{ request_id: string }>(sql`select request_id from machines where machine = 'loft'`);
  expect(said(await d.post("/machines/yes", { machine: ["loft"], name: ["loft"], request: [loft.request_id] })).code).not.toBe("invalid");
  expect((await one<{ state: string }>(sql`select state from machines where machine = 'loft'`)).state).not.toBe("asking");
  expect([line("updateAsked"), line("updateNothingAsked")]).toContain(said(await d.post("/machines/update", { version: ["0.3.0"] })).said);
  // Grafana's presses answer as the page's do: here there is no Grafana, so both are not found (GF01 GF22).
  expect((await d.post("/grafana/docker")).json).toEqual({ type: "error", code: "missing", said: line("notFound") });
  expect((await d.post("/grafana/new-version", { uid: ["x"], version: ["1"], answer: ["yes"] })).status).toBe(404);

  // A chat's presses, each answered with the chat's page and its line.
  const chat = (g: Got) => page(g) as ChatView;
  expect(chat(await d.post(`/chats/${ids.recipes}/stop`)).notice!.said).toBe(line("chatStopSent"));
  expect(chat(await d.post(`/chats/${ids.recipes}/restart`)).notice!.said).toBe(line("chatRestarted"));
  expect((await sql`select 1 from jobs where chat = ${ids.recipes} and stop_asked and kind = 'session'`).length).toBe(1);
  expect(chat(await d.post(`/chats/${ids.bike}/reopen`)).notice!.said).toBe(line("boardAsked", { chat: "Bike repair" }));
  expect(chat(await d.post(`/chats/${ids.tax}/compact`)).notice!.said).toBe(line("boardAsked", { chat: "Tax return 2026" }));
  expect(chat(await d.post(`/chats/${ids.piano}/reconnect`)).notice!.said).toBe(line("boardAsked", { chat: "Piano practice" }));
  expect((await sql`select kind from requests where chat = any(${sql.array([ids.bike, ids.tax, ids.piano], "int4")}) order by kind` as { kind: string }[]).map((r) => r.kind)).toEqual(["compact", "reconnect", "reopen"]);
  expect(chat(await d.post(`/chats/${ids.tax}/pause`)).head.map((c) => c.id)).toContain("resume");
  expect(chat(await d.post(`/chats/${ids.tax}/resume`)).notice!.code).toBe("done");
  expect((await one<{ paused: boolean }>(sql`select paused from chats where id = ${ids.tax}`)).paused).toBe(false);
  expect(chat(await d.post(`/chats/${ids.tax}/compaction`, { compaction: ["share 80"] })).compaction.inputs[0]!.value).toEqual(["share 80"]);
  const refused = chat(await d.post(`/chats/${ids.tax}/compaction`, { compaction: ["sometimes"] }));
  expect(refused.notice).toMatchObject({ code: "invalid", stays: true, field: "compaction" });
  expect(refused.compaction.inputs[0]!.value).toEqual(["sometimes"]);
  expect(chat(await d.post(`/chats/${ids.tax}/kept`, { kept: ["kept"] })).agent!.form.inputs[0]!.value).toEqual(["kept"]);
  expect(chat(await d.post(`/chats/${ids.tax}/progress`, { whileWorking: ["reaction"], afterAnswer: [""], detail: [""] })).progress.inputs[0]!.value).toEqual(["reaction"]);
  expect((await one<{ while_working: string; kept: boolean }>(sql`select while_working, kept from chats where id = ${ids.tax}`))).toMatchObject({ while_working: "reaction", kept: true });
  const setup = chat(await d.post(`/chats/${ids.tax}/setup`, { preset: [chat(await d.get(`/chats/${ids.tax}`)).change.inputs[0]!.value[0]!], model: ["deepseek/another-model"], effort: [""] }));
  expect(setup.notice!.said).toContain("Tax return 2026");
  const worker = await one<{ job: number }>(sql`select job from workers where state = 'working'`);
  expect(chat(await d.post(`/jobs/${worker.job}/stop`)).notice!.said).toBe(line("jobStopSent"));
  // A chat that is not there, and a press on it, are not found (BD64).
  expect((await d.get("/chats/99999")).json).toMatchObject({ type: "error", code: "missing" });
  expect((await d.post("/chats/99999/pause")).status).toBe(404);
  // A press the API does not have yet is not found before anything runs, and changes nothing (BD61).
  const before = readSettings(t.home.settings);
  const preset = before.agents.presets.at(-1)!;
  const unlisted = await d.post("/presets/remove", { version: [before.version], preset: [`${preset.engine}:${preset.model}`] });
  expect(unlisted.status).toBe(404);
  expect(unlisted.json).toEqual({ type: "error", code: "missing", said: line("notFound") });
  expect(readSettings(t.home.settings).version).toBe(before.version);
  expect(readSettings(t.home.settings).agents.presets).toHaveLength(before.agents.presets.length);
  for (const path of ["/settings", "/workers", "/backup", "/providers/codex", "/messages/1", "/api/v1/"]) expect((await d.get(path)).json?.code).toBe("missing");
  // Check again answers at once with the top of Status, and the check runs (BD17).
  const top = page(await d.post("/check")) as StatusView;
  expect(top).toMatchObject({ topOnly: true, running: true, pressedLine: line("checkPressed") });
  expect(top.warnings).toBeUndefined();
  expect(d.board.checking()).toBe(true);
  await d.board.pending();
}, SLOW);

test("[BD63] the API serves a program that sends no Origin under the Board's own name, and refuses a press from another website", async () => {
  const p = await plain();
  const key = `${p.t.machine}/stranger:telegram:99`;
  await raiseWarning(p.sql, p.t.machine, stranger(p.t.machine), p.t.clock.now());
  const still = async () => (await p.sql`select 1 from warnings where key = ${key}`).length === 1;
  // (a) A JSON press another website's page sent: not found, and nothing changes.
  for (const headers of [{ origin: "http://evil.example", "sec-fetch-site": "cross-site" } as Record<string, string>, { origin: "http://evil.example" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) {
    const r = await p.post("/seen", { key: [key] }, headers);
    expect(r.status).toBe(404);
    expect(await still()).toBe(true);
  }
  // (b) A press that is not JSON, which a page of another website can send without asking: not found.
  for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
    const r = await fetch(`${p.base}/api/v1/seen`, { method: "POST", headers: { "content-type": type }, body: JSON.stringify({ fields: { key: [key] } }) });
    expect(r.status).toBe(404);
    expect(await still()).toBe(true);
  }
  // (c) Another name for the machine: not found.
  const other = await fetch(`${p.base}/api/v1/seen`, { method: "POST", headers: { host: `localhost:${p.b.port}`, "content-type": "application/json" }, body: JSON.stringify({ fields: { key: [key] } }) });
  expect(other.status).toBe(404);
  expect((await fetch(`${p.base}/api/v1/meta`, { headers: { host: `localhost:${p.b.port}` } })).status).toBe(404);
  expect(await still()).toBe(true);
  // A preflight, which a page of another website must send first, is never said yes to.
  const preflight = await fetch(`${p.base}/api/v1/seen`, { method: "OPTIONS", headers: { origin: "http://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
  expect(preflight.status).toBe(404);
  expect([...preflight.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual([]);
  // (d) A program's press, with neither Origin nor Sec-Fetch-Site and the Board's own name: served.
  const served = await p.post("/seen", { key: [key] });
  expect(served.status).toBe(200);
  expect(served.json.page.notice.said).toBe(line("statusSeenDone"));
  expect(await still()).toBe(false);
  // The Board's own page may press through the API too.
  expect((await p.post("/sync", {}, { origin: p.base, "sec-fetch-site": "same-origin" })).status).toBe(200);
  // (e) No answer says yes to another website.
  for (const r of [served, await p.get("/meta"), await p.get("/summary"), await p.get("/"), await p.get("/nothing")]) {
    expect([...r.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual([]);
  }
}, SLOW);

test("[BD64] an answer that is no page carries its code and one catalog line: not found, the store not answering, too large", async () => {
  const p = await plain();
  expect(await p.get("/nothing")).toMatchObject({ status: 404, json: { type: "error", code: "missing", said: line("notFound") } });
  expect(await p.post("/nothing")).toMatchObject({ status: 404, json: { type: "error", code: "missing" } });
  // A body that is no press of fields is not taken.
  const bad = await fetch(`${p.base}/api/v1/seen`, { method: "POST", headers: { "content-type": "application/json" }, body: `{"fields":{"key":"not a list"}}` });
  expect(bad.status).toBe(404);
  const big = await fetch(`${p.base}/api/v1/seen`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields: { key: ["x".repeat(1_100_000)] } }) });
  expect(big.status).toBe(413);
  expect(await big.json()).toEqual({ type: "error", code: "too-large", said: line("apiTooLarge") });
  // While the database does not answer: a page that needs it is unavailable, and Status and the summary say they are
  // not whole, never that nothing is wrong (X19 BD65).
  await p.t.services.stop("database");
  // Every press that needs the store says it does not answer, as data, never as a page.
  const presses: [string, Record<string, string[]>][] = [["/seen", { key: ["k"] }], ["/fix", { key: ["k"] }], ["/machines/slots-use", { machine: ["m"], fits: ["1"], version: ["v"], from: ["status"] }],
    ["/backup/retry", { machine: ["m"], work: ["daily"], attempt: ["a"] }], ["/councils/1/finish", {}], ["/machines/yes", { machine: ["m"], name: ["m"], request: ["r"] }],
    ["/machines/remove-pending", { machine: ["m"], request: ["r"] }], ["/machines/update", { version: ["9.9.9"] }], ["/jobs/1/stop", {}],
    ...["reopen", "compact", "reconnect", "pause", "resume", "restart", "stop", "compaction", "setup", "kept", "progress"].map((a) => [`/chats/1/${a}`, { kept: ["kept"] }] as [string, Record<string, string[]>])];
  for (const [path, fields] of presses) expect([path, (await p.post(path, fields)).json]).toEqual([path, { type: "error", code: "unavailable", said: line("storeUnreadable") }]);
  expect((await p.post("/sync")).json.page.complete).toBe(false);
  expect(await p.get("/chats")).toMatchObject({ status: 503, json: { type: "error", code: "unavailable", said: line("storeUnreadable") } });
  const status = await p.get("/?refresh=1");
  expect(status.json.page).toMatchObject({ complete: false, warnings: { unread: line("storeUnreadable") } });
  const summary = (await p.get("/summary")).json as Summary;
  expect(summary.complete).toBe(false);
}, SLOW);

test("[BD65] the summary and a read again start nothing; opening Status still starts a check older than its limit", async () => {
  const p = await plain();
  // The last check is now older than Fresh check after, and younger than Check every, so no tick starts one.
  p.t.clock.advance((readSettings(p.t.home.settings).settings.freshCheckAfter + 1) * 60_000);
  await p.b.settle();
  const summary = (await p.get("/summary")).json as Summary;
  expect(summary).toMatchObject({ complete: true, running: false });
  expect(summary.checkedLine).toContain(line("checked", { time: "" }).trim());
  expect(p.b.board.checking()).toBe(false);
  const again = await p.get("/?refresh=1");
  expect(again.json.page.running).toBe(false);
  expect(p.b.board.checking()).toBe(false);
  // The summary counts what waits on a person as Status shows it: a warning with a press, here a stranger's Seen.
  await raiseWarning(p.sql, p.t.machine, stranger(p.t.machine), p.t.clock.now());
  const waiting = (await p.get("/summary")).json as Summary;
  expect(waiting.waiting).toBe(waiting.warnings.filter((w) => w.group < 2).length + waiting.asks.length + waiting.cutOff.length);
  expect(waiting.warnings.map((w) => w.kind)).toContain("stranger");
  expect(p.b.board.checking()).toBe(false);
  // Opening Status does start it (BD44).
  const opened = await p.get("/");
  expect(opened.json.page.running).toBe(true);
  expect(p.b.board.checking()).toBe(true);
  await p.b.settle();
}, SLOW);
