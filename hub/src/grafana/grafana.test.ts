import type { ChatView } from "../board/api/types.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testBoard } from "../board/test-board.ts";
import { chatHome, type ChatHome } from "../chat/test-chats.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { recordCheck, tables, warnings, type MachineHealth } from "../store/store.ts";
import { household, until } from "../chat/test-lifecycle.ts";
import { said } from "../text/said.ts";
import { doneAll, freePort, onDone, testHome, testPlatform } from "../test-home.ts";
import { rigOf } from "../repair/test-repair.ts";
import { grafanaApi } from "./api.ts";
import { dockerStartup } from "./startup.ts";
import { realRunner, type Runner } from "../runner.ts";
import { inspectOwn, OWN } from "./docker.ts";
import { afterRestore, answerNewVersion, apiOf, dashboardFiles, datasourceSettings, differences, expanded, failingQueries, frontConf, grafanaAt, installGrafana, prepared, rawQueries, syncDashboards, type File, type GrafanaDeps } from "./grafana.ts";
import type { Dashboard } from "./api.ts";
import { mkdirSync, symlinkSync } from "node:fs";
import { installFakeDocker, whileHanging, type FakeDocker, type FakeContainer } from "./test-docker.ts";
import { FakeGrafana } from "./test-grafana.ts";
import { GRAFANA_LOGIN, VIEWS } from "./views.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

const SLOW = 120_000;

interface Rig { h: ChatHome; docker: FakeDocker; fake: FakeGrafana; g: GrafanaDeps; port: number }

const set = (home: { settings: string }, typed: Record<string, string>) => {
  const saved = saveSettings(home.settings, typed, readSettings(home.settings).version);
  if (!saved.ok) throw new Error(saved.line);
};

/** A main machine with the fake Docker in its own bin, a fake Grafana, and Grafana's port one the system gave. */
async function rig(docker: Parameters<typeof installFakeDocker>[2] = {}): Promise<Rig> {
  const h = await chatHome({ telegram: false });
  const d = installFakeDocker(h.t.bin, join(h.t.root, "docker"), docker);
  const fake = new FakeGrafana();
  onDone(async () => fake.stop());
  const port = freePort();
  set(h.t.home, { grafanaPort: String(port) });
  const g: GrafanaDeps = { home: h.t.home, sql: h.sql, clock: h.t.clock, machine: h.t.machine, programs: h.t.programs, tailscale: h.t.tailscale, api: (_b, host, pw) => grafanaApi(fake.url, host, pw) };
  return { h, docker: d, fake, g, port };
}

/** A dashboard file as Grafana gets it: its words from the catalog. */
const ready = (f: File, home: { settings: string }) => prepared(f, readSettings(home.settings).settings, "http://127.0.0.1:1337");
/** Its queries as Grafana sends them, every variable All, over the last 30 days. */
const queriesOf = (d: Dashboard) => rawQueries(d).map((q) => expanded(q, ((d.templating as { list?: never[] }).list ?? []), "all", new Date(Date.now() - 30 * 86_400_000), new Date())!);
/** One panel's query as Grafana sends it, found by the panel's title. */
const queryOf = (d: Dashboard, title: string) => {
  const p = (d.panels as { title: string; targets?: { rawSql: string }[] }[]).find((x) => x.title === title);
  if (!p) throw new Error(`no panel ${title}`);
  return expanded(p.targets![0]!.rawSql, ((d.templating as { list?: never[] }).list ?? []), "all", new Date(Date.now() - 30 * 86_400_000), new Date())!;
};

const queryWarnings = async (r: Rig) => (await warnings(r.h.sql)).filter((w) => w.kind === "grafana-query").map((w) => said(w.what));

async function installed(r: Rig) {
  const i = await installGrafana(r.g);
  if (!i.ok) throw new Error(i.said.join("\n"));
  await syncDashboards(r.g, (await apiOf(r.g, i.at))!);
  return i;
}

test("[GF01] on a main machine without Docker the install offers it and installs it only after a yes; then Grafana runs", async () => {
  let docker: FakeDocker | null = null;
  const t = testHome({ runs: (c) => { if (c.includes("docker") || c.includes("docker.io")) docker = installFakeDocker(t.bin, join(t.root, "docker")); return 0; } });
  expect((await t.install()).code).toBe(0);
  set(t.home, { grafanaPort: String(freePort()) });
  // The test machine's install is a person's at a terminal, so on Linux too the offer is asked (IH24).
  const no = await t.install(["main", "no"], "grafana");
  expect(no.said).toContain(line("grafanaNoDockerCli", { machine: t.machine }));
  expect(no.said).toContain(line("grafanaDockerAsked"));
  expect(t.runner.ran).toEqual([]);
  const yes = await t.install(["main", "yes"], "grafana");
  // On Linux the installed Docker then answers, so nothing privileged starts it (IH34).
  expect(t.runner.ran).toEqual(testPlatform() === "darwin" ? [["brew", "install", "--cask", "docker"]] : [["sudo", "apt-get", "install", "--yes", "docker.io"]]);
  if (testPlatform() === "darwin") expect(existsSync(join(t.fakeHome, "Library/LaunchAgents/imprnt.hub.docker-desktop.plist"))).toBe(true);
  expect(yes.said.some((l) => l.startsWith(`install: Grafana runs on ${t.machine}`))).toBe(true);
  expect(docker!.container(OWN.grafana)?.running).toBe(true);
  expect(docker!.container(OWN.front)?.running).toBe(true);
}, SLOW);

test("[GF01] the Board's onboarding line when Docker is missing has Install, which installs Docker after the press and starts Grafana", async () => {
  const h = await chatHome({ telegram: false });
  set(h.t.home, { grafanaPort: String(freePort()) });
  let docker: FakeDocker | null = null;
  const ran: string[][] = [];
  const runner = { run: async (c: string[]) => { ran.push(c); docker = installFakeDocker(h.t.bin, join(h.t.root, "docker")); return 0; } };
  const r = rigOf(h.t, h.sql);
  h.t.clock.advance(61 * 60_000);
  await r.pass();
  expect((await r.warnings()).filter((w) => w.kind === "grafana-no-docker").map((w) => w.text)).toEqual([line("grafanaNoDocker", { machine: h.t.machine })]);
  const b = await testBoard(h.t, { runner });
  expect((await b.get("/")).text).toContain(line("buttonInstall"));
  expect(ran).toEqual([]);
  const result = await b.post("/grafana/docker", {});
  if (process.platform === "linux") {
    expect(result.text).toContain("Run sudo apt-get install --yes docker.io by hand");
    expect(ran).toEqual([]);
    return;
  }
  expect(ran.length).toBe(1);
  if (process.platform === "darwin") expect(existsSync(join(h.t.fakeHome, "Library/LaunchAgents/imprnt.hub.docker-desktop.plist"))).toBe(true);
  expect(docker!.container(OWN.grafana)?.running).toBe(true);
}, SLOW);

test("[GF23][X35] the Board's Install on a Mac with a Docker Desktop login item the Hub did not make says so in its own line and leaves the item", async () => {
  const h = await chatHome({ telegram: false });
  set(h.t.home, { grafanaPort: String(freePort()) });
  const runner = { run: async () => { installFakeDocker(h.t.bin, join(h.t.root, "docker")); return 0; } };
  const item = join(h.t.programs.home, "Library", "LaunchAgents", "imprnt.hub.docker-desktop.plist");
  mkdirSync(join(item, ".."), { recursive: true });
  writeFileSync(item, "<plist>an earlier release's agent</plist>\n");
  const b = await testBoard(h.t, { runner, platform: "darwin" });
  const pressed = await b.post("/grafana/docker", {});
  expect(pressed.text).toContain(line("repairDockerLoginItem", { Machine: h.t.machine }));
  expect(pressed.text).not.toMatch(lineLike("repairDockerFailed"));
  expect(readFileSync(item, "utf8")).toBe("<plist>an earlier release's agent</plist>\n");
}, SLOW);

test("[GF23][IH37] each Docker command of Grafana's install step has its own time: a network create and a remove that hang end within it", async () => {
  const r = await rig();
  await installed(r);
  set(r.h.t.home, { grafanaMemory: "512" });
  r.docker.change((s) => { s.networks = []; s.networkLabels = {}; s.hangs = ["network create", "rm"]; });
  const step = installGrafana(r.g);
  const moved = await whileHanging(r.docker, r.h.t.clock, step);
  expect((await step).ok).toBe(false);
  expect(moved).toBeLessThanOrEqual(90_000);
}, SLOW);

test("[GF15][GF02][GF05] two containers under the Hub's own names, at most 768 MB and 64 MB; only the front is published, on the Tailscale address, and it refuses any other name; the light theme", async () => {
  const r = await rig();
  const i = await installed(r);
  const runs = r.docker.calls().filter((c) => c[0] === "run");
  expect(runs.length).toBe(2);
  const [grafana, front] = [r.docker.container(OWN.grafana)!, r.docker.container(OWN.front)!];
  expect(grafana.memory).toBe(768 * 1024 * 1024);
  expect(front.memory).toBe(64 * 1024 * 1024);
  expect(grafana.binding).toBeNull();
  expect(front.binding).toEqual({ host: "127.0.0.1", port: r.port });
  expect(runs.flat().filter((a) => a.startsWith("--publish") || /:\d+:80$/.test(a))).toEqual(["--publish", `127.0.0.1:${r.port}:80`]);
  // The front answers its own name only; every other name is closed with no answer (GF02).
  expect(frontConf("127.0.0.1")).toContain("listen 80 default_server;\n  return 444;");
  expect(readFileSync(join(r.h.t.home.root, "grafana", "front.conf"), "utf8")).toContain("server_name 127.0.0.1;");
  // The light theme, in Grafana and in every dashboard (GF05).
  expect(runs.flat()).toContain("GF_USERS_DEFAULT_THEME=light");
  for (const f of dashboardFiles()) expect(f.json.style).toBe("light");
  expect(i.at).toEqual({ address: "127.0.0.1", port: r.port });
  // Run again with nothing different, it changes nothing.
  await installGrafana(r.g);
  expect(r.docker.calls().filter((c) => c[0] === "run").length).toBe(2);
}, SLOW);

test("[GF16] next to a Grafana the Hub did not start, its own runs on the next free port, one line says so, and the other is never stopped, changed or read", async () => {
  const other = { name: "grafana", image: "grafana/grafana:10.4.2", labels: {}, running: true, memory: 0, binding: null };
  const r = await rig({ containers: [other] });
  // Another program holds the port set.
  const held = Bun.serve({ hostname: "127.0.0.1", port: r.port, fetch: () => new Response("") });
  onDone(async () => { held.stop(true); });
  const i = await installGrafana(r.g);
  expect(i.ok).toBe(true);
  if (!i.ok) return;
  expect(i.at.port).toBeGreaterThan(r.port);
  expect(i.said as string[]).toContain(line("grafanaNextPort", { machine: r.h.t.machine, portNumber: i.at.port }));
  expect(r.docker.container("grafana")).toEqual(other);
  expect(r.docker.calls().filter((c) => c.includes("grafana"))).toEqual([]);
  // The Board frames the port it got.
  const b = await testBoard(r.h.t);
  expect((await b.get("/")).html).toContain(`http://127.0.0.1:${i.at.port}/d/imprnt-hub-today?theme=light`);
}, SLOW);

test("[GF03][GF14] Grafana's own login reads every table with household data, but never a login in progress or people's tool tokens, and writes nothing", async () => {
  const r = await rig();
  await installed(r);
  const reader = connect(r.h.t.home, GRAFANA_LOGIN, undefined, 1);
  onDone(() => reader.close({ timeout: 0 }));
  const reads = async (q: string) => { try { await reader.unsafe(q); return true; } catch { return false; } };
  for (const table of ["messages", "chats", "people", "turns", ...VIEWS]) expect([table, await reads(`select count(*) from ${table}`)]).toEqual([table, true]);
  for (const table of ["plan_logins", "tool_logins", "tool_signins", "login_verifiers", "machines"]) expect([table, await reads(`select count(*) from ${table}`)]).toEqual([table, false]);
  expect(await reads("delete from messages")).toBe(false);
}, SLOW);

test("[GF09] the Board frames Grafana on Status, a chat's page, a provider's page and the Dashboards page; without Grafana, no frame and no link", async () => {
  const r = await rig();
  const p = await r.h.person("Mara Lind", { discord: "111" });
  const before = await testBoard(r.h.t);
  expect((await before.get("/")).html).not.toContain("<iframe");
  expect((await before.get("/")).html).not.toContain(`href="/dashboards"`);
  await installed(r);
  const at = `http://127.0.0.1:${r.port}`;
  expect((await before.get("/")).html).toContain(`${at}/d/imprnt-hub-today?theme=light&amp;kiosk`);
  expect((await before.get(`/chats/${p.discord!.id}`)).html).toContain(`${at}/d/imprnt-hub-answer-speed?theme=light&amp;var-chat=${encodeURIComponent("General · Mara Lind")}`);
  // A chat's cost, over the Spend period and over its whole life, opens Spending narrowed to the chat and to that time (BD58).
  const facts = (JSON.parse((await before.get(`/api/v1/chats/${p.discord!.id}`)).html).page as ChatView).overview.facts;
  const spending = `${at}/d/imprnt-hub-spending?theme=light&var-chat=${encodeURIComponent("General · Mara Lind")}`;
  expect(facts.find((f) => f.id === "cost")!.link).toMatchObject({ path: `${spending}&from=now-7d&to=now`, browser: true });
  expect(facts.find((f) => f.id === "costTotal")!.link!.path).toMatch(new RegExp(`^${spending.replace(/[.?*+^$()[\]{}|\\]/g, "\\$&")}&from=\\d+&to=now$`));
  // A provider's page frames Spending narrowed to that provider, never the whole household's.
  expect((await before.get("/providers/claude-code")).html).toContain(`${at}/d/imprnt-hub-spending?theme=light&amp;var-provider=claude-code`);
  const dash = await before.get("/dashboards");
  expect(dash.status).toBe(200);
  expect(dash.html.match(/<iframe/g)?.length).toBe(dashboardFiles().length);
}, SLOW);

test("[GF04][GF22] a dashboard somebody changed is never written over; a new version of it is asked once on the Board, and Yes keeps theirs as a copy and installs the new one", async () => {
  const r = await rig();
  await installed(r);
  expect([...r.fake.dashboards.keys()].sort()).toEqual(dashboardFiles().map((f) => f.uid).sort());
  // A dashboard somebody made is never touched.
  r.fake.dashboards.set("mine", { uid: "mine", title: "Mine", version: 1 });
  r.fake.edit("imprnt-hub-today", (d) => { d.description = "Our own"; });
  const files = dashboardFiles().map((f) => (f.uid === "imprnt-hub-today" ? { ...f, hash: "newer", json: { ...f.json, description: "New today" } } : f));
  const api = (await apiOf(r.g, grafanaAt(r.h.t.home)!))!;
  const writes = r.fake.writes.length;
  await syncDashboards(r.g, api, files);
  await syncDashboards(r.g, api, files);
  expect(r.fake.writes.length).toBe(writes);
  expect(r.fake.dashboards.get("imprnt-hub-today")!.description).toBe("Our own");
  expect(r.fake.dashboards.get("mine")).toEqual({ uid: "mine", title: "Mine", version: 1 });
  const b = await testBoard(r.h.t, { grafana: { api: r.g.api! } });
  const status = await b.get("/");
  expect(status.text.split("This update includes a new Today dashboard.").length).toBe(2);
  expect(status.text).toContain(`Keep yours as "Today (yours)" and install the new one?`);
  // A press on an older version's question approves nothing (AP07).
  expect(await answerNewVersion(r.g, api, "imprnt-hub-today", "older", true, files)).toBe(false);
  expect(await answerNewVersion(r.g, api, "imprnt-hub-today", "newer", true, files)).toBe(true);
  // The first press is final: a second one does nothing.
  expect(await answerNewVersion(r.g, api, "imprnt-hub-today", "newer", true, files)).toBe(false);
  expect(r.fake.dashboards.get("imprnt-hub-today-yours")!.title).toBe("Today (yours)");
  expect(r.fake.dashboards.get("imprnt-hub-today-yours")!.description).toBe("Our own");
  expect(r.fake.dashboards.get("imprnt-hub-today")!.description).toBe("New today");
  expect((await b.get("/")).text).not.toContain("This update includes a new Today dashboard.");
  // Changed again and a newer version again: that copy is one of its own, and the first copy stays as it was.
  r.fake.edit("imprnt-hub-today", (d) => { d.description = "Ours again"; });
  const third = dashboardFiles().map((f) => (f.uid === "imprnt-hub-today" ? { ...f, hash: "newest", json: { ...f.json, description: "Newest today" } } : f));
  await syncDashboards(r.g, api, third);
  expect(await answerNewVersion(r.g, api, "imprnt-hub-today", "newest", true, third)).toBe(true);
  expect(r.fake.dashboards.get("imprnt-hub-today-yours")!.description).toBe("Our own");
  const copies = [...r.fake.dashboards.values()].filter((d) => d.uid.startsWith("imprnt-hub-today-yours"));
  expect(copies.length).toBe(2);
  expect(new Set(copies.map((d) => d.title)).size).toBe(2);
  expect(r.fake.dashboards.get("imprnt-hub-today")!.description).toBe("Newest today");
  // The Hub never writes with overwrite (GF04).
  expect(r.fake.writes.every((w) => !w.overwrite)).toBe(true);
  // No: asked once, never again for that version.
  r.fake.edit("imprnt-hub-spending", (d) => { d.description = "Ours"; });
  const again = dashboardFiles().map((f) => (f.uid === "imprnt-hub-spending" ? { ...f, hash: "newer2" } : f));
  await syncDashboards(r.g, api, again);
  expect(await answerNewVersion(r.g, api, "imprnt-hub-spending", "newer2", false, again)).toBe(true);
  await syncDashboards(r.g, api, again);
  expect((await b.get("/")).text).not.toContain("This update includes a new Spending dashboard.");
  expect(r.fake.dashboards.get("imprnt-hub-spending")!.description).toBe("Ours");
}, SLOW);

/** A person's message with its stamps, as the platform and the Hub wrote them. */
async function message(h: ChatHome, chat: number, person: number, sent: string, received: string, delivered: string | null, id: string): Promise<number> {
  const at = (s: string, plus: number) => new Date(new Date(s).getTime() + plus);
  const rows = await h.sql`insert into messages (chat, platform_id, person, text, sent_at, received_at, acked_at, started_at, answered_at, delivered_at, answer, outcome)
    values (${chat}, ${id}, ${person}, 'hi', ${new Date(sent)}, ${new Date(received)}, ${at(received, 1000)}, ${at(received, 2000)},
            ${delivered ? at(delivered, -1000) : null}, ${delivered ? new Date(delivered) : null}, ${delivered ? "hello" : null}, ${delivered ? "answered" : null}) returning id` as { id: number }[];
  return Number(rows[0]!.id);
}

test("[GF06][GF08][GF10] sixteen dashboards, each saying at its top what it shows and whether it is narrowed, each panel with a description; Hub health shows memory, swap, load, CPU, temperature, free disk and running agents", async () => {
  const files = dashboardFiles();
  expect(files.map((f) => f.title).sort()).toEqual([line("gfApproveTitle"), line("gfRepairTitle"), line("gfQueueTitle"), line("gfLogTitle"), line("gfDeliverTitle"), line("gfEngineTitle"), line("gfHarvestTitle"), line("gfHealthTitle"),
    line("gfSpeedTitle"), line("gfSetupTitle"), line("gfSpendTitle"), line("gfPlansTitle"), line("gfTodayTitle"), line("gfSyncTitle"), line("gfWarnTitle"), line("gfWorkTitle")].sort());
  const home = testHome().home;
  for (const raw of files) {
    const f = { ...raw, json: ready(raw, home) };
    const panels = f.json.panels as { type: string; description?: string; gridPos: { y: number }; options?: { content?: string } }[];
    expect(String(f.json.description).length).toBeGreaterThan(20);
    const top = panels.find((p) => p.gridPos.y === 0)!;
    expect(top.type).toBe("text");
    expect(top.options!.content).toContain(String(f.json.description));
    // Narrowed to one chat or machine, the top says so (GF08).
    expect(top.options!.content).toMatch(/Showing (chat|machine) \*\*\$\{(chat|machine):text\}\*\*/);
    for (const p of panels) expect((p.description ?? "").length).toBeGreaterThan(10);
  }
  // Hub health's numbers are what each machine measured, and its running agents are the jobs holding an engine (GF10).
  const r = await rig();
  const health = ready(files.find((f) => f.title === line("gfHealthTitle"))!, r.h.t.home);
  // Two readings over time: the chart shows both, the newest last.
  await r.h.sql`delete from health_samples`;
  await r.h.sql`insert into health_samples (machine, at, health) values (${r.h.t.machine}, now() - interval '1 hour', ${{ memoryUsedGb: 1, cpuPercent: 10 }})`;
  const p = await r.h.person("Mara Lind", { discord: "111" });
  // A kept-running session and the turn running in it share one engine process; a worker has its own; jobs with no
  // engine process are none.
  const chat = Number(p.discord!.id);
  for (const [kind, pid, engine] of [["session", 4001, "claude-code"], ["turn", 4001, "claude-code"], ["worker", 4002, "codex"], ["files", null, null], ["zone", null, null]] as const) {
    await r.h.sql`insert into jobs (chat, kind, label, machine, started_at, pid, engine) values (${chat}, ${kind}, 'x', ${r.h.t.machine}, now(), ${pid}, ${engine})`;
  }
  await r.h.sql`insert into health_samples (machine, at, health) values (${r.h.t.machine}, now() - interval '1 minute', ${{ memoryUsedGb: 3.5, memoryFreeGb: 4.5, memoryTotalGb: 8, swapUsedGb: 0.7, load: 1.25, cpuPercent: 42.5, temperature: null, diskFreeGb: 12 }})`;
  // The chart holds both readings, oldest first; the table holds the last one.
  const cpu = await r.h.sql.unsafe(queryOf(health, "CPU")) as Record<string, unknown>[];
  expect(cpu.filter((x) => x.metric === r.h.t.machine).map((x) => x["CPU (%)"])).toEqual([10, 42.5]);
  const rows = await r.h.sql.unsafe(queryOf(health, line("gfHealthMachines"))) as Record<string, unknown>[];
  expect(rows.filter((x) => x.Machine === r.h.t.machine)).toHaveLength(1);
  const row = rows.find((x) => x.Machine === r.h.t.machine)!;
  expect([row[line("gfColMemoryUsedGB")], row[line("gfColSwapUsedGB")], row.Load, row["CPU (%)"], row[line("gfColTemperatureC")], row[line("gfColFreeDiskGB")], row[line("gfColRunningAgents")]]).toEqual([3.5, 0.7, 1.25, 42.5, null, 12, 2]);
  // A temperature no one could read shows as not measured, never as a number.
  expect(JSON.stringify(health)).toContain('"noValue","value":"not measured"');
  // CPU is measured from the cores' own times between two readings, not the load.
  const { readHealth } = await import("../machine.ts");
  let busy = 0, idle = 1000;
  const gauges = { cpus: () => [{ model: "", speed: 0, times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }], swap: () => 1.5, temperature: () => 61 };
  await readHealth(r.h.t.home.root, gauges);
  busy = 250; idle = 1750;
  const h = await readHealth(r.h.t.home.root, gauges);
  expect([h.cpuPercent, h.swapUsedGb, h.temperature]).toEqual([25, 1.5, 61]);
}, SLOW);

test("[GF06] a day on a chart starts at midnight in the household's time zone: a message sent at 23:30 there counts on that day", async () => {
  const r = await rig();
  const p = await r.h.person("Mara Lind", { discord: "111" });
  set(r.h.t.home, { timeZone: "Pacific/Honolulu" });
  const { keepZone } = await import("./grafana.ts");
  await keepZone(r.h.sql, readSettings(r.h.t.home.settings).settings);
  // 23:30 on 30 November in Honolulu is 09:30 on 1 December in UTC.
  await message(r.h, Number(p.discord!.id), p.id, "2026-12-01T09:30:00Z", "2026-12-01T09:30:01Z", "2026-12-01T09:30:20Z", "late");
  const rows = await r.h.sql`select day::text as day from hub_v1_answers` as { day: string }[];
  expect(rows).toEqual([{ day: "2026-11-30" }]);
}, SLOW);

test("[GF07][GF11][GF13] every table and drop-down shows names, never ids; answer times count from when the person sent the message, typical, p95 and p99, the time to reach the Hub apart; old numbers still count", async () => {
  const r = await rig();
  const p = await r.h.person("Mara Lind", { discord: "111" });
  const chat = Number(p.discord!.id);
  const now = Date.now();
  const iso = (ms: number) => new Date(now + ms).toISOString();
  // Sent while the main machine was off: it reached the Hub an hour later, and was answered 30 seconds after that.
  await message(r.h, chat, p.id, iso(-2 * 3_600_000), iso(-3_600_000), iso(-3_600_000 + 30_000), "off");
  await message(r.h, chat, p.id, iso(-600_000), iso(-599_000), iso(-580_000), "on");
  // Three years old: until the household says so, every number counts (GF13).
  await message(r.h, chat, p.id, iso(-3 * 365 * 86_400_000), iso(-3 * 365 * 86_400_000 + 1000), iso(-3 * 365 * 86_400_000 + 9000), "old");
  expect((await r.h.sql`select count(*)::int as n from hub_v1_answers` as { n: number }[])[0]!.n).toBe(3);
  const speed = ready(dashboardFiles().find((f) => f.title === line("gfSpeedTitle"))!, r.h.t.home);
  const [perChat, perPerson] = [queryOf(speed, "By chat"), queryOf(speed, line("gfSpeedPerPerson"))];
  // Two answers in range, sent 1 hour and 10 minutes ago: ack 1 s, start 2 s and delivered 3630 s and 20 s from sending.
  const c = (await r.h.sql.unsafe(perChat!) as Record<string, number>[])[0]!;
  expect(c.Chat).toBe("General · Mara Lind" as never);
  const pc = (p: number, a: number, b: number) => a + (b - a) * p;
  const rounded = (x: number) => Math.round(x * 10) / 10;
  expect(rounded(c[line("gfColDeliveredTypicalInSeconds")]!)).toBe(rounded(pc(0.5, 20, 3630)));
  expect(rounded(c[line("gfColDeliveredP95InSeconds")]!)).toBe(rounded(pc(0.95, 20, 3630)));
  expect(rounded(c[line("gfColDeliveredP99InSeconds")]!)).toBe(rounded(pc(0.99, 20, 3630)));
  for (const k of [line("gfColAckTypicalInSeconds"), line("gfColAckP95InSeconds"), line("gfColAckP99InSeconds"), line("gfColStartTypicalInSeconds"), line("gfColStartP95InSeconds"), line("gfColStartP99InSeconds")]) expect([k, typeof c[k]]).toEqual([k, "number"]);
  expect(rounded(c[line("gfColToReachTheHubTypicalInSeconds")]!)).toBe(rounded(pc(0.5, 1, 3600)));
  const off = (await r.h.sql`select to_hub_s, to_delivered_s from hub_v1_answers where board_path = ${`/messages/${(await r.h.message("off")).id}`}` as { to_hub_s: number; to_delivered_s: number }[])[0]!;
  expect(Math.round(off.to_hub_s)).toBe(3600);
  expect(Math.round(off.to_delivered_s)).toBe(3630);
  const person = (await r.h.sql.unsafe(perPerson!) as Record<string, unknown>[])[0]!;
  expect(person.Person).toBe("Mara Lind");
  expect(Object.keys(person)).toEqual(expect.arrayContaining([line("gfColAckTypicalInSeconds"), line("gfColAckP95InSeconds"), line("gfColAckP99InSeconds"), line("gfColStartP99InSeconds"), line("gfColDeliveredP99InSeconds")]));
  // Names, never ids: no column a dashboard shows is an id, and every drop-down lists names.
  for (const f of dashboardFiles()) {
    for (const q of queriesOf(ready(f, r.h.t.home))) {
      const rows = await r.h.sql.unsafe(q) as Record<string, unknown>[];
      for (const row of rows) for (const k of Object.keys(row)) expect(k).not.toMatch(/(^|_)id$/);
    }
  }
  // Nor does any fixed view a dashboard may read hold one.
  for (const view of VIEWS) {
    const cols = await r.h.sql`select column_name from information_schema.columns where table_name = ${view}` as { column_name: string }[];
    expect(cols.map((c) => c.column_name).filter((c) => /(^|_)id$/.test(c))).toEqual([]);
  }
  const chats = await r.h.sql.unsafe("select distinct chat from hub_v1_answers order by 1") as { chat: string }[];
  expect(chats.map((x) => x.chat)).toEqual(["General · Mara Lind"]);
}, SLOW);

test("[GF12][GF18][GF19] a slow answer opens its message on the Board with one click, however old; history moved to the backups keeps its numbers for the Keep chart history for, and its link says the date it moved", async () => {
  const r = await rig();
  const p = await r.h.person("Mara Lind", { discord: "111" });
  const chat = Number(p.discord!.id);
  const now = Date.now();
  const id = await message(r.h, chat, p.id, new Date(now - 86_400_000).toISOString(), new Date(now - 86_400_000 + 1000).toISOString(), new Date(now - 86_400_000 + 600_000).toISOString(), "slow");
  // Older than the chat page's first page: many messages after it.
  for (let i = 0; i < 60; i++) await message(r.h, chat, p.id, new Date(now - 3_600_000 + i * 10_000).toISOString(), new Date(now - 3_600_000 + i * 10_000 + 500).toISOString(), new Date(now - 3_600_000 + i * 10_000 + 6000).toISOString(), `later-${i}`);
  const speed = dashboardFiles().find((f) => f.title === line("gfSpeedTitle"))!;
  expect(JSON.stringify(speed.json)).toContain('"url":"__HUB_BOARD__${__data.fields.board_path}","targetBlank":true');
  const b = await testBoard(r.h.t);
  const open = await fetch(`http://127.0.0.1:${b.port}/messages/${id}`, { redirect: "manual", headers: { host: `127.0.0.1:${b.port}` } });
  expect(open.status).toBe(303);
  const to = open.headers.get("location")!;
  expect(to).toBe(`/chats/${chat}?before=${id + 1}#message-${id}`);
  expect((await b.get(to.split("#")[0]!)).html).toContain(`id="message-${id}"`);
  // Moved to the backups, as X25's move leaves it: the text goes, the numbers stay.
  await r.h.sql`update messages set text = '', answer = null, moved_at = ${r.h.t.clock.now()} where id = ${id}`;
  await r.h.sql`update chats set history_moved_at = ${r.h.t.clock.now()} where id = ${chat}`;
  await r.h.sql`insert into turns (at, preset_id, engine, model, input_tokens, output_tokens, chat, ended) values (${new Date(r.h.t.clock.now().getTime() - 86_400_000)}, 'x', 'claude-code', 'm', 10, 20, ${chat}, 'answered')`;
  expect((await r.h.sql`select round(to_delivered_s)::int as s from hub_v1_answers where board_path = ${`/messages/${id}`}` as { s: number }[])).toEqual([{ s: 600 }]);
  expect((await r.h.sql`select count(*)::int as n from hub_v1_turns` as { n: number }[])[0]!.n).toBe(1);
  expect((await b.get(`/messages/${id}`)).text).toContain(line("grafanaMoved", { date: "2026-11-30 09:00" }));
  // After the Keep chart history for setting both its answer's and its turns' numbers leave the charts, by the one boundary.
  set(r.h.t.home, { chartHistory: "1" });
  await r.h.sql`update messages set moved_at = now() - interval '2 years' where id = ${id}`;
  await r.h.sql`update chats set history_moved_at = now() - interval '2 years' where id = ${chat}`;
  await r.h.sql`update turns set at = now() - interval '3 years'`;
  await r.h.sql`insert into chart_history_moves (chat, moved_at) values (${chat}, now() - interval '2 years')`;
  await (await import("./grafana.ts")).keepZone(r.h.sql, readSettings(r.h.t.home.settings).settings);
  expect((await r.h.sql`select count(*)::int as n from hub_v1_answers where board_path = ${`/messages/${id}`}` as { n: number }[])[0]!.n).toBe(0);
  expect((await r.h.sql`select count(*)::int as n from hub_v1_turns` as { n: number }[])[0]!.n).toBe(0);
  // The next check keeps the write-once numeric record even after the views leave it out.
  const repair = rigOf(r.h.t, r.h.sql);
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect((await r.h.sql`select count(*)::int as n from turns` as { n: number }[])[0]!.n).toBe(1);
}, SLOW);

/** A household with a little of everything the dashboards chart, a few hours old. */
async function seeded(r: Rig) {
  const p = await r.h.person("Mara Lind", { discord: "111" });
  const chat = Number(p.discord!.id), m = r.h.t.machine, sql = r.h.sql;
  // Put the household at noon so the last ten hours belong to Today even around UTC midnight.
  await sql`update hub_zone set zone = 'UTC' || (extract(hour from now() at time zone 'UTC')::int - 12)`;
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000);
  const iso = (h: number) => ago(h).toISOString();
  const answered = await message(r.h, chat, p.id, iso(3), iso(3), iso(2.9), "seed-1");
  await message(r.h, chat, p.id, iso(2), iso(2), iso(1.99), "seed-2");
  await message(r.h, chat, p.id, iso(1), iso(1), null, "seed-3");
  await sql`update messages set text = 'private words of the person' where platform_id like 'seed-%'`;
  await sql`update chats set compact_failed_at = ${ago(2)} where id = ${chat}`;
  const preset = { engine: "claude-code", model: "opus", pays: "plan", description: "Opus plan" };
  const events = [{ kind: "tokens", input: 10, output: 5, cached: 90, context: 1200 }, { kind: "tool", id: "1", name: "shell", input: { command: "private command" } },
    { kind: "toolEnd", id: "1" }, { kind: "window", window: { name: "five_hour", used: null, resets: {}, rejected: true } }];
  await sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, events, decided)
    values ('seed', ${answered}, ${chat}, ${m}, ${ago(2.95)}, ${preset}, 'p1', 'opus', ${events}, 'answered')`;
  const [council] = await sql`insert into councils (chat, asker, label, question, started_at, checkpoint_at, state, round, done_at)
    values (${chat}, ${p.id}, 'Which flat', 'Which flat to take', ${ago(4)}, ${ago(4)}, 'done', 1, ${ago(3.5)}) returning id`;
  const [worker] = await sql`insert into workers (chat, name, task, preset, model, machine, asked_at, started_at, ended_at, state, asker, council, fell_back)
    values (${chat}, 'seed-deer', 'look', 'p1', 'opus', ${m}, ${ago(4)}, ${ago(3.9)}, ${ago(3.6)}, 'done', ${p.id}, ${council.id}, true) returning id`;
  await sql`insert into council_answers (council, seat, round, revision, text, at) values (${council.id}, ${worker.id}, 1, 1, 'answer', ${ago(3.7)})`;
  await sql`insert into turns (at, preset_id, engine, model, reported_model, input_tokens, output_tokens, cached_tokens, cost, ended, chat, message, provider, pays, worker) values
    (${ago(2.9)}, 'p1', 'claude-code', 'opus', 'claude-opus', 10, 5, 90, 0.5, 'answered', ${chat}, ${answered}, 'claude-code', 'plan', null),
    (${ago(1.99)}, 'p2', 'opencode', 'flash', 'openrouter/flash', 20, 4, 0, 0.01, 'answered', ${chat}, null, 'key:openrouter', 'key', null),
    (${ago(3.6)}, 'p1', 'claude-code', 'opus', 'claude-opus', 30, 6, 0, 0.2, 'answered', ${chat}, null, 'claude-code', 'plan', ${worker.id}),
    (${ago(0.5)}, 'p2', 'opencode', 'flash', null, null, null, null, null, 'stopped', ${chat}, null, 'key:openrouter', 'key', null)`;
  for (const [kind, h, stopped, held] of [["harvest", 5, 4.9, null], ["handover", 4, 3.99, null], ["repair", 3, 2.99, null], ["engine-check", 3, 2.999, null], ["backup", 2, 1.99, null], ["session", 1, null, "memory"]] as const)
    await sql`insert into jobs (chat, kind, label, machine, started_at, stopped_at, held_by, engine) values (${chat}, ${kind}, ${"the " + kind}, ${m}, ${ago(h)}, ${stopped === null ? null : ago(stopped)}, ${held}, ${kind === "session" ? "claude-code" : null})`;
  await sql`insert into posts (chat, kind, text, stored_at, delivered_at, next_try_at, tries, cause, own_answer) values
    (${chat}, 'answer', 'hello', ${ago(2.9)}, ${ago(2.89)}, now(), 0, null, true), (${chat}, 'lineHandover', 'A fresh session took over.', ${ago(4)}, ${ago(3.99)}, now(), 1, 'busy', false),
    (${chat}, 'lineNoAnswer', 'No answer this time.', ${ago(1)}, null, now(), 3, '400 Invalid Form Body', false)`;
  await sql`insert into questions (chat, person, kind, shows, buttons, asked_at, state) values
    (${chat}, ${p.id}, 'zone-undo', 'x', '[{"role":"approve"}]', ${ago(5)}, 'open'),
    (${chat}, ${p.id}, 'compacted', 'x', '[{"role":"look"}]', ${ago(5)}, 'open'),
    (${chat}, ${p.id}, 'plugin-progress', 'x', '[]', ${ago(5)}, 'open'),
    (${chat}, ${p.id}, 'compact-first', 'x', '[{"role":"choice"}]', ${ago(5)}, 'open')`;
  await sql`insert into questions (chat, person, kind, shows, buttons, asked_at, state, decided_at, by_person) values (${chat}, ${p.id}, 'new-chat', 'x', '[]', ${ago(5)}, 'approved', ${ago(4.5)}, ${p.id})`;
  await sql`insert into requests (chat, kind, person, args, asked_at, state, done_at) values
    (${chat}, 'change', ${p.id}, ${{ preset: "p1", harvest: true }}, ${ago(6)}, 'done', ${ago(5.9)}), (${chat}, 'compact', ${p.id}, ${{}}, ${ago(3)}, 'done', ${ago(2.9)})`;
  const late = { key: "historyRaised", slots: { what: { key: "grafanaMoved", slots: { date: "today" } } } };
  await sql`insert into history (at, level, what) values (${ago(5)}, 'warning', ${late}), (${ago(4)}, 'info', ${{ ...late, key: "historyGone" }}),
    (${ago(3)}, 'info', ${{ key: "grafanaMoved", slots: { date: "today" } }})`;
  await sql`insert into history (at, level, what) values (${ago(2)}, 'info', ${{ key: "repairWorked", slots: { time: "now", repair: "start the Board", problem: "stopped" } }})`;
  await sql`insert into warnings (key, machine, kind, what, todo, facts, raised_at, checked_at) values ('seed', ${m}, 'seed', ${{ key: "grafanaMoved", slots: { date: "today" } }}, ${{ key: "grafanaMoved" }}, '[]', ${ago(1)}, now())`;
  await sql`insert into checks (machine, started_at, ended_at, warnings) values (${m}, ${ago(1)}, ${ago(0.99)}, 1)`;
  for (const h of [2, 1]) await sql`insert into health_samples (machine, at, health) values (${m}, ${ago(h)}, ${{ memoryUsedGb: 3, memoryFreeGb: 5, memoryTotalGb: 8, swapUsedGb: 0.5, load: 1, cpuPercent: 20 + h, temperature: 50, diskFreeGb: 40 + h, diskUsedGb: 60 - h, diskTotalGb: 100, chatsLoaded: 2 }}) on conflict do nothing`;
  for (const [kind, c] of [["chat", chat], ["other", null], ["total", null]] as const) await sql`insert into memory_samples (machine, at, kind, chat, engine, bytes) values (${m}, ${ago(1)}, ${kind}, ${c}, ${c ? "claude-code" : null}, 1000000000)`;
  await sql`insert into sync_requests (machine, copy, started_at, done_at, result) values (${m}, ${`vault:${p.id}`}, ${ago(1)}, ${ago(0.99)}, ${{ sent: 2, taken: 1, failed: [], unsynced: 0 }})`;
  await sql`insert into sync_copies (machine, copy, ok, last_ok_at) values (${m}, ${`vault:${p.id}`}, true, ${ago(0.99)}) on conflict do nothing`;
  await sql`insert into repair_days (machine, kind, part, day, n, part_name, repair) values (${m}, 'part-stopped', 'board', (now() at time zone (select zone from hub_zone))::date, 5, 'the Board', 'start the Board')`;
  await sql`insert into repairs (machine, kind, part, tries, next_at, last_error) values (${m}, 'core-rules', '1', '{}', ${ago(-1)}, 'not yet')`;
  const [file] = await sql`insert into files (message, ref, kind, name, came_at, saved_at, size) values (${answered}, 'r', 'voice', 'v.ogg', ${ago(3)}, ${ago(2.99)}, 500000) returning id`;
  await sql`insert into voices (file, state, next_try_at, transcribed_at) values (${file.id}, 'done', now(), ${ago(2.98)})`;
  const [dest] = await sql`insert into backup_destinations (remote, name, state, picked_at) values ('r', 'The cloud', 'in-use', ${ago(10)}) returning id`;
  await sql`insert into backup_copies (destination, machine, archive, kind, run, made_at, ref, size) values (${dest.id}, ${m}, 'a', 'notes', 'r1', ${ago(2)}, 'ref', 2000000000)`;
  await sql`insert into backup_checks (destination, archive, at, ok) values (${dest.id}, 'a', ${ago(1.5)}, true)`;
  await sql`insert into backup_requests (machine, asked_at, started_at, done_at, ok, manual) values (${m}, ${ago(2.1)}, ${ago(2.05)}, ${ago(2)}, true, false)`;
  await sql`insert into settings_versions (version, body, at) values ('v-seed', '{}', ${ago(6)})`;
  await sql`insert into updates (machine, asked_at, state, version, before_version, ended_at) values (${m}, ${ago(7)}, 'done', '0.3.0', '0.2.0', ${ago(6.9)})`;
  await sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 40, ${ago(-2)}, ${ago(0.1)}) on conflict do nothing`;
  await sql`insert into engine_programs (machine, engine, version) values (${m}, 'claude-code', '2.1.0') on conflict do nothing`;
  await sql`insert into in_touch (machine, at) values (${m}, now()) on conflict (machine) do update set at = excluded.at`;
}

test("[GF10][GF24][GF25][GF26][GF27][GF28][GF29][GF30][GF31][GF32][GF33][GF34][GF35][GF36][GF37][GF38][GF39] every chart of every dashboard shows the household's data, its marks too, and the chat log shows a message by its length and a tool by its name, never their words", async () => {
  const r = await rig();
  await seeded(r);
  expect(await r.h.sql`select kind from hub_v1_questions where state = 'open'`).toEqual([{ kind: "compact-first" }]);
  const empty: string[] = [];
  for (const f of dashboardFiles()) {
    const d = ready(f, r.h.t.home);
    const titles = [...(d.panels as { title: string; targets?: unknown[] }[]).flatMap((p) => (p.targets ?? []).map(() => p.title)),
      ...((d.annotations as { list: { name: string }[] }).list.map((a) => a.name)), ...(d.templating as { list: { type: string; name: string }[] }).list.filter((v) => v.type === "query").map((v) => v.name)];
    const queries = queriesOf(d);
    expect([f.uid, queries.length]).toEqual([f.uid, titles.length]);
    // The search box is empty, as a dashboard opens.
    for (const [i, q] of queries.entries()) if ((await r.h.sql.unsafe(q.replace("'%' || 'all' || '%'", "'%%'"))).length === 0) empty.push(`${f.title}: ${titles[i]}`);
  }
  expect(empty).toEqual([]);
  // Every chart over time can show when a setup changed, the settings were saved, a warning was raised and the Hub updated.
  expect((await r.h.sql`select kind from hub_v1_annotations group by kind order by kind`).map((x: { kind: string }) => x.kind)).toEqual(["settings", "setup", "update", "warning"]);
  const log = (await r.h.sql`select line from hub_v1_chat_log`).map((x: { line: string }) => x.line);
  expect(log).toContain(line("gfLogWrote", { person: "Mara Lind", size: "27" }));
  expect(log.some((l: string) => l.includes(line("gfLogTools", { tools: "shell 1" })))).toBe(true);
  expect(log.filter((l: string) => l.includes("private"))).toEqual([]);
  // An unanswered message waits until now, so it counts as slow, never as missing.
  const slow = await r.h.sql.unsafe(queryOf(ready(dashboardFiles().find((f) => f.uid === "imprnt-hub-answer-speed")!, r.h.t.home), line("gfSpeedSlowest"))) as Record<string, unknown>[];
  expect(slow[0]!.Status).toBe("waiting");
}, SLOW);

/** Each fixed view's columns, as this version keeps them: a later version may only add at the end (GF20). */
const SHAPES: Record<string, string[]> = {
  hub_v1_answers: ["chat", "person", "machine", "sent_at", "received_at", "acked_at", "started_at", "delivered_at", "day", "to_hub_s", "to_ack_s", "to_start_s", "to_delivered_s", "board_path", "moved_at"],
  hub_v1_zone: ["zone", "today", "chart_years"],
  hub_v1_turns: ["chat", "person", "engine", "model", "day", "at", "input_tokens", "output_tokens", "cached_tokens", "cost", "ended", "machine"],
  hub_v1_machine_health: ["machine", "at", "memory_used_gb", "memory_free_gb", "memory_total_gb", "swap_used_gb", "load", "cpu_percent", "temperature", "disk_free_gb", "agents"],
};

test("[GF20] Grafana reads the household's data only through fixed views, which keep their shape", async () => {
  const r = await rig();
  for (const [view, columns] of Object.entries(SHAPES)) {
    const got = await r.h.sql`select column_name from information_schema.columns where table_name = ${view} order by ordinal_position` as { column_name: string }[];
    expect(got.map((c) => c.column_name).slice(0, columns.length)).toEqual(columns);
  }
  // No dashboard reads a table of the Hub's itself.
  for (const f of dashboardFiles()) {
    for (const q of rawQueries(f.json)) {
      const read = [...q.matchAll(/\b(?:from|join)\s+([a-z_0-9]+)/gi)].map((m) => m[1]!);
      for (const t of read) expect(VIEWS.includes(t)).toBe(true);
      expect(tables().filter((t) => read.includes(t))).toEqual([]);
    }
  }
}, SLOW);

releaseTest("[GF21] after an update each dashboard's queries run once, as Grafana runs them: every variable and macro expanded, nested panels too, as Grafana's read-only login; one that fails is one warning with Fix with an agent, which clears once fixed", async () => {
  const r = await rig();
  let version = "0.4.0";
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api!, version: () => version } });
  r.g.version = () => version;
  await installed(r);
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  // Every query of the Hub's own dashboards runs, with All and with a named chat, as the reader.
  const reader = connect(r.h.t.home, GRAFANA_LOGIN, undefined, 1);
  onDone(() => reader.close({ timeout: 0 }));
  for (const f of dashboardFiles()) expect([f.uid, await failingQueries(reader, ready(f, r.h.t.home), new Date())]).toEqual([f.uid, 0]);
  // A named value is quoted as Grafana quotes it: with All handled, a chat's name narrows and never breaks the SQL.
  const today = ready(dashboardFiles().find((f) => f.uid === "imprnt-hub-today")!, r.h.t.home);
  const vars = (today.templating as { list: never[] }).list;
  const named = expanded(rawQueries(today)[0]!, vars, "O'Brien", new Date(0), new Date())!;
  expect(named).toContain("chat in ('O''Brien')");
  expect(expanded(rawQueries(today)[0]!, vars, "all", new Date(0), new Date())).toContain("'__all__' in ('__all__')");
  // Grafana's own macros, as v11.3.0's PostgreSQL data source expands them, run too.
  for (const q of ["select $__time(at), 1 as v from hub_v1_turns where $__timeFilter(at)", "select $__timeEpoch(at), 1 as v from hub_v1_turns",
    "select $__timeGroupAlias(at, '1h', 0), count(*) from hub_v1_turns group by 1", "select $__timeGroup(at, 5m, NULL) as t from hub_v1_turns"]) {
    const sql = expanded(q, [], "all", new Date(0), new Date())!;
    expect([q, sql.includes("$")]).toEqual([q, false]);
    await reader.unsafe(sql);
  }
  expect((await queryWarnings(r)).length).toBe(0);
  // Somebody's change reads a view that no longer exists, inside a collapsed row; the update to 0.5.0 runs it.
  r.fake.edit("imprnt-hub-today", (d) => { (d.panels as unknown[]).push({ type: "row", collapsed: true, panels: [{ targets: [{ rawSql: "select chat from hub_v0_gone where $__timeFilter(at)" }] }] }); });
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect((await queryWarnings(r)).length).toBe(0);
  version = "0.5.0";
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(await queryWarnings(r) as string[]).toEqual([line("grafanaChartsFail", { dashboard: "Today", n: "1", version: "0.5.0" })]);
  const b = await testBoard(r.h.t);
  expect((await b.get("/")).text).toContain("Today: 1 charts fail after the update to 0.5.0. Fix with an agent");
  // Still failing at the next check, with no other update: the warning stays.
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(await queryWarnings(r) as string[]).toEqual([line("grafanaChartsFail", { dashboard: "Today", n: "1", version: "0.5.0" })]);
  // Fixed by somebody: the next check finds it fixed and the warning goes, with no other update.
  r.fake.edit("imprnt-hub-today", (d) => { (d.panels as unknown[]).pop(); });
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect((await queryWarnings(r)).length).toBe(0);
}, SLOW);

test("[GF03][IH37] a view a later release adds while Grafana's step waited becomes readable: self-repair renews Grafana's read grants", async () => {
  const r = await rig();
  await installed(r);
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api! } });
  const { ADMIN_LOGIN } = await import("../home.ts");
  const admin = connect(r.h.t.home, ADMIN_LOGIN, undefined, 1);
  onDone(() => admin.close({ timeout: 0 }));
  // The release's database stage adds a view; its Grafana step then waited, so nothing granted it.
  await admin.unsafe("create view hub_v2_probe as select count(*) as n from people");
  const reader = connect(r.h.t.home, GRAFANA_LOGIN, undefined, 1);
  onDone(() => reader.close({ timeout: 0 }));
  const reads = async () => { try { await reader.unsafe("select n from hub_v2_probe"); return true; } catch { return false; } };
  expect(await reads()).toBe(false);
  const runs = r.docker.calls().filter((c) => c[0] === "run").length;
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(await reads()).toBe(true);
  expect((await repair.history()).filter((x) => x.includes(`repaired by choosing to ${line("repairGrafanaInstall")}.`))).toEqual([expect.stringContaining(line("repairGrafanaReader"))]);
  // Renewing the grants makes no container again, and once renewed the next check finds nothing to repair.
  expect(r.docker.calls().filter((c) => c[0] === "run").length).toBe(runs);
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect((await repair.history()).filter((x) => x.includes(`repaired by choosing to ${line("repairGrafanaInstall")}.`))).toHaveLength(1);
}, SLOW);

test("[GF17][SR08] Grafana that differs from its settings is one repair: self-repair runs its install step, with one line in the history", async () => {
  const r = await rig();
  await installed(r);
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api! } });
  // At most 768 MB and 64 MB: a setting above them is refused, one within them repaired.
  expect(saveSettings(r.h.t.home.settings, { grafanaMemory: "1024" }, readSettings(r.h.t.home.settings).version).ok).toBe(false);
  expect(saveSettings(r.h.t.home.settings, { grafanaFrontMemory: "65" }, readSettings(r.h.t.home.settings).version).ok).toBe(false);
  set(r.h.t.home, { grafanaMemory: "512" });
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(r.docker.container(OWN.grafana)!.memory).toBe(512 * 1024 * 1024);
  expect(r.docker.container(OWN.front)!.memory).toBe(64 * 1024 * 1024);
  expect((await repair.history()).filter((x) => x.includes(`repaired by choosing to ${line("repairGrafanaInstall")}.`))).toEqual([expect.stringContaining(line("problemGrafanaDiffers", { machine: r.h.t.machine, what: "its memory limit" }))]);
  // With Install steps off it is left as it is, and the Board says so.
  set(r.h.t.home, { installSteps: "off", grafanaFrontMemory: "32" });
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(r.docker.container(OWN.front)!.memory).toBe(64 * 1024 * 1024);
  expect((await repair.warnings()).filter((w) => w.kind === "repair-off").map((w) => w.text)).toEqual([line("repairPermissionOff", { Problem: `Grafana on ${r.h.t.machine} does not match its settings: its memory limit`, repair: "set up Grafana again" })]);
}, SLOW);

test("[GF23] Docker not running is one warning that the dashboards are down, with no repair tries; it goes once Docker runs again", async () => {
  const r = await rig();
  await installed(r);
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api!, platform: "linux" } });
  r.docker.change((s) => { s.running = false; });
  const runs = r.docker.calls().filter((c) => c[0] === "run").length;
  for (let i = 0; i < 3; i++) { r.h.t.clock.advance(61 * 60_000); await repair.pass(); }
  expect((await repair.warnings()).filter((w) => w.kind.startsWith("grafana-")).map((w) => w.text)).toEqual([`Dashboards are unavailable because ${line("chartsDockerStoppedValue")} on ${r.h.t.machine}. Start Docker on ${r.h.t.machine}.`]);
  expect((await repair.history()).filter((x) => x.includes("repaired"))).toEqual([]);
  expect((await repair.warnings()).filter((w) => w.kind.startsWith("repair-"))).toEqual([]);
  expect(r.docker.calls().filter((c) => c[0] === "run").length).toBe(runs);
  r.docker.change((s) => { s.running = true; });
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect((await repair.warnings()).filter((w) => w.kind === "grafana-docker-stopped")).toEqual([]);
}, SLOW);

test("[SR27] when Grafana answers after a restore, the Hub imports the saved dashboards, the ones people made too", async () => {
  const r = await rig();
  await installed(r);
  r.fake.dashboards.set("mine", { uid: "mine", title: "Mine", version: 3 });
  r.fake.edit("imprnt-hub-today", (d) => { d.description = "Our own"; });
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api! } });
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  // The machine comes back from the backups: Grafana's own data is gone, the store holds what it saved.
  r.fake.dashboards.clear();
  await afterRestore(r.h.sql);
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(r.fake.dashboards.get("mine")!.title).toBe("Mine");
  expect(r.fake.dashboards.get("imprnt-hub-today")!.description).toBe("Our own");
  // Still somebody's change after the restore: a new version of it is asked, never written over (GF04).
  const newer = dashboardFiles().map((f) => (f.uid === "imprnt-hub-today" ? { ...f, hash: "newer", json: { ...f.json, description: "New today" } } : f));
  await syncDashboards(r.g, (await apiOf(r.g, grafanaAt(r.h.t.home)!))!, newer);
  expect(r.fake.dashboards.get("imprnt-hub-today")!.description).toBe("Our own");
  // Imported once: a dashboard a person deletes later stays deleted.
  r.fake.dashboards.delete("mine");
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(r.fake.dashboards.has("mine")).toBe(false);
}, SLOW);

test("[GF16] a container or network with the Hub's Grafana names that the Hub did not make is never inspected, reused, removed or called: the install stops and the Board warns", async () => {
  const theirs = { name: OWN.grafana, image: "grafana/grafana-oss:11.3.0", labels: {}, running: true, memory: 0, binding: null };
  const r = await rig({ containers: [theirs] });
  const i = await installGrafana(r.g);
  expect(i.ok).toBe(false);
  expect(r.docker.calls().filter((c) => ["inspect", "rm", "run"].includes(c[0]!))).toEqual([]);
  expect(r.docker.container(OWN.grafana)).toEqual(theirs);
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api! } });
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect((await repair.warnings()).filter((w) => w.kind === "grafana-taken").length).toBe(1);
  expect(r.fake.writes).toEqual([]);
  // A network of its name that is not its own: the same.
  const n = await rig({ networks: [OWN.network], networkLabels: { [OWN.network]: { other: "1" } } });
  expect((await installGrafana(n.g)).ok).toBe(false);
  expect(n.docker.calls().filter((c) => c[0] === "run")).toEqual([]);
}, SLOW);

test("[GF01][GF03] on Linux Grafana runs as the Hub's own account, so its own files stay closed to others, and its connection is let in from its own Docker network alone", async () => {
  const r = await rig();
  r.g.platform = "linux";
  r.g.uid = 1234;
  r.g.gid = 99;
  await installed(r);
  const g = r.docker.container(OWN.grafana)!;
  expect(g.user).toBe("1234:99");
  expect(readFileSync(join(r.h.t.home.data, "pg_hba.conf"), "utf8")).toContain(`host imprnt_hub ${GRAFANA_LOGIN} 172.30.0.0/16 scram-sha-256`);
  // Its secrets and its provisioning stay the Hub's own, which the container's account is.
  const { statSync } = await import("node:fs");
  expect(statSync(join(r.h.t.home.root, "grafana", "admin-password")).mode & 0o077).toBe(0);
  // Run as another account later, it is one difference, which the install step makes again.
  r.g.uid = 4321;
  await installGrafana(r.g);
  expect(r.docker.container(OWN.grafana)!.user).toBe("4321:99");
}, SLOW);

test("[GF16][GF02] a link on the way to any of Grafana's mounts is refused before Docker is asked anything", async () => {
  const r = await rig();
  const outside = join(r.h.t.root, "other-grafana");
  mkdirSync(outside);
  mkdirSync(join(r.h.t.home.root, "grafana"), { recursive: true });
  symlinkSync(outside, join(r.h.t.home.root, "grafana", "data"));
  expect((await installGrafana(r.g)).ok).toBe(false);
  expect(r.docker.calls().filter((c) => c[0] === "run")).toEqual([]);
}, SLOW);

test("[GF17] the port compared is the one the settings ask for now: a changed Port moves Grafana there at the next check", async () => {
  const r = await rig();
  await installed(r);
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api! } });
  const next = freePort();
  set(r.h.t.home, { grafanaPort: String(next) });
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(r.docker.container(OWN.front)!.binding).toEqual({ host: "127.0.0.1", port: next });
  expect(grafanaAt(r.h.t.home)!.port).toBe(next);
}, SLOW);

test("[X08][GF04][SR08] with Install steps off, a dashboard deleted from Grafana is left deleted: looking writes nothing; a person's save between the Hub's read and write is kept", async () => {
  const r = await rig();
  await installed(r);
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api! } });
  set(r.h.t.home, { installSteps: "off" });
  r.fake.dashboards.delete("imprnt-hub-spending");
  const writes = r.fake.writes.length;
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(r.fake.dashboards.has("imprnt-hub-spending")).toBe(false);
  expect(r.fake.writes.length).toBe(writes);
  expect((await repair.warnings()).filter((w) => w.kind === "repair-off").length).toBe(1);
  // On again: written back once.
  set(r.h.t.home, { installSteps: "on" });
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(r.fake.dashboards.has("imprnt-hub-spending")).toBe(true);
  // A save by a person after the Hub read the version: the Hub's write names the older version and is refused.
  const api = (await apiOf(r.g, grafanaAt(r.h.t.home)!))!;
  const real = api.get;
  const files = dashboardFiles().map((f) => (f.uid === "imprnt-hub-today" ? { ...f, hash: "racing" } : f));
  api.get = async (uid) => { const d = await real(uid); if (uid === "imprnt-hub-today") r.fake.edit(uid, (x) => { x.description = "Saved meanwhile"; }); return d; };
  await syncDashboards(r.g, api, files);
  expect(r.fake.dashboards.get("imprnt-hub-today")!.description).toBe("Saved meanwhile");
}, SLOW);

test("[GF17][GF09][SR08] failed health checks are retried without rebuilding Grafana, a missing database connection is provisioned again", async () => {
  const r = await rig();
  // Dashboard links include the port the test Board picks.
  const b = await testBoard(r.h.t);
  await installed(r);
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api! } });
  r.fake.up = false;
  const runs = () => r.docker.calls().filter((c) => c[0] === "run" && c.includes(OWN.grafana)).length;
  const before = runs();
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(runs()).toBe(before);
  expect((await b.get("/")).html).not.toContain("<iframe");
  r.fake.up = true;
  r.fake.connectionHealthy = false;
  r.h.t.clock.advance(5 * 60_000);
  await repair.pass();
  r.fake.connectionHealthy = true;
  r.h.t.clock.advance(5 * 60_000);
  await repair.pass();
  expect((await b.get("/")).html).toContain("<iframe");
  expect(runs()).toBe(before);
  expect(await r.h.sql`select 1 from hub_v1_repairs where kind = 'grafana'`).toHaveLength(0);
  r.fake.datasource = false;
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect(runs()).toBe(before + 1);
  // Answering again with its connection: the repair is proven, one line, and the frames come back.
  r.fake.datasource = true;
  r.h.t.clock.advance(61 * 60_000);
  await repair.pass();
  expect((await repair.warnings()).filter((w) => w.kind.startsWith("repair-"))).toEqual([]);
  expect(await r.h.sql`select repairs from hub_v1_repairs where kind = 'grafana'`).toEqual([{ repairs: 1 }]);
  expect((await b.get("/")).html).toContain("<iframe");
}, SLOW);

test("[GF06][GF07] every word a dashboard shows comes from the text catalog: titles, descriptions, labels, link titles and column names in its files are catalog keys", () => {
  const shown = (d: unknown): string[] => {
    if (Array.isArray(d)) return d.flatMap(shown);
    if (!d || typeof d !== "object") return [];
    const o = d as Record<string, unknown>;
    const own = ["title", "description", "label", "content", "noValue"].flatMap((k) => (typeof o[k] === "string" && o[k] !== "" ? [o[k] as string] : []));
    return [...own, ...Object.entries(o).filter(([k]) => !["title", "description", "label", "content", "noValue"].includes(k)).flatMap(([, v]) => shown(v))];
  };
  for (const f of dashboardFiles()) {
    for (const w of shown(f.json)) expect([f.uid, w.replace(/\{\{t:[A-Za-z0-9]+\}\}/g, "").replace(/\s+/g, "")]).toEqual([f.uid, ""]);
    // Each column a query names is a catalog key too, but the hidden Board path.
    // `metric` is no word shown: Grafana names a series by that column's value, a chat's or a machine's name.
    for (const q of rawQueries(f.json)) for (const m of q.matchAll(/\bas\s+("?)([^\s,"]+)\1/gi)) if (m[2] !== "board_path" && m[2] !== "metric") expect(m[2]).toMatch(/^\{\{t:[A-Za-z0-9]+\}\}$/);
  }
});

test("[GF16][GF04] Grafana's API is the Hub's only while its own containers run on the saved port; a dashboard is the Hub's own only while its content is what the Hub wrote, whatever its version", async () => {
  const r = await rig();
  await installed(r);
  const at = grafanaAt(r.h.t.home)!;
  expect(await apiOf(r.g, at)).not.toBeNull();
  // A person's change that keeps the version Grafana had, as a dashboard brought back by another restore may: still a change.
  const d = r.fake.dashboards.get("imprnt-hub-today")!;
  r.fake.dashboards.set("imprnt-hub-today", { ...d, description: "Ours, same version" });
  const api = (await apiOf(r.g, at))!;
  const files = dashboardFiles().map((f) => (f.uid === "imprnt-hub-today" ? { ...f, hash: "newer" } : f));
  await syncDashboards(r.g, api, files);
  expect(r.fake.dashboards.get("imprnt-hub-today")!.description).toBe("Ours, same version");
  // The Hub's containers gone, something else could answer on that address: nothing is asked of it.
  r.docker.change((s) => { s.containers = []; });
  expect(await apiOf(r.g, at)).toBeNull();
}, SLOW);

releaseTest(`[GF21][GF22] accepting new dashboard SQL after the update check runs its queries ${line("repairNextCheck")}`, async () => {
  const r = await rig();
  let files = dashboardFiles();
  let version = "0.4.0";
  r.g.files = () => files;
  r.g.version = () => version;
  const grafana = { api: r.g.api!, files: r.g.files, version: r.g.version };
  const repair = rigOf(r.h.t, r.h.sql, { grafana });
  await installed(r);
  const check = async () => { r.h.t.clock.advance(61 * 60_000); await repair.pass(); };
  await check();
  r.fake.edit("imprnt-hub-today", (d) => { d.description = "Our version"; });
  version = "0.5.0";
  files = files.map((f) => f.uid !== "imprnt-hub-today" ? f : {
    ...f, hash: "new-sql", json: { ...f.json, panels: [{ targets: [{ rawSql: "select missing_column from hub_v1_answers" }] }] },
  });
  await check(); // Ask about the changed dashboard.
  await check(); // Check the still-installed old SQL for this release.
  expect(await queryWarnings(r)).toEqual([]);
  expect((await r.h.sql`select version from grafana_state`)[0].version).toBe(version);
  const api = (await apiOf(r.g, grafanaAt(r.h.t.home)!))!;
  expect(await answerNewVersion(r.g, api, "imprnt-hub-today", "new-sql", true)).toBe(true);
  await check();
  expect(await queryWarnings(r) as string[]).toEqual([line("grafanaChartsFail", { dashboard: "Today", n: "1", version: "0.5.0" })]);
  expect(r.fake.dashboards.get("imprnt-hub-today-yours")!.description).toBe("Our version");
}, SLOW);

test("[GF21] pinned Grafana 11.3 interpolation fixtures use actual typed values and formats: valid SQL passes and broken SQL fails", async () => {
  const r = await rig();
  await installed(r);
  const reader = connect(r.h.t.home, GRAFANA_LOGIN, undefined, 1);
  onDone(() => reader.close({ timeout: 0 }));
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "interpolation-11.3.json"), "utf8")) as Dashboard;
  expect(await failingQueries(reader, fixture, new Date())).toBe(0);
  const broken = structuredClone(fixture);
  (broken.panels as unknown[]).push({ panels: [{ targets: [{ rawSql: "select missing_column from hub_v1_zone limit ${limit:raw}" }] }] });
  expect(await failingQueries(reader, broken, new Date())).toBe(1);
  const brokenVariable = structuredClone(fixture);
  (brokenVariable.templating as { list: { query: unknown }[] }).list[1]!.query = "select missing_column from hub_v1_zone";
  expect(await failingQueries(reader, brokenVariable, new Date())).toBeGreaterThan(0);
}, SLOW);

test("[GF10][GF06] health samples keep their own agent counts before, during and after a kept session and its turn", async () => {
  const { h, mara } = await household();
  const c = await h.chat(mara.id, "discord", "Budget");
  const health: MachineHealth = { runner: null, chatsLoaded: null, memoryUsedGb: 1, memoryFreeGb: 7, memoryTotalGb: 8, load: 0, diskUsedGb: 1, diskFreeGb: 9, diskTotalGb: 10, temperature: null };
  await h.sql`delete from health_samples`;
  const sample = async () => {
    const at = h.t.clock.now();
    await recordCheck(h.sql, { machine: h.t.machine, startedAt: at, endedAt: at, findings: [], owns: ["health-test"], health });
  };
  const counts = async () => (await h.sql`select agents from hub_v1_machine_health where machine = ${h.t.machine} order by at`).map((r: { agents: number }) => r.agents);
  await sample();
  await h.sql`update chats set kept = true where id = ${c.id}`;
  expect(await until(h, async () => (await h.sql`select 1 from jobs where chat = ${c.id} and kind = 'session' and pid is not null and stopped_at is null`).length === 1)).toBe(true);
  await sample();
  expect(await counts()).toEqual([0, 1]);
  const sleepFile = join(h.t.root, "health-session-sleep");
  h.script({ steps: [{ text: "working" }, { sleep: sleepFile }] });
  h.discord.say(c.place, "111", "Please work");
  expect(await until(h, () => existsSync(sleepFile))).toBe(true);
  await sample();
  expect(await counts()).toEqual([0, 1, 1]);
  const b = await testBoard(h.t);
  await b.post(`/chats/${c.id}/pause`, {});
  expect(await until(h, async () => (await h.sql`select 1 from jobs where chat = ${c.id} and pid is not null and stopped_at is null`).length === 0)).toBe(true);
  await sample();
  expect(await counts()).toEqual([0, 1, 1, 0]);
}, SLOW);

test("[GF22] dashboard copies advance past occupied titles as well as occupied UIDs", async () => {
  const r = await rig();
  await installed(r);
  const uid = "imprnt-hub-today";
  const occupied = [
    { uid: "another-first", title: "Today (yours)" },
    { uid: "another-dated", title: "Today (yours, 2026-11-30 09:00)" },
    { uid: "another-numbered", title: "Today (yours, 2026-11-30 09:00, copy 2)" },
    { uid: `${uid}-yours-3`, title: "A different title" },
  ];
  for (const d of occupied) r.fake.dashboards.set(d.uid, { ...d });
  r.fake.edit(uid, (d) => { d.description = "Our version"; });
  const files = dashboardFiles().map((f) => f.uid === uid ? { ...f, hash: "copy-title-update" } : f);
  const api = (await apiOf(r.g, grafanaAt(r.h.t.home)!))!;
  await syncDashboards(r.g, api, files);
  expect(await answerNewVersion(r.g, api, uid, "copy-title-update", true, files)).toBe(true);
  expect(r.fake.dashboards.get(`${uid}-yours-4`)!.title).toBe("Today (yours, 2026-11-30 09:00, copy 4)");
  expect(r.fake.dashboards.get(`${uid}-yours-4`)!.description).toBe("Our version");
  for (const d of occupied) expect(r.fake.dashboards.get(d.uid)).toEqual(d);
  expect(r.fake.dashboards.get(uid)!.description).not.toBe("Our version");
}, SLOW);

test("[GF02][GF17] whole Docker configuration comparison catches every binding, environment, network and mount difference", async () => {
  const r = await rig();
  const i = await installed(r);
  const s = readSettings(r.h.t.home.settings).settings;
  const original = r.docker.state();
  const env = (await inspectOwn(r.g, OWN.grafana))!.env;
  expect(await differences(r.g, s, i.at)).toEqual([]);
  const cases: ["grafana" | "front", string, (c: FakeContainer) => void][] = [
    ["grafana", "bindings", (c) => { c.bindings = { "3000/tcp": [{ HostIp: "0.0.0.0", HostPort: String(r.port) }] }; }],
    ["grafana", "bindings", (c) => { c.published = { "3000/tcp": [{ HostIp: "0.0.0.0", HostPort: String(r.port) }] }; }],
    ["front", "bindings", (c) => { c.bindings = { "80/tcp": [{ HostIp: "127.0.0.1", HostPort: String(r.port) }, { HostIp: "0.0.0.0", HostPort: String(r.port) }] }; }],
    ["front", "bindings", (c) => { c.bindings = { "80/tcp": [{ HostIp: "127.0.0.1", HostPort: String(r.port) }], "8080/tcp": [{ HostIp: "127.0.0.1", HostPort: String(r.port) }] }; }],
    ["front", "bindings", (c) => { c.publishAll = true; }],
    ["grafana", "environment:GF_USERS_DEFAULT_THEME", (c) => { c.env = env.map((v) => v === "GF_USERS_DEFAULT_THEME=light" ? "GF_USERS_DEFAULT_THEME=dark" : v); }],
    ["grafana", "environment:GF_AUTH_ANONYMOUS_ENABLED", (c) => { c.env = env.filter((v) => !v.startsWith("GF_AUTH_ANONYMOUS_ENABLED=")); }],
    ["grafana", "environment:UNEXPECTED", (c) => { c.env = [...env, "UNEXPECTED=value"]; }],
    ["grafana", "network", (c) => { c.networks = [OWN.network, "extra-network"]; }],
    ["front", "network", (c) => { c.network = "host"; }],
    ["grafana", "mounts", (c) => { c.writable = { "/etc/grafana/provisioning": true }; }],
    ["front", "mounts", (c) => { c.mounts = []; }],
    ["front", "restart", (c) => { c.restart = "no"; }],
  ];
  for (const [part, key, change] of cases) {
    r.docker.set(structuredClone(original));
    r.docker.change((state) => change(state.containers.find((c) => c.name === OWN[part])!));
    const found = await differences(r.g, s, i.at);
    expect([part, key, found.map((f) => `${f.part}:${f.key}`)]).toEqual([part, key, [`${part}:${key}`]]);
  }
  r.docker.set(original);
  expect(await differences(r.g, s, i.at)).toEqual([]);
}, SLOW);

test("[GF02][GF17] changed mounted configuration is warned and installation restarts its reader after restoring the contents", async () => {
  const r = await rig();
  const i = await installed(r);
  const s = readSettings(r.h.t.home.settings).settings;
  for (const [part, file, before, after] of [
    ["front", "front.conf", "return 444", "return 200"],
    ["grafana", "provisioning/datasources/hub.yaml", "sslmode: disable", "sslmode: require"],
  ] as const) {
    const path = join(r.h.t.home.root, "grafana", file);
    const original = readFileSync(path, "utf8");
    writeFileSync(path, original.replace(before, after));
    expect((await differences(r.g, s, i.at)).map((f) => `${f.part}:${f.key}`)).toEqual([`${part}:contents:${file}`]);
    const runs = () => r.docker.calls().filter((c) => c[0] === "run" && c.includes(OWN[part])).length;
    const count = runs();
    expect((await installGrafana(r.g)).ok).toBe(true);
    expect(runs()).toBe(count + 1);
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(await differences(r.g, s, i.at)).toEqual([]);
  }
}, SLOW);

test("[GF17] datasource comparison checks each connection detail and its health, not just its existence", async () => {
  const r = await rig();
  const i = await installed(r);
  const api = (await apiOf(r.g, i.at))!;
  const original = structuredClone(r.fake.connection);
  const expected = datasourceSettings(i.at);
  expect(await api.datasource("imprnt-hub", expected)).toEqual([]);
  expect(r.fake.healthChecks).toBe(1);
  for (const [field, value] of [
    ["url", "wrong.invalid"], ["user", "wrong-reader"], ["type", "wrong-driver"], ["access", "direct"],
    ["basicAuth", true], ["withCredentials", true], ["jsonData:database", "wrong_database"],
    ["jsonData:sslmode", "require"], ["jsonData:tlsAuth", true], ["secureJsonFields:password", false],
  ] as [string, unknown][]) {
    r.fake.connection = structuredClone(original);
    const [key, nested] = field.split(":");
    if (nested) (r.fake.connection[key!] as Record<string, unknown>)[nested] = value;
    else r.fake.connection[key!] = value;
    expect([field, await api.datasource("imprnt-hub", expected)]).toEqual([field, [field]]);
  }
  // Incorrect connection details never trigger a health request to that other destination.
  expect(r.fake.healthChecks).toBe(1);
  r.fake.connection = original;
  r.fake.connectionHealthy = false;
  expect(await api.datasource("imprnt-hub", expected)).toEqual(["health"]);
  r.fake.connectionHealthy = true;
  expect(await api.datasource("imprnt-hub", expected)).toEqual([]);
}, SLOW);

test("[GF02][GF17] simultaneous configuration differences each keep one warning through the fake Docker", async () => {
  const r = await rig();
  await installed(r);
  set(r.h.t.home, { installSteps: "off" });
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api! } });
  const env = (await inspectOwn(r.g, OWN.grafana))!.env;
  r.docker.change((state) => {
    const g = state.containers.find((c) => c.name === OWN.grafana)!;
    g.bindings = { "3000/tcp": [{ HostIp: "0.0.0.0", HostPort: String(r.port) }] };
    g.env = env.map((v) => v === "GF_USERS_DEFAULT_THEME=light" ? "GF_USERS_DEFAULT_THEME=dark" : v);
    g.networks = [OWN.network, "extra-network"];
    const front = state.containers.find((c) => c.name === OWN.front)!;
    front.bindings = { "80/tcp": [{ HostIp: "127.0.0.1", HostPort: String(r.port) }, { HostIp: "0.0.0.0", HostPort: String(r.port) }] };
  });
  writeFileSync(join(r.h.t.home.root, "grafana", "front.conf"), frontConf("127.0.0.1").replace("return 444", "return 200"));
  r.fake.connection.url = "wrong.invalid";
  r.fake.connection.user = "wrong-reader";
  const subjects = ["grafana:bindings", "grafana:environment:GF_USERS_DEFAULT_THEME", "grafana:network", "front:bindings", "front:contents:front.conf", "grafana:datasource:url", "grafana:datasource:user"].map((s) => `grafana:${s}`).sort();
  for (let n = 0; n < 2; n++) {
    r.h.t.clock.advance(61 * 60_000);
    await repair.pass();
    expect((await warnings(r.h.sql)).filter((w) => w.kind === "repair-off").map((w) => w.key.slice(w.key.indexOf("/repair-off:") + "/repair-off:".length)).sort()).toEqual(subjects);
  }
  // Looking never repairs, and the same cause never grows an extra warning at a later check.
  expect(r.docker.calls().filter((c) => c[0] === "run").length).toBe(2);
}, SLOW);

test("[GF17] Docker Desktop uses the pinned image account and a healthy installation stays unchanged", async () => {
  const r = await rig();
  r.g.platform = "darwin";
  const i = await installed(r);
  expect(r.docker.container(OWN.grafana)?.user).toBe("472");
  expect(await differences(r.g, readSettings(r.g.home.settings).settings, i.at)).toEqual([]);
  await installGrafana(r.g);
  expect(r.docker.calls().filter(c => c[0] === "run")).toHaveLength(2);
}, SLOW);

test("[GF01][GF23][SR16] denied Docker access names the administrator action without trying repairs", async () => {
  const r = await rig({ denied: true });
  const result = await installGrafana(r.g);
  expect(result.ok).toBe(false);
  expect(result.said.join(" ")).toContain("administrator");
  expect(result.said.join(" ")).toMatch(lineLike("grafanaDockerDenied"));
  const { grafanaObserver } = await import("./observe.ts");
  const rr = rigOf(r.h.t, r.h.sql);
  const observation = await grafanaObserver({ tailscale: r.g.tailscale }).look({ home: r.g.home, sql: r.h.sql, clock: r.g.clock, machine: r.g.machine, programs: r.g.programs, services: rr.parts, since: r.g.clock.now() });
  if (Array.isArray(observation)) throw new Error("expected findings");
  expect(observation.repairs).toHaveLength(0);
  expect(observation.findings.map(f => f.kind)).toEqual(["grafana-docker-denied"]);
  expect(r.docker.calls().filter(c => c[0] === "run")).toHaveLength(0);
}, SLOW);

test("[GF06][BD14][GF04] household zone and Board address refresh unchanged dashboards and preserve edits", async () => {
  const r = await rig();
  const i = await installed(r);
  const api = (await apiOf(r.g, i.at))!;
  const files = dashboardFiles();
  r.fake.edit(files[0]!.uid, d => { d.title = "Household chart"; });
  const edited = structuredClone(r.fake.dashboards.get(files[0]!.uid));
  set(r.g.home, { timeZone: "Pacific/Auckland", port: String(freePort()) });
  const { dashboardsDue } = await import("./grafana.ts");
  expect(await dashboardsDue(r.g, api)).toBe(true);
  await syncDashboards(r.g, api);
  expect(r.fake.dashboards.get(files[0]!.uid)).toEqual(edited);
  for (const f of files.slice(1)) {
    const expected = prepared(f, readSettings(r.g.home.settings).settings, `http://${i.at.address}:${readSettings(r.g.home.settings).settings.port}`);
    expect(r.fake.dashboards.get(f.uid)).toMatchObject(expected);
  }
  expect(await dashboardsDue(r.g, api)).toBe(false);
}, SLOW);

test("[X19][LG17] chart views preserve unavailable prices and tokens separately from measured zero", async () => {
  const r = await rig();
  await r.h.sql`insert into turns (at, preset_id, engine, model, input_tokens, output_tokens, cached_tokens, cost, ended) values (${r.g.clock.now()}, 'test', 'codex', 'unknown', null, null, null, null, 'answered'), (${r.g.clock.now()}, 'test', 'codex', 'free', 0, 0, 0, 0, 'answered')`;
  const rows = await r.h.sql`select model, input_tokens, output_tokens, cached_tokens, cost from hub_v1_turns order by model`;
  expect(rows).toEqual([
    { model: "free", input_tokens: "0", output_tokens: "0", cached_tokens: "0", cost: 0 },
    { model: "unknown", input_tokens: null, output_tokens: null, cached_tokens: null, cost: null },
  ]);
}, SLOW);

test("[SE04] Grafana provisioning refers to the registered password without a second plaintext copy", async () => {
  const r = await rig();
  await installed(r);
  const { passwordOf } = await import("../store/postgres.ts");
  const password = passwordOf(r.g.home, GRAFANA_LOGIN);
  const yaml = readFileSync(join(r.g.home.root, "grafana/provisioning/datasources/hub.yaml"), "utf8");
  const run = r.docker.container(OWN.grafana)!.args!;
  expect(yaml).not.toContain(password);
  expect(JSON.stringify(run)).not.toContain(password);
  expect(yaml).toContain("password: $GF_HUB_DATABASE_PASSWORD");
  expect(run).toContain("GF_HUB_DATABASE_PASSWORD__FILE=/etc/grafana/hub/database-password");
  expect(run).toContain(`${join(r.g.home.passwords, GRAFANA_LOGIN)}:/etc/grafana/hub/database-password:ro`);
  // The documented image entrypoint reads the mounted file, then provisioning expands that variable.
  const file = run.find(a => a.endsWith(":/etc/grafana/hub/database-password:ro"))!.split(":")[0]!;
  expect(yaml.replace("$GF_HUB_DATABASE_PASSWORD", readFileSync(file, "utf8").trim())).toContain(`password: ${password}`);
}, SLOW);

test("[GF22] losing the dashboard approval connection leaves the question available", async () => {
  const r = await rig();
  const i = await installed(r);
  const api = (await apiOf(r.g, i.at))!;
  const file = dashboardFiles()[0]!;
  r.fake.edit(file.uid, d => { d.title = "Household chart"; });
  const next = { ...file, hash: "next-release", json: { ...file.json, title: "New chart" } };
  await syncDashboards(r.g, api, [next]);
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(r => { entered = r; });
  const gate = new Promise<void>(r => { release = r; });
  const answering = answerNewVersion(r.g, { ...api, get: async uid => { entered(); await gate; return api.get(uid); } }, file.uid, next.hash, true, [next]).catch(() => false);
  await ready;
  try {
    const { ADMIN_LOGIN } = await import("../home.ts");
    const observer = connect(r.g.home, ADMIN_LOGIN);
    try {
      const rows = await observer`select asked from grafana_dashboards where uid = ${file.uid}`;
      expect(rows[0].asked).toBe(next.hash);
      const active = await observer`select pid from pg_stat_activity where datname = current_database() and state = 'idle in transaction' and query like '%update grafana_dashboards set asked%'`;
      expect(active).toHaveLength(1);
      await observer`select pg_terminate_backend(${active[0].pid})`;
    } finally { await observer.close(); }
  } finally { release(); await answering; }
  expect((await r.h.sql`select asked from grafana_dashboards where uid = ${file.uid}`)[0].asked).toBe(next.hash);
  expect(await answerNewVersion(r.g, api, file.uid, next.hash, true, [next])).toBe(true);
  // The next migration also makes an interrupted claim from the previous release visible again.
  await r.h.sql`update grafana_dashboards set asked = ${`taking:${next.hash}`} where uid = ${file.uid}`;
  const { migrate } = await import("../install.ts");
  await migrate(r.g.home);
  expect((await r.h.sql`select asked from grafana_dashboards where uid = ${file.uid}`)[0].asked).toBe(next.hash);
}, SLOW);


test("[GF04][GF22] an edit after a successful dashboard write is never claimed as Hub content", async () => {
  const r = await rig();
  await installed(r);
  const api = (await apiOf(r.g, grafanaAt(r.g.home)!))!;
  const file = dashboardFiles()[0]!;
  for (const path of ["refresh", "create", "approve"]) {
    r.fake.afterWrite = undefined;
    if (path === "create") r.fake.dashboards.delete(file.uid);
    const next = { ...file, hash: path };
    if (path === "approve") {
      r.fake.edit(file.uid, d => { d.description = "Earlier edit"; });
      await syncDashboards(r.g, api, [next]);
    }
    r.fake.afterWrite = uid => { if (uid === file.uid) r.fake.edit(uid, d => { d.description = "Saved after PUT"; }); };
    if (path === "approve") expect(await answerNewVersion(r.g, api, file.uid, next.hash, true, [next])).toBe(true);
    else await syncDashboards(r.g, api, [next]);
    r.fake.afterWrite = undefined;
    const edited = structuredClone(r.fake.dashboards.get(file.uid));
    expect((await r.h.sql`select written_hash from grafana_dashboards where uid = ${file.uid}`)[0].written_hash).toBeNull();
    set(r.g.home, { timeZone: "Pacific/Honolulu" });
    await syncDashboards(r.g, api, [next]);
    await syncDashboards(r.g, api, [{ ...next, hash: path + "-new" }]);
    expect(r.fake.dashboards.get(file.uid)).toEqual(edited);
    expect((await r.h.sql`select asked from grafana_dashboards where uid = ${file.uid}`)[0].asked).toBe(path + "-new");
  }
}, SLOW);

test("[X19][LG17] shipped spending panels distinguish unavailable prices from measured zero; a turn whose engine never started is a measured zero", async () => {
  const r = await rig();
  const spending = ready(dashboardFiles().find(f => f.uid === "imprnt-hub-spending")!, r.g.home);
  const month = queryOf(spending, line("gfSpendMonth"));
  expect(await r.h.sql.unsafe(month)).toEqual([{ Cost: 0 }]);
  await r.h.sql`insert into turns (at, preset_id, engine, model, cost, ended) values (date_trunc('second', now()), 'test', 'codex', 'never', null, 'not-started')`;
  expect(await r.h.sql.unsafe(month)).toEqual([{ Cost: 0 }]);
  await r.h.sql`delete from turns`;
  await r.h.sql`insert into turns (at, preset_id, engine, model, cost, ended) values (date_trunc('second', now()), 'test', 'codex', 'unknown', null, 'answered')`;
  expect(await r.h.sql.unsafe(month)).toEqual([{ Cost: null }]);
  await r.h.sql`insert into turns (at, preset_id, engine, model, cost, ended) values (date_trunc('second', now()), 'test', 'codex', 'unknown', 0, 'answered')`;
  expect(await r.h.sql.unsafe(month)).toEqual([{ Cost: null }]);
  for (const title of [line("gfSpendDay"), line("gfSpendPerson"), line("gfSpendPreset"), line("gfSpendModel")]) {
    const rows = await r.h.sql.unsafe(queryOf(spending, title));
    expect([title, rows.length > 0]).toEqual([title, true]);
    for (const row of rows) expect([title, row.Cost]).toEqual([title, null]);
  }
  expect((await r.h.sql.unsafe(queryOf(spending, line("gfSpendUnpriced"))))[0]).toEqual({ Turns: "1" });
  await r.h.sql`delete from turns where cost is null and ended = 'answered'`;
  expect(await r.h.sql.unsafe(month)).toEqual([{ Cost: 0 }]);
}, SLOW);

for (const [dashboard, title] of [["today", line("gfTodayTokens")], ["spending", line("gfSpendPerDay")]] as const) test(`[X19] shipped ${dashboard} token totals distinguish incomplete measurements from measured zero`, async () => {
  const r = await rig();
  const page = ready(dashboardFiles().find(f => f.uid === `imprnt-hub-${dashboard}`)!, r.g.home);
  const query = queryOf(page, title);
  const totals = async () => (await r.h.sql.unsafe(query)).map((row: Record<string, unknown>) =>
    [line("gfColInputTokens"), line("gfColOutputTokens")].map(key => row[key] === null ? null : Number(row[key])));
  expect(await totals()).toEqual([]);
  await r.h.sql`insert into turns (at, preset_id, engine, model, input_tokens, output_tokens, ended)
    values (date_trunc('second', now()), 'test', 'codex', 'measured', 0, 0, 'answered')`;
  expect(await totals()).toEqual([[0, 0]]);
  await r.h.sql`insert into turns (at, preset_id, engine, model, input_tokens, output_tokens, ended)
    values (date_trunc('second', now()), 'test', 'codex', 'partial', null, null, 'answered')`;
  expect(await totals()).toEqual([[null, null]]);
  await r.h.sql`update turns set output_tokens = 7 where model = 'partial'`;
  expect(await totals()).toEqual([[null, 7]]);
  await r.h.sql`update turns set input_tokens = 11, output_tokens = null where model = 'partial'`;
  expect(await totals()).toEqual([[11, null]]);
  await r.h.sql`update turns set output_tokens = 7 where model = 'partial'`;
  await r.h.sql`update turns set input_tokens = 3, output_tokens = 5 where model = 'measured'`;
  expect(await totals()).toEqual([[14, 12]]);
}, SLOW);

for (const platform of ["darwin", "linux"] as const) test(`[IH34][GF23] ${platform}: Grafana returns at Docker's boot, with one Mac sign-in line while it waits`, async () => {
  const r = await rig();
  r.g.platform = platform;
  await installed(r);
  const repair = rigOf(r.h.t, r.h.sql, { grafana: { api: r.g.api!, platform } });
  // A stopped system daemon needs boot setup; an answering daemon keeps its own startup arrangement.
  if (platform === "linux") r.docker.reboot(platform);
  expect(await dockerStartup({ ...r.g, platform })).toBeNull();
  r.docker.reboot(platform);
  const runs = r.docker.calls().filter((c) => c[0] === "run").length;
  await repair.pass();
  if (platform === "darwin") {
    for (let i = 0; i < 2; i++) { r.h.t.clock.advance(61 * 60_000); await repair.pass(); }
    const b = await testBoard(r.h.t);
    expect((await b.get("/")).text).toContain(line("grafanaDockerSignIn", { machine: r.h.t.machine }));
    expect((await repair.warnings()).filter((w) => w.kind === "grafana-docker-stopped")).toHaveLength(1);
    expect(r.docker.container(OWN.front)!.running).toBe(false);
    expect(r.docker.calls().filter((c) => c[0] === "run").length).toBe(runs);
    r.docker.signIn(r.h.t.fakeHome);
    r.h.t.clock.advance(61 * 60_000); await repair.pass();
  }
  expect(r.docker.container(OWN.grafana)!.running).toBe(true);
  expect(r.docker.container(OWN.front)!.running).toBe(true);
  expect((await repair.warnings()).filter((w) => w.kind === "grafana-docker-stopped")).toEqual([]);
  expect((await r.h.sql`select answering from grafana_state`)[0].answering).toBe(true);
}, SLOW);

for (const running of [false, true]) test(`[IH19][IH34][GF01] Linux Docker running=${running} enables its disabled system service only when stopped`, async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const docker = installFakeDocker(t.bin, join(t.root, "docker"), { bootEnabled: false, running });
  const { install } = await import("../install.ts");
  expect(await install({ home: t.home, platform: "linux", hub: { bun: process.execPath, cli: import.meta.path },
    programs: t.programs, machine: t.machine, tailscale: t.tailscale, services: t.services, clock: t.clock, log: t.log,
    runner: realRunner, say() {}, ask: async () => "main" }, "grafana")).toBe(0);
  expect(docker.state().bootEnabled).toBe(!running);
  if (!running) docker.reboot("linux");
  expect(docker.container(OWN.grafana)?.running).toBe(true);
  expect(docker.container(OWN.front)?.running).toBe(true);
}, SLOW);

test("[GF01][IH25] the Linux Board refuses Docker's password prompt and names the manual command", async () => {
  const h = await chatHome({ telegram: false });
  const marker = join(h.t.root, "sudo-started");
  writeFileSync(join(h.t.bin, "sudo"), `#!/bin/sh\nprintf started > '${marker}'\n[ "$1" = "--non-interactive" ] || exit 9\necho "sudo: a password is required" >&2\nexit 1\n`, { mode: 0o700 });
  const b = await testBoard(h.t, { runner: realRunner, platform: "linux" });
  const result = await b.post("/grafana/docker", {});
  expect(result.text).toContain("Run sudo apt-get install --yes docker.io in Terminal on this machine, then try again.");
  expect(existsSync(marker)).toBe(true);
  expect(existsSync(join(h.t.bin, "docker"))).toBe(false);
}, SLOW);

test("[GF01][SR16] when Docker's install works on the Linux Board but its start needs the password, the manual command is the start's", async () => {
  const h = await chatHome({ telegram: false });
  const ran: string[][] = [];
  // sudo -n installs Docker, then says a password is required to start its service, in sudo's own words.
  const runner: Runner = { async run(command, o) {
    ran.push(command);
    if (command.includes("docker.io")) { installFakeDocker(h.t.bin, join(h.t.root, "docker"), { running: false }); return 0; }
    if (!o?.interactive) o?.errors?.("sudo: a password is required\n");
    return 1;
  } };
  const b = await testBoard(h.t, { runner, platform: "linux" });
  const result = await b.post("/grafana/docker", {});
  expect(ran).toEqual([["sudo", "--non-interactive", "apt-get", "install", "--yes", "docker.io"], ["sudo", "--non-interactive", "systemctl", "enable", "--now", "docker.service"]]);
  expect(result.text).toContain("Run sudo systemctl enable --now docker.service in Terminal on this machine, then try again.");
  expect(result.text).not.toContain("Run sudo apt-get install");
}, SLOW);

test("[IH04] uninstall CLI removes Grafana restart registrations and keeps data and unrelated containers", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const docker = installFakeDocker(t.bin, join(t.root, "docker"));
  expect((await t.install(["main"], "grafana")).code).toBe(0);
  const kept = join(t.home.root, "grafana/data/keep.txt");
  writeFileSync(kept, "dashboard data");
  docker.change((s) => s.containers.push({ name: "other-grafana", image: "grafana/grafana-oss", labels: {}, running: true, memory: 0, binding: null, restart: "unless-stopped" }));
  const removed = t.cli(["uninstall"]);
  expect(removed.code).toBe(0);
  expect(docker.container(OWN.grafana)).toBeUndefined();
  expect(docker.container(OWN.front)).toBeUndefined();
  expect(docker.container("other-grafana")?.running).toBe(true);
  expect(readFileSync(kept, "utf8")).toBe("dashboard data");
  expect(existsSync(join(t.fakeHome, "Library/LaunchAgents/imprnt.hub.docker-desktop.plist"))).toBe(false);
  docker.reboot(testPlatform() === "darwin" ? "darwin" : "linux");
  docker.signIn(t.fakeHome);
  docker.start(); // Even if another application starts Docker, neither Hub container can return.
  expect(docker.state().containers.map((c) => c.name)).toEqual(["other-grafana"]);
}, SLOW);


test("[IH34][GF01] the Linux Board installs Docker without a password and enables boot", async () => {
  const t = testHome();
  await t.install();
  let docker: FakeDocker | null = null;
  const ran: string[][] = [];
  // A Docker the install left stopped: only a daemon that does not answer has its system service enabled (IH34).
  const b = await testBoard(t, { platform: "linux", runner: { async run(command) {
    ran.push(command);
    if (command.includes("docker.io")) docker = installFakeDocker(t.bin, join(t.root, "docker"), { bootEnabled: false, running: false });
    if (command.includes("docker.service")) docker!.change((s) => { s.bootEnabled = true; s.running = true; });
    return 0;
  } } });
  await b.post("/grafana/docker", {});
  expect(ran[0]).toEqual(["sudo", "--non-interactive", "apt-get", "install", "--yes", "docker.io"]);
  expect(ran).toContainEqual(["sudo", "--non-interactive", "systemctl", "enable", "--now", "docker.service"]);
  expect(docker!.container(OWN.grafana)?.running).toBe(true);
}, SLOW);
