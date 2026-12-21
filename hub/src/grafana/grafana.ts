import type { SQL } from "bun";
import { failingQueries } from "./queries.ts";
export { expanded, failingQueries, rawQueries } from "./queries.ts";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { HubError } from "../errors.ts";
import { said } from "../text/said.ts";
import type { Clock } from "../clock.ts";
import { ADMIN_LOGIN, DATABASE_NAME, DATABASE_PORT, linkFree, writeInHome, type Home } from "../home.ts";
import { ensureLogin, quiet } from "../install.ts";
import { setAccess } from "../machines/join.ts";
import { joinedTo } from "../machines/joined.ts";
import { hubVersion } from "../machines/machines.ts";
import type { Machine } from "../prerequisites.ts";
import { readSettings, type Settings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import type { Finding, Said, WarningSaid } from "../store/store.ts";
import { shownTime } from "../chat/turns.ts";
import { machineShown } from "../sync/copies.ts";
import type { Tailscale } from "../tailscale.ts";
import { line, type Line } from "../text/catalog.ts";
import { grafanaApi, type Dashboard, type GrafanaApi } from "./api.ts";
import { containerOwned, containers, docker, dockerState, inspectOwn, imageEnvironment, networkOwned, otherGrafana, OWN, OWN_LABEL } from "./docker.ts";
import { GRAFANA_LOGIN, KEPT_FROM_GRAFANA } from "./views.ts";
import { listHeld, listSet, readValue, writeValue } from "../secrets/store.ts";

// Grafana on the main machine (page 217): two containers under the Hub's own names, Grafana itself and its front, each
// with its memory limit (GF15). The front alone is published, on the Tailscale address only, and refuses a request
// under any other name (GF02); next to a Grafana the Hub did not start it takes the next free port and leaves that one
// as it is (GF16). Grafana reads the database through its own login, every table but a login in progress and people's
// tool tokens (GF03 GF14), and uses the light theme (GF05). Its four dashboards are the Hub's files: a dashboard
// somebody changed is never written over (GF04), a new version of one is asked once on the Board (GF22), and after
// every update each one's queries run once against the database (GF21).

/** The images the containers run, pinned so an update of the Hub is what changes them. */
export const IMAGES = { grafana: "grafana/grafana-oss:11.3.0", front: "nginx:1.27-alpine" } as const;

/** The Hub's four dashboards, its own files (GF06). */
export const DASHBOARD_DIR = join(import.meta.dir, "dashboards");

export interface GrafanaDeps {
  home: Home;
  sql: SQL;
  clock: Clock;
  machine: string;
  programs: Machine;
  tailscale: Tailscale;
  /** Grafana's API at its address; the real one unless a test hands a fake. */
  api?: (base: string, host: string, password: string, signal?: AbortSignal) => GrafanaApi;
  /** Whether nothing listens on a port of an address; the system's own unless a test hands one. */
  portFree?: (host: string, port: number) => boolean;
  /** The Hub's version, whose change is an update (GF21). */
  version?: () => string;
  /** Dashboard files supplied by this release; tests can model the next release's SQL. */
  files?: () => File[];
  /** The platform and the account Grafana's container runs as there; this machine's own unless a test hands them (GF01). */
  platform?: NodeJS.Platform;
  uid?: number;
  gid?: number;
  /** Ends every Docker run of this work at once, as self-repair's stop does. */
  signal?: AbortSignal;
}

/** Where Grafana is, once the Hub started it: kept in the home, so the Board frames it without the store (GF09). */
export interface GrafanaAt { address: string; port: number }

const folder = (home: Home) => join(home.root, "grafana");
const atFile = (home: Home) => join(folder(home), "at.json");

export function grafanaAt(home: Home): GrafanaAt | null {
  if (linkFree(home.root, atFile(home), "file") !== "ok") return null;
  try { return JSON.parse(readFileSync(atFile(home), "utf8")) as GrafanaAt; } catch { return null; }
}

/** Grafana's address for a browser, framed by the Board and linked from it. */
export const grafanaUrl = (at: GrafanaAt) => `http://${at.address}:${at.port}`;

/** Whether nothing listens on `port` of `host`, by listening there for a moment. */
export function portFree(host: string, port: number): boolean {
  try { Bun.listen({ hostname: host, port, socket: { data() {} } }).stop(true); return true; } catch { return false; }
}

const hostPart = (name: string) => name.replace(/[^A-Za-z0-9.-]/g, "");

/** The front's configuration: Grafana under its own name and address, everything else closed without an answer (GF02). */
export function frontConf(address: string): string {
  return [
    "server {",
    "  listen 80 default_server;",
    "  return 444;",
    "}",
    "server {",
    "  listen 80;",
    `  server_name ${hostPart(address)};`,
    "  location / {",
    `    proxy_pass http://${OWN.grafana}:3000;`,
    "    proxy_set_header Host $host;",
    "  }",
    "}",
    "",
  ].join("\n");
}

/** Grafana's administrator password in the secret store (SE01 SE05). */
const ADMIN_SECRET = "grafana/admin";

/** Grafana's administrator password, made once by the install and listed in the store as the install's (SE02 SE05). */
async function adminPassword(d: GrafanaDeps): Promise<void> {
  if (readValue(d.home, ADMIN_SECRET) !== null) return;
  if (!ownFolder(d.home, folder(d.home))) throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: folder(d.home) }));
  writeValue(d.home, ADMIN_SECRET, randomBytes(24).toString("hex"));
  await listSet(d.sql, ADMIN_SECRET, d.machine, "install", d.clock.now());
}

/**
 * A folder of Grafana's in the Hub's home: it and every folder on its way checked for a link and made only where none
 * is, so a mount never leads Docker into another Grafana's files (GF16 X42). False when a link is on its way.
 */
function ownFolder(home: Home, path: string): boolean {
  let at = home.root;
  for (const part of relative(home.root, path).split(sep).filter(Boolean)) {
    at = join(at, part);
    const there = linkFree(home.root, at);
    if (there === "refused") return false;
    if (there === "absent") mkdirSync(at, { mode: 0o700 });
  }
  return true;
}

/** A file of Grafana's in the home, written only when it differs. */
function put(home: Home, path: string, text: string, mode = 0o644): void {
  if (!ownFolder(home, dirname(path))) throw new HubError("BEHIND_LINK", line("causeBehindLink", { path }));
  if (linkFree(home.root, path, "file") === "ok" && readFileSync(path, "utf8") === text) return;
  writeInHome(home, path, text, { mode });
}

/**
 * Grafana's login to the database (GF03 GF14): every table and view, read only, but those kept from it. Docker's
 * machine reaches the database at its Tailscale address; Grafana's connection comes from its own container, which on
 * Linux is an address of the Hub's own Docker network, so that network alone is let in for this login, as on a Docker
 * bridge a container's connection to its host keeps its own address (Docker docs, Bridge network driver).
 */
async function readerLogin(d: GrafanaDeps, address: string, network: string | null): Promise<void> {
  const file = join(d.home.passwords, GRAFANA_LOGIN);
  if (linkFree(d.home.root, file, "file") === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: file }));
  const admin = connect(d.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try {
    await quiet(admin);
    // Its password is a secret the install makes, listed on the main machine (SE02 SE05).
    if (await ensureLogin(d.home, admin, GRAFANA_LOGIN)) await listSet(d.sql, `passwords/${GRAFANA_LOGIN}`, d.machine, "install", d.clock.now());
    await admin.unsafe(`grant connect on database ${DATABASE_NAME} to ${GRAFANA_LOGIN}`);
    await admin.unsafe(`grant usage on schema public to ${GRAFANA_LOGIN}`);
    await admin.unsafe(`grant select on all tables in schema public to ${GRAFANA_LOGIN}`);
    await admin.unsafe(`revoke all on ${KEPT_FROM_GRAFANA.join(", ")} from ${GRAFANA_LOGIN}`);
    await setAccess(d.home, admin, GRAFANA_LOGIN, address, true);
    if (network) await setAccess(d.home, admin, GRAFANA_LOGIN, network, true);
  } finally { await admin.close(); }
}

/**
 * Whether Grafana's login lacks what `readerLogin` grants: the login itself, or reading a table or view of the store,
 * such as one a later release added while an Update left Grafana's step for the Board's check (GF03 IH37).
 */
export async function readerBehind(sql: SQL): Promise<boolean> {
  if (!(await sql`select 1 from pg_roles where rolname = ${GRAFANA_LOGIN}`).length) return true;
  return (await sql`select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p', 'f') and c.relname <> all(${sql.array(KEPT_FROM_GRAFANA, "text")})
      and not has_table_privilege(${GRAFANA_LOGIN}::name, c.oid, 'select') limit 1`).length > 0;
}

/** The IPv4 network of the Hub's own Docker network, as Docker gives it (docker network inspect, IPAM.Config); null when it says none. */
async function ownNetwork(d: GrafanaDeps): Promise<string | null> {
  const r = await docker(d, ["network", "inspect", "--format", "{{range .IPAM.Config}}{{.Subnet}} {{end}}", OWN.network], 30_000);
  return r?.code === 0 ? r.out.trim().split(/\s+/).find((x) => /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(x)) ?? null : null;
}

/** Health samples keep their age limit; moved chat facts remain as write-once records (GF18 MS04).
 * Chart views alone leave expired stamps, tokens and spending out.
 */
export async function expireChartFacts(sql: SQL): Promise<void> {
  await sql`delete from health_samples s using hub_zone z where s.at <= now() - make_interval(years => z.chart_years)`;
}

/** The household's time zone and chart history, kept in the store for the views (GF06 GF18). */
export async function keepZone(sql: SQL, s: Settings): Promise<void> {
  await sql`insert into hub_zone (zone, chart_years) values (${s.timeZone}, ${s.chartHistory})
            on conflict (one) do update set zone = excluded.zone, chart_years = excluded.chart_years`;
}

export type Installed =
  | { ok: true; said: Line[]; at: GrafanaAt }
  | { ok: false; why: "added" | "missing" | "stopped" | "denied" | "taken" | "address" | "failed"; said: Line[] };

/** The account Grafana runs as on Linux: the Hub's own, which owns its files there; Docker Desktop maps it elsewhere. */
const userOf = (d: GrafanaDeps): string | null => ((d.platform ?? process.platform) === "linux" ? `${d.uid ?? process.getuid?.() ?? 0}:${d.gid ?? process.getgid?.() ?? 0}` : null);

/** Each container's mounts, as `source:destination`, and its arguments to `docker run` (GF01 GF15 GF02). */
function wanted(d: GrafanaDeps, s: Settings, at: GrafanaAt): Record<"grafana" | "front", { args: string[]; mounts: string[]; user: string }> {
  const f = folder(d.home);
  const mounts = {
    grafana: [`${join(f, "data")}:/var/lib/grafana`, `${join(f, "provisioning")}:/etc/grafana/provisioning`, `${join(f, "admin-password")}:/etc/grafana/hub/admin-password`, `${join(d.home.passwords, GRAFANA_LOGIN)}:/etc/grafana/hub/database-password`,
    ].sort(),
    front: [`${join(f, "front.conf")}:/etc/nginx/conf.d/default.conf`],
  };
  const ro = (m: string) => (m.endsWith(":/var/lib/grafana") ? m : `${m}:ro`);
  const user = userOf(d);
  return {
    grafana: { mounts: mounts.grafana, user: user ?? "472", args: ["run", "--detach", "--name", OWN.grafana, "--label", `${OWN_LABEL}=grafana`, "--network", OWN.network, "--memory", `${s.grafanaMemory}m`,
      "--restart", "unless-stopped", ...(user ? ["--user", user] : []),
      "--env", "GF_USERS_DEFAULT_THEME=light", "--env", "GF_SECURITY_ALLOW_EMBEDDING=true",
      // The household reaches it over Tailscale only, with no sign-in, as the Board (X30): people curate the dashboards.
      "--env", "GF_AUTH_ANONYMOUS_ENABLED=true", "--env", "GF_AUTH_ANONYMOUS_ORG_ROLE=Editor", "--env", `GF_SERVER_DOMAIN=${at.address}`,
      "--env", "GF_SECURITY_ADMIN_PASSWORD__FILE=/etc/grafana/hub/admin-password", "--env", "GF_HUB_DATABASE_PASSWORD__FILE=/etc/grafana/hub/database-password", "--env", "GF_ANALYTICS_REPORTING_ENABLED=false",
      ...mounts.grafana.flatMap((m) => ["--volume", ro(m)]), IMAGES.grafana] },
    front: { mounts: mounts.front, user: "", args: ["run", "--detach", "--name", OWN.front, "--label", `${OWN_LABEL}=front`, "--network", OWN.network, "--memory", `${s.grafanaFrontMemory}m`,
      "--restart", "unless-stopped", "--publish", `${at.address}:${at.port}:80`, ...mounts.front.flatMap((m) => ["--volume", ro(m)]), IMAGES.front] },
  };
}

/** Stable per-difference identity: two configuration failures must not collapse into one warning (GF17). */
export interface Difference { part: "grafana" | "front"; what: Said["key"]; key?: string; again?: boolean }

export const datasourceSettings = (at: GrafanaAt) => ({
  type: "grafana-postgresql-datasource", url: `${at.address}:${DATABASE_PORT}`, user: GRAFANA_LOGIN,
  access: "proxy", basicAuth: false, withCredentials: false,
  jsonData: { database: DATABASE_NAME, sslmode: "disable" }, secureJsonFields: { password: true },
});

/** The one provisioning-file renderer, used by installation and comparison (GF17). */
// Grafana 11.3.0's /run.sh expands GF_*__FILE in memory before provisioning expands $variables.
// Mount the registered value once; neither provisioning nor Docker's saved environment holds the password (SE04).
function datasourceConf(at: GrafanaAt): string {
  const ds = datasourceSettings(at);
  return ["apiVersion: 1", "datasources:", "  - name: imprnt Hub", "    uid: imprnt-hub",
    `    type: ${ds.type}`, `    url: ${ds.url}`, `    user: ${ds.user}`, "    jsonData:",
    `      database: ${ds.jsonData.database}`, `      sslmode: ${ds.jsonData.sslmode}`, "    secureJsonData:",
    "      password: $GF_HUB_DATABASE_PASSWORD", ""].join("\n");
}

const envMap = (env: string[]) => Object.fromEntries(env.map((e) => { const at = e.indexOf("="); return [e.slice(0, at), e.slice(at + 1)]; }));
const ordered = (values: unknown[]) => values.map((v) => JSON.stringify(v)).sort().join("\n");

/** Every owned setting, binding and configuration file compared; observation never writes (GF02 GF17). */
export async function differences(d: GrafanaDeps, s: Settings, at: GrafanaAt): Promise<Difference[]> {
  const out: Difference[] = [];
  const want = wanted(d, s, at);
  for (const part of ["grafana", "front"] as const) {
    const c = await inspectOwn(d, OWN[part]);
    const add = (what: Said["key"], key?: string) => out.push({ part, what, ...(key ? { key } : {}) });
    if (!c || !c.running) { add("repairGrafanaGone"); continue; }
    if (c.memory !== (part === "grafana" ? s.grafanaMemory : s.grafanaFrontMemory) * 1024 * 1024) add("repairGrafanaMemory");
    if (c.image !== IMAGES[part]) add("repairGrafanaImage");
    const mounts = want[part].mounts.map((m) => `${m}:${m.endsWith(":/var/lib/grafana") ? "rw" : "ro"}`);
    if (c.mounts.join("\n") !== mounts.join("\n")) add("repairGrafanaFiles", "mounts");
    if (c.user !== want[part].user) add("repairGrafanaFiles", "user");
    const ports = part === "front" ? [{ host: at.address, port: at.port, target: "80/tcp" }] : [];
    if (ordered(c.bindings) !== ordered(ports) || ordered(c.published) !== ordered(ports) || c.publishAll) add("repairGrafanaPort", "bindings");
    if (c.network !== OWN.network || c.networks.join("\n") !== OWN.network) add("repairGrafanaAddress", "network");
    if (c.restart !== "unless-stopped") add("repairGrafanaFiles", "restart");
    const base = await imageEnvironment(d, IMAGES[part]);
    if (!base) add("repairGrafanaFiles", "environment");
    else {
      const args = want[part].args;
      const expected = envMap([...base, ...args.flatMap((arg, i) => arg === "--env" ? [args[i + 1]!] : [])]);
      const actual = envMap(c.env);
      for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
        if (actual[key] !== expected[key]) add("repairGrafanaFiles", `environment:${key}`);
      }
    }
    for (const mount of want[part].mounts) {
      const path = mount.slice(0, mount.indexOf(":"));
      if (path.endsWith("front.conf")) continue; // Its content check also validates the path.
      const leaf = path.endsWith("admin-password") || path === join(d.home.passwords, GRAFANA_LOGIN) ? "file" : "folder";
      if (linkFree(d.home.root, path, leaf) !== "ok") add("repairGrafanaFiles", `path:${relative(folder(d.home), path)}`);
    }
    const password = readValue(d.home, `passwords/${GRAFANA_LOGIN}`);
    const files = part === "front" ? { "front.conf": frontConf(at.address) }
      : { "provisioning/datasources/hub.yaml": password === null ? null : datasourceConf(at) };
    for (const [file, text] of Object.entries(files)) {
      const path = join(folder(d.home), file);
      if (text === null || linkFree(d.home.root, path, "file") !== "ok" || readFileSync(path, "utf8") !== text) add("repairGrafanaFiles", `contents:${file}`);
    }
  }
  return out;
}

/**
 * Where Grafana is to answer: this machine's Tailscale address, which the Address setting may only name again, never
 * another, so it never answers outside Tailscale (GF02); and the port the settings ask for, or, while another program
 * holds it, the one its own front has or the next free one after it (GF16). A reason when the address is not this
 * machine's Tailscale address.
 */
async function where(d: GrafanaDeps, s: Settings): Promise<{ at: GrafanaAt; other: boolean } | { refused: WarningSaid } | null> {
  const own = await d.tailscale.address();
  if (own === null) return null;
  if (s.grafanaAddress !== null && s.grafanaAddress !== own) return { refused: { key: "grafanaNotTailscale", slots: { address: s.grafanaAddress } } };
  const address = own;
  const listed = await containers(d) ?? [];
  const other = listed.some(otherGrafana);
  const free = d.portFree ?? portFree;
  const front = await inspectOwn(d, OWN.front);
  const holds = front?.binding?.host === address ? front.binding.port : null;
  if (holds === s.grafanaPort || free(address, s.grafanaPort)) return { at: { address, port: s.grafanaPort }, other };
  if (holds !== null) return { at: { address, port: holds }, other };
  let port = s.grafanaPort;
  while (port < 65535 && !free(address, port)) port++;
  return { at: { address, port }, other };
}

/** The Hub's names in Docker that something else holds: never inspected, reused or called (GF16). */
async function taken(d: GrafanaDeps): Promise<boolean | null> {
  const owned = [await containerOwned(d, OWN.grafana), await containerOwned(d, OWN.front), await networkOwned(d)];
  if (owned.includes(null)) return null;
  return owned.includes("foreign");
}

/**
 * Grafana's install step (GF01 SR08): on the main machine, with Docker running. Only its own containers are made, and
 * one of its own that differs from the settings, or is named in `again`, is made again; a container or network of its
 * name that is not its own is never touched, and the step stops. Run again with nothing different, it changes nothing.
 */
export async function installGrafana(d: GrafanaDeps, again: ("grafana" | "front")[] = []): Promise<Installed> {
  const machine = await machineShown(d.sql, d.machine);
  if (joinedTo(d.home)) return { ok: false, why: "added", said: [line("grafanaNotMain")] };
  const state = await dockerState(d);
  if (state === "missing") return { ok: false, why: "missing", said: [line("grafanaNoDocker", { machine })] };
  if (state === "denied") return { ok: false, why: "denied", said: [line("grafanaDockerDenied", { machine })] };
  if (state === "stopped") return { ok: false, why: "stopped", said: [line("grafanaDockerNotRunning", { machine })] };
  const foreign = await taken(d);
  // Docker that cannot list its containers or networks says nothing of whose its names are.
  if (foreign === null) return { ok: false, why: "failed", said: [line("grafanaNoList", { machine })] };
  if (foreign) return { ok: false, why: "taken", said: [line("grafanaTakenCli", { machine })] };
  const s = readSettings(d.home.settings).settings;
  const w = await where(d, s);
  if (!w) return { ok: false, why: "failed", said: [line("grafanaNoAddress", { machine })] };
  if ("refused" in w) return { ok: false, why: "address", said: [said(w.refused)] };
  const out: Line[] = [];
  if (w.other) out.push(line("grafanaNextPort", { machine, portNumber: w.at.port }));
  await keepZone(d.sql, s);
  if ((await networkOwned(d)) === "absent") await docker(d, ["network", "create", "--label", `${OWN_LABEL}=network`, OWN.network], 30_000);
  await readerLogin(d, w.at.address, (d.platform ?? process.platform) === "linux" ? await ownNetwork(d) : null);
  if (!ownFolder(d.home, join(folder(d.home), "data")) || !ownFolder(d.home, join(folder(d.home), "provisioning", "datasources"))) return { ok: false, why: "failed", said: [line("grafanaBehindLink", { path: folder(d.home) })] };
  await adminPassword(d);
  // A Grafana installed before the store had a list keeps its values, listed now (SE02).
  await listHeld(d.sql, d.home, d.machine);
  // Keep the differences from before replacing mounted files: nginx must restart to read a changed host filter.
  const diffs = await differences(d, s, w.at);
  put(d.home, join(folder(d.home), "front.conf"), frontConf(w.at.address));
  put(d.home, join(folder(d.home), "provisioning", "datasources", "hub.yaml"), datasourceConf(w.at), 0o600);
  const runs = wanted(d, s, w.at);
  for (const part of ["grafana", "front"] as const) {
    if (!diffs.some((x) => x.part === part) && !again.includes(part)) continue;
    // Only a container whose label says it is the Hub's own is ever removed.
    // Each command has its own time; only `run`, which may pull Grafana's image first, gets Docker's longest (GF23).
    if ((await containerOwned(d, OWN[part])) === "ours") await docker(d, ["rm", "--force", OWN[part]], 30_000);
    const r = await docker(d, runs[part].args);
    if (!r || r.code !== 0) return { ok: false, why: "failed", said: [...out, line("grafanaRunFailed", { machine })] };
  }
  writeInHome(d.home, atFile(d.home), JSON.stringify(w.at) + "\n");
  await d.sql`insert into grafana_state (machine, address, port, started_at) values (${d.machine}, ${w.at.address}, ${w.at.port}, ${d.clock.now()})
              on conflict (one) do update set machine = excluded.machine, address = excluded.address, port = excluded.port`;
  out.push(line("grafanaInstalled", { machine, address: w.at.address, portNumber: w.at.port }));
  return { ok: true, said: out, at: w.at };
}

/** Where Grafana is to answer now and whether its names are its own, for the check: what `installGrafana` would aim at. */
export async function aimed(d: GrafanaDeps): Promise<{ at: GrafanaAt } | { refused: WarningSaid } | { taken: true } | null> {
  const foreign = await taken(d);
  if (foreign === null) return null;
  if (foreign) return { taken: true };
  const w = await where(d, readSettings(d.home.settings).settings);
  if (!w) return null;
  return "refused" in w ? w : { at: w.at };
}

/** The API of the Grafana the Hub runs. */
/**
 * The one way to Grafana's API (GF16): only while every container and network of its names is the Hub's own by its
 * label, and with the password the install made, which reading never makes. Null otherwise, and nothing is asked.
 */
export async function apiOf(d: GrafanaDeps, at: GrafanaAt): Promise<GrafanaApi | null> {
  if ((await taken(d)) !== false) return null;
  // Absent is not ours: both of the Hub's own containers there and running, its front on the port it saved.
  const [g, front] = [await inspectOwn(d, OWN.grafana), await inspectOwn(d, OWN.front)];
  if (!g?.running || !front?.running || (await networkOwned(d)) !== "ours" || !front.bindings.some((b) => b.host === at.address && b.port === at.port && b.target === "80/tcp")) return null;
  // The password the install made, which reading never makes.
  const password = readValue(d.home, ADMIN_SECRET);
  return password === null ? null : (d.api ?? grafanaApi)(grafanaUrl(at), at.address, password, d.signal);
}

// ---- The dashboards ----

export interface File { uid: string; title: string; hash: string; json: Dashboard }

/** The Hub's dashboards as its files hold them. */
export function dashboardFiles(dir = DASHBOARD_DIR): File[] {
  return readdirSync(dir).filter((n) => n.endsWith(".json")).sort().map((n) => {
    const text = readFileSync(join(dir, n), "utf8");
    const json = JSON.parse(text) as Dashboard;
    return { uid: json.uid, title: json.title.replace(WORD, (_m, key: string) => line(key as Parameters<typeof line>[0])), hash: createHash("sha256").update(text).digest("hex").slice(0, 16), json };
  });
}

/** A catalog key in a dashboard file, which its words replace as the file is made ready (X18). */
export const WORD = /\{\{t:([A-Za-z0-9]+)\}\}/g;

/** A dashboard file made ready for this household: its words from the catalog, its time zone, and the Board's address its links open (GF06 GF12 X18). */
export function prepared(f: File, s: Settings, board: string): Dashboard {
  const text = JSON.stringify(f.json).replace(WORD, (_m, key: string) => JSON.stringify(line(key as Parameters<typeof line>[0])).slice(1, -1));
  return JSON.parse(text.replaceAll("__HUB_ZONE__", s.timeZone).replaceAll("__HUB_BOARD__", board)) as Dashboard;
}

const boardOf = (s: Settings, at: GrafanaAt) => `http://${s.address ?? at.address}:${s.port}`;

/**
 * A dashboard's content as a hash, its id and version left out, with its keys in order: a dashboard is the Hub's own
 * only while this equals the hash of what the Hub last wrote, as Grafana gave it back (GF04).
 */
export function contentHash(d: Dashboard): string {
  const { id: _id, version: _v, ...rest } = d as Dashboard & { id?: unknown };
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
  return createHash("sha256").update(JSON.stringify(sorted(rest))).digest("hex");
}

/** What the Hub wrote, as Grafana has it now: its hash, kept as the Hub's own (GF04). */
const writtenHash = async (api: GrafanaApi, uid: string, version: number): Promise<string | null> => {
  // The accepted write and its ownership record finish together before cancellation returns (GF04).
  const back = await api.get(uid, null);
  return back?.version === version ? contentHash(back) : null;
};

/** What the Hub's dashboards need now, read only: those to write, those to ask about, and whether a restore's saved ones are due. */
export async function dashboardsDue(d: GrafanaDeps, api: GrafanaApi, files = d.files?.() ?? dashboardFiles()): Promise<boolean> {
  const s = readSettings(d.home.settings).settings;
  const at = grafanaAt(d.home);
  if (!at) return false;
  if ((await d.sql`select import_saved from grafana_state` as { import_saved: boolean }[])[0]?.import_saved) return true;
  for (const f of files) {
    const row = (await d.sql`select * from grafana_dashboards where uid = ${f.uid}` as { written_hash: string | null; rendered_hash: string | null; file_hash: string; asked: string | null }[])[0];
    const now = await api.get(f.uid);
    if (!now) return true;
    if (row?.file_hash === f.hash && (contentHash(now) !== row.written_hash || contentHash(prepared(f, s, boardOf(s, at))) === row.rendered_hash)) continue;
    const changed = !row || contentHash(now) !== row.written_hash;
    if (!changed || (row && row.asked !== f.hash && row.asked !== `no:${f.hash}` && !row.asked?.startsWith("taking:"))) return true;
  }
  return false;
}

/**
 * The Hub's dashboards in Grafana (GF04 GF22), the install step's own part: one not there is written; one as the Hub
 * last wrote it gets the new version of its file, saved only over that version, so a change somebody saved meanwhile
 * is refused and kept, and the next check asks about it; one somebody changed is never written over, and a new
 * version of it is asked once on the Board.
 */
export async function syncDashboards(d: GrafanaDeps, api: GrafanaApi, files = d.files?.() ?? dashboardFiles()): Promise<void> {
  const s = readSettings(d.home.settings).settings;
  const at = grafanaAt(d.home);
  if (!at) return;
  for (const f of files) {
    d.signal?.throwIfAborted();
    const row = (await d.sql`select * from grafana_dashboards where uid = ${f.uid}` as { written_hash: string | null; rendered_hash: string | null; file_hash: string; asked: string | null }[])[0];
    const now = await api.get(f.uid);
    if (!now) {
      d.signal?.throwIfAborted();
      const version = await api.put(prepared(f, s, boardOf(s, at)), null);
      if (version === "conflict") continue;
      await d.sql`update grafana_state set version = null`;
      const hash = await writtenHash(api, f.uid, version);
      await d.sql`insert into grafana_dashboards (uid, name, written_version, written_hash, file_hash, rendered_hash) values (${f.uid}, ${f.title}, ${version}, ${hash}, ${f.hash}, ${contentHash(prepared(f, s, boardOf(s, at)))})
                  on conflict (uid) do update set written_version = excluded.written_version, written_hash = excluded.written_hash, file_hash = excluded.file_hash, rendered_hash = excluded.rendered_hash, asked = null`;
      continue;
    }
    const changed = !row || contentHash(now) !== row.written_hash;
    if (row?.file_hash === f.hash && (contentHash(now) !== row.written_hash || contentHash(prepared(f, s, boardOf(s, at))) === row.rendered_hash)) continue;
    if (!changed) {
      d.signal?.throwIfAborted();
      const version = await api.put({ ...prepared(f, s, boardOf(s, at)), version: now.version }, null);
      if (version !== "conflict") await d.sql`update grafana_state set version = null`;
      if (version !== "conflict") await d.sql`update grafana_dashboards set written_version = ${version}, written_hash = ${await writtenHash(api, f.uid, version)}, file_hash = ${f.hash}, rendered_hash = ${contentHash(prepared(f, s, boardOf(s, at)))} where uid = ${f.uid}`;
      continue;
    }
    // Changed by somebody: kept as it is, and the new version asked once (GF22).
    if (row && row.asked !== f.hash && row.asked !== `no:${f.hash}`) await d.sql`update grafana_dashboards set asked = ${f.hash}, asked_at = ${d.clock.now()} where uid = ${f.uid}`;
  }
  d.signal?.throwIfAborted();
}

/** Every dashboard in Grafana as it is now, the Hub's and people's, kept in the store so a restore brings them back (SR27). */
export async function keepSaved(d: GrafanaDeps, api: GrafanaApi): Promise<void> {
  for (const x of await api.list()) {
    const json = await api.get(x.uid);
    if (json) await d.sql`insert into grafana_saved (uid, json) values (${x.uid}, ${json}) on conflict (uid) do update set json = excluded.json`;
  }
}

/**
 * Yes or No on the Board's question (GF22 AP20): the press names the version it was asked about, and only that
 * version's question, claimed once, counts; a press on an older one approves nothing (AP07). Yes keeps the changed
 * one as a copy of its own, "{name} (yours)", a later copy named by its day so none is written over, and installs the
 * new one only over the changed version it kept, so a change saved meanwhile is kept and asked about again. No keeps
 * it as it is and is never asked again for that version.
 */
export async function answerNewVersion(d: GrafanaDeps, api: GrafanaApi, uid: string, offered: string, yes: boolean, files = d.files?.() ?? dashboardFiles()): Promise<boolean> {
  const f = files.find((x) => x.uid === uid);
  const at = grafanaAt(d.home);
  if (!f || f.hash !== offered || !at) return false;
  return await d.sql.begin(async (tx) => {
    // Hold the question until its work ends. A process loss rolls back the claim so the question remains usable (GF22).
    d = { ...d, sql: tx };
    // The first press takes the question; any other, or one on another version, finds it taken.
    const claimed = await d.sql`update grafana_dashboards set asked = ${yes ? `taking:${offered}` : `no:${offered}`} where uid = ${uid} and asked = ${offered} returning name` as { name: string }[];
    if (!claimed.length) return false;
    if (!yes) return true;
    // The claim given back, its exact value matched, whenever the work does not finish: the question is asked again.
    const release = () => d.sql`update grafana_dashboards set asked = ${offered} where uid = ${uid} and asked = ${`taking:${offered}`}`;
    try {
      const theirs = await api.get(uid);
      if (!theirs) { await release(); return false; }
      const { id: _id, version, ...kept } = theirs as Dashboard & { id?: unknown };
      // A UID and a name no dashboard has, whatever copies a restore brought back (GF22).
      const listed = await api.list();
      const taken = new Set(listed.map((x) => x.uid));
      const titles = new Set(listed.map((x) => x.title));
      const date = shownTime(d.clock.now(), readSettings(d.home.settings).settings.timeZone);
      let i = 0;
      let copyUid: string, title: Line;
      do {
        copyUid = i ? `${uid}-yours-${i}` : `${uid}-yours`;
        title = i === 0 ? line("grafanaYours", { name: theirs.title }) : i === 1 ? line("grafanaYoursAgain", { name: theirs.title, date }) : line("grafanaYoursNth", { name: theirs.title, date, copy: i });
        i++;
      } while (taken.has(copyUid) || titles.has(title));
      if ((await api.put({ ...kept, uid: copyUid, title })) === "conflict") { await release(); return false; }
      const s = readSettings(d.home.settings).settings;
      d.signal?.throwIfAborted();
      const written = await api.put({ ...prepared(f, s, boardOf(s, at)), version }, null);
      if (written === "conflict") { await release(); return false; }
      // The update may have checked the old SQL while this question waited for Yes (GF21).
      await d.sql`update grafana_state set version = null`;
      await d.sql`update grafana_dashboards set written_version = ${written}, written_hash = ${await writtenHash(api, uid, written)}, file_hash = ${f.hash}, rendered_hash = ${contentHash(prepared(f, s, boardOf(s, at)))}, asked = null where uid = ${uid} and asked = ${`taking:${offered}`}`;
      return true;
    } catch (e) { await release(); throw e; }
  });
}

/** After a whole restore the saved dashboards go back into Grafana once it answers (SR27): marked by the restore. */
export async function afterRestore(sql: SQL): Promise<void> {
  await sql`update grafana_state set import_saved = true`;
}

/** The saved dashboards Grafana does not have, written back; once, after a restore (SR27). */
export async function importSaved(d: GrafanaDeps, api: GrafanaApi): Promise<number> {
  const due = (await d.sql`select import_saved from grafana_state` as { import_saved: boolean }[])[0]?.import_saved;
  if (!due) return 0;
  let n = 0;
  for (const x of await d.sql`select uid, json from grafana_saved order by uid` as { uid: string; json: Dashboard }[]) {
    if (await api.get(x.uid)) continue;
    const { id: _id, version: saved, ...json } = x.json as Dashboard & { id?: unknown };
    d.signal?.throwIfAborted();
    const version = await api.put(json as Dashboard, null);
    if (version === "conflict") continue;
    await d.sql`update grafana_state set version = null`;
    n++;
    // The Hub's own come back as the restore saved them: one the Hub had written as it was is the Hub's at its new
    // version; one somebody had changed stays changed, so no update writes over it (GF04). One Grafana still had is
    // left as the store knows it, a change made there since included.
    // The Hub's own only when what the restore saved is what the Hub wrote, by its content.
    const row = (await d.sql`select written_hash from grafana_dashboards where uid = ${x.uid}` as { written_hash: string | null }[])[0];
    void saved;
    if (row) {
      const hash = contentHash(x.json) === row.written_hash ? await writtenHash(api, x.uid, version) : "";
      await d.sql`update grafana_dashboards set written_hash = ${hash} where uid = ${x.uid}`;
    }
    d.signal?.throwIfAborted();
  }
  d.signal?.throwIfAborted();
  await d.sql`update grafana_state set import_saved = false`;
  return n;
}

// ---- The queries after an update (GF21) ----

/**
 * The dashboards' queries, run as Grafana runs them (GF21): after every update of the Hub each dashboard once, as
 * Grafana has it now, a changed one too; between updates only those a warning is open for, so one fixed since clears
 * (X06). One that fails is one warning with Fix with an agent (SR20). Read only: the findings, with the version they
 * were looked at for, which the check keeps once they are settled.
 */
export async function queryFindings(d: GrafanaDeps, api: GrafanaApi): Promise<{ findings: Finding[]; version: string }> {
  const version = (d.version ?? hubVersion)();
  const ran = (await d.sql`select version from grafana_state` as { version: string | null }[])[0];
  const open = new Set((await d.sql`select key from warnings where machine = ${d.machine} and kind = 'grafana-query'` as { key: string }[]).map((w) => w.key.slice(w.key.indexOf("grafana-query:") + "grafana-query:".length)));
  const all = !!ran && ran.version !== version;
  const reader = connect(d.home, GRAFANA_LOGIN, DATABASE_NAME, 1);
  const found: Finding[] = [];
  try {
    for (const x of await api.list()) {
      if (!all && !open.has(x.uid)) continue;
      const dash = await api.get(x.uid);
      if (!dash) continue;
      const n = await failingQueries(reader, dash, d.clock.now());
      if (n) found.push({ kind: "grafana-query", subject: x.uid, what: { key: "grafanaChartsFail", slots: { dashboard: dash.title, n, version } }, todo: { key: "repairNoTodo" }, facts: [] });
    }
  } finally { await reader.close({ timeout: 0 }).catch(() => {}); }
  return { findings: found, version };
}
