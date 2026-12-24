import { createHash } from "node:crypto";
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect as plain, type Socket } from "node:net";
import { join } from "node:path";
import { connect as tls } from "node:tls";

// The keeper of the mailboxes' app passwords (ML03). It is built into one program that root owns and that runs as a
// system account of its own, so nothing that runs as the Hub's account, no agent with a shell either, can read what it
// keeps. It signs in by itself and hands on the open connection, never the password, also when the host says it back.
// It imports nothing of the Hub's: what it does is in this file.
//   keep <key>     takes a record on its input: the host, its port and the sign-in, tied together from then on, so a
//                  password can never be sent to another host than the one it was typed for
//   enter <key>    signs in there, says how it went on one line, then passes bytes both ways until either side ends
//   forget <key>   deletes the record
//   version        what this program was built from

declare const DOOR_FOLDER: string;
declare const DOOR_VERSION: string;

interface Kept { host: string; port: number; secure: boolean; name: string; password: string }
/** How a sign-in went; `said` is empty when no password is kept under that key. */
export type Entered = { ok: true } | { ok: false; trouble: "refused" | "away"; said: string };

const SILENCE_MS = 60_000;
const quoted = (s: string): string => `"${s.replace(/[\\"]/g, "\\$&")}"`;

/** A host's words without the password in them, in any form it was sent in or that a sign-in may have. */
export function without(password: string, name: string, said: string): string {
  const forms = [quoted(password), password, Buffer.from(password).toString("base64"), Buffer.from(`\0${name}\0${password}`).toString("base64"), encodeURIComponent(password)];
  return forms.reduce((s, f) => s.replaceAll(f, "***"), said).replace(/[^\x20-\x7e]/g, " ").slice(0, 300);
}

function enter(k: Kept): void {
  const socket: Socket = k.secure ? tls({ host: k.host, port: k.port, servername: k.host, minVersion: "TLSv1.2" }) : plain({ host: k.host, port: k.port });
  const say = (e: Entered) => process.stdout.write(`${JSON.stringify(e)}\n`);
  const fail = (trouble: "refused" | "away", said: string) => { say({ ok: false, trouble, said: without(k.password, k.name, said) }); socket.destroy(); process.exitCode = 1; process.stdin.destroy(); };
  let held = Buffer.alloc(0), greeted = false, open = false, over = false;
  const end = (why: string) => { if (over) return; over = true; if (open) { socket.destroy(); process.stdout.end(); process.stdin.destroy(); } else fail("away", why); };
  socket.setTimeout(SILENCE_MS, () => end("no answer"));
  socket.on("error", (e) => end(e.message));
  socket.on("close", () => end("connection closed"));
  socket.on("data", (d: Buffer) => {
    if (open) { if (!process.stdout.write(d)) { socket.pause(); process.stdout.once("drain", () => socket.resume()); } return; }
    held = Buffer.concat([held, d]);
    for (let at = held.indexOf("\r\n"); at >= 0 && !open && !over; at = held.indexOf("\r\n")) {
      const line = held.subarray(0, at).toString("latin1");
      held = held.subarray(at + 2);
      if (!greeted) {
        greeted = true;
        if (!/^\* OK\b/i.test(line)) { over = true; fail("away", line.slice(2)); return; }
        socket.write(`door LOGIN ${quoted(k.name)} ${quoted(k.password)}\r\n`);
      } else if (line.startsWith("door ")) {
        if (!/^door OK\b/i.test(line)) {
          over = true;
          // A host that is busy or has too many connections says so in a code of its own (RFC 5530), which is no refusal.
          fail(/\[(UNAVAILABLE|INUSE|LIMIT|SERVERBUG)\]|too many/i.test(line) ? "away" : "refused", line.slice(5));
          return;
        }
        open = true;
        socket.setTimeout(0);
        say({ ok: true });
        if (held.length) process.stdout.write(held);
        process.stdin.on("data", (b: Buffer) => { if (!socket.write(b)) { process.stdin.pause(); socket.once("drain", () => process.stdin.resume()); } });
        process.stdin.on("end", () => { over = true; socket.end(); });
      }
      // Anything else before the sign-in is done is dropped here: it may be the sign-in said back.
    }
  });
}

if (import.meta.main) {
  // Built, it knows its folder; as a script, for the tests, it is told one.
  const built = typeof DOOR_FOLDER === "string";
  const [folder, op, key] = built ? [DOOR_FOLDER, ...process.argv.slice(2)] : process.argv.slice(2);
  const file = () => { if (!/^[a-z0-9-]{1,80}$/.test(key ?? "")) throw new Error("key"); return join(folder!, key!); };
  if (op === "version") process.stdout.write(`${typeof DOOR_VERSION === "string" ? DOOR_VERSION : "script"}\n`);
  else if (op === "forget") rmSync(file(), { force: true });
  else if (op === "enter") {
    let k: Kept | null = null;
    try { k = JSON.parse(readFileSync(file(), "utf8")) as Kept; } catch { process.stdout.write(`${JSON.stringify({ ok: false, trouble: "refused", said: "" } satisfies Entered)}\n`); process.exitCode = 1; }
    if (k) enter(k);
  } else if (op === "keep") {
    const { host, port, secure, name, password } = JSON.parse(await Bun.stdin.text()) as Kept;
    if ([host, name, password].some((s) => typeof s !== "string" || !s || /[\r\n\0]/.test(s)) || !Number.isInteger(port)) throw new Error("record");
    const fresh = `${file()}.${createHash("sha256").update(`${Math.random()}`).digest("hex").slice(0, 12)}`;
    writeFileSync(fresh, JSON.stringify({ host, port, secure: secure !== false, name, password }), { mode: 0o600, flag: "wx" });
    chmodSync(fresh, 0o600);
    renameSync(fresh, file());
  } else process.exitCode = 2;
}
