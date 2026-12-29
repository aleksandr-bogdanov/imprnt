import { afterEach, expect, test } from "bun:test";
import type { SQL } from "bun";
import { HOUSEHOLD_LOGIN } from "../../engines/driver.ts";
import { machineLogin } from "../../home.ts";
import { machineSlots, readSettings, saveAgents, saveSettings, SETTINGS, type SettingKey } from "../../settings/settings.ts";
import { ADVANCED_SETTINGS, EXPLAINED_SETTINGS, FINE_SETTINGS, settingHelp } from "../settings/fields.ts";
import { connect } from "../../store/postgres.ts";
import { raiseWarning } from "../../store/store.ts";
import { harvestEnded } from "../../chat/harvest.ts";
import type { ChatRow } from "../../chat/posts.ts";
import { askToJoin } from "../../machines/join.ts";
import { scramVerifier } from "../../machines/verifier.ts";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LINE_KEYS as CATALOG_KEYS, isGap, line } from "../../text/catalog.ts";
import { keepGaps } from "../../text/gaps.ts";
import { doneAll, freePort, onDone, testHome, type TestHome } from "../../test-home.ts";
import { NOW, startDemo } from "../demo-seed.ts";
import { testBoard, textOf, type TestBoard } from "../test-board.ts";
import { backupStays } from "../../backup/board.ts";
import { noticeOf } from "./kit.ts";
import type { AgentsView, Answer, ChatsSearchView, ChatsView, ChatView, Form, MachinesView, SettingsTabView, StatusView, Summary, WorkersView, WorkerView } from "./types.ts";
import type { KeysView, PeopleView, PersonAddView, PersonView, ProviderView } from "./types-accounts.ts";
import type { BackupView, LogsView } from "./types-backup.ts";
import { backupRig } from "../../backup/test-backup.ts";
import { copyNow } from "../../backup/copy.ts";
import { readRecovery } from "../../backup/keys.ts";
import { providersOf } from "../../logins/board.ts";
import { sizeWords } from "../attachments.ts";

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

/** Every press a page's forms send, one per submit button. A form sent as a read, such as a search, is no press. */
function htmlPresses(html: string): string[] {
  const out: string[] = [];
  for (const f of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)) {
    if (attr(f[1]!, "method")?.toLowerCase() === "get") continue;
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
    for (const c of input.choices) out.presses.push(request(o.submit.path, { ...Object.fromEntries(Object.entries(o.submit.fields as Record<string, string[]>).map(([k, x]) => [k, x[0]!])), [input.name]: c.value }, c.label, input.value[0] === c.value));
  } else if (form) {
    out.presses.push(request(o.submit.path, { ...Object.fromEntries(o.inputs.map((i: { name: string }) => [i.name, "*"])), ...Object.fromEntries(Object.entries(o.submit.fields as Record<string, string[]>).map(([k, x]) => [k, x[0]!])) }, o.submit.label, !!o.submit.disabled));
  }
  for (const [k, x] of Object.entries(o)) if (!(form && k === "submit") && k !== "inputs") apiPresses(x, out);
  return out;
}

/**
 * The keys whose strings a person reads; a message's own words are its text, light Markdown kept, and are left out. A
 * program's own lines are left out by name (BD62): an input's `tip` and a press's `confirm`. Values, such as an engine's
 * or a model's name, an exact time or a kind, are no lines.
 */
const LINE_KEYS = new Set(["label", "title", "subtitle", "stateLine", "line", "what", "todo", "asOf", "value", "hint", "pill", "about", "empty", "unread", "infoTitle", "total",
  "words", "times", "checkedLine", "failed", "pressedLine", "foot", "headAbout", "now", "took", "nothing", "cutMark", "help", "time", "day", "who", "lastLine", "runsOn", "switching", "zoneLine", "person", "platform", "server", "name",
  "step", "pending", "period", "where", "setLine", "usedLine", "appLine", "codeLine", "linkLabel", "addLabel", "needs", "kindLine", "engineName", "machinesTitle", "usageTitle", "usageEmpty", "loginsEmpty", "failed", "note", "only", "https", "over", "old", "chat"]);
const LINE_LISTS = new Set(["lines", "facts", "runsOnMore", "list"]);
function apiLines(v: unknown, out: string[] = [], key = ""): string[] {
  if (typeof v === "string") { if (LINE_KEYS.has(key) || LINE_LISTS.has(key)) out.push(v); return out; }
  if (Array.isArray(v)) { for (const x of v) apiLines(x, out, LINE_LISTS.has(key) ? key : ""); return out; }
  if (!v || typeof v !== "object") return out;
  for (const [k, x] of Object.entries(v)) // The efforts another model takes stand on the page as data for its script, shown once that model is picked.
  if (k !== "suggestions" && k !== "inputs" && k !== "fields" && k !== "efforts") apiLines(x, out, k);
  // A form's inputs: their labels, help and choices are on the page; what is typed in them is a value.
  for (const i of ((v as { inputs?: { label: string; help?: string; choices?: { label: string }[] }[] }).inputs ?? [])) out.push(i.label, ...(i.help ? [i.help] : []), ...(i.choices ?? []).map((c) => c.label));
  return out;
}

/** The page and its answer offer the same presses both ways, and every line of the answer is on the page (BD62). A page with nothing to press, as a finished worker's, says so with `presses` false. */
function sameBothWays(html: string, view: unknown, presses_ = true) {
  const page = htmlPresses(html);
  const { presses, browser } = apiPresses(view);
  // A press of a part the API opens in the browser (a provider's page, the person's tools) is covered by that link.
  const covered = (p: string) => { const path = JSON.parse(p)[0] as string; return browser.some((b) => path.startsWith(`${b}/`)) || (path.startsWith("/tools/") && browser.some((b) => b.startsWith("/settings/people/"))); };
  expect(page.filter((p) => !presses.includes(p) && !covered(p))).toEqual([]);
  expect(presses.filter((p) => !page.includes(p))).toEqual([]);
  // Each page holds presses and lines, so an empty side never passes by having nothing to compare.
  expect(page.length > 0).toBe(presses_);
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
  expect(meta.json.nav.filter((n: { native: boolean }) => n.native).map((n: { path: string }) => n.path)).toEqual(["/", "/chats", "/workers", "/backup"]);
  expect(meta.json.settings.filter((n: { native: boolean }) => n.native).map((n: { path: string }) => n.path)).toEqual(["/settings/agents", "/settings/people", "/settings/plugins", "/settings/chats", "/settings/machines", "/settings/keys", "/settings/household"]);
  expect(meta.json.settings.map((s: { id: string }) => s.id)).toEqual(["agents", "people", "plugins", "chats", "machines", "keys", "household"]);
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
  // Each worker's own page, a council's seats never among them; only a live worker has something to press.
  const workers = await d.sql`select id, state in ('waiting', 'working') as live from workers where council is null order by id` as { id: number; live: boolean }[];
  // Workers with its finished fold open, which the page shows by its own address.
  for (const path of ["/", "/chats", ...chats, "/workers?finished=1", "/settings/machines", ...workers.map((w) => `/workers/${w.id}`)]) {
    const html = await d.html(path);
    const api = await d.get(path === "/" ? "/?refresh=1" : path);
    // A seeded route that answers not found fails here, on either side.
    expect([path, html.status, api.status]).toEqual([path, 200, 200]);
    expect(api.headers.get("content-type")).toContain("application/json");
    expect((api.json as Answer).type).toBe("page");
    sameBothWays(html.html, (api.json as { page: unknown }).page, !workers.some((w) => path === `/workers/${w.id}` && !w.live));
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

test("[BD71][BD61][BD62][BD65] Search messages finds words across the chats, as the page and as data, both ways; a match opens its chat at it", async () => {
  const d = await demo();
  const html = await d.html("/chats/search?q=tomato%20TART");
  const api = await d.get("/chats/search?q=tomato%20TART");
  expect([html.status, api.status]).toEqual([200, 200]);
  const view = (api.json as { page: ChatsSearchView }).page;
  expect(html.html).toContain("tomato tart");
  // A person's words and the chat's answer both hold them; the message is one match, with its chat and person.
  expect(view.hits.map((h) => [h.chat, h.person])).toEqual([["Recipes", "Sam"]]);
  expect(view.hits[0]!.snippet).toContain("tomato tart");
  expect(view.query).toBe("tomato TART");
  // Several matches across the chats, each with its own lines.
  const several = (await d.get("/chats/search?q=store-cupboard")).json.page as ChatsSearchView;
  expect(several.hits.length).toBeGreaterThan(3);
  sameBothWays((await d.html("/chats/search?q=store-cupboard")).html, several, false);
  // A match opens its chat's page at that message (GF12).
  const hit = view.hits[0]!;
  const to = await fetch(`${d.base}/messages/${hit.messageId}`, { redirect: "manual", headers: { "sec-fetch-site": "none" } });
  expect(to.headers.get("location")).toBe(`/chats/${hit.chatId}?before=${hit.messageId + 1}#message-${hit.messageId}`);
  // Chats links to it.
  expect((await d.html("/chats")).html).toContain(`href="/chats/search"`);
  // LIKE's own marks are searched as typed, and nothing found says so.
  const none = (await d.get("/chats/search?q=%25_")).json.page as ChatsSearchView;
  expect(none).toMatchObject({ hits: [], empty: line("searchNone", { query: "%_" }) });
  // History moved to the backups is not searched, as the chat's page does not show it.
  await d.sql`update messages set moved_at = now() where id = ${hit.messageId}`;
  expect(((await d.get("/chats/search?q=tomato%20tart")).json.page as ChatsSearchView).hits).toEqual([]);
  // The newest 50 show, saying more matched.
  const many = (await d.get("/chats/search?q=What")).json.page as ChatsSearchView;
  expect(many.hits.length).toBeLessThanOrEqual(50);
  if (many.hits.length === 50) expect(many.hint).toBe(line("searchMore", { n: 50 }));
  expect(many.hits.map((h) => h.at)).toEqual([...many.hits.map((h) => h.at)].sort().reverse());
}, SLOW);

test("[BD71] Search messages finds Russian words in any case, ё as е and е as ё, in the C locale every Hub's database has, and shows the words it found", async () => {
  const d = await demo();
  expect((await d.sql`select datctype from pg_database where datname = current_database()` as { datctype: string }[])[0]!.datctype).toBe("C");
  const { hits: [first] } = (await d.get("/chats/search?q=tomato%20tart")).json.page as ChatsSearchView;
  const far = "Сначала другое слово. ".repeat(20);
  await d.sql`update messages set text = ${`😀 ${far}ОТЧЁТ\nГОТОВ, осталось отправить. ${far}`}, answer = 'Ещё ЁЛКА и щётка' where id = ${first!.messageId}`;
  const search = async (q: string) => ((await d.get(`/chats/search?q=${encodeURIComponent(q)}`)).json.page as ChatsSearchView).hits;
  for (const q of ["отчёт", "ОТЧЁТ", "отчет", "ОТЧЕТ", "Отчёт готов"]) {
    const hits = await search(q);
    expect([q, hits.map((h) => h.messageId)]).toEqual([q, [first!.messageId]]);
    expect(hits[0]!.snippet).toContain("ОТЧЁТ ГОТОВ, осталось отправить.");
    // Around the match, cut at whole words on both sides.
    expect(hits[0]!.snippet.length).toBeLessThan(200);
    expect(hits[0]!.snippet).toMatch(/^(Сначала|другое|слово\.) .* (Сначала|другое|слово\.)$/);
  }
  // Every word counts, wherever it stands, in the question or its answer; one that is not there finds nothing.
  for (const q of ["отправить готов", "щётка отчет"]) expect([q, (await search(q)).map((h) => h.messageId)]).toEqual([q, [first!.messageId]]);
  expect(await search("отчёт груша")).toEqual([]);
  // Found in the answer alone, its words are the ones shown.
  for (const q of ["ёлка", "елка", "ЕЛКА", "ЩЕТКА", "еще"]) expect([q, (await search(q)).map((h) => h.snippet)]).toEqual([q, ["Ещё ЁЛКА и щётка"]]);
  // No other letters are taken for one another.
  expect(await search("ещо")).toEqual([]);
}, SLOW);

test("[BD73][BD69][BD64] a message's attachments: pictures drawn, other files a row, each served by its id under its own chat, a picture only when its bytes are one", async () => {
  const d = await demo();
  const recipes = await d.id("Recipes");
  const page = (await d.get(`/chats/${recipes}`)).json.page as ChatView;
  const m = page.history.messages.find((x) => x.files?.length)!;
  // The person's photo and voice note under their words, the chat's picture and PDF under its answer.
  expect(m.files!.map((f) => [f.fileName, f.kind, f.line])).toEqual([
    ["allotment.png", "image", undefined], ["voice-message.ogg", "voice", line("attachLine", { kind: line("attachKindVoice"), size: line("attachKilobytes", { n: 46 }) })]]);
  expect(m.answer!.files!.map((f) => [f.fileName, f.kind, f.line])).toEqual([
    ["week-of-meals.png", "image", undefined], ["shopping-list.pdf", "file", line("attachLine", { kind: line("attachKindFile"), size: line("attachKilobytes", { n: 80 }) })]]);
  for (const f of [...m.files!, ...m.answer!.files!]) expect(f.path).toBe(`/chats/${recipes}/files/${f.id}`);
  // The page draws the pictures and gives the other files as rows that download them.
  const html = (await d.html(`/chats/${recipes}`)).html;
  expect(html).toContain(`<img src="${m.files![0]!.path}" alt="allotment.png"`);
  expect(html).toContain(`<a href="${m.answer!.files![1]!.path}" download>shopping-list.pdf</a>`);
  // Each file's bytes, from the page's address and the API's: a picture as itself, anything else only as a download.
  const disk = (await d.sql`select path from files where name = 'allotment.png'` as { path: string }[])[0]!.path;
  for (const base of [d.base, `${d.base}/api/v1`]) {
    const pic = await fetch(base + m.files![0]!.path);
    expect([pic.status, pic.headers.get("content-type"), pic.headers.get("content-disposition"), pic.headers.get("content-security-policy")]).toEqual([200, "image/png", "inline; filename*=UTF-8''allotment.png", "sandbox"]);
    expect(new Uint8Array(await pic.arrayBuffer())).toEqual(new Uint8Array(await Bun.file(disk).arrayBuffer()));
  }
  const pdf = await fetch(d.base + m.answer!.files![1]!.path);
  expect([pdf.headers.get("content-type"), pdf.headers.get("content-disposition"), pdf.headers.get("x-content-type-options")]).toEqual(["application/octet-stream", "attachment; filename*=UTF-8''shopping-list.pdf", "nosniff"]);
  expect((await pdf.arrayBuffer()).byteLength).toBe(m.answer!.files![1]!.size);
  // A page named as a picture is no picture: a row, and only a download, so it never runs on the Board's address.
  const fake = (await d.sql`update files set path = ${disk + ".html"}, name = 'photo.png', kind = 'photo' where name = 'voice-message.ogg' returning id` as { id: number }[])[0]!.id;
  writeFileSync(disk + ".html", "<html><script>fetch('/seen', { method: 'POST' })</script></html>");
  const faked = ((await d.get(`/chats/${recipes}`)).json.page as ChatView).history.messages.find((x) => x.message === m.message)!.files!.find((f) => f.fileName === "photo.png")!;
  expect(faked.kind).toBe("file");
  const served = await fetch(d.base + faked.path);
  expect([served.headers.get("content-type"), served.headers.get("content-disposition")]).toEqual(["application/octet-stream", "attachment; filename*=UTF-8''photo.png"]);
  // Never another chat's file, one deleted by Stored files, or a path: each is not found, the API's as its code.
  const other = await d.id("Garden plans");
  expect((await fetch(`${d.base}/chats/${other}/files/${m.files![0]!.id}`)).status).toBe(404);
  expect((await d.get(`/chats/${other}/files/${m.answer!.files![0]!.id}`)).json).toMatchObject({ type: "error", code: "missing" });
  expect((await fetch(`${d.base}/chats/${recipes}/files/..%2F..%2Fsettings.json`)).status).toBe(404);
  await d.sql`update files set deleted_at = now() where id = ${fake}`;
  expect((await fetch(d.base + faked.path)).status).toBe(404);
  expect(((await d.get(`/chats/${recipes}`)).json.page as ChatView).history.messages.find((x) => x.message === m.message)!.files!.map((f) => f.fileName)).toEqual(["allotment.png"]);
}, SLOW);

test("[BD73] a size as Finder words it", () => {
  expect([999, 46_200, 1_250_000, 12_400_000, 3_100_000_000].map(sizeWords)).toEqual([
    line("attachBytes", { n: 999 }), line("attachKilobytes", { n: 46 }), line("attachMegabytes", { n: "1.3" }), line("attachMegabytes", { n: "12" }), line("attachGigabytes", { n: "3.1" })]);
});

test("[BD65][BD71] a search starts nothing, however old the last check", async () => {
  const p = await plain();
  p.t.clock.advance((readSettings(p.t.home.settings).settings.freshCheckAfter + 1) * 60_000);
  await p.b.settle();
  expect((await p.get("/chats/search?q=hello")).status).toBe(200);
  expect(p.b.board.checking()).toBe(false);
}, SLOW);

test("[BD69][BD70] beside its lines, the API carries the values behind them, for a program to sort, group and format itself", async () => {
  const d = await demo();
  // Chats: every chat once, with its person, channel, state kind, what it runs on and its cost.
  const chats = (await d.get("/chats")).json.page as ChatsView;
  const count = (await d.sql`select count(*)::int as n from chats` as { n: number }[])[0]!.n;
  expect(chats.rows.length).toBe(count);
  expect(chats.people.map((p) => p.id)).toEqual([...new Set(chats.rows.map((r) => r.personId))].sort((x, y) => x - y));
  expect(chats.rows.every((r) => r.engine && r.preset && r.machine && (r.channel === "discord" || r.channel === "telegram"))).toBe(true);
  const row = (name: string) => chats.rows.find((r) => r.name === name)!;
  expect(row("Garden plans").status).toMatchObject({ kind: "cutOff", line: line("stateCutOff"), state: "bad" });
  expect(row("Recipes").status).toMatchObject({ kind: "answering", state: "on" });
  expect(Number.isNaN(Date.parse(row("Recipes").status!.since!))).toBe(false);
  expect(row("Recipes").cost).toMatchObject({ plan: true });
  expect(row("Recipes").cost.amount).toBeGreaterThan(0);
  const gone = chats.rows.find((r) => r.status?.kind === "gone")!;
  expect(gone.status).toMatchObject({ line: line("stateGone"), state: "idle" });
  expect(gone.controls.map((c) => c.id)).toEqual(["reconnect"]);
  const archived = chats.rows.filter((r) => r.archived);
  expect(archived.length).toBeGreaterThan(0);
  expect(archived.every((r) => !r.status && r.state.line === line("stateArchived") && r.controls.some((c) => c.id === "reopen"))).toBe(true);
  // A reopen asked and not yet carried out shows as one, and the list reads itself again meanwhile.
  await d.sql`insert into requests (chat, kind, asked_at) values (${archived[0]!.chat}, 'reopen', ${d.t.clock.now()})`;
  const asked = (await d.get("/chats")).json.page as ChatsView;
  expect(asked.rows.find((r) => r.chat === archived[0]!.chat)!.status).toMatchObject({ kind: "reopening", line: line("stateReopening") });
  expect(asked.refresh).toBe(20);
  // A chat's page: its presses in one list, its overview, and each form's tips, defaults and slow answers as values.
  const recipes = (await d.get(`/chats/${row("Recipes").chat}`)).json.page as ChatView;
  expect(recipes.toolbar.map((c) => c.id)).toEqual(["stop", "pause", "compact", "restart"]);
  expect(recipes.toolbar.find((c) => c.id === "restart")).toMatchObject({ confirm: line("chatRestartConfirm") });
  expect(recipes.overview.facts.map((f) => f.id)).toEqual(["agent", "machine", "platform", "engine", "provider", "ranOn", "cost", "costTotal"]);
  // Its tool servers that are its person's tools with a login link to that tool; the Hub's and Core's do not (LG38).
  expect(recipes.overview.servers).toEqual(["hub", "imprnt", "calendar"]);
  expect(recipes.overview.serverTools).toEqual([{ server: "calendar", link: { id: "tool:calendar", type: "link", label: "calendar", path: `/settings/people/${row("Recipes").personId}#tool-calendar`, browser: false },
    mark: line("toolRowNotSignedIn") }]);
  expect(recipes.overview.facts[0]).toMatchObject({ label: line("chatKeptLabel"), value: line("stateAnswering"), state: "on" });
  expect(recipes.overview.facts.find((f) => f.id === "cost")).toMatchObject({ plan: true });
  expect(recipes.overview.permissions.length).toBeGreaterThan(0);
  expect(recipes.overview.personId).toBe(row("Recipes").personId);
  expect(recipes.change.apply).toBe(true);
  const presets = recipes.change.inputs.find((i) => i.id === "preset")!;
  expect(presets.choices!.filter((c) => c.confirm).length).toBeGreaterThan(0);
  expect(presets.choices!.every((c) => !c.confirm || c.confirm === line("chatEngineSwitchConfirm"))).toBe(true);
  // The chat picks its preset and nothing of it: no model, effort or compaction of its own (EN03 BD54).
  expect(recipes.change.inputs.map((i) => i.id)).toEqual(["preset"]);
  expect("compaction" in recipes).toBe(false);
  expect(recipes.harvest.limit).toMatchObject({ apply: true, inputs: [{ kind: "number", min: 1 }] });
  const slow = recipes.slowest.items[0]!;
  expect(slow.tookSeconds).toBeGreaterThan(0);
  expect(slow.stamps.came).toBe(slow.at);
  expect(slow.tookSeconds).toBe(Math.round((Date.parse(slow.stamps.answered!) - Date.parse(slow.at)) / 1000));
  const goneChat = (await d.get(`/chats/${gone.chat}`)).json.page as ChatView;
  expect(goneChat.state).toMatchObject({ line: line("stateGone"), state: "idle" });
  expect(goneChat.overview.facts.some((f) => f.id === "agent")).toBe(false);
  // Every chat's page says its state in the list's words, from the same function.
  for (const r of asked.rows) expect(((await d.get(`/chats/${r.chat}`)).json.page as ChatView).state).toMatchObject({ line: r.state.line, state: r.state.state });
  expect(goneChat.toolbar.map((c) => c.id)).toContain("reconnect");
  // Status and the summary: each warning named by its title and state; the same questions; machines, usage and totals as numbers.
  const status = (await d.get("/?refresh=1")).json.page as StatusView;
  const warnings = [...status.warnings!.act, ...status.warnings!.info];
  expect(warnings.every((w) => w.title)).toBe(true);
  expect(warnings.find((w) => w.kind === "message-twice")).toMatchObject({ value: line("twiceValue") });
  expect(warnings.find((w) => w.kind === "stranger")).toMatchObject({ step: line("strangerStep") });
  const summary = (await d.get("/summary")).json as Summary;
  expect(summary.warnings.map((w) => [w.key, w.title, w.value])).toEqual(expect.arrayContaining(warnings.filter((w) => w.group < 2).map((w) => [w.key, w.title, w.value])));
  expect(status.asks!.map((a) => a.id)).toEqual(summary.asks.map((a) => a.id));
  expect(status.cutOff!.items[0]).toMatchObject({ name: "Garden plans", value: line("statusCutOffValue") });
  expect(summary.cutOff[0]).toMatchObject({ name: "Garden plans", value: line("statusCutOffValue") });
  const machines = status.machines!.items;
  expect(machines.map((m) => m.touch).sort()).toEqual(["offline", "online"]);
  const facts = machines[0]!.facts!;
  const memory = facts.find((f) => f.id === "memory")!;
  expect(typeof memory.used).toBe("number");
  expect(typeof memory.total).toBe("number");
  expect(Number.isNaN(Date.parse(facts.find((f) => f.id === "report")!.at!))).toBe(false);
  const costs = status.costs!;
  expect([typeof costs.period, typeof costs.spent]).toEqual(["string", "number"]);
  expect(costs.atApi).toBeGreaterThan(0);
  expect(typeof status.gaps).toBe("number");
  const usage = status.providers!.items.map((p) => p.usage!);
  expect(usage.some((u) => u.kind === "plan" && u.windows!.some((w) => w.window === "fiveHours" && (w.used ?? 0) > 0))).toBe(true);
  expect(usage.some((u) => u.kind === "key" && typeof u.spent === "number")).toBe(true);
}, SLOW);

test("[BD62][HV36] a failed harvest's warning offers Try again and Open, on the page and in the API alike, and its chat's page Try again", async () => {
  const d = await demo();
  const id = await d.id("Recipes");
  const chat = (await d.sql`select * from chats where id = ${id}`)[0] as ChatRow;
  await d.sql.begin((tx) => harvestEnded(tx, "pi", chat, { key: "harvestWhyCheck", again: false }, d.t.clock.now()));
  const status = (await d.get("/?refresh=1")).json.page as StatusView;
  const w = status.warnings!.act.find((x) => x.kind === "harvest-failed")!;
  expect(w.what).toContain("Recipes");
  expect(w.controls).toEqual([
    { id: "again", type: "press", label: line("buttonTryAgain"), path: `/chats/${id}/harvest-again`, fields: {}, style: "default" },
    { id: "open", type: "link", label: line("buttonOpen"), path: `/chats/${id}#harvest`, browser: false },
  ]);
  // The page draws the same card from the same warning: its Try again form and its Open link, in that order.
  const html = (await d.html("/")).html;
  expect(html).toContain(`<form method="post" action="/chats/${id}/harvest-again"><button type="submit">${line("buttonTryAgain")}</button></form><a class="btn quiet" href="/chats/${id}#harvest">`);
  sameBothWays(html, status);
  // The chat's own page offers its Try again as data too, and the press runs the Board's handler.
  const page = (await d.get(`/chats/${id}`)).json.page as ChatView;
  const need = page.needs.find((n) => n.id === "harvest-failed")!;
  expect(need.controls).toEqual([w.controls[0]!]);
  // Named as Status names it, its thing and its state in a few words.
  expect(need).toMatchObject({ name: line("chatHarvestFailedName"), value: w.value });
  const chatText = textOf((await d.html(`/chats/${id}`)).html);
  for (const l of [need.title, ...need.lines!]) expect(chatText).toContain(l);
  const pressed = await d.post(`/chats/${id}/harvest-again`);
  expect(pressed.json.page.notice).toEqual({ code: "done", said: line("harvestTryAgainDone", { chat: "Recipes" }), stays: false });
}, SLOW);

test("[BD61][BD63][BD64] every press the API has runs the Board's own handler, with the same fields and the same effect", async () => {
  const d = await demo();
  const { sql, t } = d;
  const ids = { recipes: await d.id("Recipes"), bike: await d.id("Bike repair"), piano: await d.id("Piano practice"), lisbon: await d.id("Lisbon trip"), tax: await d.id("Tax return 2026"), garden: await d.id("Garden plans") };
  const one = async <T>(q: Promise<unknown>) => ((await q) as T[])[0]!;
  const page = (g: Got) => { expect(g.status).toBe(200); expect(g.json.type).toBe("page"); return g.json.page; };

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
  expect(page(await d.post("/machines/slots-use", { machine: ["mac"], fits: ["2"], version: [settings.version], from: ["status"] }))).toMatchObject({ type: "machines", notice: { code: "stale", stays: true } });
  const retry = await one<{ attempt: string }>(sql`select attempt from backup_work where machine = 'mac' and attempt is not null`);
  // A Retry answers with the Backup page and its line, as the page's own press does (BK21).
  expect(page(await d.post("/backup/retry", { machine: ["mac"], work: ["daily"], attempt: [retry.attempt] }))).toMatchObject({ type: "backup", notice: { code: "done", said: line("backupRetried"), stays: false } });
  // A Retry's other outcomes, as a failed restore's line, stay to be read, as the Backup page's toast keeps them.
  expect(noticeOf(line("backupRestoreGone"), backupStays(line("backupRestoreGone")))).toMatchObject({ code: "said", stays: true });
  expect((await sql`select 1 from backup_work where machine = 'mac' and attempt = ${retry.attempt}`).length).toBe(0);
  const council = await one<{ id: number }>(sql`select id from councils where state = 'running'`);
  expect(page(await d.post(`/councils/${council.id}/finish`))).toMatchObject({ type: "workers", notice: { said: line("councilFinishNotStarted") } });
  const join = await one<{ machine: string; request_id: string }>(sql`select machine, request_id from machines where state = 'asking'`);
  expect(page(await d.post("/machines/remove-pending", { machine: [join.machine], request: [join.request_id] })).notice).toMatchObject({ code: "done", said: line("machinePendingRemoved", { machine: join.machine }) });
  expect((await sql`select 1 from machines where machine = ${join.machine} and state = 'asking'`).length).toBe(0);
  await askToJoin(sql, { machine: "loft", key: "6".repeat(64), verifier: scramVerifier("loft-password"), address: null }, t.clock.now());
  const loft = await one<{ request_id: string }>(sql`select request_id from machines where machine = 'loft'`);
  expect(page(await d.post("/machines/yes", { machine: ["loft"], name: ["loft"], request: [loft.request_id] })).notice.code).not.toBe("invalid");
  expect((await one<{ state: string }>(sql`select state from machines where machine = 'loft'`)).state).not.toBe("asking");
  expect([line("updateAsked"), line("updateNothingAsked")]).toContain(page(await d.post("/machines/update", { version: ["0.3.0"] })).notice.said);
  // A broken login's Log in is sent from the program, and the machine is asked to log in, answered with the provider's page (LG03 MA24).
  expect(page(await d.post("/providers/claude-code/login", { machine: ["mac"], login: [HOUSEHOLD_LOGIN] })).notice).toEqual({ code: "done", said: line("loginAsked"), stays: false });
  expect((await sql`select 1 from plan_logins where engine = 'claude-code' and machine = 'mac' and state = 'asked'`).length).toBe(1);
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
  // Rename runs a rename in words' checks: a refused name is invalid and asks nothing; a Telegram chat offers none (BD72 CH63).
  const refusedName = chat(await d.post(`/chats/${ids.recipes}/rename`, { name: ["🍲"] }));
  expect(refusedName.notice).toMatchObject({ code: "invalid", said: line("chatRenameNoName", { chat: "Recipes" }) });
  expect(chat(await d.post(`/chats/${ids.recipes}/rename`, { name: ["Soups"] })).notice).toMatchObject({ code: "done", said: line("boardAsked", { chat: "Recipes" }) });
  expect((await sql`select args from requests where chat = ${ids.recipes} and kind = 'rename' and state = 'open'` as { args: { name: string } }[]).map((r) => r.args.name)).toEqual(["Soups"]);
  expect(chat(await d.get(`/chats/${ids.tax}`)).rename).toBeUndefined();
  expect(chat(await d.post(`/chats/${ids.tax}/pause`)).head.map((c) => c.id)).toContain("resume");
  expect(chat(await d.post(`/chats/${ids.tax}/resume`)).notice!.code).toBe("done");
  expect((await one<{ paused: boolean }>(sql`select paused from chats where id = ${ids.tax}`)).paused).toBe(false);
  expect((await d.post(`/chats/${ids.tax}/compaction`, { compaction: ["share 80"] })).status).toBe(404);
  expect(chat(await d.post(`/chats/${ids.tax}/kept`, { kept: ["kept"] })).agent!.form.inputs[0]!.value).toEqual(["kept"]);
  expect(chat(await d.post(`/chats/${ids.tax}/progress`, { detail: ["trail"], afterAnswer: [""] })).progress.inputs[0]!.value).toEqual(["trail"]);
  expect((await one<{ detail: string; kept: boolean }>(sql`select detail, kept from chats where id = ${ids.tax}`))).toMatchObject({ detail: "trail", kept: true });
  // A body that is no `{"fields": {...}}` is refused, never read as an empty form that clears the chat's choices.
  for (const body of ["null", "[]", "{}", `{"fields":null}`, `{"fields":[]}`]) {
    const r = await fetch(`${d.base}/api/v1/chats/${ids.tax}/progress`, { method: "POST", headers: { "content-type": "application/json" }, body });
    expect([body, r.status]).toEqual([body, 404]);
  }
  expect((await one<{ detail: string }>(sql`select detail from chats where id = ${ids.tax}`)).detail).toBe("trail");
  // A time past what a date holds stays as written, on the page and as data.
  const person = (await one<{ person: number }>(sql`select person from messages where chat = ${ids.tax} and person is not null limit 1`)).person;
  await sql`insert into messages (chat, platform_id, person, kind, text, received_at, taken) values (${ids.tax}, 'far-time', ${person}, 'person', 'See you <t:999999999999999>', ${t.clock.now()}, true)`;
  expect(JSON.stringify(chat(await d.get(`/chats/${ids.tax}`)))).toContain("<t:999999999999999>");
  expect(textOf((await d.html(`/chats/${ids.tax}`)).html)).toContain("<t:999999999999999>");
  const setup = chat(await d.post(`/chats/${ids.tax}/setup`, { preset: [chat(await d.get(`/chats/${ids.tax}`)).change.inputs[0]!.value[0]!], model: ["deepseek/another-model"], effort: [""] }));
  expect(setup.notice!.said).toContain("Tax return 2026");
  const worker = await one<{ job: number }>(sql`select job from workers where state = 'working'`);
  expect(chat(await d.post(`/jobs/${worker.job}/stop`)).notice!.said).toBe(line("jobStopSent"));
  // A job the Board offers no Stop for, as the machine's own, is not found and keeps running.
  const own = await one<{ id: number }>(sql`insert into jobs (chat, kind, label, machine, started_at) values (null, 'release-check', 'release', 'pi', ${t.clock.now()}) returning id`);
  expect((await d.post(`/jobs/${own.id}/stop`)).json).toMatchObject({ type: "error", code: "missing" });
  expect((await one<{ stop_asked: boolean }>(sql`select stop_asked from jobs where id = ${own.id}`)).stop_asked).toBe(false);
  // A chat with two cut-off questions open waits on the person once, as Status lists it.
  await sql`insert into questions (chat, person, kind, shows, details, subject, snapshot, buttons, asked_at) select chat, person, kind, shows, details, subject, snapshot, buttons, asked_at from questions where kind = 'cut-off'`;
  const cut = (await d.get("/summary")).json as Summary;
  expect(cut.cutOff.map((c) => c.id)).toEqual([`cutoff:${ids.garden}`]);
  // A chat with its own preset whose setup is gone offers the first preset, as the page's select shows it with none marked.
  await sql`update chats set fallback = 'gone:preset', preset_follows = false where id = ${ids.lisbon}`;
  const gone = chat(await d.get(`/chats/${ids.lisbon}`)).change.inputs[0]!;
  expect(gone.value).toEqual([gone.choices![0]!.value]);
  const select = (await d.html(`/chats/${ids.lisbon}`)).html.match(/<select [^>]*name="preset"[^>]*>([^]*?)<\/select>/)![1]!;
  expect(select).toContain(`value="${gone.choices![0]!.value}"`);
  expect(select).not.toContain("selected");
  // A chat that is not there, and a press on it, are not found (BD64).
  expect((await d.get("/chats/99999")).json).toMatchObject({ type: "error", code: "missing" });
  expect((await d.post("/chats/99999/pause")).status).toBe(404);
  // A press the API does not have yet is not found before anything runs, and changes nothing (BD61).
  const before = readSettings(t.home.settings);
  const preset = before.agents.presets.at(-1)!;
  const unlisted = await d.post("/settings/current", { version: [before.version], tab: ["chats"], "draft-action": ["/presets/remove"], "draft-preset": [`${preset.engine}:${preset.model}`] });
  expect(unlisted.status).toBe(404);
  expect(unlisted.json).toEqual({ type: "error", code: "missing", said: line("notFound") });
  expect(readSettings(t.home.settings).version).toBe(before.version);
  expect(readSettings(t.home.settings).agents.presets).toHaveLength(before.agents.presets.length);
  for (const path of ["/settings", "/settings/household/shared-notes", "/watchers", "/providers/nope", "/messages/1", "/api/v1/", "/workers/99999"]) expect((await d.get(path)).json?.code).toBe("missing");
  // Check again answers at once with the top of Status, and the check runs (BD17).
  const top = page(await d.post("/check")) as StatusView;
  expect(top).toMatchObject({ topOnly: true, running: true, pressedLine: line("checkPressed") });
  expect(top.warnings).toBeUndefined();
  expect(d.board.checking()).toBe(true);
  await d.board.pending();
}, SLOW);

test("[BD52][BD53][BD59][BD65][BD69][X27] Workers and Machines as data: their presses run the page's handlers and answer with the page, a read again starts nothing, and what a worker wrote is redacted", async () => {
  const d = await demo();
  const { sql, t } = d;
  const page = (g: Got) => { expect([g.status, g.json.type]).toEqual([200, "page"]); return g.json.page; };
  // Workers: what runs now and what ran, as values, each with its page's own presses.
  const workers = page(await d.get("/workers")) as WorkersView;
  expect(workers.running.map((r) => [r.kind, r.state])).toEqual([["worker", "working"], ["worker", "waiting"], ["council", "working"]]);
  expect(workers.finished.map((r) => r.state).sort()).toEqual(["done", "done", "failed", "stopped"]);
  const working = workers.running[0]!;
  expect(working).toMatchObject({ chat: "Recipes", stateLine: line("workerStateWorking"), tokens: { input: 48_000, output: 2_100 } });
  expect(working.cost).toBeGreaterThan(0);
  expect(Number.isNaN(Date.parse(working.startedAt!))).toBe(false);
  // A worker's own page: its commands with their input, its result, and Stop answered with the page and its line.
  const done = workers.finished.find((r) => r.state === "done" && r.kind === "worker")!;
  const own = page(await d.get(`/workers/${done.worker}`)) as WorkerView;
  expect(own.commands.map((c) => c.name)).toEqual(["bash", "write"]);
  expect(own.commands[0]!.input).toBe("ls receipts | wc -l");
  expect(own.result).toContain("Sorted 64 receipts");
  expect(own.facts.map((f) => f.id)).toEqual(["name", "chat", "setup", "machine", "cost", "tokens", "started", "ended"]);
  const stopped = page(await d.post(`/workers/${working.worker}/stop`)) as WorkerView;
  expect(stopped).toMatchObject({ type: "worker", notice: { said: line("jobStopSent") } });
  expect((await sql`select 1 from jobs where id = (select job from workers where id = ${working.worker}) and stop_asked`).length).toBe(1);
  const council = workers.running.find((r) => r.kind === "council")!;
  expect(page(await d.post(council.controls[0]!.type === "press" ? council.controls[0]!.path : ""))).toMatchObject({ type: "workers", notice: { said: line("councilBoardStopped") } });
  // A secret a worker wrote, in its result, a command's input and its engine's report, is shown redacted, as on the page.
  const secret = "sk-" + "a1".repeat(16);
  await sql`update workers set result = ${`Done with ${secret}`}, reported_events = ${JSON.stringify([{ kind: "text", text: `key ${secret}` }])}::text::jsonb where id = ${done.worker}`;
  const shown = JSON.stringify((await d.get(`/workers/${done.worker}`)).json);
  expect(shown).not.toContain(secret);
  expect((await d.html(`/workers/${done.worker}`)).html).not.toContain(secret);
  // Machines: the cards as values, the working chats as a form applied whole, a refusal stale on an old version.
  const machines = page(await d.get("/settings/machines")) as MachinesView;
  expect(machines.machines.map((m) => [m.machine, m.role])).toEqual([["pi", "main"], ["mac", "added"]]);
  const mac = machines.machines.find((m) => m.machine === "mac")!;
  expect(mac.slots!.form).toMatchObject({ apply: true, version: readSettings(t.home.settings).version });
  expect(mac.retire!.controls.map((c) => c.id)).toEqual(["gone", "retire"]);
  const fields = (form: Form, change: Record<string, string>) =>
    ({ ...Object.fromEntries(form.inputs.map((i) => [i.name, [change[i.name] ?? i.value[0] ?? ""]])), ...form.submit.fields });
  const saved = page(await d.post("/machines/slots", fields(mac.slots!.form, { fewest: "1" }))) as MachinesView;
  expect(saved.notice).toMatchObject({ code: "done", said: line("settingsSaved") });
  expect(machineSlots(readSettings(t.home.settings), "mac").fewest).toBe(1);
  expect((page(await d.post("/machines/slots", fields(mac.slots!.form, { fewest: "2" }))) as MachinesView).notice).toMatchObject({ code: "stale" });
  expect((page(await d.post("/machines/name", { machine: ["mac"], name: ["studio-mac"] })) as MachinesView).machines.find((m) => m.machine === "mac")!.name).toBe("studio-mac");
  // A read again reads the cards as stored: a join request past its time stays, and no engine check starts (BD65).
  await sql`update machines set join_expires_at = ${new Date(t.clock.now().getTime() - 60_000)} where state = 'asking'`;
  const again = (await d.get("/settings/machines?refresh=1")).json.page as MachinesView;
  expect(again.joins.length).toBe(1);
  expect((await sql`select 1 from machines where state = 'asking'`).length).toBe(1);
  expect((await sql`select 1 from jobs where kind = 'engine-check'`).length).toBe(0);
  // A chat whose turn runs has Stop in its row, the chat page's same press (BD59).
  const recipes = ((await d.get("/chats")).json.page as ChatsView).rows.find((r) => r.name === "Recipes")!;
  expect(recipes.controls.map((c) => c.id)).toEqual(["stop"]);
}, SLOW);

test("[BD63] the API serves a program that sends no Origin under the Board's own name, and refuses a press from another website", async () => {
  const p = await plain();
  const key = `${p.t.machine}/stranger:telegram:99`;
  await raiseWarning(p.sql, p.t.machine, stranger(p.t.machine), p.t.clock.now());
  const still = async () => (await p.sql`select 1 from warnings where key = ${key}`).length === 1;
  // (a) A JSON press another website's page sent: not found, and nothing changes.
  for (const headers of [{ origin: "http://evil.example", "sec-fetch-site": "cross-site" } as Record<string, string>, { origin: "http://evil.example" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) {
    const r = await p.post("/seen", { key: [key] }, headers);
    expect(r).toMatchObject({ status: 404, json: { type: "error", code: "missing", said: line("notFound") } });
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
  expect(await other.json()).toEqual({ type: "error", code: "missing", said: line("notFound") });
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
  // Within the bound as JSON, past it as the page's form, where each letter takes more room: too large all the same.
  const wide = await p.post("/seen", { key: ["\u00e9".repeat(400_000)] });
  expect(wide).toMatchObject({ status: 413, json: { type: "error", code: "too-large", said: line("apiTooLarge") } });
  // While the database does not answer: a page that needs it is unavailable, and Status and the summary say they are
  // not whole, never that nothing is wrong (X19 BD65).
  await p.t.services.stop("database");
  // Every press that needs the store says it does not answer, as data, never as a page.
  const presses: [string, Record<string, string[]>][] = [["/seen", { key: ["k"] }], ["/fix", { key: ["k"] }], ["/machines/slots-use", { machine: ["m"], fits: ["1"], version: ["v"], from: ["status"] }],
    ["/backup/retry", { machine: ["m"], work: ["daily"], attempt: ["a"] }], ["/councils/1/finish", {}], ["/machines/yes", { machine: ["m"], name: ["m"], request: ["r"] }],
    ["/sync", {}], ["/machines/remove-pending", { machine: ["m"], request: ["r"] }], ["/machines/update", { version: ["9.9.9"] }], ["/jobs/1/stop", {}],
    ...["reopen", "compact", "reconnect", "pause", "resume", "restart", "stop", "setup", "kept", "progress"].map((a) => [`/chats/1/${a}`, { kept: ["kept"] }] as [string, Record<string, string[]>])];
  for (const [path, fields] of presses) expect([path, (await p.post(path, fields)).json]).toEqual([path, { type: "error", code: "unavailable", said: line("storeUnreadable") }]);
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
  // A gap line shown earlier waits in its file: a read again and a refused press leave it there (X03).
  keepGaps(p.t.home, [CATALOG_KEYS.find(isGap)!]);
  const pending = () => readdirSync(join(p.t.home.root, "gaps")).filter((n) => n.endsWith(".json")).length;
  const again = await p.get("/?refresh=1");
  expect(again.json.page.running).toBe(false);
  expect(p.b.board.checking()).toBe(false);
  expect((await p.post("/seen", { key: ["k"] }, { "sec-fetch-site": "cross-site" })).status).toBe(404);
  expect(pending()).toBe(1);
  // A join request past its time is left out of the summary, and only a look that may change the store removes it.
  await askToJoin(p.sql, { machine: "loft", key: "6".repeat(64), verifier: scramVerifier("loft-password"), address: null }, p.t.clock.now());
  await p.sql`update machines set join_expires_at = ${new Date(p.t.clock.now().getTime() - 60_000)} where machine = 'loft'`;
  expect(((await p.get("/summary")).json as Summary).asks.map((a) => a.id).filter((id) => id.startsWith("join:"))).toEqual([]);
  expect((await p.sql`select 1 from machines where machine = 'loft' and state = 'asking'`).length).toBe(1);
  // The summary counts what waits on a person as Status shows it: a warning with a press, here a stranger's Seen.
  await raiseWarning(p.sql, p.t.machine, stranger(p.t.machine), p.t.clock.now());
  const waiting = (await p.get("/summary")).json as Summary;
  expect(waiting.waiting).toBe(waiting.warnings.filter((w) => w.group < 2).length + waiting.asks.length + waiting.cutOff.length);
  expect(waiting.warnings.map((w) => w.kind)).toContain("stranger");
  expect(p.b.board.checking()).toBe(false);
  // Opening Status does start it (BD44).
  const opened = await p.get("/");
  expect(opened.json.page.running).toBe(true);
  expect(pending()).toBe(0);
  expect(p.b.board.checking()).toBe(true);
  await p.b.settle();
}, SLOW);

test("[BD61][BD62][SE12][LG10][LG20][LG38][BD49][PL06] Keys and logins, People, each person, Add a person and each provider's page answer as data with the page's own presses and lines, both ways", async () => {
  const d = await demo();
  const people = (await d.sql`select id from people order by id` as { id: number }[]).map((p) => Number(p.id));
  const providers = providersOf(readSettings(d.t.home.settings).agents).map((p) => p.id);
  expect(providers).toEqual(["claude-code", "opencode", "key-openrouter", "codex"].filter((p) => providers.includes(p)));
  for (const path of ["/settings/keys", "/settings/people", "/settings/people/new", ...people.map((p) => `/settings/people/${p}`), ...providers.map((p) => `/providers/${p}`)]) {
    const html = await d.html(path);
    const api = await d.get(path);
    expect([path, html.status, api.status]).toEqual([path, 200, 200]);
    expect(api.headers.get("cache-control")).toBe("no-store");
    // A key's page has nothing to press; a plan's has each machine's Sign in.
    sameBothWays(html.html, (api.json as { page: unknown }).page, !path.startsWith("/providers/key-"));
  }
  // The values behind the words: each secret on each holder, the plan logins, each person's tools and instructions.
  const keys = (await d.get("/settings/keys")).json.page as KeysView;
  expect(keys.secrets.find((x) => x.secret === "keys/openrouter")).toMatchObject({ kind: "key", section: "keys", holder: "pi", setBy: "board" });
  expect(keys.secrets.find((x) => x.secret === "keys/openrouter")!.controls.map((c) => c.id)).toEqual(["show", "remove"]);
  expect(keys.planLogins.items.map((l) => [l.engine, l.personId ?? null, l.machines])).toEqual([["claude-code", null, []], ["codex", people[1]!, ["mac"]]]);
  const robin = (await d.get(`/settings/people/${people[1]}`)).json.page as PersonView;
  expect(robin.tools.logins.map((t) => [t.tool, t.login, t.state])).toEqual([["recipes", "key", "bad"]]);
  expect(robin.instructions.items.map((p) => p.all.inputs[0]!.value)).toEqual([["on"]]);
  const list = (await d.get("/settings/people")).json.page as PeopleView;
  expect(list.people.map((p) => p.personId)).toEqual(people);
  expect(list.people.every((p) => p.openChats > 0)).toBe(true);
  const claude = (await d.get("/providers/claude-code")).json.page as ProviderView;
  expect(claude.logins.map((l) => l.machine).sort()).toEqual(["mac", "pi"]);
  expect(claude.days.length).toBeGreaterThan(0);
  expect(((await d.get("/settings/people/new")).json.page as PersonAddView).form.submit.path).toBe("/people/add");
}, SLOW);

test("[SE13][SE14][SE15][MA15][LG02][LG03][LG06][LG33][BD60][PL06][X26] Accounts' and People's presses run the pages' handlers: Show answers once, Remove names every user first", async () => {
  const d = await demo();
  const { sql } = d;
  const page = (g: Got) => { expect([g.status, g.json.type]).toEqual([200, "page"]); return g.json.page; };
  const fields = (form: Form, change: Record<string, string[]> = {}) =>
    ({ ...form.submit.fields, ...Object.fromEntries(form.inputs.map((i) => [i.name, change[i.name] ?? i.value])) });
  // Show answers with the value, marked never to be stored, and a read after it holds none (SE13 MA15).
  const shown = await d.post("/secrets/show", { name: ["keys/openrouter"] });
  expect(shown.headers.get("cache-control")).toBe("no-store");
  expect((page(shown) as KeysView).shown).toMatchObject({ secret: "keys/openrouter", value: "sk-or-v1-demo-0123456789abcdef" });
  expect(JSON.stringify((await d.get("/settings/keys")).json)).not.toContain("sk-or-v1-demo");
  // Change replaces the value; an empty one is refused and said so.
  const keys = (await d.get("/settings/keys")).json.page as KeysView;
  const row = keys.secrets.find((x) => x.secret === "keys/openrouter")!;
  expect((page(await d.post("/secrets/set", fields(row.set!, { value: ["sk-or-v1-new"] }))) as KeysView).notice).toMatchObject({ code: "done" });
  expect((page(await d.post("/secrets/set", fields(row.set!, { value: [""] }))) as KeysView).notice).toMatchObject({ code: "invalid", said: line("secretEmpty") });
  // Remove first answers with every user and Remove again; only that removes it (SE15).
  const asked = page(await d.post("/secrets/remove", { name: ["keys/openrouter"] })) as KeysView;
  expect(asked.confirm).toMatchObject({ secret: "keys/openrouter", control: { fields: { name: ["keys/openrouter"], yes: ["yes"] } } });
  expect(asked.confirm!.users.length).toBeGreaterThan(0);
  expect(asked.confirm!.line).toContain(asked.confirm!.users[0]!);
  expect(asked.secrets.find((x) => x.secret === "keys/openrouter")!.setAt).not.toBeNull();
  const removed = page(await d.post("/secrets/remove", asked.confirm!.control.fields)) as KeysView;
  expect(removed.notice).toMatchObject({ code: "done" });
  expect(removed.secrets.find((x) => x.secret === "keys/openrouter")!.setAt).toBeNull();
  // A plan login added with its machines ticked, and removed (LG02).
  const people = (await sql`select id from people order by id` as { id: number }[]).map((p) => String(p.id));
  const added = page(await d.post("/presets/login", fields(keys.planLogins.add, { engine: ["claude-code"], person: [people[0]!], machines: ["pi"] }))) as KeysView;
  expect(added.notice).toMatchObject({ code: "done" });
  const mine = added.planLogins.items.find((l) => l.engine === "claude-code" && l.personId === Number(people[0]))!;
  expect(mine.machines).toEqual(["pi"]);
  expect((page(await d.post("/presets/login", mine.remove.fields)) as KeysView).planLogins.items.some((l) => l.id === mine.id)).toBe(false);
  // Sign in on a provider's page answers with the page, the login on its way with Cancel, read again soon (LG03 LG06).
  const claude = (await d.get("/providers/claude-code")).json.page as ProviderView;
  const pi = claude.logins.find((l) => l.machine === "pi" && l.login === HOUSEHOLD_LOGIN)!;
  const asking = page(await d.post(pi.controls[0]!.type === "press" ? pi.controls[0]!.path : "", pi.controls[0]!.type === "press" ? pi.controls[0]!.fields : {})) as ProviderView;
  expect(asking.notice).toMatchObject({ code: "done", said: line("loginAsked") });
  const pending = asking.logins.find((l) => l.id === pi.id)!.pending!;
  expect(asking.refresh).toBe(3);
  expect(pending.state).toBe("asked");
  expect((page(await d.post(pending.cancel!.path, pending.cancel!.fields)) as ProviderView).logins.find((l) => l.id === pi.id)!.pending).toBeUndefined();
  expect((page(await d.post(pending.cancel!.path, pending.cancel!.fields)) as ProviderView).notice).toMatchObject({ code: "invalid", said: line("loginNotOpen") });
  // A key tool's key, saved from the person's page (LG33).
  const robin = (await d.get(`/settings/people/${people[1]}`)).json.page as PersonView;
  const recipes = robin.tools.logins.find((x) => x.tool === "recipes")!;
  const keyed = page(await d.post(recipes.key!.submit.path, fields(recipes.key!, { key: ["rk-demo-key"] }))) as PersonView;
  expect(keyed.notice).toMatchObject({ code: "done", said: line("toolKeySaved") });
  expect(keyed.tools.logins.find((x) => x.tool === "recipes")!.state).toBe("ok");
  // Rename, an instruction's switch, quiet hours applied whole, each answered with the person's page (BD60 PL06 X26).
  const renamed = page(await d.post("/people/name", fields(robin.rename, { name: ["Robyn"] }))) as PersonView;
  expect([renamed.type, renamed.name]).toEqual(["person", "Robyn"]);
  const instruction = robin.instructions.items[0]!;
  const off = page(await d.post(instruction.all.submit.path, { ...instruction.all.submit.fields, to: ["off"] })) as PersonView;
  expect(off.instructions.items[0]!.all.inputs[0]!.value).toEqual(["off"]);
  const quiet = page(await d.post("/people/quiet", fields(robin.quiet.form, { "quiet-from": ["22:00"], "quiet-to": ["07:00"] }))) as PersonView;
  expect(quiet.notice).toMatchObject({ code: "done" });
  expect(quiet.quiet.form.inputs.find((i) => i.name === "quiet-from")!.value).toEqual(["22:00"]);
  expect((page(await d.post("/people/quiet", fields(robin.quiet.form, { "quiet-from": ["25:00"], "quiet-to": ["07:00"] }))) as PersonView).notice).toMatchObject({ code: "invalid" });
  // Add a person refused stays on Add a person, with what was typed and why (BD49).
  const add = (await d.get("/settings/people/new")).json.page as PersonAddView;
  const refusedAdd = page(await d.post("/people/add", fields(add.form, { app: ["telegram"], account: ["not-a-number"] }))) as PersonAddView;
  expect(refusedAdd).toMatchObject({ type: "person-add", notice: { code: "invalid" } });
  expect(refusedAdd.form.inputs.find((i) => i.name === "account")!.value).toEqual(["not-a-number"]);
  // Use household default from the list answers with the list (EN07).
  const list = (await d.get("/settings/people")).json.page as PeopleView;
  const back = list.people.flatMap((p) => p.controls)[0];
  expect(back?.type).toBe("press");
  if (back?.type === "press") expect((page(await d.post(back.path, back.fields)) as PeopleView).type).toBe("people");
}, SLOW);

/** The setting an input is, or is a part of. */
const settingOf = (key: string) => key.replace(/^repairWaits-\d+$/, "repairWaits") as SettingKey;

/** The settings a tab's page form posts, by the setting each part makes up, as the save joins them (composeTyped). */
function pageSettings(html: string): { keys: string[]; hidden: Record<string, string>; button: string } {
  const form = html.match(/<form method="post" action="\/settings" data-bar>([\s\S]*?)<\/form>/)![1]!;
  const names = new Set<string>();
  const hidden: Record<string, string> = {};
  for (const i of form.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)) {
    const name = attr(i[0], "name");
    if (!name) continue;
    if (attr(i[0], "type") === "hidden" && (name === "tab" || name === "version")) { hidden[name] = attr(i[0], "value") ?? ""; continue; }
    names.add(name.replace(/^(compaction)-.*$/, "$1").replace(/^(deleteAfter)-.*$/, "$1"));
  }
  const button = [...form.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].find((b) => attr(b[1]!, "type") === "submit" && !attr(b[1]!, "formaction"))!;
  return { keys: [...names].sort(), hidden, button: textOf(button[2]!) };
}

test("[BD43][VN04][VN20][VN23] each setting's control says what a program draws: a time, compaction's ways with their numbers, each wait between repairs, usual amounts, and rows that show only where they do something", async () => {
  const d = await plain();
  const tab = async (name: "chats" | "household") => (await d.get(`/settings/${name}`)).json.page as SettingsTabView;
  const group = (v: SettingsTabView, id: string) => v.groups.find((g) => g.id.endsWith(`:${id}`))!;
  const all = (v: SettingsTabView) => v.groups.flatMap((g) => g.inputs);
  const input = (v: SettingsTabView, name: string) => all(v).find((i) => i.name === name)!;
  const save = async (v: SettingsTabView, id: string, change: Record<string, string[]>) => {
    const g = group(v, id);
    return (await d.post("/settings", { ...Object.fromEntries(g.inputs.map((i) => [i.name, change[i.name] ?? i.value])), ...g.submit.fields })).json.page as SettingsTabView;
  };
  const stored = () => readSettings(d.t.home.settings).settings;

  let chats = await tab("chats");
  expect(input(chats, "harvestTime")).toMatchObject({ kind: "time", value: ["03:00"] });
  // Compaction is one of its ways, each with its own number, kept as the one stored text.
  const compaction = input(chats, "compaction");
  expect(compaction).toMatchObject({ kind: "modes", value: ["size 200000"] });
  expect(compaction.modes!.map((m) => [m.value, m.amount?.start])).toEqual([["off", undefined], ["share", 80], ["size", 200_000], ["quiet", 120]]);
  for (const m of compaction.modes!) {
    chats = await save(chats, "history", { compaction: [m.amount ? `${m.value} ${m.amount.start}` : m.value] });
    expect(chats.notice?.code).toBe("done");
  }
  expect(stored().compaction).toEqual({ mode: "quiet", minutes: 120 });

  // Every amount offers its default, and every value offered is one the setting takes; a count and a port offer none.
  for (const v of [chats, await tab("household")]) for (const i of all(v).filter((x) => x.kind === "number")) {
    if (!i.suggestions) { expect(i.measure).toBeUndefined(); continue; }
    expect(i.suggestions.map((s) => s.value)).toContain(i.default!);
    for (const s of i.suggestions) expect("value" in SETTINGS[settingOf(i.key!)].parse(s.value)).toBe(true);
  }
  // Backup's times are the same menus, how many it keeps a count, and a unit has its singular beside 1.
  const backup = ((await d.get("/backup")).json.page as BackupView).settings!.inputs;
  for (const [name, measure] of [["backupFirstRetry", "minutes"], ["backupLongestRetry", "minutes"], ["backupCheckPeriod", "days"], ["backupWarningTime", "hours"]] as const) {
    const i = backup.find((x) => x.name === name)!;
    expect(i.measure).toBe(measure);
    expect(i.suggestions!.map((s) => s.value)).toContain(i.value[0]!);
    for (const s of i.suggestions!) expect("value" in SETTINGS[name].parse(s.value)).toBe(true);
  }
  expect(backup.find((x) => x.name === "backupDailyKeep")!.suggestions).toBeUndefined();
  expect(input(await tab("household"), "sendTries")).toMatchObject({ unit: line("unitTries"), unitOne: line("unitTry") });

  // A wait before each new attempt, joined as they save; a wrong one names its own field, and a third is a row of its own.
  let household = await tab("household");
  const waits = (v: SettingsTabView) => all(v).filter((i) => i.key!.startsWith("repairWaits")).map((i) => i.value[0]);
  expect(waits(household)).toEqual(["5", "30"]);
  expect((await save(household, "permissions", { "repairWaits-2": ["0"] })).notice).toMatchObject({ code: "invalid", field: "repairWaits-2" });
  household = await save(household, "permissions", { "repairWaits-2": ["60"] });
  expect(household.notice?.code).toBe("done");
  expect(stored().repairWaits).toEqual([5, 60]);
  household = await save(household, "permissions", { "repairWaits-2": ["5"] });
  expect([stored().repairWaits, waits(household)]).toEqual([[5], ["5", "5"]]);
  expect(saveSettings(d.t.home.settings, { repairWaits: "1, 2, 3" }, household.version).ok).toBe(true);
  expect(waits(await tab("household"))).toEqual(["1", "2", "3"]);
  expect((await d.html("/settings/household")).html).toContain(line("repairWaitFrom", { attempt: 4 }));

  // Rows of a recognizer show only with it, and a model goes back to the default with another recognizer.
  chats = await tab("chats");
  expect(input(chats, "chatHistoryDays").when).toEqual({ input: "oldHistory", values: ["on"] });
  expect(input(chats, "recognizerModel")).toMatchObject({ kind: "text", when: { input: "recognizer", values: ["deepgram"] } });
  expect(input(chats, "recognizerModel").suggestions!.slice(0, 2)).toEqual([{ value: "", label: line("recognizerModelDefault", { model: "nova-3" }) }, { value: "nova-3" }]);
  expect(input(chats, "recognizer").note).toBeUndefined();
  chats = await save(chats, "voice", { recognizer: ["deepgram"], recognizerModel: ["nova-2"] });
  // Deepgram with no key says so under its row, with the form that sets the key; once set, the note is gone.
  const note = input(chats, "recognizer").note!;
  expect(note.line).toBe(line("voiceNoKeyWaits"));
  expect(textOf((await d.html("/settings/chats")).html)).toContain(note.line);
  expect(note.set).toMatchObject({ submit: { path: "/secrets/set", fields: { name: ["keys/deepgram"] } }, inputs: [{ kind: "secret" }] });
  expect((await d.post(note.set!.submit.path, { ...note.set!.submit.fields, value: ["dg-test-key"] })).status).toBe(200);
  chats = await tab("chats");
  expect(input(chats, "recognizer").note).toBeUndefined();
  chats = await save(chats, "voice", { recognizer: ["parakeet"] });
  expect([stored().recognizerModel, input(chats, "recognizer").note]).toEqual(["", { line: line("voiceNoParakeet") }]);

  // The image reader is asked about only while some preset cannot see images.
  const seeing = (images: boolean) => saveAgents(d.t.home.settings, readSettings(d.t.home.settings).version, (a) => ({ agents: { ...a, presets: a.presets.map((p) => ({ ...p, images })) }, said: line("settingsSaved") }));
  for (const [images, shown] of [[true, false], [false, true]] as const) {
    expect(seeing(images).ok).toBe(true);
    expect(!!input(await tab("chats"), "imageReader")).toBe(shown);
    expect((await d.html("/settings/chats")).html.includes('name="imageReader"')).toBe(shown);
  }
}, SLOW);

test("[BD43][BD62][BD68][BD69][BD74] Settings' Chats and Household tabs answer as data, a group saved at a time; Agents with its add pages, both ways", async () => {
  const d = await demo();
  const { t, sql } = d;
  const page = (g: Got) => { expect([g.status, g.json.type]).toEqual([200, "page"]); return g.json.page; };
  // A setting's key names it across the three tabs, as a program finds it by its key alone.
  const keys: string[] = [];
  for (const tab of ["chats", "household"]) keys.push(...(page(await d.get(`/settings/${tab}`)) as SettingsTabView).groups.flatMap((g) => g.inputs.flatMap((i) => i.key ?? [])));
  expect(new Set(keys).size).toBe(keys.length);
  // Both parts: every line on the one page that draws them, their settings together the page form's, each saved as it saves.
  const drawn: string[] = [];
  for (const tab of ["chats", "household"] as const) {
    const html = (await d.html(`/settings/${tab}`)).html;
    const view = page(await d.get(`/settings/${tab}`)) as SettingsTabView;
    const text = textOf(html);
    expect(apiLines(view).map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l && !text.includes(l))).toEqual([]);
    const form = pageSettings(html);
    // The household's default preset saves with the presets, for new chats, and answers on this tab.
    const settings = view.groups.filter((g) => g.submit.path === "/settings");
    expect(view.groups.filter((g) => !settings.includes(g)).map((g) => [g.id, g.submit.path, g.submit.fields.chats, g.submit.fields.from])).toEqual(tab === "chats" ? [["settings:chats:agent", "/presets/household", ["new"], ["chats"]]] : []);
    expect(settings.flatMap((g) => g.inputs.map((i) => i.key)).sort()).toEqual(form.keys.filter((k) => settings.some((g) => g.inputs.some((i) => i.key === k))));
    drawn.push(...form.keys);
    expect(form.hidden).toEqual({ version: view.version, tab: "household" });
    // Advanced settings say so, as the page marks their rows.
    expect(settings.flatMap((g) => g.inputs).filter((i) => i.advanced).map((i) => i.key!)).toEqual(settings.flatMap((g) => g.inputs.map((i) => i.key!)).filter((k) => ADVANCED_SETTINGS.has(settingOf(k))));
    // So do the ones the Hub settles by itself, and the ones whose help stands under their name, which each have one.
    for (const [mark, keys] of [["fine", FINE_SETTINGS], ["explained", EXPLAINED_SETTINGS]] as const) expect(settings.flatMap((g) => g.inputs).filter((i) => i[mark]).map((i) => i.key!)).toEqual(settings.flatMap((g) => g.inputs.map((i) => i.key!)).filter((k) => keys.has(settingOf(k))));
    expect(settings.flatMap((g) => g.inputs).filter((i) => i.explained && !i.help)).toEqual([]);
    for (const g of settings) {
      expect(g).toMatchObject({ apply: true, version: view.version, submit: { path: "/settings", label: form.button, fields: { tab: [tab], version: [view.version] } } });
      expect(g.submit.fields.group).toHaveLength(1);
      // Help shows as a tooltip, so it is short, and a setting whose name says what it does has none (BD43).
      for (const i of g.inputs) {
        if (i.help === undefined) expect(settingHelp(settingOf(i.key!))).toBeUndefined();
        else expect(i.help.length).toBeLessThanOrEqual(75);
      }
    }
    expect(new Set(view.groups.map((g) => g.id)).size).toBe(view.groups.length);
  }
  expect(drawn.sort()).toEqual([...keys, ...keys].sort());
  // A group saved alone: a switch it does not send is off, and a switch of another group stays as it was (BD68).
  const fields = (form: Form, change: Record<string, string[]> = {}) => ({ ...Object.fromEntries(form.inputs.map((i) => [i.name, change[i.name] ?? i.value])), ...form.submit.fields });
  const household = page(await d.get("/settings/household")) as SettingsTabView;
  const permissions = household.groups.find((g) => g.id === "settings:household:permissions")!;
  const on = permissions.inputs.find((i) => i.kind === "switch" && i.value[0] === "on")!;
  const housekeeping = household.groups.find((g) => g.id === "settings:household:housekeeping")!.inputs.filter((i) => i.kind === "switch").map((i) => [i.key, i.value]);
  const off = page(await d.post("/settings", fields(permissions, { [on.name]: [] }))) as SettingsTabView;
  expect(off.notice).toMatchObject({ code: "done", said: line("settingsSavedNamed", { settings: on.label }) });
  expect(off.groups.find((g) => g.id === permissions.id)!.inputs.find((i) => i.key === on.key)!.value).toEqual([]);
  expect(off.groups.find((g) => g.id === "settings:household:housekeeping")!.inputs.filter((i) => i.kind === "switch").map((i) => [i.key, i.value])).toEqual(housekeeping);
  expect(readSettings(t.home.settings).version).toBe(off.version);
  // Every tab shares the one version: a save on another tab with the old one is stale, with the new one it saves.
  const chats = page(await d.get("/settings/chats")) as SettingsTabView;
  expect(chats.version).toBe(off.version);
  const harvest = chats.groups.find((g) => g.id === "settings:chats:harvest")!;
  const stale = page(await d.post("/settings", { ...fields(harvest, { harvestLimit: ["45"] }), version: [household.version] })) as SettingsTabView;
  expect(stale.notice).toMatchObject({ code: "stale", said: line("settingsStale") });
  const refusedOne = page(await d.post("/settings", fields(harvest, { harvestLimit: ["soon"] }))) as SettingsTabView;
  expect(refusedOne.notice).toMatchObject({ code: "invalid", field: "harvestLimit" });
  expect(readSettings(t.home.settings).version).toBe(off.version);
  // The household's default preset, applied on the Chats tab: it answers with the tab, showing the new default.
  const now = page(await d.get("/settings/chats")) as SettingsTabView;
  const agent = now.groups.find((g) => g.id === "settings:chats:agent")!;
  const next = agent.inputs[0]!.choices!.find((c) => c.value !== agent.inputs[0]!.value[0])!.value;
  const moved = page(await d.post("/presets/household", fields(agent, { preset: [next] }))) as SettingsTabView;
  expect([moved.tab, moved.notice?.code, readSettings(t.home.settings).agents.household]).toEqual(["chats", "done", next]);
  expect(moved.groups.find((g) => g.id === agent.id)!.inputs[0]!.value).toEqual([next]);
  const back = moved.groups.find((g) => g.id === agent.id)!;
  expect((page(await d.post("/presets/household", fields(back, { preset: agent.inputs[0]!.value }))) as SettingsTabView).notice?.code).toBe("done");

  // Agents: the tab's cards both ways, and each add combination against its own pages.
  await sql`insert into engine_programs (machine, engine, problem) values ('mac', 'claude-code', 'engine-missing') on conflict (machine, engine) do update set problem = 'engine-missing'`;
  const agents = page(await d.get("/settings/agents")) as AgentsView;
  sameBothWays((await d.html("/settings/agents")).html, { ...agents, add: undefined });
  for (const c of agents.add.combos) sameBothWays((await d.html("/settings/agents/new")).html + (await d.html(`/settings/agents/new/${c.id}`)).html, c);
  // A preset that cannot run says why, with Install for its machine; Install asks first, then its yes is the page's.
  const claude = agents.presets.find((p) => p.engine === "claude-code")!;
  expect(claude.problems).toEqual([claude.offers.find((o) => o.machine === "mac")!.line]);
  const install = claude.offers.find((o) => o.machine === "mac")!.controls[0]!;
  const asked = page(await d.post(install.path, install.fields)) as AgentsView;
  const offer = asked.presets.find((p) => p.id === claude.id)!.offers.find((o) => o.machine === "mac")!;
  expect(offer.ask).toBeTruthy();
  expect(offer.controls.map((c) => c.fields.answer![0])).toEqual(["yes", "no"]);
  sameBothWays(await (async () => {
    const r = await fetch(`${d.base}/engine-install`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" }, body: new URLSearchParams({ machine: "mac", engine: "claude-code", answer: "preview" }).toString() });
    return r.text();
  })(), { ...asked, add: undefined });
  // Each card carries its compaction under More, who made it and when, and Remove; the household default's press is refused (EN04 EN27 EN34).
  const codex = agents.presets.find((p) => p.engine === "codex")!;
  expect(codex).toMatchObject({ compaction: "share 80", madeAt: "2026-11-02T09:00:00.000Z" });
  expect(codex.madeBy).toBeGreaterThan(0);
  expect(codex.usedBy!.lines.map((l) => l.id)).toEqual(expect.arrayContaining(["made-by", "made"]));
  expect(agents.presets.every((p) => p.more.includes("compaction") && !!p.remove.control)).toBe(true);
  const ours = agents.presets.find((p) => p.household.is)!;
  expect(page(await d.post(ours.remove.control!.path, ours.remove.control!.fields)).notice).toMatchObject({ said: line("removeDefault"), stays: true });
  // Save on a card with another effort lands on the preset's new ID, and its chats follow it (EN04).
  const other = claude.form.inputs.find((i) => i.name === "effort")!.choices!.find((c) => c.value !== claude.effort)!.value;
  const saved = page(await d.post("/presets/edit", fields(claude.form, { effort: [other] }))) as AgentsView;
  expect(saved.notice?.code).toBe("done");
  expect(saved.landed).not.toBe(claude.id);
  expect(saved.presets.find((p) => p.id === saved.landed)!.effort).toBe(other);
  // A save from before it is stale, and nothing changes.
  expect((page(await d.post("/presets/edit", fields(claude.form))) as AgentsView).notice?.code).toBe("stale");
  // A read again starts no engine check (BD65).
  await sql`delete from jobs where kind = 'engine-check'`;
  await d.get("/settings/agents?refresh=1");
  expect((await sql`select 1 from jobs where kind = 'engine-check'`).length).toBe(0);
}, SLOW);

test("[BD61][BD62][BD65][BD66][BK04][BK06][BK21] Backup and Logs answer as data with the page's own presses and lines, both ways; Backup's presses answer with the page", async () => {
  const d = await demo();
  mkdirSync(d.t.home.logs, { recursive: true });
  writeFileSync(join(d.t.home.logs, "board.log"), Array.from({ length: 700 }, (_, i) => `2026-12-12 board line ${i}`).join("\n") + "\n");
  for (const path of ["/backup", "/logs", "/logs?log=board"]) {
    const html = await d.html(path);
    const api = await d.get(path);
    expect([path, html.status, api.status]).toEqual([path, 200, 200]);
    expect(api.headers.get("cache-control")).toBe("no-store");
    sameBothWays(html.html, (api.json as { page: unknown }).page, path === "/backup");
  }
  // A log is its newest 500 lines, picked by its name; anything else is not there (BD66).
  const logs = (await d.get("/logs?log=board")).json.page as LogsView;
  expect([logs.entries.length, logs.entries.at(-1)]).toEqual([500, "2026-12-12 board line 699"]);
  writeFileSync(join(d.t.home.logs, "chats.log"), "");
  expect(((await d.get("/logs?log=chats")).json.page as LogsView)).toMatchObject({ log: "chats", entries: [], empty: line("logsEmpty") });
  expect(((await d.get("/logs")).json.page as LogsView).log).toBe("hub");
  expect((await d.get("/logs?log=../settings")).status).toBe(404);
  // Each machine's archives with their last good copy as values; the mac's failed daily copy has its Retry in its rows (BK21).
  const backup = (await d.get("/backup")).json.page as BackupView;
  expect(backup.archives.map((a) => a.id).sort()).toEqual(["mac:chats", "mac:notes", "pi:chats", "pi:notes"]);
  expect(backup.archives.find((a) => a.id === "pi:notes")).toMatchObject({ kind: "daily", kept: 3, state: "ok" });
  expect(backup.archives.find((a) => a.id === "mac:notes")!.controls.map((c) => c.id)).toEqual(["retry"]);
  // The ticks apply whole, as the page's Save sends them: a box not sent is off (BK04).
  const fields = (form: Form, change: Record<string, string[]> = {}) => ({ ...form.submit.fields, ...Object.fromEntries(form.inputs.map((i) => [i.name, change[i.name] ?? i.value])) });
  const ticked = (await d.post("/backup/ticks", fields(backup.ticks!, { "mac:chats": [] }))).json.page as BackupView;
  expect([ticked.type, ticked.notice?.code]).toEqual(["backup", "done"]);
  expect(ticked.ticks!.inputs.find((i) => i.name === "mac:chats")!.value).toEqual([]);
  expect(ticked.ticks!.inputs.find((i) => i.name === "pi:notes")!.value).toEqual(["on"]);
  // A setting applies with the form's version; a refused value and a save over a newer change say so (BD46 BK06).
  const saved = (await d.post("/backup/settings", fields(backup.settings, { backupDailyKeep: ["30"] }))).json.page as BackupView;
  expect(saved.notice?.code).toBe("done");
  expect(saved.settings.inputs.find((i) => i.name === "backupDailyKeep")!.value).toEqual(["30"]);
  expect(((await d.post("/backup/settings", fields(saved.settings, { backupDailyKeep: ["none"] }))).json.page as BackupView).notice?.code).toBe("invalid");
  expect(((await d.post("/backup/settings", fields(backup.settings))).json.page as BackupView).notice?.code).toBe("stale");
  expect(((await d.post("/backup/now")).json.page as BackupView).notice).toMatchObject({ code: "done", said: line("backupNowAsked") });
  // A read again, a copy picked or not, starts no backup job and reads no archive (BD65).
  const copy = backup.restore.copies[0]!;
  await d.sql`delete from jobs where kind = 'backup'`;
  expect(((await d.get(`/backup?copy=${copy.id}&refresh=1`)).json.page as BackupView).restore.picked).toMatchObject({ copy: copy.id, files: null });
  await d.get("/backup?refresh=1");
  expect((await d.sql`select 1 from jobs where kind = 'backup'`).length).toBe(0);
  // The two-way test bites on Backup too.
  const html = (await d.html("/backup")).html;
  expect(() => sameBothWays(html, { ...backup, destination: { ...backup.destination!, controls: backup.destination!.controls.slice(1) } })).toThrow();
}, SLOW);

test("[BD62][BD57][BK15][BK39][BK40][MA15] a picked copy with its files and chat history answers as data both ways; Show recovery file answers with the file once", async () => {
  const r = await backupRig();
  const d = caller(`http://127.0.0.1:${r.board.port}`);
  expect(await copyNow(r.deps, { manual: true })).toMatchObject({ daily: "ok" });
  const ids = async (archive: string) => Number((await r.h.sql`select id from backup_copies where archive = ${archive} order by id desc limit 1` as { id: number }[])[0]!.id);
  const notes = await ids("notes");
  const chats = await ids("chats");
  for (const path of [`/backup?copy=${notes}`, `/backup?copy=${chats}`, `/backup?copy=${chats}&history=1`]) {
    const html = await d.html(path);
    const api = await d.get(path);
    expect([path, html.status, api.status]).toEqual([path, 200, 200]);
    sameBothWays(html.html, (api.json as { page: unknown }).page);
  }
  const picked = ((await d.get(`/backup?copy=${notes}`)).json.page as BackupView).restore.picked!;
  expect(picked.files!.length).toBeGreaterThan(0);
  expect(picked.files![0]!.control).toMatchObject({ path: "/backup/restore", fields: { copy: [String(notes)] } });
  expect(((await d.get(`/backup?copy=${chats}&history=1`)).json.page as BackupView).restore.picked!.history).toBeDefined();
  // Show recovery file answers with the file and its two keys, marked never to be stored; no read holds it (MA15 BK40).
  const shown = await d.post("/backup/recovery");
  expect(shown.headers.get("cache-control")).toBe("no-store");
  const recovery = (shown.json.page as BackupView).recovery!;
  expect(recovery.text).toBe(readRecovery(r.h.t.home)!);
  expect(recovery.keys.map((k) => k.archive)).toEqual(["notes", "chats"]);
  expect(JSON.stringify((await d.get("/backup")).json)).not.toContain(recovery.keys[0]!.value);
  // A file restored through the API answers with the page and the Board's line (BK15).
  const restored = (await d.post(picked.files![0]!.control.path, picked.files![0]!.control.fields)).json.page as BackupView;
  expect(restored.notice?.said).toBeTruthy();
}, SLOW);
