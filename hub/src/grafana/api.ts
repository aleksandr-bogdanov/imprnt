// The Grafana seam: the few calls of Grafana's HTTP API the Hub makes, as Grafana documents them (HTTP API, Dashboard
// API and Health API): whether it answers (GET /api/health), every dashboard (GET /api/search?type=dash-db), one
// dashboard by its uid with the version Grafana gave it (GET /api/dashboards/uid/:uid), one written (POST
// /api/dashboards/db, whose answer holds the new version, never with `overwrite`: a dashboard of the same uid is
// written only over the version named, and a changed one or a taken title is refused with 412), and whether its
// database connection was provisioned (GET /api/datasources/uid/:uid). The real one goes to Grafana's own address under its own name
// with its administrator's password; tests run a fake Grafana on the machine itself.

export interface Dashboard { uid: string; title: string; version?: number; [k: string]: unknown }

export interface GrafanaApi {
  answers(signal?: AbortSignal): Promise<boolean>;
  list(): Promise<{ uid: string; title: string }[]>;
  /** A null signal lets an accepted write finish its bounded readback despite caller cancellation. */
  get(uid: string, signal?: AbortSignal | null): Promise<Dashboard | null>;
  /** Writes a dashboard, over one of the same uid only at the version it names; the version Grafana gave it, or "conflict" (GF04). */
  put(dashboard: Dashboard, signal?: AbortSignal | null): Promise<number | "conflict">;
  /** Each difference in the datasource connection, or its failed health check (GF17). */
  datasource(uid: string, expected: Record<string, unknown>): Promise<string[]>;
}

/** Grafana's API at `base`, as `host` names it, with its administrator's password. */
export function grafanaApi(base: string, host: string, password: string, signal?: AbortSignal): GrafanaApi {
  const headers = { host, authorization: `Basic ${Buffer.from(`admin:${password}`).toString("base64")}`, "content-type": "application/json" };
  const call = async (path: string, init: RequestInit = {}, cancel: AbortSignal | null | undefined = signal) => await fetch(`${base}${path}`, { ...init, headers, signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(cancel ? [cancel] : []), ...(init.signal ? [init.signal] : [])]) });
  return {
    async answers(signal) { try { return (await call("/api/health", { signal })).ok; } catch { return false; } },
    async list() {
      const r = await call("/api/search?type=dash-db");
      if (!r.ok) throw new Error(`grafana search ${r.status}`);
      return await r.json() as { uid: string; title: string }[];
    },
    async get(uid, signal) {
      const r = await call(`/api/dashboards/uid/${encodeURIComponent(uid)}`, {}, signal);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`grafana get ${r.status}`);
      return (await r.json() as { dashboard: Dashboard }).dashboard;
    },
    async put(dashboard, signal) {
      const r = await call("/api/dashboards/db", { method: "POST", body: JSON.stringify({ dashboard, overwrite: false }) }, signal);
      if (r.status === 412) return "conflict";
      if (!r.ok) throw new Error(`grafana write ${r.status}`);
      return (await r.json() as { version: number }).version;
    },
    async datasource(uid, expected) {
      try {
        const r = await call(`/api/datasources/uid/${encodeURIComponent(uid)}`);
        if (r.status === 404) return ["missing"];
        if (!r.ok) return ["health"];
        const actual = await r.json() as Record<string, unknown>;
        if (actual.uid !== uid) return ["health"];
        const differences: string[] = [];
        for (const [key, value] of Object.entries(expected)) {
          if (value && typeof value === "object") {
            const got = actual[key] as Record<string, unknown> | undefined;
            const want = value as Record<string, unknown>;
            for (const field of new Set([...Object.keys(want), ...Object.keys(got ?? {})])) {
              if (got?.[field] !== want[field]) differences.push(`${key}:${field}`);
            }
          } else if ((actual[key] ?? (value === false ? false : undefined)) !== value) differences.push(key);
        }
        if (differences.length) return differences;
        // Grafana's own plugin health check exercises its saved connection and password; existence alone proves neither.
        const health = await call(`/api/datasources/uid/${encodeURIComponent(uid)}/health`);
        return health.ok && (await health.json() as { status?: string }).status === "OK" ? [] : ["health"];
      } catch { return ["health"]; }
    },
  };
}
