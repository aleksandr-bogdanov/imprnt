// Test-only: a fake Grafana on the machine itself, on a port the system gives, answering the calls the Hub makes as
// Grafana's HTTP API documents them: GET /api/health, GET /api/search?type=dash-db, GET /api/dashboards/uid/:uid
// ({ dashboard, meta }, 404 when none), and POST /api/dashboards/db, which refuses a dashboard whose uid is taken
// unless `overwrite` is set or its version is the stored one (412), and answers the new version.
import type { Dashboard } from "./api.ts";
import { DATABASE_NAME, DATABASE_PORT } from "../home.ts";

export class FakeGrafana {
  dashboards = new Map<string, Dashboard>();
  writes: { uid: string; overwrite: boolean }[] = [];
  /** The basic credentials each call came with. */
  auth = new Set<string>();
  up = true;
  healthReady = () => true;
  afterWrite?: (uid: string) => void;
  /** Dashboard writes answer 500, as Grafana does when its own database fails. */
  writesFail = false;
  /** Whether provisioning made its database connection. */
  datasource = true;
  connection: Record<string, unknown> = {
    uid: "imprnt-hub", type: "grafana-postgresql-datasource", url: `127.0.0.1:${DATABASE_PORT}`, user: "hub_grafana",
    access: "proxy", basicAuth: false, withCredentials: false,
    jsonData: { database: DATABASE_NAME, sslmode: "disable" }, secureJsonFields: { password: true },
  };
  connectionHealthy = true;
  healthChecks = 0;
  private server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (req) => {
      if (!this.up) return new Response("", { status: 503 });
      this.auth.add(req.headers.get("authorization") ?? "");
      const u = new URL(req.url);
      if (u.pathname === "/api/health") return Response.json({ database: "ok", version: "11.3.0" }, { status: this.healthReady() ? 200 : 503 });
      if (u.pathname === "/api/datasources/uid/imprnt-hub") return this.datasource ? Response.json(this.connection) : Response.json({ message: "Data source not found" }, { status: 404 });
      if (u.pathname === "/api/datasources/uid/imprnt-hub/health") {
        this.healthChecks++;
        return Response.json({ status: this.connectionHealthy ? "OK" : "ERROR" }, { status: this.connectionHealthy ? 200 : 400 });
      }
      if (u.pathname === "/api/search") return Response.json([...this.dashboards.values()].map((d) => ({ uid: d.uid, title: d.title, type: "dash-db" })));
      const m = u.pathname.match(/^\/api\/dashboards\/uid\/(.+)$/);
      if (m && req.method === "GET") {
        const d = this.dashboards.get(decodeURIComponent(m[1]!));
        return d ? Response.json({ dashboard: d, meta: { slug: d.uid } }) : Response.json({ message: "Dashboard not found" }, { status: 404 });
      }
      if (u.pathname === "/api/dashboards/db" && req.method === "POST") {
        if (this.writesFail) return Response.json({ message: "Internal server error" }, { status: 500 });
        const body = await req.json() as { dashboard: Dashboard; overwrite?: boolean };
        const was = this.dashboards.get(body.dashboard.uid);
        if (was && !body.overwrite && body.dashboard.version !== was.version) return Response.json({ status: "version-mismatch" }, { status: 412 });
        // A title another dashboard has is refused, as in one folder (Dashboard API: "name-exists").
        if ([...this.dashboards.values()].some((d) => d.uid !== body.dashboard.uid && d.title === body.dashboard.title)) return Response.json({ status: "name-exists" }, { status: 412 });
        const version = (was?.version ?? 0) + 1;
        this.dashboards.set(body.dashboard.uid, { ...body.dashboard, version });
        this.writes.push({ uid: body.dashboard.uid, overwrite: !!body.overwrite });
        this.afterWrite?.(body.dashboard.uid);
        return Response.json({ id: 1, uid: body.dashboard.uid, status: "success", version });
      }
      return new Response("", { status: 404 });
    },
  });
  get url(): string { return `http://127.0.0.1:${this.server.port}`; }
  /** A person changes a dashboard in Grafana: its version goes up. */
  edit(uid: string, change: (d: Dashboard) => void): void {
    const d = structuredClone(this.dashboards.get(uid)!);
    change(d);
    this.dashboards.set(uid, { ...d, version: (d.version ?? 0) + 1 });
  }
  stop(): void { this.server.stop(true); }
}
