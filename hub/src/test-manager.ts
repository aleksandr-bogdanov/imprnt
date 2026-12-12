// Test-only native managers. Their persistent boot registrations are separate from loaded processes:
// reboot loses every loaded service, then loads only enabled units or system daemon files.
import { spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, openSync, closeSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

interface Loaded { domain?: string; running: boolean; file: string; definition?: string; pid?: number; env?: Record<string, string> }
export interface ManagerState {
  loaded: Record<string, Loaded>;
  enabled?: Record<string, string>;
  linger?: boolean;
  disabled?: string[];
  disabledFormat?: "true" | "disabled";
  invalidSudoers?: boolean;
  noTerminal?: boolean;
  /** The account is an administrator (macOS's `%admin ALL=(ALL) ALL`): sudo permits it everything, with its password. */
  admin?: boolean;
  /** A user manager reachable only through this test account's runtime directory and bus. */
  userBus?: { runtime: string; address: string };
  guiLogin?: boolean;
  failures?: Record<string, { code: number; err: string }>;
  env?: Record<string, string>;
}
const DIR = ".fake-manager";
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export class FakeManager {
  readonly daemons: string;
  readonly sudoers: string;
  constructor(readonly dir: string) { this.daemons = join(dir, "LaunchDaemons"); this.sudoers = join(dir, "sudoers.d"); }
  state(): ManagerState { return JSON.parse(readFileSync(join(this.dir, "state.json"), "utf8")); }
  set(s: ManagerState): void { writeFileSync(join(this.dir, "state.json"), JSON.stringify(s)); }
  calls(): string[][] { const f = join(this.dir, "calls.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; }
  async powerOff(): Promise<void> {
    const s = this.state();
    for (const [label, p] of Object.entries(s.loaded)) if (p.pid) {
      try { process.kill(-p.pid, label.endsWith(".database") ? "SIGINT" : "SIGTERM"); } catch { /* already ended */ }
      for (let i = 0; i < 500 && alive(p.pid); i++) await Bun.sleep(10);
      if (alive(p.pid)) throw new Error("fake machine did not stop its own process");
    }
    this.set({ ...s, loaded: {} });
  }
  async boot(platform: "darwin" | "linux"): Promise<void> {
    if (Object.keys(this.state().loaded).length) throw new Error("power off before boot");
    if (platform === "darwin") {
      for (const name of readdirSync(this.daemons)) {
        if (!name.endsWith(".plist")) continue;
        await main("launchctl", this.dir, ["bootstrap", "system", join(this.daemons, name)]);
      }
    } else if (this.state().linger) {
      for (const [label, file] of Object.entries(this.state().enabled ?? {})) {
        if (!existsSync(file)) continue;
        const s = this.state();
        s.loaded[label] = { running: false, file };
        this.set(s);
        await main("systemctl", this.dir, ["--user", "start", `${label}.service`]);
      }
    }
  }
  async restartExited(): Promise<void> {
    const s = this.state();
    for (const [label, p] of Object.entries(s.loaded)) if (p.pid && !alive(p.pid)) {
      const text = p.definition ?? readFileSync(p.file, "utf8");
      if (text.includes("<key>KeepAlive</key><true/>") || text.includes("Restart=always")) s.loaded[label] = { ...start(s, label, p.file, text), domain: p.domain };
    }
    this.set(s);
  }
  async crash(label: string): Promise<void> {
    const pid = this.state().loaded[label]?.pid;
    if (!pid) throw new Error("no process to crash");
    process.kill(-pid, "SIGKILL");
    for (let i = 0; i < 500 && alive(pid); i++) await Bun.sleep(10);
    await this.restartExited();
  }
  async reboot(platform: "darwin" | "linux"): Promise<void> { await this.powerOff(); await this.boot(platform); }
}

export function installFakeManager(bin: string, dir: string, state: ManagerState = { loaded: {} }): FakeManager {
  mkdirSync(join(dir, "LaunchDaemons"), { recursive: true });
  mkdirSync(join(dir, "sudoers.d"), { recursive: true });
  writeFileSync(join(bin, DIR), dir);
  for (const name of ["launchctl", "systemctl", "loginctl", "sudo", "install", "visudo", "cat"]) {
    writeFileSync(join(bin, name), `#!${process.execPath} ${import.meta.path}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const fake = new FakeManager(dir);
  fake.set(state);
  return fake;
}

const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
function start(s: ManagerState, label: string, file: string, text = readFileSync(file, "utf8")): Loaded {
  const plist = file.endsWith(".plist");
  const args = plist
    ? [...text.match(/<array>([\s\S]*?)<\/array>/)![1]!.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => unxml(m[1]!))
    : [...(text.match(/^ExecStart=(.*)$/m)?.[1] ?? "").matchAll(/"((?:\\.|[^"\\])*)"|(\S+)/g)].map((m) => m[1]?.replace(/\\(.)/g, "$1") ?? m[2]!);
  const env = plist
    ? Object.fromEntries([...text.match(/<key>EnvironmentVariables<\/key><dict>([\s\S]*?)<\/dict>/)?.[1]?.matchAll(/<key>([^<]*)<\/key><string>([^<]*)<\/string>/g) ?? []].map((m) => [m[1]!, unxml(m[2]!)]))
    : Object.fromEntries([...text.matchAll(/^Environment="([^=]+)=(.*)"$/gm)].map((m) => [m[1]!, m[2]!]));
  const log = plist ? unxml(text.match(/<key>StandardErrorPath<\/key><string>([^<]*)<\/string>/)?.[1] ?? "") : text.match(/^StandardError=append:(.*)$/m)?.[1];
  const fd = log ? openSync(log, "a") : undefined;
  const child = spawn(args[0]!, args.slice(1), { detached: true, stdio: ["ignore", fd ?? "ignore", fd ?? "ignore"], env: { LANG: "C", ...env, ...s.env } });
  child.on("error", () => {});
  child.unref();
  if (fd !== undefined) closeSync(fd);
  return { running: !!child.pid, file, definition: text, env, ...(child.pid ? { pid: child.pid } : {}) };
}

async function main(program: string, dir: string, args: string[]): Promise<number> {
  appendFileSync(join(dir, "calls.jsonl"), JSON.stringify([program, ...args]) + "\n");
  const s: ManagerState = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  for (const p of Object.values(s.loaded)) if (p.pid) p.running = alive(p.pid);
  const save = () => writeFileSync(join(dir, "state.json"), JSON.stringify(s));
  const out = (t: string) => process.stdout.write(t);
  // These shims stand in only for privilege/ownership and validation. The production shell script
  // itself executes, including its loop, copies, validation ordering, publication and trap cleanup.
  const privilegedRead = (file: string) => {
    const mode = statSync(file).mode & 0o777;
    try { chmodSync(file, mode | 0o400); return readFileSync(file, "utf8"); }
    finally { chmodSync(file, mode); }
  };
  if (program === "install") {
    const directory = args[0] === "-d";
    if (directory) args = args.slice(1);
    if (args[0] !== "-o" || args[1] !== "root" || args[2] !== "-g" || args[3] !== "wheel") return 1;
    const destination = args.at(-1)!;
    if (destination === join(dir, "PrivilegedHelperTools") && directory) {
      return Bun.spawnSync(["/usr/bin/install", "-d", ...args.slice(4)], { env: { HOME: dir, PATH: "" } }).exitCode;
    }
    if (![join(dir, "sudoers.d"), join(dir, "LaunchDaemons"), join(dir, "PrivilegedHelperTools")].includes(dirname(destination))) return 1;
    return Bun.spawnSync(["/usr/bin/install", ...args.slice(4)], { env: { HOME: dir, PATH: "" } }).exitCode;
  }
  if (program === "visudo") {
    if (s.invalidSudoers || args[0] !== "-c" || args[1] !== "-f") return 1;
    const text = privilegedRead(args[2]!);
    return text.split("\n").filter(Boolean).every((l) => /^\S+ ALL=\(root\) NOPASSWD: \/.*PrivilegedHelperTools\/imprnt-hub-\d+(?:-[a-f0-9]{64})? (register|start|stop|remove|uninstall)( |$)/.test(l)) ? 0 : 1;
  }
  if (program === "cat") { out(privilegedRead(args[0]!)); return 0; }
  if (program === "sudo") {
    const noninteractive = args[0] === "-n";
    const listing = noninteractive && args[1] === "-l";
    const [command, ...rest] = listing ? args.slice(3) : noninteractive ? args.slice(1) : args;
    // sudo -n -l -- command ... uses sudo's root reader, not the invoking account's permissions.
    if (noninteractive) {
      const rules = readdirSync(join(dir, "sudoers.d")).flatMap((f) => privilegedRead(join(dir, "sudoers.d", f)).split("\n").filter(Boolean));
      // sudo(8) -l answers whether the policy permits the command at all; sudoers(5) lets it run without a password
      // when any of the account's entries is NOPASSWD.
      if (listing && s.admin && rules.some((l) => l.includes(" NOPASSWD: "))) return 0;
      const permitted = rules.some((l) => l.endsWith(`NOPASSWD: ${[command, ...rest].join(" ")}`));
      if (!permitted || dirname(command!) !== join(dir, "PrivilegedHelperTools")) { process.stderr.write("sudo: a password is required\n"); return 1; }
      if (listing) return 0;
      const child = Bun.spawn([command!, ...rest], { env: { HOME: dir, PATH: "" }, stdout: "inherit", stderr: "inherit" });
      return await child.exited;
    }
    if (s.noTerminal) { process.stderr.write("sudo: a terminal is required\n"); return 1; }
    if (command === "/bin/sh") {
      const [flag, script, name, ...parameters] = rest;
      if (flag !== "-c" || name !== "imprnt-hub" || dirname(parameters[1]!) !== join(dir, "sudoers.d")) return 1;
      const bin = dirname(resolve(process.argv[2]!));
      const quoted = (p: string) => "'" + p.replaceAll("'", "'\\''") + "'";
      const supplied = script!.replaceAll("/usr/bin/install", quoted(join(bin, "install")))
        .replaceAll("/usr/sbin/visudo", quoted(join(bin, "visudo"))).replaceAll("/bin/cat", quoted(join(bin, "cat")))
        .replace('until p == "/"', `until p == "${dir}"`);
      const child = Bun.spawn(["/bin/sh", "-c", supplied, name, ...parameters], { env: { HOME: dir, PATH: bin }, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
      return await child.exited;
    }
    if (command === "/bin/rm" && rest.every((p) => [join(dir, "LaunchDaemons"), join(dir, "sudoers.d")].includes(dirname(p)))) {
      for (const p of rest) rmSync(p); return 0;
    }
    return 1;
  }
  if (program === "loginctl") {
    if (args[0] === "show-user") { out(s.linger ? "yes\n" : "no\n"); return 0; }
    if (args[0] === "enable-linger") { s.linger = true; save(); return 0; }
    return 1;
  }
  if (program === "launchctl") {
    const [cmd, ...rest] = args;
    const failure = s.failures?.[cmd!];
    if (failure) { process.stderr.write(failure.err); return failure.code; }
    if (rest[0]?.startsWith("gui/") && !s.guiLogin) return 112;
    const label = (t: string) => t.split("/").at(-1)!;
    if (cmd === "print-disabled") { for (const l of s.disabled ?? []) out(`"${l}" => ${s.disabledFormat ?? "disabled"}\n`); return 0; }
    if (cmd === "enable") { s.disabled = (s.disabled ?? []).filter((l) => l !== label(rest[0]!)); save(); return 0; }
    if (cmd === "print") {
      if (rest[0] === "system") { out(Object.keys(s.loaded).filter((k) => (s.loaded[k]!.domain ?? "system") === "system").join("\n")); return 0; }
      const l = s.loaded[label(rest[0]!)];
      if (!l || (l.domain ?? "system") !== rest[0]!.slice(0, rest[0]!.lastIndexOf("/"))) return 113;
      out(`${label(rest[0]!)} = {\n\tpath = ${l.file}\n\tstate = ${l.running ? "running" : "not running"}\n}\n`);
      return 0;
    }
    if (cmd === "bootstrap") {
      const file = rest[1]!;
      if (!existsSync(file)) return 5;
      const text = readFileSync(file, "utf8");
      const l = text.match(/<key>Label<\/key><string>([^<]+)<\/string>/)![1]!;
      if (s.disabled?.includes(l)) return 5;
      const atLoad = text.includes("<key>RunAtLoad</key><true/>") || text.includes("<key>KeepAlive</key><true/>");
      s.loaded[l] = { ...(atLoad ? start(s, l, file) : { running: false, file }), domain: rest[0] };
      save(); return 0;
    }
    if (cmd === "bootout") {
      const l = label(rest[0]!);
      const was = s.loaded[l];
      if (!was || (was.domain ?? "system") !== rest[0]!.slice(0, rest[0]!.lastIndexOf("/"))) return 113;
      if (was.pid) { try { process.kill(-was.pid, l.endsWith(".database") ? "SIGINT" : "SIGTERM"); } catch { /* ended */ } }
      if (was.pid) for (let i = 0; i < 500 && alive(was.pid); i++) await Bun.sleep(10);
      delete s.loaded[l]; save(); return 0;
    }
    if (cmd === "kickstart") { const l = label(rest.at(-1)!); if (!s.loaded[l]) return 113; s.loaded[l] = { ...start(s, l, s.loaded[l]!.file, s.loaded[l]!.definition), domain: s.loaded[l]!.domain }; save(); return 0; }
    return 64;
  }
  if (args[0] !== "--user") return 1;
  if (s.userBus && (process.env.XDG_RUNTIME_DIR !== s.userBus.runtime || process.env.DBUS_SESSION_BUS_ADDRESS !== s.userBus.address)) {
    process.stderr.write("Failed to connect to user bus\n");
    return 1;
  }
  const [cmd, ...rest] = args.slice(1);
  const label = (u: string) => u.replace(/\.service$/, "");
  if (cmd === "is-active") { const l = s.loaded[label(rest[0]!)]; out(l?.running ? "active\n" : "inactive\n"); return l?.running ? 0 : 3; }
  if (cmd === "is-enabled") { const yes = !!s.enabled?.[label(rest[0]!)]; out(yes ? "enabled\n" : "disabled\n"); return yes ? 0 : 1; }
  if (cmd === "show") { out(rest.includes("FragmentPath") ? (s.loaded[label(rest.at(-1)!)]?.file ?? "") : s.loaded[label(rest.at(-1)!)] ? "loaded\n" : "not-found\n"); return 0; }
  if (cmd === "enable" || cmd === "link") {
    const file = rest.at(-1)!;
    if (!existsSync(file)) return 1;
    const l = label(basename(file));
    s.loaded[l] ??= { running: false, file, definition: readFileSync(file, "utf8") };
    if (cmd === "enable") (s.enabled ??= {})[l] = file;
    save(); return 0;
  }
  if (cmd === "disable") { delete s.enabled?.[label(rest[0]!)]; save(); return 0; }
  if (cmd === "start") { const l = label(rest[0]!); if (!s.loaded[l]) return 5; s.loaded[l] = start(s, l, s.loaded[l]!.file, s.loaded[l]!.definition); save(); return 0; }
  if (cmd === "stop") {
    const l = label(rest[0]!); const was = s.loaded[l];
    if (was?.pid) { try { process.kill(-was.pid, l.endsWith(".database") ? "SIGINT" : "SIGTERM"); } catch {} }
    if (was?.pid) for (let i = 0; i < 500 && alive(was.pid); i++) await Bun.sleep(10);
    if (was) { was.running = false; delete was.pid; save(); } return 0;
  }
  if (cmd === "daemon-reload") {
    for (const [label, p] of Object.entries(s.loaded)) {
      if (existsSync(p.file)) p.definition = readFileSync(p.file, "utf8");
      else if (!p.running) delete s.loaded[label];
    }
    save(); return 0;
  }
  if (cmd === "list-units") { for (const [k, v] of Object.entries(s.loaded)) out(`${k}.service loaded ${v.running ? "active running" : "inactive dead"} ${k}\n`); return 0; }
  return 1;
}

if (import.meta.main) {
  const program = resolve(process.argv[2]!);
  process.exit(await main(basename(program), readFileSync(join(dirname(program), DIR), "utf8").trim(), process.argv.slice(3)));
}
