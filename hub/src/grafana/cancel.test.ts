import { afterEach, expect, test } from "bun:test";
import { CLI, doneAll, onDone, testHome } from "../test-home.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import { install } from "../install.ts";
import { afterRestore, answerNewVersion, apiOf, contentHash, dashboardFiles, dashboardsDue, grafanaAt, importSaved, keepSaved, syncDashboards } from "./grafana.ts";
import { refreshGrafana } from "../machines/test-refresh.ts";

afterEach(doneAll);

for (const existing of [false, true]) test(`[IH16][IH37][GF04][GF22] cancellation after accepting ${existing ? "an updated" : "a new"} dashboard keeps ownership through retry and the next release`, async () => {
  const t = testHome();
  expect((await t.installed()).code).toBe(0);
  const { fake } = await refreshGrafana(t);
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const d = { ...t, sql };
  const api = (await apiOf(d, grafanaAt(t.home)!))!;
  const files = dashboardFiles();
  if (existing) await syncDashboards(d, api, files.map(f => ({ ...f, hash: `old-${f.hash}`, json: { ...f.json, description: "Previous release" } })));
  const before = fake.writes.length;
  fake.afterWrite = uid => {
    // Grafana can normalize saved content; ownership must use its readback, not just the submitted JSON.
    fake.dashboards.get(uid)!.schemaVersion = 999;
    process.emit("SIGINT");
  };
  expect(await install({ ...t, platform: process.platform, hub: { bun: process.execPath, cli: CLI }, say: () => {}, ask: async () => null }, "grafana", false, true)).toBe(130);
  expect(fake.writes.length - before).toBe(1);
  const uid = fake.writes.at(-1)!.uid;
  const [record] = await sql`select written_hash, file_hash from grafana_dashboards where uid = ${uid}`;
  expect(record?.written_hash).toBe(contentHash(fake.dashboards.get(uid)!));
  expect(record?.file_hash).toBe(files.find(f => f.uid === uid)!.hash);
  fake.afterWrite = undefined;
  await syncDashboards(d, api);
  expect(await sql`select uid from grafana_dashboards`).toHaveLength(files.length);
  expect(await dashboardsDue(d, api)).toBe(false);
  const next = files.map(f => ({ ...f, hash: `next-${f.hash}`, json: { ...f.json, description: "Next release" } }));
  expect(await dashboardsDue(d, api, next)).toBe(true);
  await syncDashboards(d, api, next);
  for (const f of next) expect(fake.dashboards.get(f.uid)?.description).toBe("Next release");
  expect(await dashboardsDue(d, api, next)).toBe(false);
}, 60_000);

for (const action of ["restore", "accept"] as const) test(`[GF04][GF22][SR27] cancellation after a ${action} write retains the accepted ownership record`, async () => {
  const t = testHome();
  expect((await t.installed()).code).toBe(0);
  const { fake } = await refreshGrafana(t);
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const d = { ...t, sql };
  const api = (await apiOf(d, grafanaAt(t.home)!))!;
  const files = dashboardFiles();
  await syncDashboards(d, api);
  const f = files[0]!;
  const next = files.map(f => ({ ...f, hash: `next-${f.hash}`, json: { ...f.json, description: "Next release" } }));
  if (action === "restore") { await keepSaved(d, api); await afterRestore(sql); fake.dashboards.clear(); }
  else { fake.edit(f.uid, d => { d.description = "Personal charts"; }); await syncDashboards(d, api, next); }
  const stop = new AbortController();
  const cancelled = { ...d, signal: stop.signal };
  const cancelApi = (await apiOf(cancelled, grafanaAt(t.home)!))!;
  let accepted = "";
  fake.afterWrite = uid => {
    if (action === "accept" && uid !== f.uid) return; // The personal copy remains separate.
    fake.dashboards.get(uid)!.schemaVersion = 999;
    accepted = uid;
    stop.abort();
  };
  if (action === "restore") await expect(importSaved(cancelled, cancelApi)).rejects.toThrow();
  else expect(await answerNewVersion(cancelled, cancelApi, f.uid, next[0]!.hash, true, next)).toBe(true);
  expect(stop.signal.aborted).toBe(true);
  const [record] = await sql`select written_hash from grafana_dashboards where uid = ${accepted}`;
  expect(record.written_hash).toBe(contentHash(fake.dashboards.get(accepted)!));
  fake.afterWrite = undefined;
  if (action === "restore") { await importSaved(d, api); expect(await sql`select import_saved from grafana_state`).toEqual([{ import_saved: false }]); }
  const future = files.map(f => ({ ...f, hash: `future-${f.hash}`, json: { ...f.json, description: "Future release" } }));
  await syncDashboards(d, api, future);
  expect(fake.dashboards.get(accepted)?.description).toBe("Future release");
}, 60_000);
