import type { Repair, Tried } from "../repair/repair.ts";
import type { Looked, Observer } from "../repair/observe.ts";
import { joinedTo } from "../machines/joined.ts";
import { readSettings } from "../settings/settings.ts";
import type { Finding, WarningSaid } from "../store/store.ts";
import { machineShown } from "../sync/copies.ts";
import { dockerState } from "./docker.ts";
import { aimed, apiOf, dashboardsDue, datasourceSettings, differences, grafanaAt, importSaved, installGrafana, keepSaved, readerBehind, keepZone, queryFindings, syncDashboards, type Difference, type GrafanaDeps } from "./grafana.ts";

// Grafana at each check run of the main machine (GF17 GF23 GF01 GF16 GF21 SR08 SR27). Looking writes nothing: Docker
// missing is said with an Install button and Docker not running with one warning, neither repaired; a name of its taken
// by something the Hub did not make, or an address that is not this machine's Tailscale address, is one warning and
// nothing is touched. Missing or different settings need Grafana's install step. A failed probe needs another check.
// Dashboard writes, new versions and saved dashboards use the same permission. The
// queries' check is a warning; the update it was for, the time zone and the saved dashboards are kept once the
// warnings are settled.

const OWN_WARNINGS = ["grafana-no-docker", "grafana-docker-stopped", "grafana-docker-denied", "grafana-taken"];

export function grafanaObserver(base: Omit<GrafanaDeps, "sql" | "clock" | "machine" | "home" | "programs">): Observer {
  return {
    kinds: ["grafana"],
    warns: OWN_WARNINGS,
    async look(o): Promise<Looked> {
      if (joinedTo(o.home)) return { repairs: [], findings: [] };
      const d: GrafanaDeps = { ...base, home: o.home, sql: o.sql, clock: o.clock, machine: o.machine, programs: o.programs, ...(o.signal ? { signal: o.signal } : {}) };
      const machine = await machineShown(o.sql, o.machine);
      const s = readSettings(o.home.settings).settings;
      const findings: Finding[] = [];
      const warn = (kind: string, what: WarningSaid) => findings.push({ kind, subject: "", what, todo: { key: "repairNoTodo" }, facts: [] });
      const state = await dockerState(d);
      if (state === "missing") warn("grafana-no-docker", { key: "grafanaNoDocker", slots: { machine } });
      if (state === "denied") warn("grafana-docker-denied", { key: "grafanaDockerDenied", slots: { machine } });
      if (state === "stopped") warn("grafana-docker-stopped", { key: (d.platform ?? process.platform) === "darwin" ? "grafanaDockerSignIn" : "grafanaDockerStopped", slots: { machine } });
      // What the Board frames and links follows what this look found, kept once its warnings are settled (GF09).
      let answering = false;
      const observed = async () => { await o.sql`update grafana_state set answering = ${answering}`; };
      if (state !== "running") return { repairs: [], findings, record: observed };
      const aim = await aimed(d);
      if (!aim) return { repairs: [], findings, record: observed };
      if ("taken" in aim) { warn("grafana-taken", { key: "grafanaTaken", slots: { machine } }); return { repairs: [], findings, record: observed }; }
      const at = grafanaAt(o.home);
      const problems: Difference[] = at ? await differences(d, s, aim.at) : [{ what: "repairGrafanaGone", part: "grafana" }];
      const repairs: Repair[] = [];
      let record: Looked["record"];
      let warns = OWN_WARNINGS;
      if (at) {
        const api = await apiOf(d, at);
        if (!api) { if (!problems.length) problems.push({ what: "repairGrafanaFiles", part: "grafana", again: true }); }
        else if (!(await api.answers())) problems.push({ what: "repairGrafanaHealth", part: "grafana", again: true });
        else {
          for (const key of await api.datasource("imprnt-hub", datasourceSettings(aim.at))) {
            const what = key === "health" ? "repairGrafanaHealth" : key === "missing" ? "repairGrafanaProvisioning" : "repairGrafanaConnection";
            problems.push({ what, part: "grafana", key: `datasource:${key}`, again: key !== "health" });
          }
          if (!problems.length) {
            answering = true;
            if (await dashboardsDue(d, api)) {
              repairs.push({
                kind: "grafana", part: "dashboards", permission: "installSteps", partName: { key: "repairPartGrafana" },
                problem: { key: "problemGrafanaDiffers", slots: { machine, what: { key: "repairGrafanaDashboards" } } },
                repair: { key: "repairGrafanaInstall" },
                async run() {
                  await importSaved(d, api);
                  await syncDashboards(d, api);
                  return { ok: true };
                },
              });
            }
            // The queries are run on the dashboards as they are once the Hub's own are in place: with some still to
            // write, the update's check waits for the pass after them (GF21).
            else {
              const q = await queryFindings(d, api);
              findings.push(...q.findings);
              warns = [...OWN_WARNINGS, "grafana-query"];
              record = async () => {
                await o.sql`update grafana_state set version = ${q.version}`;
                await keepZone(o.sql, s);
                await keepSaved(d, api);
              };
            }
          }
        }
      }
      // A table or view Grafana's login cannot read is renewed by the same install step, whatever else differs (GF03).
      if (at && await readerBehind(o.sql)) problems.push({ what: "repairGrafanaReader", part: "grafana" });
      for (const p of problems) {
        // Grafana answers and only its database probe failed.
        const probe = p.what === "repairGrafanaHealth" && !p.again;
        repairs.push({
          kind: "grafana", part: `${p.part}:${p.key ?? p.what}`, permission: "installSteps", partName: { key: "repairPartGrafana" },
          problem: probe ? { key: "problemConnection", slots: { platform: { key: "repairPartGrafana" }, machine } }
            : { key: "problemGrafanaDiffers", slots: { machine, what: { key: p.what } } },
          repair: { key: probe ? "repairGrafanaCheck" : "repairGrafanaInstall" },
          async run(): Promise<Tried> {
            // The next observation retries the probe. Recovery alone earns no repair credit.
            if (probe) return { ok: false, cause: { key: "repairGrafanaHealth" } };
            const r = await installGrafana(d, p.again ? [p.part] : []);
            if (!r.ok) return { ok: false, cause: { key: "repairCauseCreate" } };
            // Only a later look proves that provisioning worked.
            return p.again ? { ok: "pending", cause: { key: "repairCauseNoAnswer" } } : { ok: true };
          },
        });
      }
      const kept = record;
      return { repairs, findings, warns, record: async () => { await observed(); if (kept) await kept(); } };
    },
  };
}
