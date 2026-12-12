// Test-only: the built `imprnt` run as a real program on Node, in a sandbox: a fake HOME, and a PATH that holds only
// stub engines and links to git and node, so no run can reach a real engine, a real settings file or the real home.
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { ENGINE_PROGRAMS } from "../setup/engines.ts";
import { scratch, type Scratch } from "../test-scratch.ts";

const BUILD_TMP = tmpdir();
const ROOT = join(import.meta.dir, "..", "..");
const NODE = realpathSync(Bun.which("node")!);
const GIT = realpathSync(Bun.which("git")!);

let built: string | undefined;

/** The CLI built for Node, once per test file, to a temp folder so a stale `dist/` never stands in for it. */
export function bundle(): string {
  if (built) return built;
  const dir = mkdtempSync(join(BUILD_TMP, "imprnt-build-"));
  const out = join(dir, "cli.js");
  const r = Bun.spawnSync(["bun", "build", join(ROOT, "src", "cli", "main.ts"), "--target=node", `--outfile=${out}`, "--banner", "#!/usr/bin/env node"], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`build failed: ${r.stderr.toString()}`);
  }
  return (built = out);
}

/** Removes the folder `bundle` built into, so a test file leaves no build behind: for afterAll. */
export function unbundle(): void {
  if (built) rmSync(dirname(built), { recursive: true, force: true });
  built = undefined;
}

export interface Sandbox {
  s: Scratch;
  /** The folder of the test PATH: stub engines and links to git and node only. */
  bin: string;
  env: Record<string, string>;
  /** The Node a person's PATH finds, which runs the CLI and the server. */
  node: () => string;
  /** Puts a stub engine program on the PATH that records its arguments and writes its settings the way the engine does. */
  stub: (program: string) => void;
  /** Each call a stub engine received, as its arguments. */
  calls: (program: string) => string[][];
  cli: (args: string[], extra?: Record<string, string>) => { code: number; out: string; err: string };
  done: () => void;
}

/** Where each stub engine writes core's server when it is added, as the real engine keeps it for the whole account. */
const STUB_SETTINGS: Record<string, string> = {
  claude: `const f = path.join(home, ".claude.json"); const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {}; j.mcpServers = { ...(j.mcpServers || {}), [name]: { type: "stdio", command: cmd[0], args: cmd.slice(1) } }; fs.writeFileSync(f, JSON.stringify(j, null, 2));`,
  codex: `const d = path.join(home, ".codex"); fs.mkdirSync(d, { recursive: true }); fs.appendFileSync(path.join(d, "config.toml"), "\\n[mcp_servers." + name + "]\\ncommand = " + JSON.stringify(cmd[0]) + "\\nargs = " + JSON.stringify(cmd.slice(1)) + "\\n");`,
  gemini: `const d = path.join(home, ".gemini"); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, "settings.json"); const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {}; j.mcpServers = { ...(j.mcpServers || {}), [name]: { command: cmd[0], args: cmd.slice(1) } }; fs.writeFileSync(f, JSON.stringify(j, null, 2));`,
  opencode: `const d = path.join(home, ".config", "opencode"); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, "opencode.json"); const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {}; j.mcp = { servers: { ...((j.mcp || {}).servers || {}), [name]: { type: "local", command: cmd } } }; fs.writeFileSync(f, JSON.stringify(j, null, 2));`,
  cursor: "",
};

export function sandbox(): Sandbox {
  const s = scratch();
  const bin = join(s.root, "bin");
  const log = join(s.root, "calls");
  mkdirSync(bin);
  mkdirSync(log);
  const win = process.platform === "win32";
  if (win) {
    // Git for Windows needs the DLLs and executables beside its installed binary.
    // Refuse a shared tool folder that would expose a real engine to setup.
    for (const name of ENGINE_PROGRAMS) {
      for (const ext of [".exe", ".cmd", ".bat", ".com"]) {
        if (existsSync(join(dirname(GIT), name + ext))) { s.done(); throw new Error("git's folder contains an engine; sandbox refused"); }
      }
    }
    copyFileSync(NODE, join(bin, "node.exe"));
  } else {
    symlinkSync(NODE, join(bin, "node"));
    symlinkSync(GIT, join(bin, "git"));
  }
  const env: Record<string, string> = {
    HOME: s.home, USERPROFILE: s.home, APPDATA: process.env.APPDATA!, LOCALAPPDATA: process.env.LOCALAPPDATA!,
    TEMP: process.env.TEMP!, TMP: process.env.TMP!,
    ...(win ? { SystemRoot: process.env.SystemRoot!, ComSpec: join(process.env.SystemRoot!, "System32", "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD" } : {}),
    PATH: win ? [bin, dirname(GIT)].join(delimiter) : bin, GIT_CONFIG_GLOBAL: join(s.home, ".gitconfig"), GIT_CONFIG_NOSYSTEM: "1", LANG: "C", TMPDIR: tmpdir(),
  };
  const stub = (program: string) => {
    const script = `#!${NODE}
const fs = require("fs"), path = require("path");
const args = process.argv.slice(2), home = process.env.HOME;
fs.writeFileSync(${JSON.stringify(join(log, program + ".env"))}, JSON.stringify({ HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, homedir: require("os").homedir() }));
fs.appendFileSync(${JSON.stringify(join(log, program))}, JSON.stringify(args) + "\\n");
if (args[0] === "mcp" && args[1] === "add") {
  const rest = args.slice(2).filter((a, i, all) => !a.startsWith("-") && !(i > 0 && all[i - 1] === "--scope"));
  const name = rest[0], cmd = rest.slice(1);
  ${STUB_SETTINGS[program] ?? ""}
}
`;
    const file = join(bin, program + (win ? ".cjs" : ""));
    writeFileSync(file, script);
    if (win) writeFileSync(join(bin, program + ".cmd"), `@"${NODE}" "${file}" %*\r\n`);
    else chmodSync(file, 0o755);
  };
  const calls = (program: string) => {
    const f = join(log, program);
    return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]) : [];
  };
  // A person's Node is the one their PATH finds. On Windows that is the sandbox's own copy, unless a test removed it.
  const node = () => win && existsSync(join(bin, "node.exe")) ? join(bin, "node.exe") : NODE;
  const cli = (args: string[], extra: Record<string, string> = {}) => {
    const r = Bun.spawnSync([node(), bundle(), ...args], { env: { ...env, ...extra }, stdin: "ignore", stdout: "pipe", stderr: "pipe", cwd: s.root });
    return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  return { s, bin, env, node, stub, calls, cli, done: s.done };
}

/** Core's server as a real process on Node, spoken to over JSON-RPC, one message per line. */
export interface Server {
  request: (method: string, params?: unknown) => Promise<any>;
  /** A tool call's answer, its text parsed, with whether the tool said it failed. */
  tool: (name: string, args?: unknown) => Promise<{ answer: any; isError: boolean }>;
  close: () => Promise<{ code: number; err: string }>;
}

export function server(box: Sandbox, args: string[] = []): Server {
  const proc = spawn(box.node(), [bundle(), "mcp", ...args], { env: box.env, stdio: "pipe", cwd: box.s.root });
  const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let next = 1, buf = "", err = "";
  let failure: Error | undefined;
  const fail = (e: Error) => {
    failure = e;
    for (const p of waiting.values()) p.reject(e);
    waiting.clear();
  };
  proc.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; });
  proc.stdout.setEncoding("utf8").on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        const msg = JSON.parse(l);
        waiting.get(msg.id)?.resolve(msg);
        waiting.delete(msg.id);
      } catch (e) { fail(new Error(`invalid server response: ${l}: ${e}`)); }
    }
  });
  proc.on("error", fail);
  proc.stdin.on("error", (e) => { if ((e as NodeJS.ErrnoException).code !== "EPIPE") fail(e); });
  const exited = new Promise<{ code: number; err: string }>((resolve) => proc.on("close", (code, signal) => {
    fail(new Error(`server exited with code ${code}${signal ? ` (${signal})` : ""}: ${err.trim()}`));
    resolve({ code: code ?? -1, err });
  }));
  const request = (method: string, params?: unknown) => {
    if (failure) return Promise.reject(failure);
    const id = next++;
    const p = new Promise<any>((resolve, reject) => waiting.set(id, { resolve, reject }));
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return p;
  };
  const tool = async (name: string, a: unknown = {}) => {
    const r = await request("tools/call", { name, arguments: a });
    if (r.error) throw new Error(JSON.stringify(r.error));
    return { answer: JSON.parse(r.result.content[0].text), isError: r.result.isError === true };
  };
  const close = async () => {
    proc.stdin.end();
    return exited;
  };
  return { request, tool, close };
}
