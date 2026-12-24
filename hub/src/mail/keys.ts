import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bunScript } from "../bun-run.ts";
import { HubError } from "../errors.ts";
import { accountName, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { runInteractive } from "../runner-interactive.ts";
import { line } from "../text/catalog.ts";
import type { Entered } from "./door.ts";
import { Imap, MailError } from "./imap.ts";

// The Hub's side of the keeper of app passwords (door.ts, ML03): where it is on this machine, how it is put there once
// by a person with the administrator's password, and the calls the Hub may make of it. The Hub writes a password to it
// and gets an open connection back, and can never read one.

const SOURCE = join(import.meta.dir, "door.ts");
const version = (): string => createHash("sha256").update(readFileSync(SOURCE)).digest("hex").slice(0, 16);
const fakes = (): boolean => process.env.IMPRNT_HUB_FAKES === "1";

/** The keeper's places on a machine. Each home has its own, as its services do (X42). */
export function doorOf(home: Home, platform: NodeJS.Platform = process.platform): { account: string; program: string; folder: string; rule: string } {
  const own = `imprnt-mail-${createHash("sha256").update(home.root).digest("hex").slice(0, 12)}`;
  return {
    account: platform === "darwin" ? "_imprntmail" : "imprnt-mail", program: `/usr/local/libexec/${own}`,
    folder: platform === "darwin" ? `/Library/Application Support/${own}` : `/var/lib/${own}`, rule: join("/etc/sudoers.d", own),
  };
}

function command(home: Home, args: string[]): string[] {
  if (fakes()) { const folder = join(home.root, "fake-door"); mkdirSync(folder, { recursive: true, mode: 0o700 }); return [...bunScript(process.execPath, SOURCE), folder, ...args]; }
  const door = doorOf(home);
  // `-n`: with its one rule gone, it says so and never asks for a password.
  return ["/usr/bin/sudo", "-n", "-u", door.account, door.program, ...args];
}
const start = (home: Home, args: string[]) => Bun.spawn(command(home, args), { cwd: "/", env: { PATH: "/usr/bin:/bin" }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });

/** Whether this machine has the keeper this Hub needs. */
export async function doorReady(home: Home): Promise<boolean> {
  if (fakes()) return !existsSync(join(home.root, "fake-no-door"));
  if (!existsSync(doorOf(home).program)) return false;
  const p = start(home, ["version"]);
  p.stdin.end();
  return (await new Response(p.stdout).text()).trim() === version() && (await p.exited) === 0;
}

export interface Record { host: string; port: number; secure: boolean; name: string; password: string }

/** Hands a password over for good, with the one host it may ever be sent to. Gives the key that stands for it. */
export async function keep(home: Home, record: Record): Promise<string> {
  const key = randomUUID();
  const p = start(home, ["keep", key]);
  p.stdin.write(JSON.stringify(record));
  p.stdin.end();
  if (await p.exited !== 0) throw new MailError("refused", line("mailDoorFailed"));
  return key;
}

export async function forget(home: Home, key: string): Promise<void> { const p = start(home, ["forget", key]); p.stdin.end(); await p.exited; }

/** An open connection to the mailbox a key stands for, signed in. */
export async function enterBy(home: Home, key: string): Promise<Imap> {
  const p = start(home, ["enter", key]);
  const from = p.stdout.getReader();
  let head = Buffer.alloc(0);
  for (;;) {
    const { value, done } = await from.read();
    if (value) head = Buffer.concat([head, value]);
    const end = head.indexOf("\n");
    if (end < 0 && !done) continue;
    if (end < 0) throw new MailError("refused", line("mailDoorFailed"));
    const said = JSON.parse(head.subarray(0, end).toString()) as Entered;
    if (!said.ok) { p.kill(); throw new MailError(said.trouble, said.said || line("mailNoPassword")); }
    return await Imap.over({
      first: head.subarray(end + 1),
      read: async () => { const r = await from.read(); return r.done ? null : Buffer.from(r.value); },
      write: (s) => { p.stdin.write(s); void p.stdin.flush(); },
      // Its input ends first: the Hub may not signal a program of another account.
      close: () => { void p.stdin.end(); p.kill(); },
    });
  }
}

/** Puts the keeper on this machine: run by a person at its terminal, whose administrator password sudo asks for once. */
export async function installDoor(d: { home: Home; programs: Machine; platform: NodeJS.Platform; signal?: AbortSignal }): Promise<void> {
  const door = doorOf(d.home, d.platform);
  const built = join(d.home.root, "mail-door"), rule = join(d.home.root, "mail-door.rule");
  try {
    await buildDoor(built, door.folder);
    // Bun loads code its environment names, so none of the caller's reaches the keeper.
    writeFileSync(rule, `Defaults!${door.program} env_reset, !setenv\n${accountName().replace(/[^A-Za-z0-9_.-]/g, "\\$&")} ALL=(${door.account}) NOPASSWD: ${door.program}\n`, { mode: 0o600 });
    const code = await runInteractive(["sudo", "/bin/sh", "-c", DOOR_SETUP, "imprnt-hub", door.account, door.folder, built, door.program, rule, door.rule, d.platform],
      { env: { PATH: d.programs.path, HOME: d.programs.home, LANG: "C.UTF-8" }, ...(d.signal ? { signal: d.signal } : {}) });
    if (code !== 0 || !(await doorReady(d.home))) throw new HubError("MAIL_DOOR", line("mailDoorNotMade"));
  } finally { for (const f of [built, rule]) rmSync(f, { force: true }); }
}

/** The keeper as one program with all it needs, so nothing the Hub's account may change is read when it runs. */
export async function buildDoor(to: string, folder: string): Promise<void> {
  const made = await Bun.build({ entrypoints: [SOURCE], compile: { outfile: to, autoloadDotenv: false, autoloadBunfig: false } as never, define: { DOOR_FOLDER: JSON.stringify(folder), DOOR_VERSION: JSON.stringify(version()) } });
  if (!made.success) throw new HubError("MAIL_DOOR", line("mailDoorNotMade"));
}

// Everything it makes is root's, but for the folder of the passwords, which only the new account may enter.
export const DOOR_SETUP = `set -eu
account=$1 folder=$2 source=$3 program=$4 rule=$5 sudoers=$6 platform=$7
stage=
trap '[ -z "$stage" ] || /bin/rm -f "$stage"' EXIT
if ! /usr/bin/id "$account" >/dev/null 2>&1; then
  if [ "$platform" = darwin ]; then
    id=300
    while /usr/bin/dscl . -search /Users UniqueID "$id" | /usr/bin/grep -q . || /usr/bin/dscl . -search /Groups PrimaryGroupID "$id" | /usr/bin/grep -q .; do id=$((id + 1)); [ "$id" -lt 500 ]; done
    /usr/bin/dscl . -create "/Groups/$account"
    /usr/bin/dscl . -create "/Groups/$account" PrimaryGroupID "$id"
    /usr/bin/dscl . -create "/Users/$account"
    /usr/bin/dscl . -create "/Users/$account" UniqueID "$id"
    /usr/bin/dscl . -create "/Users/$account" PrimaryGroupID "$id"
    /usr/bin/dscl . -create "/Users/$account" UserShell /usr/bin/false
    /usr/bin/dscl . -create "/Users/$account" NFSHomeDirectory /var/empty
    /usr/bin/dscl . -create "/Users/$account" IsHidden 1
  else
    /usr/sbin/useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$account"
  fi
fi
[ ! -L "$folder" ] && [ ! -L "$program" ]
/usr/bin/install -d -o root -m 0755 "$(/usr/bin/dirname "$program")"
/usr/bin/install -d -o "$account" -m 0700 "$folder"
/usr/bin/install -o root -m 0755 "$source" "$program.new"
/bin/mv -f "$program.new" "$program"
stage=$(/usr/bin/mktemp "$sudoers.XXXXXX")
/usr/bin/install -o root -m 0440 "$rule" "$stage"
/usr/sbin/visudo -c -f "$stage"
/bin/mv -f "$stage" "$sudoers"
stage=
`;
