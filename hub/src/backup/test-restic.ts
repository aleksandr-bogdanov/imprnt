// Test-only: a restic repository made in milliseconds. Real restic spends about 3 seconds measuring the machine when it
// makes a repository, then writes a key that costs about half a second of password stretching on every later command.
// A test's backups need neither, so this writes the repository's files itself, in restic's own format, with a key
// whose stretching is set as low as restic reads it. Every other command is real restic on that repository.
// The format: restic's design document, "Keys, Encryption and MAC" and "Repository Format".
import { createCipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

/** The stretching a test key uses: scrypt's smallest sensible cost. */
export const TEST_KDF = { N: 1024, r: 1, p: 1 };

// A chunker polynomial restic accepts: it must be irreducible of degree 53, so it is one restic's own tests use.
const POLYNOMIAL = "3da3358b4dc173";

const P1305 = (1n << 130n) - 5n;
const le = (b: Uint8Array) => { let n = 0n; for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]!); return n; };
const toLe = (n: bigint, size: number) => { const out = new Uint8Array(size); for (let i = 0; i < size; i++) { out[i] = Number(n & 0xffn); n >>= 8n; } return out; };

/** Poly1305-AES over a message: r clamped, s the AES-128 encryption of the nonce under k. */
export function poly1305Aes(message: Uint8Array, nonce: Uint8Array, k: Uint8Array, rKey: Uint8Array): Uint8Array {
  const r = le(rKey) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
  const aes = createCipheriv("aes-128-ecb", k, null);
  aes.setAutoPadding(false);
  const s = le(Buffer.concat([aes.update(nonce), aes.final()]));
  let acc = 0n;
  for (let i = 0; i < message.length; i += 16) {
    const block = message.subarray(i, i + 16);
    acc = ((acc + le(block) + (1n << BigInt(8 * block.length))) * r) % P1305;
  }
  return toLe((acc + s) & ((1n << 128n) - 1n), 16);
}

export interface MasterKey { encrypt: Uint8Array; k: Uint8Array; r: Uint8Array }

/** restic's sealed form: nonce, AES-256-CTR ciphertext, then the Poly1305-AES MAC of the ciphertext. */
export function seal(key: MasterKey, plain: Uint8Array): Uint8Array {
  const nonce = randomBytes(16);
  const c = createCipheriv("aes-256-ctr", key.encrypt, nonce);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([nonce, ct, poly1305Aes(ct, nonce, key.k, key.r)]);
}

/** Opens a sealed blob, or throws when its MAC does not match. */
export function open(key: MasterKey, sealed: Uint8Array): Uint8Array {
  const nonce = sealed.subarray(0, 16), ct = sealed.subarray(16, sealed.length - 16), mac = sealed.subarray(sealed.length - 16);
  if (!Buffer.from(poly1305Aes(ct, nonce, key.k, key.r)).equals(Buffer.from(mac))) throw new Error("restic MAC does not match");
  const d = createCipheriv("aes-256-ctr", key.encrypt, nonce);
  return Buffer.concat([d.update(ct), d.final()]);
}

/** The key a password stretches to: 32 bytes of encryption key, then the MAC's k and r. */
export function stretched(password: string, salt: Uint8Array, kdf: { N: number; r: number; p: number }): MasterKey {
  const b = scryptSync(password, salt, 64, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r * 2 + 1024 * 1024 * 64 });
  return { encrypt: b.subarray(0, 32), k: b.subarray(32, 48), r: b.subarray(48, 64) };
}

/** A key file for a password, opening a master key, with the test stretching. */
export function keyFile(password: string, master: MasterKey, at = new Date()): string {
  const salt = randomBytes(64);
  const user = stretched(password, salt, TEST_KDF);
  const inner = JSON.stringify({ mac: { k: Buffer.from(master.k).toString("base64"), r: Buffer.from(master.r).toString("base64") }, encrypt: Buffer.from(master.encrypt).toString("base64") });
  return JSON.stringify({
    created: at.toISOString(), username: "test", hostname: hostname(), kdf: "scrypt", ...TEST_KDF,
    salt: salt.toString("base64"), data: Buffer.from(seal(user, new TextEncoder().encode(inner))).toString("base64"),
  });
}

/** The master key a key file opens with a password. */
export function openKeyFile(text: string, password: string): MasterKey {
  const f = JSON.parse(text) as { N: number; r: number; p: number; salt: string; data: string };
  const user = stretched(password, Buffer.from(f.salt, "base64"), f);
  const inner = JSON.parse(new TextDecoder().decode(open(user, Buffer.from(f.data, "base64")))) as { mac: { k: string; r: string }; encrypt: string };
  return { encrypt: Buffer.from(inner.encrypt, "base64"), k: Buffer.from(inner.mac.k, "base64"), r: Buffer.from(inner.mac.r, "base64") };
}

/** A new repository's files in a fresh folder: its config, its one key, and the empty folders restic expects. */
export function repositoryFiles(password: string): string {
  const dir = mkdtempSync(join(tmpdir(), "restic-repo-"));
  const master: MasterKey = { encrypt: randomBytes(32), k: randomBytes(16), r: randomBytes(16) };
  const config = JSON.stringify({ version: 2, id: randomBytes(32).toString("hex"), chunker_polynomial: POLYNOMIAL });
  writeFileSync(join(dir, "config"), seal(master, new TextEncoder().encode(config)));
  const key = keyFile(password, master);
  mkdirSync(join(dir, "keys"));
  writeFileSync(join(dir, "keys", createHash("sha256").update(key).digest("hex")), key);
  for (const sub of ["index", "snapshots", "locks"]) mkdirSync(join(dir, sub));
  for (let i = 0; i < 256; i++) mkdirSync(join(dir, "data", i.toString(16).padStart(2, "0")), { recursive: true });
  return dir;
}

/**
 * Run as restic's stand-in for `init` (see withTools): `bun test-restic.ts <real restic> <restic's arguments>`. It
 * makes the repository's files and copies them to the rclone remote the arguments name, with the rclone they name.
 */
if (import.meta.main) {
  const args = process.argv.slice(2);
  const real = args.shift()!;
  const at = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const repo = at("-r") ?? "";
  const option = args.find((a, i) => args[i - 1] === "-o" && a.startsWith("rclone.program="));
  if (args.at(-1) !== "init" || !repo.startsWith("rclone:") || !option || !at("--password-file")) {
    process.exit(Bun.spawnSync([real, ...args], { stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exitCode ?? 1);
  }
  const target = repo.slice("rclone:".length);
  const rclone = option.slice("rclone.program=".length);
  const listed = Bun.spawnSync([rclone, "lsf", target, "--max-depth", "1"], { stdout: "pipe", stderr: "pipe" });
  if (listed.exitCode === 0 && listed.stdout.toString().split("\n").includes("config")) {
    process.stderr.write(`Fatal: create repository at ${repo} failed: config file already exists\n`);
    process.exit(1);
  }
  const dir = repositoryFiles(readFileSync(at("--password-file")!, "utf8").trim());
  const copied = Bun.spawnSync([rclone, "copy", "--create-empty-src-dirs", dir, target], { stdout: "pipe", stderr: "pipe" });
  rmSync(dir, { recursive: true, force: true });
  if (copied.exitCode !== 0) { process.stderr.write(copied.stderr); process.exit(1); }
  process.stdout.write(`created restic repository at ${repo}\n`);
  process.exit(0);
}
