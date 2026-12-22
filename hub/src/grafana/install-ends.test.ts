import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { install } from "../install.ts";
import { HubError } from "../errors.ts";
import { ServiceError } from "../services.ts";
import { machineLogin } from "../home.ts";
import { rigOf } from "../repair/test-repair.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { line } from "../text/catalog.ts";
import { CLI, doneAll, freePort, testHome, testPlatform, type TestHome } from "../test-home.ts";
import { installGrafana } from "./grafana.ts";
import { OWN } from "./docker.ts";
import { installFakeDocker, whileHanging, type DockerState, type FakeDocker } from "./test-docker.ts";
import { GRAFANA_LOGIN } from "./views.ts";

// A Grafana the person chose, Docker already there or installed after their yes, that was not set up is a part that
// failed, whatever stopped it: the install says why, goes on with the rest and ends with a failing status, and never
// says nothing changed. Only their no to Docker is a plain decline (IH24 GF01).

afterEach(doneAll);

const SLOW = 120_000;
const WAITING = line("installDockerWaiting");
const PARTLY = line("installPartly");

/**
 * A person's install at a terminal: their answers in order, then none. When it says it waits for Docker Desktop, the
 * Hub's clock moves past the wait, or `waiting` does what the test needs instead.
 */
async function installAt(t: TestHome, o: { platform?: NodeJS.Platform; answers?: string[]; stage?: string; signal?: AbortSignal; waiting?: () => void } = {}) {
  const said: string[] = [];
  const queue = [...(o.answers ?? ["main", ""])];
  const code = await install({
    ...t, platform: o.platform ?? testPlatform(), terminal: () => true, hub: { bun: process.execPath, cli: CLI }, ...(o.signal ? { signal: o.signal } : {}),
    say: (...lines) => { said.push(...lines); if (lines.includes(WAITING)) (o.waiting ?? (() => t.clock.advance(2 * 60_000)))(); },
    ask: async (q) => { said.push(q); return queue.length ? queue.shift()! : null; },
  }, o.stage);
  return { code, said };
}

const foreign = { name: OWN.grafana, image: "grafana/grafana-oss:11.3.0", labels: {}, running: true, memory: 0, binding: null };
/** Docker that answers `info` but whose `ps` fails, as a daemon that times out between two commands does. */
function psFails(t: TestHome) {
  writeFileSync(join(t.bin, "docker"), `#!/bin/sh\nif [ "$1" = ps ]; then echo "Error response from daemon: i/o timeout" >&2; exit 1; fi\nexec "${process.execPath}" "${join(import.meta.dir, "test-docker.ts")}" "${join(t.bin, "docker")}" "$@"\n`);
  chmodSync(join(t.bin, "docker"), 0o755);
}

/** Grafana's reader password file a link to a file elsewhere, which the Hub never writes through. */
function readerLinked(t: TestHome) {
  const file = join(t.home.passwords, GRAFANA_LOGIN);
  mkdirSync(join(t.root, "elsewhere"), { recursive: true });
  if (existsSync(file)) renameSync(file, join(t.root, "elsewhere", "pw"));
  symlinkSync(join(t.root, "elsewhere", "pw"), file);
}

const causes: { cause: string; docker: Partial<DockerState>; settings?: Record<string, string>; setup?: (t: TestHome) => (() => void) | void; says: (machine: string, t: TestHome) => string; never?: (machine: string, t: TestHome) => string }[] = [
  { cause: line("chartsDockerStoppedValue"), docker: { running: false }, says: (m) => line("grafanaDockerNotRunning", { machine: m }) },
  { cause: "this account may not use Docker", docker: { denied: true }, says: (m) => line("grafanaDockerDenied", { machine: m }) },
  { cause: "its names are another's", docker: { containers: [foreign] }, says: (m) => line("grafanaTakenCli", { machine: m }) },
  { cause: "its address is not this machine's", docker: {}, settings: { grafanaAddress: "100.64.0.9" }, says: () => line("grafanaNotTailscale", { address: "100.64.0.9" }) },
  { cause: "docker run fails", docker: { failRun: true }, says: (m) => line("grafanaRunFailed", { machine: m }) },
  { cause: "Docker cannot list its containers", docker: {}, setup: psFails, says: (m) => line("grafanaNoList", { machine: m }), never: (m) => line("grafanaTakenCli", { machine: m }) },
  { cause: "its folder is behind a link", docker: {}, setup: (t) => { mkdirSync(join(t.root, "elsewhere"), { recursive: true }); symlinkSync(join(t.root, "elsewhere"), join(t.home.root, "grafana")); },
    says: (_m, t) => line("grafanaBehindLink", { path: join(t.home.root, "grafana") }), never: (_m, t) => line("causeBehindLink", { path: join(t.home.root, "grafana") }) },
  { cause: "its reader password is behind a link", docker: {}, setup: readerLinked,
    says: (_m, t) => line("grafanaStepFailed", { cause: line("causeBehindLink", { path: join(t.home.passwords, GRAFANA_LOGIN) }) }) },
  // A throw that is not the Hub's own: Grafana's folder that its account may not write into.
  { cause: "its step throws what the Hub did not expect", docker: {}, setup: (t) => {
    const at = join(t.home.root, "grafana");
    mkdirSync(at, { recursive: true });
    chmodSync(at, 0o500);
    return () => chmodSync(at, 0o700);
  }, says: () => line("grafanaStepFailed", { cause: line("grafanaCauseUnexpected") }) },
];

for (const c of causes)
test(`[IH24][GF01] Grafana not set up because ${c.cause}: its stage and a whole rerun say why and fail, never nothing changed`, async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  installFakeDocker(t.bin, join(t.root, "docker"), c.docker);
  expect(saveSettings(t.home.settings, { grafanaPort: String(freePort()), ...c.settings }, readSettings(t.home.settings).version).ok).toBe(true);
  const undo = c.setup?.(t);
  try {
    const says = c.says(t.machine, t);
    const stage = await installAt(t, { answers: ["main"], stage: "grafana" });
    expect(stage.code, stage.said.join("\n")).toBe(2);
    expect(stage.said).toContain(says);
    const whole = await installAt(t, { answers: ["main"] });
    expect(whole.code, whole.said.join("\n")).toBe(2);
    expect(whole.said).toContain(says);
    for (const r of [stage, whole]) {
      // One line per cause, the part named in it: never a line beside it that names no part.
      expect(r.said.filter((l) => l === says)).toHaveLength(1);
      if (c.never) expect(r.said).not.toContain(c.never(t.machine, t));
    }
    // The install went on past Grafana to its own last line, the check's findings after it.
    expect(whole.said.indexOf(PARTLY)).toBeGreaterThan(whole.said.indexOf(says));
    expect(whole.said).not.toContain(line("installNothingChanged"));
    expect(whole.said).not.toContain(line("installDone"));
  } finally { undo?.(); }
}, SLOW);

test("[IH24][GF01][X35] Docker that does not list its containers in time: a person's install names that cause in one line and fails, never parts with nothing above", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const docker = installFakeDocker(t.bin, join(t.root, "docker"), { hangs: ["ps"] });
  expect(saveSettings(t.home.settings, { grafanaPort: String(freePort()) }, readSettings(t.home.settings).version).ok).toBe(true);
  const says = line("grafanaNoList", { machine: t.machine });
  for (const stage of ["grafana", undefined]) {
    const running = installAt(t, { answers: ["main"], ...(stage ? { stage } : {}) });
    await whileHanging(docker, t.clock, running);
    const r = await running;
    expect(r.code, r.said.join("\n")).toBe(2);
    expect(r.said.filter((l) => l === says)).toHaveLength(1);
    expect(r.said).not.toContain(line("grafanaTakenCli", { machine: t.machine }));
    if (!stage) expect(r.said.indexOf(PARTLY)).toBeGreaterThan(r.said.indexOf(says));
  }
}, SLOW);

test("[IH24][GF01] a no to Docker's install is a plain decline: the install ends well, its stage too", async () => {
  const t = testHome();
  const whole = await installAt(t, { answers: ["main", "", "", "", "no"] });
  expect(whole.said).toContain(line("grafanaDockerAsked"));
  expect(whole.code, whole.said.join("\n")).toBe(0);
  expect(whole.said).not.toContain(PARTLY);
  const stage = await installAt(t, { answers: ["main", "no"], stage: "grafana" });
  expect(stage.code).toBe(0);
  expect(stage.said).not.toContain(PARTLY);
}, SLOW);

/** A Mac whose Docker comes with the install's brew command, Docker Desktop not answering after `open -a Docker` until a test starts it. */
function macWithoutDocker() {
  let docker: FakeDocker | null = null;
  const t = testHome({ runs: (c) => {
    if (c.join(" ") === "brew install --cask docker") docker = installFakeDocker(t.bin, join(t.root, "docker"), { running: false });
    return 0;
  } });
  return { t, docker: () => docker! };
}

test("[IH24][GF01] a Mac's first install waits for Docker Desktop, then says it is stopped and fails; self-repair sets Grafana up once it runs", async () => {
  const { t, docker } = macWithoutDocker();
  const r = await installAt(t, { platform: "darwin", answers: ["main", "", "", "", "yes"] });
  expect(t.runner.ran).toContainEqual(["open", "-a", "Docker"]);
  const waited = r.said.indexOf(WAITING), stopped = r.said.indexOf(line("grafanaDockerNotRunning", { machine: t.machine }));
  expect(waited).toBeGreaterThan(-1);
  expect(stopped).toBeGreaterThan(waited);
  expect(r.said).toContain(PARTLY);
  expect(r.said).not.toContain(line("installDone"));
  expect(r.code).toBe(2);
  // Once Docker runs, self-repair's pass makes Grafana with its install step.
  docker().start();
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  try {
    expect(saveSettings(t.home.settings, { grafanaPort: String(freePort()) }, readSettings(t.home.settings).version).ok).toBe(true);
    await rigOf(t, sql, { grafana: { platform: "darwin" } }).pass();
    expect(docker().container(OWN.grafana)?.running).toBe(true);
    expect(docker().container(OWN.front)?.running).toBe(true);
  } finally { await sql.close(); }
}, SLOW);

test("[IH24][GF01] a Mac's first install that Docker Desktop answers during the wait sets Grafana up and ends well", async () => {
  // Docker Desktop answers some seconds into the wait, as it does once its own start is done: only after the wait has
  // asked it twice and found it stopped, so a wait that asks once and then sits out its two minutes fails here.
  const { t, docker } = macWithoutDocker();
  const port = freePort();
  let saved = false;
  let watch: ReturnType<typeof setInterval> | undefined;
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  const r = await installAt(t, { platform: "darwin", answers: ["main", "", "", "", "yes"], waiting: () => {
    saved = saveSettings(t.home.settings, { grafanaPort: String(port) }, readSettings(t.home.settings).version).ok;
    const before = docker().calls().length;
    watch = setInterval(() => {
      if (docker().calls().slice(before).filter((c) => c[0] === "info").length < 2) return;
      clearInterval(watch);
      docker().start();
    }, 50);
    // A wait that stopped asking ends at its deadline rather than hold the test for two minutes.
    giveUp = setTimeout(() => t.clock.advance(2 * 60_000), 15_000);
  } });
  clearInterval(watch);
  clearTimeout(giveUp);
  expect(saved).toBe(true);
  expect(r.said).toContain(WAITING);
  expect(r.said).toContain(line("grafanaInstalled", { machine: t.machine, address: "127.0.0.1", portNumber: port }));
  expect(docker().container(OWN.grafana)?.running).toBe(true);
  expect(r.code, r.said.join("\n")).toBe(0);
}, SLOW);

test("[IH24][GF01] Docker still missing after a yes and an install command that ended well: one line names Grafana and the next step", async () => {
  const t = testHome({ runs: () => 0 });
  const r = await installAt(t, { answers: ["main", "", "", "", "yes"] });
  expect(r.code, r.said.join("\n")).toBe(2);
  expect(r.said).toContain(line("grafanaNoDockerAfter", { machine: t.machine }));
  expect(r.said).not.toContain(line("grafanaNoDocker", { machine: t.machine }));
  expect(r.said.indexOf(PARTLY)).toBeGreaterThan(r.said.indexOf(line("grafanaNoDockerAfter", { machine: t.machine })));
  const stage = await installAt(t, { answers: ["main", "yes"], stage: "grafana" });
  expect(stage.code, stage.said.join("\n")).toBe(2);
  expect(stage.said).toContain(line("grafanaNoDockerAfter", { machine: t.machine }));
}, SLOW);

test("[IH24][IH16][GF01] the install's stop ends the wait for Docker Desktop at once, and no Grafana is started", async () => {
  const { t, docker } = macWithoutDocker();
  const stop = new AbortController();
  const r = await installAt(t, { platform: "darwin", answers: ["main", "", "", "", "yes"], signal: stop.signal, waiting: () => stop.abort() });
  expect(r.code).toBe(2);
  expect(docker().calls().filter((c) => c[0] === "run")).toEqual([]);
  expect(r.said).not.toContain(line("installDone"));
}, SLOW);

test("[GF01] Grafana's step with no Tailscale address says so, so a part that failed is never silent", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  installFakeDocker(t.bin, join(t.root, "docker"));
  t.tailscale.current = null;
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  try {
    const r = await installGrafana({ home: t.home, sql, clock: t.clock, machine: t.machine, programs: t.programs, tailscale: t.tailscale });
    expect(r.ok).toBe(false);
    expect(r.said).toEqual([line("grafanaNoAddress", { machine: t.machine })]);
  } finally { await sql.close(); }
}, SLOW);

/** An install that records the log keys it writes and what it said, and what it threw instead of a status. */
async function logged(t: TestHome, o: { refresh?: boolean; stage?: string; answers?: string[]; signal?: AbortSignal } = {}) {
  const said: string[] = [];
  const keys: string[] = [];
  const queue = [...(o.answers ?? ["main", ""])];
  let code: number | null = null;
  let thrown: unknown = null;
  try {
    code = await install({
      ...t, platform: testPlatform(), terminal: () => true, hub: { bun: process.execPath, cli: CLI }, ...(o.signal ? { signal: o.signal } : {}),
      log: { write: (level, key, slots) => { keys.push(key); t.log.write(level, key, slots); } },
      say: (...lines) => said.push(...lines), ask: async (q) => { said.push(q); return queue.length ? queue.shift()! : null; },
    }, o.stage, false, o.refresh ?? false);
  } catch (e) { thrown = e; }
  return { code, thrown, said, keys };
}

async function grafanaChosen() {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  installFakeDocker(t.bin, join(t.root, "docker"));
  expect(saveSettings(t.home.settings, { grafanaPort: String(freePort()) }, readSettings(t.home.settings).version).ok).toBe(true);
  return t;
}

const stepFailed = (said: string[]) => said.some((l) => l.startsWith("install: Grafana was not set up:"));

// The person's catch is for a person's install only: an Update's Grafana that fails for any reason waits, a stop is
// the install's own, and the service manager's cause is said by the install as for every other stage (IH24 IH37 GF23).
for (const [name, setup, stage] of [["its reader password is behind a link", readerLinked, undefined], ["its folder may not be written", (t: TestHome) => {
  const at = join(t.home.root, "grafana");
  mkdirSync(at, { recursive: true });
  chmodSync(at, 0o500);
  return () => chmodSync(at, 0o700);
}, "grafana"]] as const)
test(`[IH37][GF23] an Update whose Grafana step fails because ${name} waits: never the person's step line, never a failure`, async () => {
  const t = await grafanaChosen();
  const undo = setup(t);
  try {
    const r = await logged(t, { refresh: true, ...(stage ? { stage } : {}) });
    expect(r.thrown).toBeNull();
    expect(r.code, r.said.join("\n")).toBe(0);
    expect(r.keys).toContain("logGrafanaWaits");
    expect(r.said).toContain(line("grafanaUpdateWaits", { machine: t.machine }));
    expect(stepFailed(r.said)).toBe(false);
    expect(r.keys).not.toContain("logGrafanaFailed");
  } finally { undo?.(); }
}, SLOW);

test("[IH24][IH16] a stop pressed inside Grafana's step that then throws stays a stop: no Grafana line, no failure logged", async () => {
  const t = await grafanaChosen();
  readerLinked(t);
  const stop = new AbortController();
  // The install asks for the Tailscale address once at its start, and Grafana's step again just before it throws.
  let calls = 0;
  const address = t.tailscale.address.bind(t.tailscale);
  t.tailscale.address = async (...a: Parameters<typeof address>) => { calls++; const v = await address(...a); if (calls === 2) stop.abort(); return v; };
  const r = await logged(t, { signal: stop.signal, stage: "grafana", answers: ["main"] });
  expect(calls).toBeGreaterThanOrEqual(2);
  expect(r.thrown).toBeNull();
  expect(r.code).toBe(2);
  expect(stepFailed(r.said)).toBe(false);
  expect(r.keys).not.toContain("logGrafanaFailed");
}, SLOW);

test("[IH24] the service manager's error inside Grafana's step on a person's install is the install's failure, not Grafana's line", async () => {
  const t = await grafanaChosen();
  let calls = 0;
  const address = t.tailscale.address.bind(t.tailscale);
  t.tailscale.address = async (...a: Parameters<typeof address>) => { calls++; if (calls === 2) throw new ServiceError({ key: "repairCauseRemove" }); return await address(...a); };
  const r = await logged(t, { stage: "grafana", answers: ["main"] });
  expect(calls).toBeGreaterThanOrEqual(2);
  expect((r.thrown as HubError | null)?.code).toBe("SERVICE_FAILED");
  expect(stepFailed(r.said)).toBe(false);
  expect(r.keys).not.toContain("logGrafanaFailed");
}, SLOW);
