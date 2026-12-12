// Test-only: a fake `docker` program, put in a test machine's own bin folder, so no test ever runs the real one. It
// records each start's arguments and answers from a state file a test sets, in the shapes Docker's own commands give
// (docker CLI reference: info, ps --format '{{json .}}', inspect, run, rm, network create/inspect). It touches nothing
// outside that file.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface FakeContainer { name: string; image: string; labels: Record<string, string>; running: boolean; memory: number; binding: { host: string; port: number } | null; mounts?: string[]; user?: string; args?: string[]; bindings?: Record<string, { HostIp: string; HostPort: string }[]>; published?: Record<string, { HostIp: string; HostPort: string }[]>; env?: string[]; networks?: string[]; network?: string; writable?: Record<string, boolean>; publishAll?: boolean; restart?: string }
export interface DockerState { failRun?: boolean; bootEnabled?: boolean; resumeAfterBoot?: string[]; denied?: boolean; running: boolean;
  /** `docker run` fails as when its image cannot be pulled; `exitsOnRun`, its container stops right after it starts. */
  runFails?: boolean; exitsOnRun?: boolean;
  /** Commands, by their leading words ("rm", "network create"), that Docker accepts and then never answers. */
  hangs?: string[]; containers: FakeContainer[]; networks: string[]; networkLabels?: Record<string, Record<string, string>> }

const STATE = "state.json";
const CALLS = "calls.jsonl";
const HANGING = "hanging";
const HANG = -1;
const DIR = ".fake-docker";
const IMAGE_ENV = ["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"];

/** Puts the fake `docker` in `bin`, its state and its record in `dir`. */
export function installFakeDocker(bin: string, dir: string, state: Partial<DockerState> = {}): FakeDocker {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, DIR), dir);
  writeFileSync(join(bin, "docker"), `#!${process.execPath} ${import.meta.path}\n`);
  chmodSync(join(bin, "docker"), 0o755);
  for (const name of ["sudo", "systemctl", "open"]) if (!existsSync(join(bin, name))) {
    writeFileSync(join(bin, name), `#!${process.execPath} ${import.meta.path}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const fake = new FakeDocker(dir);
  fake.set({ running: true, containers: [], networks: [], ...state });
  return fake;
}

export class FakeDocker {
  constructor(readonly dir: string) {}
  reboot(platform: "darwin" | "linux"): void {
    this.change((s) => { s.resumeAfterBoot = s.containers.filter((c) => c.running).map((c) => c.name); s.running = false; for (const c of s.containers) c.running = false; });
    if (platform === "linux" && this.state().bootEnabled) this.start();
  }
  signIn(home: string): void {
    const file = join(home, "Library", "LaunchAgents", "imprnt.hub.docker-desktop.plist");
    if (!existsSync(file)) return;
    const text = readFileSync(file, "utf8");
    if (text.includes("<key>RunAtLoad</key><true/>") && text.includes("<string>/usr/bin/open</string><string>-a</string><string>Docker</string>")) this.start();
  }
  start(): void {
    this.change((s) => {
      s.running = true;
      for (const c of s.containers) if (s.resumeAfterBoot?.includes(c.name) && (c.restart ?? flag(c.args ?? [], "--restart")[0]) === "unless-stopped") c.running = true;
      delete s.resumeAfterBoot;
    });
  }
  state(): DockerState { return JSON.parse(readFileSync(join(this.dir, STATE), "utf8")) as DockerState; }
  set(s: DockerState): void { writeFileSync(join(this.dir, STATE), JSON.stringify(s)); }
  change(f: (s: DockerState) => void): void { const s = this.state(); f(s); this.set(s); }
  calls(): string[][] { return existsSync(join(this.dir, CALLS)) ? readFileSync(join(this.dir, CALLS), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]) : []; }
  container(name: string): FakeContainer | undefined { return this.state().containers.find((c) => c.name === name); }
  /** The fake's own processes that hang now: each records its pid as it starts to hang, and is gone once it is ended. */
  hanging(): number[] {
    if (!existsSync(join(this.dir, HANGING))) return [];
    return readFileSync(join(this.dir, HANGING), "utf8").split("\n").filter(Boolean).map(Number).filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
  }
}

/**
 * Moves `clock` on by `step` while one of the fake's commands hangs, until `done` settles: the deadlines on the Hub's
 * clock then end the hung commands, as they would in real time. The time moved on in all.
 */
export async function whileHanging(docker: FakeDocker, clock: { advance(ms: number): void }, done: Promise<unknown>, step = 1_000): Promise<number> {
  let settled = false;
  void done.then(() => { settled = true; }, () => { settled = true; });
  let moved = 0;
  while (!settled) {
    await new Promise((r) => setTimeout(r, 20));
    if (!settled && docker.hanging().length) { clock.advance(step); moved += step; }
    if (moved > 30 * 60_000) throw new Error("a hung Docker command was never ended");
  }
  return moved;
}

const flag = (args: string[], name: string): string[] => args.flatMap((a, i) => (a === name ? [args[i + 1]!] : []));

function main(dir: string, args: string[]): number {
  appendFileSync(join(dir, CALLS), JSON.stringify(args) + "\n");
  const s = JSON.parse(readFileSync(join(dir, STATE), "utf8")) as DockerState;
  const save = () => writeFileSync(join(dir, STATE), JSON.stringify(s));
  const out = (t: string) => process.stdout.write(t);
  if (args[0] === "--version") { out("Docker version 27.3.1, build ce12230\n"); return 0; }
  if (s.denied) { process.stderr.write("permission denied while trying to connect to the Docker daemon socket\n"); return 1; }
  if (!s.running) { process.stderr.write("Cannot connect to the Docker daemon. Is the docker daemon running?\n"); return 1; }
  if (s.hangs?.some((h) => args.join(" ").startsWith(h))) { appendFileSync(join(dir, HANGING), `${process.pid}\n`); return HANG; }
  const [cmd, ...rest] = args;
  if (cmd === "info") { out("27.3.1\n"); return 0; }
  if (cmd === "ps") {
    for (const c of s.containers) {
      const ports = c.binding ? `${c.binding.host}:${c.binding.port}->80/tcp` : "";
      out(JSON.stringify({ Names: c.name, Image: c.image, Labels: Object.entries(c.labels).map(([k, v]) => `${k}=${v}`).join(","), State: c.running ? "running" : "exited", Ports: ports }) + "\n");
    }
    return 0;
  }
  if (cmd === "image" && rest[0] === "inspect") { out(JSON.stringify(IMAGE_ENV)); return 0; }
  if (cmd === "inspect") {
    const c = s.containers.find((x) => x.name === rest.at(-1));
    if (!c) { process.stderr.write(`Error: No such container: ${rest.at(-1)}\n`); return 1; }
    const ports = c.bindings ?? (c.binding ? { "80/tcp": [{ HostIp: c.binding.host, HostPort: String(c.binding.port) }] } : {});
    const network = c.network ?? flag(c.args ?? [], "--network")[0] ?? "default";
    out(JSON.stringify([{ Name: `/${c.name}`, Config: { Image: c.image, Labels: c.labels, User: c.user ?? "", Env: c.env ?? [...IMAGE_ENV, ...flag(c.args ?? [], "--env")] }, State: { Running: c.running },
      Mounts: (c.mounts ?? []).map((m) => { const [Source, Destination] = m.split(":"); return { Source, Destination, RW: c.writable?.[Destination!] ?? !flag(c.args ?? [], "--volume").some((v) => v === `${Source}:${Destination}:ro`) }; }),
      NetworkSettings: { Networks: Object.fromEntries((c.networks ?? [network]).map((n) => [n, {}])), Ports: c.published ?? ports },
      HostConfig: { Memory: c.memory, PortBindings: ports, PublishAllPorts: c.publishAll ?? false, NetworkMode: network, RestartPolicy: { Name: c.restart ?? flag(c.args ?? [], "--restart")[0] ?? "no" } } }]) + "\n");
    return 0;
  }
  if (cmd === "network") {
    const name = rest.at(-1)!;
    if (rest[0] === "inspect") {
      if (!s.networks.includes(name)) { process.stderr.write(`Error response from daemon: network ${name} not found\n`); return 1; }
      const format = flag(rest, "--format")[0];
      if (format?.includes("IPAM")) out("172.30.0.0/16 \n");
      else if (format) out(JSON.stringify(s.networkLabels?.[name] ?? {}) + "\n");
      return 0;
    }
    if (rest[0] === "rm") {
      if (!s.networks.includes(name)) return 1;
      // docker network rm: a network with a connected container is refused until that container is disconnected.
      if (s.containers.some((c) => (c.networks ?? [c.network ?? flag(c.args ?? [], "--network")[0] ?? "default"]).includes(name))) {
        process.stderr.write(`Error response from daemon: error while removing network: network ${name} has active endpoints\n`); return 1;
      }
      s.networks = s.networks.filter((n) => n !== name);
      delete s.networkLabels?.[name]; save(); return 0;
    }
    if (rest[0] === "create") {
      s.networks.push(name);
      s.networkLabels = { ...s.networkLabels, [name]: Object.fromEntries(flag(rest, "--label").map((l) => l.split("=") as [string, string])) };
      save();
      return 0;
    }
    return 1;
  }
  if (cmd === "rm") {
    const name = rest.at(-1)!;
    const before = s.containers.length;
    s.containers = s.containers.filter((c) => c.name !== name);
    save();
    return before === s.containers.length ? 1 : 0;
  }
  if (cmd === "run") {
    const name = flag(rest, "--name")[0]!;
    // A daemon error, which `docker run` exits 125 on (docker run reference, "Exit status").
    if (s.failRun) { process.stderr.write("docker: Error response from daemon: failed to create task for container.\n"); return 125; }
    if (s.containers.some((c) => c.name === name)) { process.stderr.write(`Conflict. The container name "/${name}" is already in use\n`); return 125; }
    if (s.runFails) { process.stderr.write(`docker: Error response from daemon: pull access denied for ${rest.at(-1)}, repository does not exist or may require 'docker login'.\n`); return 125; }
    const labels = Object.fromEntries(flag(rest, "--label").map((l) => l.split("=") as [string, string]));
    const mem = flag(rest, "--memory")[0] ?? "0m";
    const pub = flag(rest, "--publish")[0]?.match(/^(.+):(\d+):\d+$/);
    const mounts = flag(rest, "--volume").map((v) => v.split(":").slice(0, 2).join(":")).sort();
    s.containers.push({ name, image: rest.at(-1)!, labels, running: !s.exitsOnRun, memory: Number(mem.replace(/m$/, "")) * 1024 * 1024, binding: pub ? { host: pub[1]!, port: Number(pub[2]) } : null, mounts, user: flag(rest, "--user")[0] ?? (rest.at(-1) === "grafana/grafana-oss:11.3.0" ? "472" : ""), args: rest });
    save();
    out("0123456789abcdef\n");
    return 0;
  }
  process.stderr.write(`unknown command ${cmd}\n`);
  return 1;
}

if (import.meta.main) {
  const program = resolve(process.argv[2]!);
  const dir = readFileSync(join(dirname(program), DIR), "utf8");
  const args = process.argv.slice(3);
  const name = program.split("/").at(-1);
  const code = name === "docker" ? main(dir, args) : other(dir, name, args);
  // Accepted, and never answered: only the Hub's own deadline or stop ends it.
  if (code === HANG) setInterval(() => {}, 1 << 30);
  else process.exit(code);
}

function other(dir: string, name: string | undefined, args: string[]): number {
  const fake = new FakeDocker(dir);
  appendFileSync(join(dir, CALLS), JSON.stringify([name, ...args]) + "\n");
  if (name === "systemctl" && args[1] === "docker.service") {
    const yes = args[0] === "is-enabled" ? fake.state().bootEnabled : args[0] === "is-active" ? fake.state().running : false;
    process.stdout.write((args[0] === "is-enabled" ? (yes ? "enabled" : "disabled") : (yes ? "active" : "inactive")) + "\n");
    return yes ? 0 : 1;
  }
  if (name === "sudo" && args.join(" ") === "--non-interactive systemctl enable --now docker.service") {
    fake.change((s) => { s.bootEnabled = true; }); fake.start(); return 0;
  }
  if (name === "open" && args.join(" ") === "-a Docker") { fake.start(); return 0; }
  return 1;
}
