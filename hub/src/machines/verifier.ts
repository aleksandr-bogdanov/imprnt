import type { SQL } from "bun";
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

// Each machine's database login keeps its password on that machine alone (SR24): the database holds only the
// password's SCRAM-SHA-256 verifier, which Postgres takes as it is in place of a password (CREATE ROLE, "PASSWORD":
// an already encrypted value is stored as given), and the store keeps it too, so the database's dump carries it and a
// restore makes each login again with the verifier it had: every machine connects unchanged (SR25 SR33).

/** The SCRAM-SHA-256 verifier of a password, in the shape Postgres stores (RFC 7677, RFC 5802). */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = 4096): string {
  const salted = pbkdf2Sync(password.normalize("NFKC"), salt, iterations, 32, "sha256");
  const client = createHmac("sha256", salted).update("Client Key").digest();
  const stored = createHash("sha256").update(client).digest();
  const server = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${stored.toString("base64")}:${server.toString("base64")}`;
}

/** A verifier as Postgres takes one: nothing in it can end the literal it is written into. */
export const VERIFIER = /^SCRAM-SHA-256\$\d+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/;

/** Keeps a login's verifier as the database holds it now, read with the cluster's administrator. */
export async function keepVerifier(admin: SQL, login: string): Promise<void> {
  const row = (await admin`select rolpassword from pg_authid where rolname = ${login}` as { rolpassword: string | null }[])[0];
  if (!row?.rolpassword) return;
  await admin`insert into login_verifiers (login, verifier) values (${login}, ${row.rolpassword}) on conflict (login) do update set verifier = excluded.verifier`;
}

/** Makes a login, or gives it, the verifier a machine sent or the store kept: the password itself never reaches this machine. */
export async function applyVerifier(admin: SQL, login: string, verifier: string): Promise<void> {
  if (!VERIFIER.test(verifier) || !/^[a-z0-9_]+$/.test(login)) throw new Error("not a verifier [verifier]");
  const exists = (await admin`select 1 from pg_roles where rolname = ${login}`).length > 0;
  await admin.unsafe(`${exists ? "alter" : "create"} role ${login} login password '${verifier}'`);
  await admin`insert into login_verifiers (login, verifier) values (${login}, ${verifier}) on conflict (login) do update set verifier = excluded.verifier`;
}
