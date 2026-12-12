import type { SQL } from "bun";
import { closeSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { linkFree, type Home } from "../home.ts";
import { missingAt, openReference, partOf, receivePart, stored, takes, tmpPath, validKey, type Files } from "./files.ts";
import { keyHash } from "../machines/machines.ts";
import type { Machine } from "../prerequisites.ts";
import { identity, vaultPath, zoneReference } from "./copies.ts";
import type { Clock } from "../clock.ts";
import { readSettings } from "../settings/settings.ts";
import { holdingVault, openRepo, syncFolder, timeLimit, type GitOut, type Opened } from "./git.ts";

// The main machine's git endpoint on its Board (decision 1): git's smart HTTP for the reference copy of every vault and
// of the zone, served by `git http-backend` (git-http-backend, "ENVIRONMENT"), started with an argument array. Only a
// joined added machine proving itself with its key is served, as H11's files endpoint does; the repository is chosen
// from the person's id after that, never from a path in the request. A push to a vault's checked-out line updates the
// main machine's working tree only when it is clean, else it is refused and the main machine's own run saves first
// (git-config, receive.denyCurrentBranch "updateInstead"). A push that is not a fast-forward, forced or not, and one that
// deletes a line of changes are refused on every repository served, so no push throws away a change (SY04;
// git-config, receive.denyNonFastForwards and receive.denyDeletes); a push updates only the reference's own line of
// changes, read from its commands before the backend starts, so no other line, and no work tree checked out on one, is
// ever written. The backend runs through the one way into a repository, checked again once the request's body is read,
// so a repository that is not one the Hub goes into is not served and hooks stay off here too (SY16), and only while it
// is still the vault it was, its line of changes and first commit as the main machine recorded them, which a first
// request records (SY07). The backend's work ends with its request, and at Longest run on one copy at most (SY17); the
// Board holds a git request open that long (board/server.ts).

const SERVICES = new Set(["/info/refs", "/git-upload-pack", "/git-receive-pack"]);

/** The machine a request proves it is, by its Basic name and key, or null. */
async function caller(sql: SQL, request: Request): Promise<string | null> {
  const auth = request.headers.get("authorization") ?? "";
  const m = auth.match(/^Basic\s+([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  const [machine, ...rest] = Buffer.from(m[1]!, "base64").toString("utf8").split(":");
  const key = rest.join(":");
  if (!machine || !key) return null;
  const rows = await sql`select machine from machines where machine = ${machine} and kind = 'added' and state = 'joined' and key_hash = ${keyHash(key)}`;
  return rows.length ? machine : null;
}

/**
 * One request under `/git/`: `/git/vault/<person>/<service>` or `/git/zone/<service>`. Null when it is not one this
 * endpoint serves, so the Board answers it as any page it does not have.
 */
export async function gitEndpoint(d: { home: Home; sql: SQL; programs: Machine; clock: Clock }, request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const m = url.pathname.match(/^\/git\/(?:vault\/(\d+)|zone)(\/info\/refs|\/git-upload-pack|\/git-receive-pack)$/);
  if (!m || !SERVICES.has(m[2]!)) return null;
  const machine = await caller(d.sql, request);
  if (!machine) return new Response(null, { status: 401, headers: { "www-authenticate": 'Basic realm="imprnt"' } });
  // The body goes to a file of the Hub's own from now on, whatever its size, while the repository is looked up: the Hub
  // sets no limit of its own (VN17), and Bun reads a body off the network as fast as it comes, so nothing waits to take it.
  const spooled: string[] = [];
  const stop = new AbortController();
  const body = spool(d.home, request.method === "POST" ? request.body : null, spooled, stop.signal);
  body.catch(() => {});
  try { return await proven(d, request, url, m, machine, body); }
  finally {
    stop.abort();
    await body.catch(() => {});
    for (const f of spooled) if (linkFree(d.home.root, f, "file") === "ok") rmSync(f);
  }
}

/** A proven machine's request: its repository looked up and served, once its body is in. */
async function proven(d: { home: Home; sql: SQL; programs: Machine; clock: Clock }, request: Request, url: URL, m: RegExpMatchArray, machine: string, body: Promise<string>): Promise<Response | null> {
  let repo: string;
  if (m[1] !== undefined) {
    const person = Number(m[1]);
    if (!(await d.sql`select 1 from people where id = ${person}`).length) return null;
    repo = vaultPath(d.home, person);
  } else repo = zoneReference(d.home);
  const minutes = readSettings(d.home.settings).settings.longestRun;
  forgetAnswers(d.home, d.clock, minutes);
  const limit = timeLimit(d.clock, minutes, request.signal);
  try {
    const opened = await openRepo({ home: d.home, programs: d.programs, dir: repo, remote: null, bare: m[1] === undefined, signal: limit.signal,
      pairs: [["receive.denyCurrentBranch", "updateInstead"], ["receive.denyNonFastForwards", "true"], ["receive.denyDeletes", "true"], ["http.receivepack", "true"]] });
    if ("refused" in opened) return null;
    const main = (await d.sql`select machine from machines where kind = 'main'` as { machine: string }[])[0]?.machine;
    const known = main ? await identity(d.sql, main, m[1] === undefined ? "zone" : `vault:${m[1]}`, opened.git) : null;
    if (!known || typeof known === "string") return null;
    return await serve(d.home, d.clock, request, url, repo, m[1] === undefined ? null : repo, m[2]!, machine, opened, known.branch, await body);
  } finally { limit.end(); }
}

/**
 * The backend's answer to one request. A push updates only `branch`, and a push to a vault only while every line it
 * updates is where the sender saw it and nothing it writes lands where a file the work tree does not track is.
 */
async function serve(home: Home, clock: Clock, request: Request, url: URL, repo: string, vault: string | null, service: string, machine: string, opened: Opened, branch: string, body: string,
  vet?: (push: Push) => Promise<boolean>): Promise<Response | null> {
  const spooled: string[] = [];
  try { return await served(home, clock, request, url, repo, vault, service, machine, opened, branch, body, spooled, vet); }
  finally { for (const f of spooled) if (linkFree(home.root, f, "file") === "ok") rmSync(f); }
}

async function served(home: Home, clock: Clock, request: Request, url: URL, repo: string, vault: string | null, service: string, machine: string, opened: Opened, branch: string, body: string, spooled: string[],
  vet?: (push: Push) => Promise<boolean>): Promise<Response | null> {
  // The spooled body is read only while it is still the Hub's own file, with no link in its place.
  const own = (f: string | null) => f !== null && linkFree(home.root, f, "file") === "ok";
  if (!own(body)) return null;
  const encoding = request.headers.get("content-encoding");
  const env: Record<string, string> = {
    GIT_PROJECT_ROOT: repo, PATH_INFO: service, REQUEST_METHOD: request.method, QUERY_STRING: url.search.slice(1),
    CONTENT_TYPE: request.headers.get("content-type") ?? "", CONTENT_LENGTH: String(statSync(body).size), GIT_HTTP_EXPORT_ALL: "1",
    REMOTE_USER: machine, REMOTE_ADDR: "127.0.0.1",
  };
  if (encoding) env.HTTP_CONTENT_ENCODING = encoding;
  const protocol = request.headers.get("git-protocol");
  if (protocol) env.GIT_PROTOCOL = protocol;
  // The repository is checked again now its body is read, the last moment before the backend starts in it (SY16).
  const backend = async () => (await opened.check()) ? null : cgi((await opened.git(["http-backend"], { env, stdin: Bun.file(body) })).raw) ?? new Response(null, { status: 500 });
  if (service === "/git-upload-pack") return (await opened.check()) ? null : await fetched(home, clock, opened, env, body);
  if (service !== "/git-receive-pack") return await backend();
  const plain = encoding === "gzip" ? await spool(home, Bun.file(body).stream().pipeThrough(new DecompressionStream("gzip")), spooled).catch(() => null) : body;
  const push = own(plain) ? commands(plain!) : null;
  if (!push || push.updates.some((u) => u.ref !== `refs/heads/${branch}`)) return new Response(null, { status: 403 });
  if (vet && !(await vet(push))) return new Response(null, { status: 409 });
  if (vault === null) return await backend();
  // A push to a vault runs with the vault to itself, and only while every line it updates is still where the pushing
  // machine saw it: git updates a checked-out line's work tree before it finds the line moved (git-receive-pack,
  // receive.denyCurrentBranch "updateInstead"), which would leave the main machine's copy at another machine's version.
  // Else it is refused with 409 Conflict, and that machine takes the change and sends again (SY14 SY04). So is a push
  // that writes where the work tree holds a file git does not track, since that update overwrites an ignored one
  // (git-read-tree, which it runs with -u -m); the main machine's own run saves what it may first.
  const conflict = () => new Response(null, { status: 409 });
  return await holdingVault(home, repo, conflict(), async () => {
    for (const u of push.updates) {
      const now = await opened.git(["rev-parse", "--verify", "--quiet", `${u.ref}^{commit}`]);
      if ((now.code === 0 ? now.out.trim() : ZERO) !== u.old) return conflict();
    }
    return await inTheWay(home, repo, opened, push) ? conflict() : await backend();
  });
}

/**
 * Writes a stream, piece by piece, to a new file of the Hub's own in its sync folder, which `spooled` lists for removal;
 * no stream gives an empty file.
 */
async function spool(home: Home, stream: ReadableStream<Uint8Array> | null, spooled: string[], signal?: AbortSignal): Promise<string> {
  const path = join(syncFolder(home).root, `body-${process.pid}-${crypto.randomUUID()}`);
  const fd = openSync(path, "wx", 0o600);
  spooled.push(path);
  const reader = stream?.getReader();
  // A request answered before its body is in stops taking it.
  const end = () => { void reader?.cancel().catch(() => {}); };
  signal?.addEventListener("abort", end, { once: true });
  try {
    for (;;) {
      const piece = await reader?.read();
      if (!piece || piece.done) break;
      signal?.throwIfAborted();
      for (let at = 0; at < piece.value.byteLength;) at += writeSync(fd, piece.value, at);
    }
  } finally { closeSync(fd); signal?.removeEventListener("abort", end); }
  return path;
}

/**
 * The backend's answer to a fetch, as large as the repository it sends: its CGI header read here and the rest written,
 * piece by piece as git gives it, to a file of the Hub's own, which the Board then sends from disk. Bun holds what a
 * stream answers in memory when the network is slower than git, and sends a file at the network's pace. The file stays
 * after the answer, since nothing tells when it is sent, until it is older than Longest run, when the Board's minute or
 * a git request removes it, or the Board's next start; a 500 when the backend fails or stops, its file removed then.
 */
async function fetched(home: Home, clock: Clock, opened: Opened, env: Record<string, string>, body: string): Promise<Response> {
  const path = join(syncFolder(home).root, `answer-${process.pid}-${clock.now().getTime()}-${crypto.randomUUID()}`);
  const fd = openSync(path, "wx", 0o600);
  let head: Uint8Array | null = new Uint8Array(0);
  const said: { head?: ReturnType<typeof cgiHead> } = {};
  let ran: GitOut | null = null;
  try {
    ran = await opened.git(["http-backend"], { env, stdin: Bun.file(body), into: (piece) => {
      if (head) {
        const joined = new Uint8Array(head.length + piece.length);
        joined.set(head);
        joined.set(piece, head.length);
        const cut = headEnd(joined);
        // A header that does not end where git's does is no answer of git's, and is never held whole.
        if (cut < 0) { if (joined.length > HEAD_LIMIT) throw new Error("no header"); head = joined; return; }
        said.head = cgiHead(joined.subarray(0, cut));
        piece = joined.subarray(cut + 4);
        head = null;
      }
      for (let at = 0; at < piece.byteLength;) at += writeSync(fd, piece, at);
    } });
  } catch { ran = null; } finally { closeSync(fd); }
  if (!ran || ran.stopped || ran.code !== 0 || !said.head || linkFree(home.root, path, "file") !== "ok") {
    if (linkFree(home.root, path, "file") === "ok") rmSync(path);
    return new Response(null, { status: 500 });
  }
  const { status, headers } = said.head;
  // Bun names a file it sends in a header of its own; the file's name is the Hub's, no part of git's answer.
  headers.set("content-disposition", "inline");
  return new Response(Bun.file(path), { status, headers });
}

/**
 * Removes every fetch answer older than Longest run, whichever process made it: sent by then, or never to be (SY17).
 * Bun opens an answer's file when it writes the headers, so a send still running keeps its bytes. The Board runs it each
 * minute and at each git request, so an answer gives its room back without waiting for another request, and the
 * full-disk warning's "within about Longest run" holds for every answer it counts (BD03 SR16).
 */
export function forgetAnswers(home: Home, clock: Clock, minutes: number | (() => number)): void {
  const root = join(home.root, "sync");
  if (linkFree(home.root, root) !== "ok") return;
  // The Board's minute asks for Longest run only once an answer is there: a minute with none reads no settings.
  let kept: number | undefined;
  for (const name of readdirSync(root)) {
    const m = name.match(ANSWER);
    if (!m) continue;
    kept ??= typeof minutes === "number" ? minutes : minutes();
    if (Number(m[1]) + kept * 60_000 > clock.now().getTime()) continue;
    if (linkFree(home.root, join(root, name), "file") === "ok") rmSync(join(root, name));
  }
}

/** A fetch answer's name: its process, the time it was made, then its own part. */
const ANSWER = /^answer-\d+-(\d+)-/;

/**
 * The bytes the fetch answers in the sync folder hold, which take their size on the Hub's disk until they are removed:
 * the full-disk warning names it, as room the Hub gives back itself (SR16 BD03). A link is never followed.
 */
export function answersHeld(home: Home): number {
  const root = join(home.root, "sync");
  if (linkFree(home.root, root) !== "ok") return 0;
  let held = 0;
  try {
    for (const name of readdirSync(root)) {
      if (!ANSWER.test(name) || linkFree(home.root, join(root, name), "file") !== "ok") continue;
      try { held += statSync(join(root, name)).size; } catch { /* sent and removed meanwhile */ }
    }
  } catch { return held; }
  return held;
}

/**
 * Removes what git requests left in the sync folder when the process serving them ended, at a crash, a power cut, a
 * kill for memory or a stop: a push's spooled body or the folder its objects were unpacked into, and a fetch's answer,
 * each named for that process, which is gone. With no size cap each is as large as its push or fetch. Only the Board
 * writes them; it runs this as it starts, before it serves anything. A file of a live process that took a dead Board's
 * pid stays until a later start, or for an answer until the Board's minute finds it older than Longest run.
 */
export function sweepGitFiles(home: Home): void {
  const root = join(home.root, "sync");
  if (linkFree(home.root, root) !== "ok") return;
  let names: string[];
  try { names = readdirSync(root); } catch { return; }
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as { code?: string }).code !== "ESRCH"; } };
  for (const name of names) {
    const m = name.match(/^(body|incoming|answer)-(\d+)-/);
    // This process serves nothing yet, so its own pid's files are a former Board's that had the same pid.
    if (!m || (Number(m[2]) !== process.pid && alive(Number(m[2])))) continue;
    const path = join(root, name);
    // A file it cannot remove waits for the next start; the Board starts all the same.
    try { if (linkFree(home.root, path, m[1] === "incoming" ? "folder" : "file") === "ok") rmSync(path, { recursive: true, force: true }); } catch { /* left for the next start */ }
  }
}

const ZERO = "0".repeat(40);

/** A push's updates and its pack: the file it is in, from `packAt` on. */
interface Push { updates: { old: string; now: string; ref: string }[]; file: string; packAt: number }

/**
 * The updates a push asks for, each its line's old and new commit and its name, from the request's pkt-lines up to the
 * first flush, and where the pack after them starts (gitprotocol-pack, "Reference Update Request"); null when a line
 * there is no update, so nothing the Hub has not read is passed on. Only those lines are read from the file.
 */
function commands(file: string): Push | null {
  const length = statSync(file).size;
  const fd = openSync(file, "r");
  const text = (from: number, to: number) => {
    const bytes = new Uint8Array(Math.max(0, Math.min(to, length) - from));
    return new TextDecoder("latin1").decode(bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, from)));
  };
  try {
    const updates: Push["updates"] = [];
    for (let at = 0; at + 4 <= length;) {
      const size = parseInt(text(at, at + 4), 16);
      if (size === 0) return { updates, file, packAt: at + 4 };
      if (!(size >= 4)) return null;
      const pkt = text(at + 4, at + size).replace(/\0[\s\S]*$/, "").replace(/\n$/, "");
      at += size;
      const m = pkt.match(/^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) (\S+)$/);
      if (!m) return null;
      updates.push({ old: m[1]!, now: m[2]!, ref: m[3]! });
    }
    return null;
  } finally { closeSync(fd); }
}

/**
 * The file as a child's input from `at` on: its own descriptor moved past the start, which the child reads at its own pace.
 * Bun keeps no offset of a slice of a file given as input, and reads a stream given as input whole into memory.
 */
function fromOffset(path: string, at: number): number {
  const fd = openSync(path, "r");
  const skip = new Uint8Array(64 * 1024);
  for (let left = at; left > 0;) {
    const got = readSync(fd, skip, 0, Math.min(left, skip.length), null);
    if (!got) break;
    left -= got;
  }
  return fd;
}

/**
 * Whether a push would write where the vault's work tree holds a file git does not track, kept out or not: its objects
 * unpacked into a folder of the Hub's own, never the vault's, and each new commit compared with what is checked out
 * (git-unpack-objects; git, GIT_OBJECT_DIRECTORY and GIT_ALTERNATE_OBJECT_DIRECTORIES). True also when that cannot be
 * told.
 */
async function inTheWay(home: Home, vault: string, opened: Opened, push: Push): Promise<boolean> {
  const g = opened.git;
  const loose = await g(["ls-files", "-z", "--others"]);
  if (loose.code !== 0) return true;
  const untracked = new Set(loose.out.split("\0").filter(Boolean));
  if (!untracked.size) return false;
  const objects = join(syncFolder(home).root, `incoming-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(objects, { mode: 0o700 });
  const env = { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(vault, ".git", "objects") };
  try {
    if (statSync(push.file).size > push.packAt) {
      const pack = fromOffset(push.file, push.packAt);
      try { if ((await g(["unpack-objects", "-q"], { stdin: pack, env })).code !== 0) return true; } finally { closeSync(pack); }
    }
    for (const u of push.updates) {
      const changed = await g(["diff", "--name-only", "-z", "--no-renames", "HEAD", u.now], { env });
      // A folder git lists by itself, such as a repository inside the vault, is in the way of every path in it too.
      if (changed.code !== 0 || changed.out.split("\0").some((p) => [...untracked].some((u) => p === u || (u.endsWith("/") && p.startsWith(u))))) return true;
    }
    return false;
  } finally { rmSync(objects, { recursive: true, force: true }); }
}

/** The most a CGI header is read up to before the answer is taken as none. */
const HEAD_LIMIT = 64 * 1024;

/** Where the backend's CGI header ends, at its empty line, or -1. */
function headEnd(out: Uint8Array): number {
  for (let i = 0; i + 3 < out.length; i++) if (out[i] === 13 && out[i + 1] === 10 && out[i + 2] === 13 && out[i + 3] === 10) return i;
  return -1;
}

/** A CGI header's lines: its Status line as the status, every other line a header. */
function cgiHead(head: Uint8Array): { status: number; headers: Headers } {
  const headers = new Headers();
  let status = 200;
  for (const l of new TextDecoder().decode(head).split("\r\n")) {
    const at = l.indexOf(":");
    if (at < 0) continue;
    const name = l.slice(0, at).trim();
    const value = l.slice(at + 1).trim();
    if (name.toLowerCase() === "status") status = Number(value.split(" ")[0]) || 500;
    else headers.set(name, value);
  }
  return { status, headers };
}

/** The backend's CGI answer as a response: its headers, a Status line among them, then its body. */
function cgi(out: Uint8Array): Response | null {
  const cut = headEnd(out);
  if (cut < 0) return null;
  const { status, headers } = cgiHead(out.slice(0, cut));
  return new Response(out.slice(cut + 4), { status, headers });
}

/** The files routes: `/git/vault/<person>/annex/...` or `/git/zone/annex/...`. */
const FILES = /^\/git\/(?:vault\/(\d+)|zone)\/annex(\/present|\/missing|\/content|\/part|\/info\/refs|\/git-upload-pack|\/git-receive-pack)$/;
export const filesRoute = (path: string) => FILES.test(path);

/**
 * Who asks on a files route, with the store: the joined added machine its key proves, null for a person not in the
 * household, or the answer to give at once. The store is used only here, so no connection stays open while bytes
 * stream (SY21).
 */
export async function filesCaller(sql: SQL, request: Request): Promise<string | null | Response> {
  const m = new URL(request.url).pathname.match(FILES)!;
  const machine = await caller(sql, request);
  if (!machine) return new Response(null, { status: 401, headers: { "www-authenticate": 'Basic realm="imprnt"' } });
  if (m[1] && !(await sql`select 1 from people where id = ${Number(m[1])}`).length) return null;
  return machine;
}

/**
 * The main machine's references of the files (SY21 IH30), under the same Board and machine key: git's smart HTTP for
 * the names, `/content` for one key's bytes, `/missing` for the keys of a list the reference does not hold by fresh
 * proof, `/present` for whether it holds anything yet. A transfer of a key carries on where a cut-off one stopped
 * (SY17): `/part` says how many bytes of it wait at the main machine, a PUT from that byte adds the rest, and a GET with
 * a range from a byte sends the rest. The caller is proven before any body is read, by
 * `filesCaller`; a reference not there yet is made. Only the reference's own line moves, only forward
 * (git-config, receive.denyNonFastForwards), and only to a line whose new keys it holds (`takes`).
 */
export async function filesEndpoint(d: { home: Home; programs: Machine; clock: Clock }, request: Request, machine: string): Promise<Response | null> {
  const url = new URL(request.url);
  const m = url.pathname.match(FILES);
  if (!m) return null;
  const limit = timeLimit(d.clock, readSettings(d.home.settings).settings.longestRun, request.signal);
  let streaming = false;
  const spooled: string[] = [];
  try {
    const f = await openReference(d.home, d.programs, m[1] ? "vault" : "zone", m[1] ? Number(m[1]) : 0, limit.signal);
    const route = m[2]!;
    if (route === "/present") return new Response(null, { status: (await f.opened.git(["rev-parse", "--verify", "--quiet", "refs/heads/main"])).code === 0 ? 200 : 204 });
    if (route === "/missing") {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const keys = (await request.text()).split("\n").filter(Boolean);
      if (!keys.every(validKey)) return new Response(null, { status: 400 });
      return new Response([...await missingAt(f, keys)].join("\n"));
    }
    if (route === "/part") {
      const key = url.searchParams.get("key") ?? "";
      if (!validKey(key)) return new Response(null, { status: 400 });
      if (request.method !== "GET") return new Response(null, { status: 405 });
      return new Response(String(partOf(f, key)));
    }
    if (route === "/content") {
      const key = url.searchParams.get("key") ?? "";
      if (!validKey(key)) return new Response(null, { status: 400 });
      if (request.method === "PUT") {
        const from = url.searchParams.get("from") ?? "0";
        if (!/^\d+$/.test(from)) return new Response(null, { status: 400 });
        const empty = new ReadableStream<Uint8Array>({ start(c) { c.close(); } });
        const got = await receivePart(f, key, Number(from), request.body ?? empty, true);
        // Not whole yet, or not from where the part stops: the answer says where it stops.
        return got === "done" ? new Response(null, { status: 204 }) : got === "bad" ? new Response(null, { status: 422 }) : new Response(String(partOf(f, key)), { status: 409 });
      }
      if (request.method !== "GET") return new Response(null, { status: 405 });
      const range = request.headers.get("range");
      const asked = range === null ? 0 : Number(range.match(/^bytes=(\d+)-$/)?.[1] ?? NaN);
      if (!Number.isSafeInteger(asked)) return new Response(null, { status: 416 });
      if ((await missingAt(f, [key])).size) return new Response(null, { status: 404 });
      const path = await stored(f, key);
      if (!path) return new Response(null, { status: 404 });
      const size = Bun.file(path).size;
      if (asked > size) return new Response(null, { status: 416 });
      const reader = Bun.file(path).slice(asked).stream().getReader();
      const end = () => { limit.end(); limit.signal.removeEventListener("abort", stop); };
      const stop = () => { void reader.cancel().catch(() => {}); end(); };
      limit.signal.addEventListener("abort", stop, { once: true });
      streaming = true;
      return new Response(new ReadableStream({
        async pull(controller) {
          try { limit.signal.throwIfAborted(); const next = await reader.read(); if (next.done) { controller.close(); end(); } else controller.enqueue(next.value); }
          catch (e) { controller.error(e); end(); }
        },
        async cancel() { await reader.cancel(); end(); },
      }), range === null ? {} : { status: 206, headers: { "content-range": `bytes ${asked}-${Math.max(asked, size - 1)}/${size}` } });
    }
    // The names' git requests go as a vault's do: the body to a file of the Hub's own first, the answer from disk.
    const body = await spool(d.home, request.method === "POST" ? request.body : null, spooled, limit.signal);
    // A body cut short by the time limit is no push: the request ends as timed out.
    limit.signal.throwIfAborted();
    return await serve(d.home, d.clock, request, url, f.gitDir, null, route, machine, f.opened, "main", body, (push) => pushHeld(d.home, f, push));
  } catch { return new Response(null, { status: limit.signal.aborted ? 408 : 422 }); }
  finally {
    if (!streaming) limit.end();
    for (const f of spooled) if (linkFree(d.home.root, f, "file") === "ok") rmSync(f);
  }
}

/**
 * Whether a reference takes a push: its objects unpacked into a folder of the Hub's own beside the reference's, and
 * each new line's files all pointers whose new keys the reference holds (`takes`).
 */
async function pushHeld(home: Home, f: Files, push: Push): Promise<boolean> {
  const objects = tmpPath(home, "objects");
  mkdirSync(objects, { mode: 0o700 });
  const env = { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(f.gitDir, "objects") };
  try {
    if (statSync(push.file).size > push.packAt) {
      const pack = fromOffset(push.file, push.packAt);
      try { if ((await f.opened.git(["unpack-objects", "-q"], { stdin: pack, env })).code !== 0) return false; } finally { closeSync(pack); }
    }
    for (const u of push.updates) if (u.now === ZERO || !(await takes(f, u.now, env))) return false;
    return true;
  } catch { return false; } finally { rmSync(objects, { recursive: true, force: true }); }
}
