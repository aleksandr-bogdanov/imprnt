import { serviceBun } from "./service-bun.ts";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { macHelper, macHelperName } from "./mac-service-helper.ts";
import { HubError } from "./errors.ts";
import { line } from "./text/catalog.ts";
import type { Clock } from "./clock.ts";
import { accountName, linkFree, writeInHome, type Home } from "./home.ts";
import type { Machine } from "./prerequisites.ts";
import { PASSWORD_REQUIRED, runProgram } from "./runner.ts";
import { runInteractive } from "./runner-interactive.ts";
import { checkService, PARTS, HUB_LABEL, labelOf, renderServices, ServiceError, writeServices, type Part, type Program, type Services } from "./services.ts";

// The native manager owns unattended startup (IH04): system launchd daemons on macOS,
// enabled systemd user units with lingering on Linux. Only the Hub's own definitions are registered.

/** What runs the service manager: its arguments, its answer, or null when the program is not there or did not end. */
export type Manager = (args: string[]) => Promise<{ code: number; out: string; err: string } | null>;

export interface ManagerDeps {
  platform: NodeJS.Platform;
  home: Home;
  /** The program the Board's and the chats' services run. */
  hub: { bun: string; cli: string };
  /** Where this machine's programs are looked for: the manager is the one on this PATH and no other. */
  programs: Machine;
  clock: Clock;
  /** The account the manager's services run as. */
  uid?: number;
  account?: string;
  /** The system daemon directory; tests supply a private stand-in. */
  daemonDirectory?: string;
  sudoersDirectory?: string;
  helperDirectory?: string;
  /** Who owns the system's privileged files: root, or the account under the test fakes; a test supplies another. */
  rootUid?: number;
  /** What runs the manager; the program on `programs.path` unless a test hands one. */
  run?: Manager;
  /**
   * False where no person is at a terminal to type a password, as for the Mac app (MA20): a change that would need the
   * administrator's prompt is refused as the helper's refusal instead.
   */
  interactive?: boolean;
}

/** Where the Mac's service helper of this home lives: the system's helper folder, or the test fakes' stand-in. */
export function macHelperPath(d: Pick<ManagerDeps, "home" | "uid" | "daemonDirectory" | "helperDirectory">): string {
  const fakes = process.env.IMPRNT_HUB_FAKES === "1";
  const directory = d.daemonDirectory ?? (fakes ? join(d.home.root, "fake-daemons") : "/Library/LaunchDaemons");
  const helperDirectory = d.helperDirectory ?? (fakes ? join(dirname(directory), "PrivilegedHelperTools") : "/Library/PrivilegedHelperTools");
  return join(helperDirectory, macHelperName(d.home, d.uid ?? process.getuid?.() ?? 0));
}

/** The update's own transient unit, which ends by itself and is no part of the setup to stop. */
const UPDATE = "imprnt.hub.update-";

/** The manager's program name on this platform; null where the Hub has none. */
export const managerName = (platform: NodeJS.Platform): string | null => (platform === "darwin" ? "launchctl" : platform === "linux" ? "systemctl" : null);

/** The environment a manager runs in: built from nothing, with only what reaches the user's own manager (systemctl(1), --user). */
export function managerEnv(programs: Machine): Record<string, string> {
  const env: Record<string, string> = { PATH: programs.path, HOME: programs.home, LANG: "C.UTF-8" };
  for (const k of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) if (process.env[k]) env[k] = process.env[k]!;
  return env;
}

/** Runs `name` from `programs.path` only, to its end within a minute on the Hub's clock. */
function onPath(name: string, programs: Machine, clock: Clock): Manager {
  return async (args) => {
    const program = Bun.which(name, { PATH: programs.path });
    if (!program) return null;
    return await runProgram([program, ...args], { env: managerEnv(programs), clock, withinMs: 60_000 });
  };
}

export function managerServices(d: ManagerDeps): Services {
  const name = managerName(d.platform);
  const uid = d.uid ?? process.getuid?.() ?? 0;
  const direct = name ? onPath(name, d.programs, d.clock) : async () => null;
  const launchctl = process.env.IMPRNT_HUB_FAKES === "1" ? Bun.which("launchctl", { PATH: d.programs.path }) ?? "launchctl" : "/bin/launchctl";
  const admin = onPath("sudo", d.programs, d.clock);
  const run: Manager = d.run ?? direct;
  const login = onPath("loginctl", d.programs, d.clock);
  const currentHub = () => {
    // A long-running repair may outlive its original executable. Recheck before comparing or writing definitions.
    let bun: string;
    try { bun = serviceBun("", d.hub.bun); }
    catch { bun = serviceBun(d.programs.path, d.hub.bun); }
    return { ...d.hub, bun };
  };
  const rendered = () => renderServices(d.platform, d.home, currentHub(), d.programs, d.account);
  /**
   * A part's definition, written into the home where it is missing before the manager is asked to load it, so a fresh
   * install and a whole restore start from nothing (SR08). Updates replace a changed definition (IH17).
   */
  const fileOf = (part: Part) => {
    const r = rendered().find((x) => x.part === part)!;
    // Its definition, its log and the folders on their way checked before the manager is asked anything, a link
    // among them refused (X42); then the definition and its folders written where they are missing, by the one
    // writer, so a fresh install and a whole restore start from nothing (SR08).
    checkService(d.home, r);
    writeServices(d.home, [r]);
    return r.file;
  };
  /** The Hub's own definitions in its services folder, loaded or not: a left-over one is found even unloaded (SR04). */
  const onDisk = (ext: string): string[] => {
    if (linkFree(d.home.root, d.home.services) !== "ok") return [];
    return readdirSync(d.home.services).filter((n) => n.endsWith(ext)).map((n) => n.slice(0, -ext.length)).filter((l) => HUB_LABEL.test(l) && !l.startsWith(UPDATE));
  };
  /**
   * A call the manager refused, as it said it: its own last words, with the Hub's labels said as the part's own name and
   * no path (X03), or that it did not answer.
   */
  const failed = (r: { code: number; out: string; err: string } | null) => {
    if (r === null) return new ServiceError({ key: "repairCauseManagerSilent" });
    const words = ((r.err || r.out).trim().split("\n").at(-1) ?? "").replace(/imprnt\.hub\.([a-z0-9-]+)(?:\.service|\.plist)?/g, "$1").replace(/(?:^|\s)\/\S*/g, "").trim();
    const helperCause = {
      SERVICE_DEFINITION: "repairCauseHelperDefinition", SERVICE_PATH: "repairCauseHelperPath",
      SERVICE_RUNTIME: "repairCauseBunMissing", SERVICE_OWNER: "repairCauseForeignService",
      SERVICE_PERMISSIONS: "repairCauseHelperPermissions", SERVICE_MISSING: "repairCauseHelperMissingFile",
      SERVICE_CONTROL: "repairCauseHelperControl",
    } as const;
    if (Object.hasOwn(helperCause, words)) return new ServiceError({ key: helperCause[words as keyof typeof helperCause] });
    if (/^SERVICE_/.test(words)) return new ServiceError({ key: "repairCauseHelperFailed" });
    return new ServiceError(words ? { key: "repairCauseManagerSaid", slots: { words } } : { key: "repairCauseManagerCode", slots: { code: r.code } });
  };
  /** Runs a manager call that must work, throwing what the manager said when it does not. */
  const must = async (args: string[]) => { const r = await run(args); if (r?.code !== 0) throw failed(r); };
  // A file of the Hub's own services folder, never one behind a link; null for a label whose file is elsewhere.
  const ownFile = (label: string, ext: string) => {
    const file = join(d.home.services, `${label}${ext}`);
    return linkFree(d.home.root, file, "file") === "ok" ? file : null;
  };
  // The update runs apart from the programs it stops and starts again, so a stop of the chats never ends it (IH17).
  const update = () => d.platform === "linux" ? ["systemd-run", "--user", "--collect", `--setenv=PATH=${d.programs.path}`, `--setenv=HOME=${d.programs.home}`, "--unit", `${UPDATE}${d.clock.now().getTime()}`, "--", currentHub().bun, d.hub.cli, "update", "--home", d.home.root]
    : [currentHub().bun, d.hub.cli, "update", "--home", d.home.root];
  const startUpdate = async () => {
    const [program, ...args] = update();
    const found = Bun.which(program!, { PATH: d.programs.path }) ?? program!;
    spawn(found, args, { env: managerEnv(d.programs), cwd: d.home.root, detached: true, stdio: "ignore" }).unref();
  };

  if (d.platform === "darwin") {
    const domain = "system";
    const directory = d.daemonDirectory ?? (process.env.IMPRNT_HUB_FAKES === "1" ? join(d.home.root, "fake-daemons") : "/Library/LaunchDaemons");
    const sudoersDirectory = d.sudoersDirectory ?? (process.env.IMPRNT_HUB_FAKES === "1" ? join(d.home.root, "fake-sudoers") : "/etc/sudoers.d");
    const helperName = macHelperName(d.home, uid);
    const sudoers = join(sudoersDirectory, helperName);
    const account = d.account ?? accountName();
    // Sudoers has its own grammar. Refuse metacharacters instead of broadening the grant.
    const sudoWord = (s: string) => {
      if (!/^[a-zA-Z0-9_/. -]+$/.test(s)) throw new ServiceError({ key: "repairCauseHelperPath" });
      return s.replace(/ /g, "\\ ");
    };
    const helper = macHelperPath({ ...d, uid, daemonDirectory: directory });
    const helperDirectory = dirname(helper);
    const fakes = process.env.IMPRNT_HUB_FAKES === "1";
    const rootUid = d.rootUid ?? (fakes ? process.getuid!() : 0);
    /**
     * The check the root script makes before the rule alone comes back (MAC_PROVISION): the helper a plain file, and it
     * and every folder above it owned by root and writable by no one else. The fake root script stops at its own folder.
     */
    const rootAlone = () => {
      const safe = (path: string, folder: boolean) => {
        const s = lstatSync(path);
        return (folder ? s.isDirectory() : s.isFile()) && s.uid === rootUid && (s.mode & 0o022) === 0;
      };
      if (!safe(helper, false)) return false;
      const top = fakes ? dirname(helperDirectory) : "/";
      for (let p = dirname(helper); p !== top && p !== dirname(p); p = dirname(p)) if (existsSync(p) && !safe(p, true)) return false;
      return true;
    };
    const checkHelper = (uninstall = false) => {
      if (!existsSync(helper)) throw new HubError("SERVICE_HELPER_MISSING", line(uninstall ? "uninstallHelperMissing" : "repairHelperMissing"));
    };
    const grant = () => [...PARTS.flatMap((part) => ["register", "start", "stop", "remove"].map((op) => [op, labelOf(part)])), ["uninstall"]]
      .map((args) => `${sudoWord(account)} ALL=(root) NOPASSWD: ${[helper, ...args].map(sudoWord).join(" ")}`).join("\n") + "\n";
    const control = async (op: string, label?: string) => {
      checkHelper();
      if (label && !PARTS.some((part) => labelOf(part) === label)) throw new ServiceError({ key: "repairCauseHelperLabel" });
      const r = await admin(["-n", helper, op, ...(label ? [label] : [])]);
      // sudo's own refusal is never a generic manager failure: only a new administrator grant can end it.
      if (r && r.code !== 0 && PASSWORD_REQUIRED.test(r.err)) throw new ServiceError({ key: "repairCauseHelperRefused" });
      if (r?.code !== 0) throw failed(r);
    };
    // The administrator prompt has the same cancellation and ten-minute deadline as every install command (IH16).
    const authorize = async (args: string[], signal?: AbortSignal) => {
      const sudo = Bun.which("sudo", { PATH: d.programs.path });
      if (!sudo) throw failed(null);
      const deadline = new AbortController();
      const clear = d.clock.every(10 * 60_000, () => deadline.abort());
      let code: number;
      try { code = await runInteractive([sudo, ...args], { env: managerEnv(d.programs), signal: AbortSignal.any([deadline.signal, ...(signal ? [signal] : [])]) }); }
      finally { clear(); }
      // sudo and the setup script speak on the terminal, so the cause is said from how the prompt ended.
      if (code === 0) return;
      if (code === 130) throw new ServiceError(failed({ code, out: "", err: "" }).said, true);
      if (deadline.signal.aborted) throw new ServiceError({ key: "repairCausePasswordUnanswered" });
      if (code === -1) throw failed(null);
      throw new ServiceError({ key: code === PROVISION_FAILED ? "repairCauseHelperSetup" : "repairCausePassword" });
    };
    const bootFile = (label: string) => join(directory, `${label}.plist`);
    // The home in the definition identifies this install, even after its program path changes.
    const ours = (label: string) => {
      const file = bootFile(label);
      if (linkFree(directory, file, "file") === "absent") return false;
      if (linkFree(directory, file, "file") !== "ok") throw new ServiceError({ key: "repairCauseHelperPath" });
      const text = readFileSync(file, "utf8");
      const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const escaped = xml(d.home.root);
      if ((!text.includes(`<string>${escaped}</string>`) && !text.includes(`<string>${escaped}/database/data</string>`))
        || !text.includes(`<key>UserName</key><string>${xml(account)}</string>`)
        || !text.includes(`<key>Label</key><string>${xml(label)}</string>`)) throw new ServiceError({ key: "repairCauseForeignService" });
      return true;
    };
    /**
     * Only setup authenticates; the installed helper owns every later definition change. With `ruleOnly`, the helper
     * in place is kept and only its rule is put back, so its pinned install folder stays the one its definitions name.
     */
    const provision = async (ruleOnly = false, signal?: AbortSignal) => {
      if (d.interactive === false) throw new ServiceError({ key: "repairCauseHelperRefused" });
      const rule = join(d.home.services, "sudoers");
      const source = join(d.home.services, "service-helper");
      writeInHome(d.home, rule, grant());
      if (!ruleOnly) writeInHome(d.home, source, macHelper({ home: d.home, hub: currentHub(), definitions: rendered(), directory, helper, sudoers, launchctl }));
      await authorize(["/bin/sh", "-c", MAC_PROVISION, "imprnt-hub", rule, sudoers, ruleOnly ? "" : source, helper], signal);
    };
    const registered = async (part: Part) => {
      const r = rendered().find((r) => r.part === part)!;
      if (!ours(r.label) || readFileSync(bootFile(r.label), "utf8") !== r.text) return false;
      const disabled = await run(["print-disabled", domain]);
      return disabled?.code === 0 && !disabled.out.split("\n").some((row) => {
        const entry = row.match(/^\s*"([^"]+)"\s*=>\s*(true|disabled)\b/);
        return entry?.[1] === r.label;
      });
    };
    const loadedFile = async (target: string) => {
      const r = await run(["print", target]);
      if (r?.code === 113) return null;
      if (r?.code !== 0) throw failed(r);
      return r.out.match(/^\s*path = (.+)$/m)?.[1]?.trim() ?? null;
    };
    const checkLoaded = async (label: string) => {
      const file = await loadedFile(target(label));
      if (file && file !== bootFile(label) && file !== ownFile(label, ".plist")) throw new ServiceError({ key: "repairCauseForeignService" });
    };
    const register = async (part: Part, signal?: AbortSignal) => {
      fileOf(part);
      const label = labelOf(part);
      await checkLoaded(label);
      ours(label);
      if (!existsSync(helper)) await provision(false, signal);
      try { await control("register", label); }
      catch (e) {
        // A helper sudo no longer grants gets its rule back from the services install run with an administrator;
        // without one, the refusal stands. The helper itself is kept: a new one would pin this run's install folder
        // and no longer recognise the definitions in place.
        if (!(e instanceof ServiceError && e.said.key === "repairCauseHelperRefused")) throw e;
        // The rule is only put back for a helper the account cannot change, which the root script checks again; one
        // it would refuse needs its permissions restored, and asking for the password would only repeat this refusal.
        if (!rootAlone()) throw new ServiceError({ key: "repairCauseHelperPermissions" });
        // Ctrl-C at the password prompt stays an interruption (IH16); any other end of it leaves the refusal standing.
        await provision(true, signal).catch((p) => { throw p instanceof ServiceError && p.interrupted ? p : e; });
        await control("register", label);
      }
    };
    const target = (label: string) => `${domain}/${label}`;
    // The system folder's copy names this home whatever program it runs, or launchd has the job loaded from a file of
    // this home's: either way the registration is this machine's (IH19).
    const known = async (part: Part) => {
      const label = labelOf(part);
      if (ours(label)) return true;
      const file = await loadedFile(target(label));
      return file !== null && (file === bootFile(label) || file === ownFile(label, ".plist"));
    };
    const runningLabel = async (label: string) => { const r = await run(["print", target(label)]); return r?.code === 0 && /^\s*state = running$/m.test(r.out); };
    const self: Services = {
      starts: name !== null && Bun.which(name, { PATH: d.programs.path }) !== null,
      running: (part) => runningLabel(labelOf(part)),
      register, registered: (part) => registered(part).catch(() => false), known: (part) => known(part).catch(() => false),
      async start(part, signal) {
        const label = labelOf(part);
        await register(part, signal);
        const wasRunning = await runningLabel(label);
        await control("start", label);
        return wasRunning ? "running" : "started";
      },
      stop: (part) => self.stopProgram(labelOf(part)),
      async checkUninstall() {
        checkHelper(true);
        for (const part of PARTS) { ours(labelOf(part)); await checkLoaded(labelOf(part)); }
        // A real helper call, made even when repair is not loaded (the helper's stop is then a no-op): only running it
        // shows sudo lets this home's helper run without a password. sudo -l answers yes for any account sudo permits
        // at all, an administrator's with a password included.
        try { await control("stop", labelOf("repair")); }
        catch (e) {
          if (e instanceof ServiceError && e.said.key === "repairCauseHelperRefused") throw new HubError("SERVICE_REFUSED", line("uninstallHelperRefused"));
          throw e;
        }
      },
      startUpdate,
      async programs() {
        const r = await run(["print", domain]);
        const out: Program[] = [];
        for (const match of (r?.code === 0 ? r.out : "").matchAll(/([a-z0-9.-]*imprnt\.hub\.[a-z0-9-]+)/g)) {
          const label = match[1]!;
          if (!HUB_LABEL.test(label) || label.startsWith(UPDATE) || out.some((p) => p.label === label)) continue;
          out.push({ label, running: await runningLabel(label), file: ownFile(label, ".plist") });
        }
        const installed = existsSync(directory) ? readdirSync(directory).filter((f) => f.endsWith(".plist")).map((f) => f.slice(0, -6)).filter((l) => HUB_LABEL.test(l) && !l.startsWith(UPDATE)) : [];
        for (const label of [...onDisk(".plist"), ...installed]) if (!out.some((p) => p.label === label)) out.push({ label, running: false, file: ownFile(label, ".plist") });
        return out;
      },
      async stopProgram(label) {
        // An unknown job is already stopped, including on a fresh machine before setup (BK16).
        const state = await run(["print", target(label)]);
        if (state?.code === 113) return;
        if (state?.code !== 0) throw failed(state);
        await control("stop", label);
      },
      async uninstall() {
        await control("uninstall");
        for (const part of PARTS) { const file = ownFile(labelOf(part), ".plist"); if (file) rmSync(file); }
      },
      async removeProgram(label) {
        await control("remove", label);
        const file = ownFile(label, ".plist");
        if (file) rmSync(file);
      },
    };
    return self;
  }

  const unit = (label: string) => `${label}.service`;
  const activeUnit = async (label: string) => (await run(["--user", "is-active", unit(label)]))?.out.trim() === "active";
  const ownsUnit = async (label: string) => {
    const r = await run(["--user", "show", "-p", "FragmentPath", "--value", unit(label)]);
    if (!r) throw failed(r);
    const file = r.out.trim();
    if (!file && (r.code === 0 || r.code === 1)) return false;
    if (r.code !== 0) throw failed(r);
    const expected = join(d.home.services, unit(label));
    // systemd retains FragmentPath after the loaded file disappears. Its exact link-free home path still identifies the owner.
    if (file === expected && linkFree(d.home.root, expected, "file") === "absent") return true;
    const own = ownFile(label, ".service");
    if (!own || !existsSync(file) || realpathSync(file) !== realpathSync(own)) throw new ServiceError({ key: "repairCauseForeignService" });
    return true;
  };
  // An enabled user unit of this home's, whatever definition it names now (IH19).
  const known = async (part: Part) => {
    const enabled = await run(["--user", "is-enabled", unit(labelOf(part))]);
    return enabled?.code === 0 && enabled.out.trim() === "enabled" && await ownsUnit(labelOf(part));
  };
  const registered = async (part: Part) => {
    const enabled = await run(["--user", "is-enabled", unit(labelOf(part))]);
    const linger = await login(["show-user", String(uid), "-p", "Linger", "--value"]);
    const own = await ownsUnit(labelOf(part));
    const r = rendered().find((r) => r.part === part)!;
    return own && enabled?.code === 0 && enabled.out.trim() === "enabled" && linger?.code === 0 && linger.out.trim() === "yes"
      && readFileSync(r.file, "utf8") === r.text;
  };
  const register = async (part: Part) => {
    const file = fileOf(part);
    if (await registered(part)) {
      // Install may already have written the replacement. Reload the manager's cached definition too.
      await must(["--user", "daemon-reload"]);
      return;
    }
    const linger = await login(["enable-linger", String(uid)]);
    if (linger?.code !== 0) throw failed(linger);
    await must(["--user", "enable", file]);
    await must(["--user", "daemon-reload"]);
  };
  const self: Services = {
    register, registered: (part) => registered(part).catch(() => false), known: (part) => known(part).catch(() => false),
    starts: name !== null && Bun.which(name, { PATH: d.programs.path }) !== null,
    running: (part) => activeUnit(labelOf(part)),
    async start(part) {
      const label = labelOf(part);
      await register(part);
      if (await activeUnit(label)) return "running";
      await must(["--user", "start", unit(label)]);
      return "started";
    },
    stop: (part) => self.stopProgram(labelOf(part)),
    async checkUninstall() { for (const part of PARTS) await ownsUnit(labelOf(part)); },
    startUpdate,
    async programs() {
      const r = await run(["--user", "list-units", "--all", "--plain", "--no-legend", "--type=service", "imprnt.hub.*"]);
      const out: Program[] = [];
      for (const row of (r?.code === 0 ? r.out : "").split("\n")) {
        const [u, , , sub] = row.trim().split(/\s+/);
        const label = u?.replace(/\.service$/, "");
        if (!label || !HUB_LABEL.test(label) || label.startsWith(UPDATE)) continue;
        out.push({ label, running: sub === "running", file: ownFile(label, ".service") });
      }
      for (const label of onDisk(".service")) if (!out.some((p) => p.label === label)) out.push({ label, running: false, file: ownFile(label, ".service") });
      return out;
    },
    async stopProgram(label) {
      if (!await ownsUnit(label)) return;
      // A unit the manager says it does not know is already stopped; any other failed stop is a failure, a state that
      // cannot be read included, and so is one still active.
      const r = await run(["--user", "stop", unit(label)]);
      if (r?.code !== 0) {
        const state = await run(["--user", "show", "-p", "LoadState", "--value", unit(label)]);
        if (state?.code !== 0 || state.out.trim() !== "not-found") throw failed(r);
        return;
      }
      if (await activeUnit(label)) throw new ServiceError({ key: "repairCauseStillRuns" });
    },
    async removeProgram(label) {
      if (!HUB_LABEL.test(label)) throw new ServiceError({ key: "repairCauseRemove" });
      const known = await ownsUnit(label);
      await self.stopProgram(label);
      const file = ownFile(label, ".service");
      if (known) await must(["--user", "disable", unit(label)]);
      if (file && existsSync(file)) rmSync(file);
      if (known || file) await must(["--user", "daemon-reload"]);
    },
  };
  return self;
}

/**
 * The status the setup script ends with when any of its own steps failed, apart from sudo's own refusal, which is 1: a
 * failure after the password was accepted is not said to be the password's (X05).
 */
export const PROVISION_FAILED = 70;

// Setup alone authenticates: validate the policy before publishing the root-owned helper and grant.
export const MAC_PROVISION = `set -eu
stage=
trap 'status=$?; [ -z "$stage" ] || /bin/rm -f "$stage"; [ "$status" -eq 0 ] || exit ${PROVISION_FAILED}' EXIT
rule=$1
sudoers=$2
source=$3
helper=$4
stage=$(/usr/bin/mktemp "\${sudoers}.XXXXXX")
/usr/bin/install -o root -g wheel -m 0440 "$rule" "$stage"
/usr/sbin/visudo -c -f "$stage"
/usr/bin/ruby --disable-gems -e 'p = File.dirname(ARGV[0]); until p == "/"; if File.exist?(p); s = File.lstat(p); abort unless s.directory? && s.uid == Process.euid && (s.mode & 0022) == 0; end; p = File.dirname(p); end' "$helper"
if [ -z "$source" ]; then
  # Only the rule comes back: it may name the helper in place only when root alone can change that helper.
  /usr/bin/ruby --disable-gems -e 's = File.lstat(ARGV[0]); abort unless s.file? && s.uid == Process.euid && (s.mode & 0022) == 0' "$helper"
else
  [ -d "$(/usr/bin/dirname "$helper")" ] || /usr/bin/install -d -o root -g wheel -m 0755 "$(/usr/bin/dirname "$helper")"
  [ ! -L "$helper" ]
  /usr/bin/install -o root -g wheel -m 0755 "$source" "$helper"
fi
/bin/mv "$stage" "$sudoers"
`;
