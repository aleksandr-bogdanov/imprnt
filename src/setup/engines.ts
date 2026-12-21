import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CoreError } from "../errors.ts";
import { line } from "../text/catalog.ts";

// The six engines setup connects (SU25), each found and driven only through the HOME and PATH it is given, so nothing
// reaches a home or a program that was not named. A command-line engine is registered through its own `mcp add` for the
// whole account; a desktop app through its settings file, with full paths (SU17). Each names where its own memory
// lives, for Vault Check (VC23).

/**
 * Where setup looks: the person's home folder, the PATH that finds the engines' programs, and the machine's kind and
 * the variables that move an engine's files, such as CODEX_HOME and, on Windows, APPDATA and PATHEXT.
 */
export interface EngineEnv { home: string; path: string; platform?: NodeJS.Platform; vars?: Record<string, string | undefined> }

/** How an engine starts core's server: a full path to the program and its arguments (SU17). */
export interface ServerCommand { command: string; args: string[] }

/** An engine's entry for core's server, with the program it starts when it names one (SU17). */
export interface Entry { program?: string }

export interface Engine {
  /** The name setup takes, such as `claude-code` (SU25). */
  id: string;
  /** The name a person reads. */
  name: string;
  /** The program setup looks for on the PATH to find the engine, if it has one. */
  program?: string;
  installed(env: EngineEnv): boolean;
  /** Core's server in the engine's account-wide settings, or null when they hold none (SU05). */
  entry(env: EngineEnv): Entry | null;
  connect(env: EngineEnv, server: ServerCommand): void;
  /** How many notes the engine keeps in its own memory, outside the vault, or none for an engine that keeps none on this machine (VC23). */
  memory?: (env: EngineEnv) => number;
  /**
   * The files and folders the engine reads from the top of the folder it works in, as its own documentation names them,
   * such as its instruction file. A person running the engine in the vault keeps them there (SU24 VC37).
   */
  projectFiles: string[];
}

/** The name core's server has in every engine. */
const SERVER_NAME = "imprnt";

const windows = (env: EngineEnv) => (env.platform ?? process.platform) === "win32";

/** A program's full path on the given PATH, or null; never the shell's own lookup. On Windows each PATHEXT ending is tried. */
export function onPath(name: string, env: EngineEnv): string | null {
  const exts = windows(env) ? (env.vars?.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [];
  // A name that already ends in one of them, such as node.exe, is looked for as it is.
  const ends = !exts.length || exts.some((e) => name.toUpperCase().endsWith(e.toUpperCase())) ? [""] : exts;
  for (const dir of env.path.split(windows(env) ? ";" : ":")) {
    if (!dir) continue;
    for (const end of ends) {
      const full = join(dir, name + end);
      try { if (statSync(full).isFile()) { if (!windows(env)) accessSync(full, constants.X_OK); return full; } } catch { /* not here */ }
    }
  }
  return null;
}

/**
 * How a program is started: itself, or on Windows a .cmd or .bat one through cmd.exe, as Node's documentation says,
 * with each word quoted for cmd.exe and the line passed as it is.
 */
export function commandFor(program: string, args: string[], env: EngineEnv): { file: string; args: string[]; verbatim: boolean } {
  if (!windows(env) || !/\.(cmd|bat)$/i.test(program)) return { file: program, args, verbatim: false };
  const quoted = [program, ...args].map((a) => `"${a.replace(/"/g, '""')}"`).join(" ");
  return { file: env.vars?.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${quoted}"`], verbatim: true };
}

const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const textOf = (p: string): string | null => { try { return readFileSync(p, "utf8"); } catch { return null; } };

/**
 * A settings file as an object, {} when it is missing or empty; one that does not parse is refused, never rewritten
 * (SU05). A file only read may hold comments and trailing commas, taken out outside strings first; a file core
 * writes may not, since writing it back would drop them.
 */
function jsonFile(file: string, engine: string, comments = true): Record<string, unknown> {
  const text = textOf(file);
  if (text === null) return {};
  const plain = !comments ? text : text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (all, str) => str ?? "").replace(/,(\s*[}\]])/g, "$1");
  if (!plain.trim()) return {};
  try {
    const v = JSON.parse(plain);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch { /* refused below */ }
  throw new CoreError("ENGINE_FILE", line("engineFileUnread", { file, engine }));
}

/** Core's entry among an engine's servers in a JSON file: its command is the program, or, for OpenCode, a list that starts with it. */
function entryIn(servers: unknown): Entry | null {
  if (!servers || typeof servers !== "object" || !(SERVER_NAME in servers)) return null;
  const e = (servers as Record<string, unknown>)[SERVER_NAME];
  const c = e && typeof e === "object" ? (e as { command?: unknown }).command : undefined;
  const program = Array.isArray(c) ? c[0] : c;
  return typeof program === "string" && program ? { program } : {};
}

/** Codex's `[mcp_servers.imprnt]` table, with the program its `command` names. */
function codexEntry(text: string): Entry | null {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^\s*\[mcp_servers\.("?)imprnt\1\]\s*(#.*)?$/.test(l));
  if (at < 0) return null;
  for (const l of lines.slice(at + 1)) {
    if (/^\s*\[/.test(l)) break;
    const m = /^\s*command\s*=\s*("(?:[^"\\]|\\.)*"(?!")|'[^']*'(?!'))/.exec(l);
    if (!m) continue;
    try { return { program: m[1]!.startsWith("'") ? m[1]!.slice(1, -1) : JSON.parse(m[1]!) }; } catch { return {}; }
  }
  return {};
}

/** Whether the program an entry starts is gone: a path that leads to nothing, or a bare name the PATH does not find. */
const gone = (program: string, env: EngineEnv) => (/[\\/]/.test(program) ? !existsSync(program) : onPath(program, env) === null);

/** Runs the engine's own program with the given HOME and PATH, and refuses with its own words when it fails. */
function run(engine: string, program: string, args: string[], env: EngineEnv): void {
  const c = commandFor(program, args, env);
  const r = spawnSync(c.file, c.args, { env: { ...process.env, HOME: env.home, PATH: env.path }, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 120_000, windowsVerbatimArguments: c.verbatim });
  if (r.status === 0) return;
  const said = `${r.stderr ?? ""}\n${r.stdout ?? ""}`.split("\n").map((l) => l.trim()).filter(Boolean)[0];
  const reason = r.error ? r.error.message : said ? `its mcp add said "${said.replace(/\.$/, "")}"` : `its mcp add ended with status ${r.status}`;
  throw new CoreError("ENGINE_FAILED", line("notConnected", { engine, reason }));
}

/** An engine whose own program registers core's server through its `mcp add`, for the whole account. */
function cli(id: string, name: string, program: string, add: (s: ServerCommand) => string[], entry: Engine["entry"], memory?: Engine["memory"]): Omit<Engine, "projectFiles"> {
  return {
    id, name, program, memory, entry,
    installed: (env) => onPath(program, env) !== null,
    connect: (env, server) => run(name, onPath(program, env)!, ["mcp", "add", ...add(server)], env),
  };
}

/** A desktop app, registered in its settings file with full paths; every other entry in the file stays as it is. */
function desktop(id: string, name: string, file: (env: EngineEnv) => string, folder: (env: EngineEnv) => string, program?: string): Omit<Engine, "projectFiles"> {
  return {
    id, name, program,
    installed: (env) => isDir(folder(env)) || (program !== undefined && onPath(program, env) !== null),
    entry: (env) => entryIn(jsonFile(file(env), name, false).mcpServers),
    connect: (env, server) => {
      const path = file(env);
      const settings = jsonFile(path, name, false);
      const servers = settings.mcpServers && typeof settings.mcpServers === "object" ? settings.mcpServers as Record<string, unknown> : {};
      const next = { ...settings, mcpServers: { ...servers, [SERVER_NAME]: { command: server.command, args: server.args } } };
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
      renameSync(tmp, path);
    },
  };
}

/** A memory file with something in it: one that holds only blanks keeps nothing (VC23). */
const holds = (file: string) => (textOf(file) ?? "").trim() !== "";

/** The `.md` files with something in them under a folder, its subfolders included. */
function markdownFiles(dir: string): number {
  if (!isDir(dir)) return 0;
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += markdownFiles(join(dir, e.name));
    else if (e.isFile() && e.name.endsWith(".md") && holds(join(dir, e.name))) n++;
  }
  return n;
}

/** Claude Code's memory: the notes in each project's `memory/` folder; an index that holds only headings counts for none. */
function claudeMemory({ home }: EngineEnv): number {
  const projects = join(home, ".claude", "projects");
  if (!isDir(projects)) return 0;
  let n = 0;
  for (const p of readdirSync(projects).sort()) {
    const dir = join(projects, p, "memory");
    if (!isDir(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".md")) continue;
      if (f !== "MEMORY.md") { if (holds(join(dir, f))) n++; continue; }
      const text = textOf(join(dir, f)) ?? "";
      if (text.split("\n").some((l) => l.trim() && !l.trim().startsWith("#"))) n++;
    }
  }
  return n;
}

/** Gemini CLI's memory: each item under the heading its memory tool writes in `~/.gemini/GEMINI.md`. */
function geminiMemory({ home }: EngineEnv): number {
  const text = textOf(join(home, ".gemini", "GEMINI.md"));
  if (!text) return 0;
  let inside = false, n = 0;
  for (const l of text.split("\n")) {
    if (/^#{1,6}\s/.test(l)) inside = /^##\s+Gemini Added Memories\s*$/.test(l.trimEnd());
    else if (inside && /^\s*[-*]\s+\S/.test(l)) n++;
  }
  return n;
}

/** Claude Desktop's settings folder: in APPDATA on Windows, as its documentation names it. */
function desktopFolder(env: EngineEnv): string {
  const platform = env.platform ?? process.platform;
  if (platform === "win32") return join(env.vars?.APPDATA ?? join(env.home, "AppData", "Roaming"), "Claude");
  return platform === "darwin" ? join(env.home, "Library", "Application Support", "Claude") : join(env.home, ".config", "Claude");
}

/** Codex keeps its settings and memory in CODEX_HOME when that is set. */
const codexHome = (env: EngineEnv) => env.vars?.CODEX_HOME || join(env.home, ".codex");

/** OpenCode's own servers: under `mcp`, or under `mcp.servers` as its newer settings write them. */
function opencodeEntry(env: EngineEnv): Entry | null {
  for (const f of ["opencode.json", "opencode.jsonc"]) {
    const mcp = jsonFile(join(env.home, ".config", "opencode", f), "OpenCode").mcp as Record<string, unknown> | undefined;
    const e = entryIn(mcp) ?? entryIn(mcp?.servers);
    if (e) return e;
  }
  return null;
}

/** The six engines, in the order setup lists them (SU25). */
export const ENGINES: Engine[] = [
  { ...cli("claude-code", "Claude Code", "claude", (s) => ["--scope", "user", SERVER_NAME, "--", s.command, ...s.args],
    (env) => entryIn(jsonFile(join(env.home, ".claude.json"), "Claude Code").mcpServers), claudeMemory),
    projectFiles: ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".claude", ".mcp.json", ".worktreeinclude"] },
  { ...desktop("claude-desktop", "Claude Desktop", (env) => join(desktopFolder(env), "claude_desktop_config.json"), desktopFolder), projectFiles: [] },
  { ...cli("codex", "Codex", "codex", (s) => [SERVER_NAME, "--", s.command, ...s.args],
    (env) => codexEntry(textOf(join(codexHome(env), "config.toml")) ?? ""),
    (env) => markdownFiles(join(codexHome(env), "memories"))),
    projectFiles: ["AGENTS.md", "AGENTS.override.md"] },
  { ...desktop("cursor", "Cursor", (env) => join(env.home, ".cursor", "mcp.json"), (env) => join(env.home, ".cursor"), "cursor"),
    projectFiles: ["AGENTS.md", ".cursor"] },
  { ...cli("gemini", "Gemini CLI", "gemini", (s) => ["--scope", "user", SERVER_NAME, s.command, ...s.args],
    (env) => entryIn(jsonFile(join(env.home, ".gemini", "settings.json"), "Gemini CLI").mcpServers), geminiMemory),
    projectFiles: ["GEMINI.md", ".gemini", ".geminiignore"] },
  { ...cli("opencode", "OpenCode", "opencode", (s) => ["--global", SERVER_NAME, "--", s.command, ...s.args], opencodeEntry),
    projectFiles: ["AGENTS.md", "CLAUDE.md", "opencode.json", "opencode.jsonc", ".opencode"] },
];

/** Every file and folder an engine setup knows reads from the top of the folder it works in (SU24 VC37). */
export const ENGINE_PROJECT_FILES: ReadonlySet<string> = new Set(ENGINES.flatMap((e) => e.projectFiles));

export const engineIds = () => ENGINES.map((e) => e.id).join(", ");

/** Every program setup looks for on the PATH, so a test sandbox can keep each real one out of reach. */
export const ENGINE_PROGRAMS = ENGINES.flatMap((e) => (e.program ? [e.program] : []));

/** The engines named on the command line, each one setup knows, or a refusal naming the ones it does (SU25). */
export function namedEngines(ids: string[]): Engine[] {
  return ids.map((id) => {
    const e = ENGINES.find((x) => x.id === id);
    if (!e) throw new CoreError("UNKNOWN_ENGINE", line("unknownEngine", { engine: id, engines: engineIds() }));
    return e;
  });
}

/** The engines installed on this machine (SU25). */
export const installedEngines = (env: EngineEnv) => ENGINES.filter((e) => e.installed(env));

export interface Connected { lines: string[]; failed: boolean }

/**
 * Connects each chosen engine: one that is not installed is named and left, one that already has core's server stays
 * as it is, and every other gets it for the whole account (SU05 SU17 SU25). An entry whose program is gone stays too,
 * named as a failure with how to fix it, since setup never changes an existing entry. One engine's failure is said and
 * the rest go on.
 */
export function connectEngines(chosen: Engine[], env: EngineEnv, server: ServerCommand): Connected {
  const lines: string[] = [];
  let failed = false;
  for (const e of chosen) {
    try {
      if (!e.installed(env)) { lines.push(line("notInstalled", { engine: e.name })); continue; }
      const entry = e.entry(env);
      if (entry?.program !== undefined && gone(entry.program, env)) throw new CoreError("ENTRY_GONE", line("entryGone", { engine: e.name, program: entry.program }));
      if (entry) { lines.push(line("alreadyConnected", { engine: e.name })); continue; }
      e.connect(env, server);
      // Gemini CLI gives user-level servers only to sessions in the folders the person trusts in Gemini (SU17).
      lines.push(line(e.id === "gemini" ? "connectedGemini" : "connected", { engine: e.name }));
    } catch (err) {
      if (!(err instanceof CoreError)) throw err;
      failed = true;
      lines.push(line("failed", { reason: err.message, code: err.code }));
    }
  }
  return { lines, failed };
}

/** Where core is installed for the account: in the person's own folder, so no admin rights are needed (SU17). */
export const installedCore = (home: string) => join(home, ".local", "share", "imprnt", "imprnt.mjs");

/**
 * Installs core once for the account: the built program is copied into the person's own folder, replacing an older one,
 * and engines start that file by its full path, so a session starts without a download and every engine runs the same
 * version (SU17). Nothing goes on the PATH (X33).
 */
export function installCore(home: string, bundle: string, node: string): ServerCommand {
  const dest = installedCore(home);
  const bytes = readFileSync(bundle);
  if (!existsSync(dest) || !readFileSync(dest).equals(bytes)) {
    mkdirSync(dirname(dest), { recursive: true });
    const tmp = `${dest}.${process.pid}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, dest);
  }
  return { command: node, args: [dest, "mcp"] };
}

/**
 * Node as the PATH finds it, such as `/opt/homebrew/bin/node`, when that is the Node running now; else the running one.
 * A Node update removes the versioned folder the PATH's name points to, so registering that folder would break every
 * engine (SU17).
 */
export function nodeCommand(env: EngineEnv, running: string): string {
  const found = onPath("node", env);
  // The system's own answer, since on Windows the PATH's node.EXE and the running node.exe are one file in two cases.
  try { if (found && realpathSync.native(found) === realpathSync.native(running)) return found; } catch { /* the running one, below */ }
  return running;
}

/** What each engine keeps in its own memory on this machine, for Vault Check (VC23). Read only: nothing is changed. */
export function engineMemories(env: EngineEnv): { id: string; engine: string; count: number }[] {
  return ENGINES.flatMap((e) => {
    const count = e.memory?.(env) ?? 0;
    return count ? [{ id: e.id, engine: e.name, count }] : [];
  });
}
