import { connect as plain, type Socket } from "node:net";
import { connect as tls } from "node:tls";

// The connector to a mailbox (ML02 ML11 ML18 ML33): the few IMAP commands mail needs (RFC 3501, with MOVE from RFC 6851,
// UIDPLUS from RFC 4315 and special folders from RFC 6154), on one connection that does one thing after another. It
// reads with BODY.PEEK, so no mail is marked read, and no command here can remove a mail without its copy checked.

/** How a mailbox failed: its host refused the sign-in, could not be reached or broke off, or answered no to a command. */
export type MailTrouble = "refused" | "away" | "no";

export class MailError extends Error {
  /** `message` is the host's own words, for the log and a warning's facts. */
  constructor(readonly trouble: MailTrouble, said: string) { super(said); this.name = "MailError"; }
}

export interface Server { host: string; port: number; secure: boolean }

export type Role = "inbox" | "sent" | "drafts" | "spam" | "trash" | "archive" | "all" | "view";
export interface Folder { path: string; name: string; delimiter: string; role: Role | null; opens: boolean }
export interface FolderState { messages: number; next: number; validity: number }
/** A folder as its host numbers it now. Numbers it gave under another validity mean nothing (RFC 3501, 2.3.1.1). */
export interface Numbered { path: string; validity: number }
/** Where one mail lies: its number, which counts only with its folder's validity. */
export interface Spot extends Numbered { uid: number }
/** One mail's header; null, with nothing else known, when its host will not serve that mail. */
export interface Head { uid: number; head: Buffer | null; at: Date | null; labels: string[] }

/** A response's parts: an atom or a quoted string, a literal's bytes, nothing, or a list. */
export type Value = string | Buffer | null | Value[];

/** How long a host may say nothing while a command waits for it. */
const SILENCE_MS = 60_000;
/** How many mails one command asks for. */
const BATCH = 25;

/** A folder's name as its host writes it, read: IMAP's own form of UTF-7 (RFC 3501, 5.1.3). */
export const folderName = (path: string): string =>
  path.replace(/&([^-]*)-/g, (_, b: string) => b ? new TextDecoder("utf-16be").decode(Buffer.from(b.replace(/,/g, "/"), "base64")) : "&");

/** A folder's name as a host is told it. */
export const folderPath = (name: string): string =>
  name.replace(/&/g, "&-").replace(/[^\x20-\x7e]+/g, (s) => `&${Buffer.from(s, "utf16le").swap16().toString("base64").replace(/=+$/, "").replace(/\//g, ",")}-`);

const quoted = (s: string): string => `"${s.replace(/[\\"]/g, "\\$&")}"`;

const FLAG_ROLES: Record<string, Role> = {
  "\\sent": "sent", "\\drafts": "drafts", "\\junk": "spam", "\\spam": "spam", "\\trash": "trash", "\\archive": "archive", "\\all": "all", "\\allmail": "all",
  // Gmail's Starred and Important show mails that are in All Mail too.
  "\\flagged": "view", "\\starred": "view", "\\important": "view",
};
/** What hosts call their own folders where they give no flag for one, as iCloud does for Junk and Archive. */
const NAMED_ROLES: Record<string, Role> = {
  "sent": "sent", "sent messages": "sent", "sent items": "sent", "drafts": "drafts", "junk": "spam", "spam": "spam", "junk e-mail": "spam",
  "trash": "trash", "deleted messages": "trash", "deleted items": "trash", "bin": "trash", "archive": "archive",
  "papierkorb": "trash", "gelöschte elemente": "trash", "gelöschte objekte": "trash", "corbeille": "trash", "papelera": "trash", "cestino": "trash", "корзина": "trash", "удаленные": "trash", "удалённые": "trash",
  "gesendet": "sent", "gesendete elemente": "sent", "gesendete objekte": "sent", "отправленные": "sent", "entwürfe": "drafts", "черновики": "drafts", "spamverdacht": "spam", "спам": "spam",
};

/** Reads one whole response, its literals included, into its parts. */
function parse(pieces: (string | Buffer)[]): Value[] {
  const root: Value[] = [];
  const open: Value[][] = [root];
  const put = (v: Value) => open[open.length - 1]!.push(v);
  for (const piece of pieces) {
    if (typeof piece !== "string") { put(piece); continue; }
    let i = 0;
    while (i < piece.length) {
      const c = piece[i]!;
      if (c === " ") i++;
      else if (c === "(") { const list: Value[] = []; put(list); open.push(list); i++; }
      else if (c === ")") { if (open.length > 1) open.pop(); i++; }
      else if (c === '"') {
        let s = "";
        for (i++; i < piece.length && piece[i] !== '"'; i++) s += piece[i] === "\\" ? piece[++i] ?? "" : piece[i];
        put(s); i++;
      } else {
        const from = i;
        // A section's brackets hold spaces and parentheses of their own, as in BODY[HEADER.FIELDS (DATE)].
        for (let depth = 0; i < piece.length; i++) {
          if (piece[i] === "[") depth++;
          else if (piece[i] === "]") depth--;
          else if (depth <= 0 && /[ ()"]/.test(piece[i]!)) break;
        }
        const atom = piece.slice(from, i);
        put(atom.toUpperCase() === "NIL" ? null : atom);
      }
    }
  }
  return root;
}

const words = (v: Value | undefined): string => v === null || v === undefined || Array.isArray(v) ? "" : typeof v === "string" ? v : v.toString("latin1");

/** A FETCH answer's items by name: `UID`, `FLAGS`, `BODY[HEADER]`. */
function items(list: Value[]): Map<string, Value> {
  const out = new Map<string, Value>();
  for (let i = 0; i + 1 < list.length; i += 2) out.set(words(list[i]).toUpperCase().replace(/<\d+>$/, ""), list[i + 1]!);
  return out;
}

export class Imap {
  private chunks: Buffer[] = [];
  private held = 0;
  /** How many bytes the reader needs before it looks again, so a long literal is joined once. */
  private need = 1;
  private wake: (() => void) | null = null;
  private broken: MailError | null = null;
  private tag = 0;
  private abilities = new Set<string>();
  private opened: (Numbered & { write: boolean }) | null = null;
  /** What this host wants before the name of every folder but the inbox, such as `INBOX.` (RFC 2342). */
  prefix = "";

  private constructor(private readonly socket: Socket) {
    socket.on("data", (d: Buffer) => { this.chunks.push(d); this.held += d.length; if (this.held >= this.need) this.wake?.(); });
    const end = (why: string) => () => { this.broken ??= new MailError("away", why); this.wake?.(); };
    socket.on("error", (e: Error) => end(e.message)());
    socket.on("close", end("connection closed"));
    socket.on("timeout", () => { end("no answer")(); socket.destroy(); });
  }

  /** Signs in. The password goes to this host alone, over TLS with the host's certificate checked. */
  static async signIn(server: Server, name: string, password: string): Promise<Imap> {
    const socket = server.secure ? tls({ host: server.host, port: server.port, servername: server.host }) : plain({ host: server.host, port: server.port });
    const imap = new Imap(socket);
    socket.setTimeout(SILENCE_MS);
    try {
      const hello = await imap.response();
      if (words(hello[1]).toUpperCase() !== "OK") throw new MailError("away", imap.said(hello));
      await imap.run(`LOGIN ${quoted(name)} ${quoted(password)}`, "refused");
      for (const r of await imap.run("CAPABILITY")) if (words(r[1]).toUpperCase() === "CAPABILITY") for (const a of r.slice(2)) imap.abilities.add(words(a).toUpperCase());
      if (imap.abilities.has("NAMESPACE")) for (const r of await imap.run("NAMESPACE")) if (words(r[1]).toUpperCase() === "NAMESPACE") imap.prefix = words(((r[2] as Value[] | null)?.[0] as Value[] | undefined)?.[0]);
      return imap;
    } catch (e) { socket.destroy(); throw e; }
  }

  /** Whether a mail can leave a folder without touching any other: by MOVE, or by an expunge of that mail alone. */
  get canMove(): boolean { return this.abilities.has("MOVE") || this.abilities.has("UIDPLUS"); }

  /** Whether this connection has ended, as a host ends one that was idle for long. */
  get over(): boolean { return this.broken !== null; }

  async close(): Promise<void> {
    if (!this.broken) await this.run("LOGOUT").catch(() => {});
    this.socket.destroy();
  }

  private said(r: Value[]): string { return r.slice(1).map((v) => Array.isArray(v) ? "" : words(v)).join(" ").trim(); }

  private async bytes(n: number): Promise<void> {
    while (this.held < n) {
      if (this.broken) throw this.broken;
      this.need = n;
      await new Promise<void>((resolve) => { this.wake = resolve; });
      this.wake = null;
    }
    if (this.chunks.length > 1) this.chunks = [Buffer.concat(this.chunks)];
  }

  private take(n: number): Buffer {
    const all = this.chunks[0]!;
    this.held -= n;
    this.chunks = this.held ? [all.subarray(n)] : [];
    return all.subarray(0, n);
  }

  /** The next response, whole: its line, and after each `{n}` at a line's end the n bytes that belong there. */
  private async response(): Promise<Value[]> {
    const pieces: (string | Buffer)[] = [];
    for (;;) {
      await this.bytes(1);
      let end = this.chunks[0]!.indexOf("\r\n");
      while (end < 0) { await this.bytes(this.held + 1); end = this.chunks[0]!.indexOf("\r\n"); }
      const text = this.take(end + 2).subarray(0, end).toString("latin1");
      const literal = /\{(\d+)\}$/.exec(text);
      if (!literal) { pieces.push(text); return parse(pieces); }
      pieces.push(text.slice(0, literal.index));
      const n = Number(literal[1]);
      await this.bytes(n);
      pieces.push(n ? Buffer.from(this.take(n)) : Buffer.alloc(0));
    }
  }

  /** Runs one command and gives its untagged answers; one the host refuses is thrown as `no`, in the host's words. */
  private async run(command: string, no: MailTrouble = "no", rest: string[] = []): Promise<Value[][]> {
    if (this.broken) throw this.broken;
    // Only while a command waits: between two, a model may read for longer than any host may be silent.
    this.socket.setTimeout(SILENCE_MS);
    try { return await this.answered(command, no, rest); } finally { this.socket.setTimeout(0); }
  }

  private async answered(command: string, no: MailTrouble, rest: string[]): Promise<Value[][]> {
    const tag = `a${++this.tag}`;
    this.socket.write([tag, command].join(" ") + "\r\n");
    const out: Value[][] = [];
    for (;;) {
      const r = await this.response();
      if (words(r[0]) === "+" && rest.length) { this.socket.write(rest.shift()! + "\r\n"); continue; }
      if (words(r[0]) !== tag) {
        out.push(r);
        if (words(r[1]).toUpperCase() === "BYE" && command !== "LOGOUT") throw this.broken = new MailError("away", this.said(r));
        continue;
      }
      if (words(r[1]).toUpperCase() === "OK") return out;
      const said = this.said(r);
      // A host that is busy or has too many connections says so in a code of its own (RFC 5530), which is no refusal.
      throw new MailError(/\[(UNAVAILABLE|INUSE|LIMIT|SERVERBUG)\]|too many/i.test(said) ? "away" : no, said);
    }
  }

  async folders(): Promise<Folder[]> {
    const found: (Folder & { flagged: boolean })[] = [];
    for (const r of await this.run('LIST "" "*"')) {
      if (words(r[1]).toUpperCase() !== "LIST") continue;
      const flags = (Array.isArray(r[2]) ? r[2] : []).map((f) => words(f).toLowerCase());
      const path = words(r[4]);
      const byFlag = flags.map((f) => FLAG_ROLES[f]).find(Boolean) ?? null;
      const role = path.toUpperCase() === "INBOX" ? "inbox" : byFlag;
      found.push({ path, name: folderName(this.prefix && path.startsWith(this.prefix) ? path.slice(this.prefix.length) : path), delimiter: words(r[3]) || "/", role, opens: !flags.includes("\\noselect") && !flags.includes("\\nonexistent"), flagged: role !== null });
    }
    const has = new Set(found.map((f) => f.role));
    return found.map(({ flagged, ...f }) => {
      const named = NAMED_ROLES[f.name.toLowerCase()];
      return !flagged && named && !has.has(named) ? { ...f, role: named } : f;
    });
  }

  async state(path: string): Promise<FolderState> {
    for (const r of await this.run(`STATUS ${quoted(path)} (MESSAGES UIDNEXT UIDVALIDITY)`)) {
      if (words(r[1]).toUpperCase() !== "STATUS") continue;
      const of = items(r[3] as Value[]);
      return { messages: Number(words(of.get("MESSAGES"))), next: Number(words(of.get("UIDNEXT"))), validity: Number(words(of.get("UIDVALIDITY"))) };
    }
    throw new MailError("no", "STATUS gave no answer");
  }

  /** Opens a folder and gives the validity its numbers have now; `fresh` when what its host said of it before may be old. */
  private async open(path: string, write = false, fresh = false): Promise<number> {
    if (!fresh && this.opened?.path === path && (this.opened.write || !write)) return this.opened.validity;
    this.opened = null;
    let validity = 0;
    for (const r of await this.run(`${write ? "SELECT" : "EXAMINE"} ${quoted(path)}`)) validity = Number(/^\[UIDVALIDITY (\d+)\]$/i.exec(words(r[2]))?.[1] ?? validity);
    this.opened = { path, validity, write };
    return validity;
  }

  /** Opens a folder to work with numbers it gave before; false when they mean nothing any more. */
  private async holds(at: Numbered, write = false, fresh = false): Promise<boolean> { return (await this.open(at.path, write, fresh)) === at.validity; }

  /** The numbers a search in the open folder gives. */
  private async found(what: string, rest: string[] = []): Promise<number[]> {
    return (await this.run(`UID SEARCH ${what}`, "no", rest)).filter((r) => words(r[1]).toUpperCase() === "SEARCH").flatMap((r) => r.slice(2).map((v) => Number(words(v))));
  }
  // `n:*` always names the last mail, also when its number is below n.
  private async from(n: number): Promise<number[]> { return (await this.found(`UID ${n}:*`)).filter((u) => u >= n).sort((a, b) => a - b); }

  /** The numbers of a folder's mails, in order; null when its host has numbered it afresh. */
  async uids(at: Numbered): Promise<number[] | null> { return (await this.holds(at, false, true)) ? await this.from(1) : null; }

  /** The numbers of a folder's mails that arrived on this day or later, in the host's own time. */
  async since(path: string, day: Date): Promise<{ at: Numbered; uids: number[] }> {
    const at = { path, validity: await this.open(path, false, true) };
    return { at, uids: await this.found(`SINCE ${day.getUTCDate()}-${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][day.getUTCMonth()]}-${day.getUTCFullYear()}`) };
  }

  /** The numbers of a folder's mails that hold every one of these words, anywhere in them, as the host finds them. */
  async search(at: Numbered, find: string[]): Promise<number[]> {
    if (!(await this.holds(at))) return [];
    // Words beyond ASCII go as literals, each sent once the host is ready for it (RFC 3501, 7.5).
    const plain = find.every((w) => /^[\x20-\x7e]*$/.test(w));
    const pieces = plain ? [find.map((w) => `TEXT ${quoted(w)}`).join(" ")] : find.reduce((p, w) => [...p.slice(0, -1), `${p.at(-1)} TEXT {${Buffer.byteLength(w)}}`, w], ["CHARSET UTF-8"]);
    return await this.found(pieces[0]!, pieces.slice(1));
  }

  /** Mails' whole headers with the time each arrived, given to `each` a batch at a time, until it says it has enough. */
  async heads(at: Numbered, uids: number[], each: (heads: Head[]) => Promise<boolean | void> | boolean | void): Promise<void> {
    for (let i = 0; i < uids.length; i += BATCH) {
      if (!(await this.holds(at)) || await each((await this.headsOf(uids.slice(i, i + BATCH))).sort((a, b) => a.uid - b.uid))) return;
    }
  }

  private async headsOf(uids: number[]): Promise<Head[]> {
    const out: Head[] = [];
    let got: Value[][];
    try { got = await this.run(`UID FETCH ${uids.join(",")} (UID INTERNALDATE${this.abilities.has("X-GM-EXT-1") ? " X-GM-LABELS" : ""} BODY.PEEK[HEADER])`); } catch (e) {
      if (!(e instanceof MailError) || e.trouble !== "no") throw e;
      // One mail its host cannot serve holds up no other: each is asked for alone.
      if (uids.length === 1) return [{ uid: uids[0]!, head: null, at: null, labels: [] }];
      for (const u of uids) out.push(...await this.headsOf([u]));
      return out;
    }
    for (const r of got) {
      const of = this.fetched(r);
      const head = of?.get("BODY[HEADER]");
      if (!of || head === undefined || head === null || Array.isArray(head)) continue;
      out.push({
        uid: Number(words(of.get("UID"))), head: Buffer.isBuffer(head) ? head : Buffer.from(head, "latin1"),
        at: new Date(words(of.get("INTERNALDATE")).trim().replace(/^(\d+)-(\w+)-(\d+)/, "$1 $2 $3")), labels: ((of.get("X-GM-LABELS") as Value[] | undefined) ?? []).map(words),
      });
    }
    return out;
  }

  private fetched(r: Value[]): Map<string, Value> | null {
    return words(r[2]).toUpperCase() === "FETCH" && Array.isArray(r[3]) ? items(r[3]) : null;
  }

  /** One mail's structure (BODYSTRUCTURE), or null when it is not there any more. */
  async structure(at: Spot): Promise<Value | null> {
    if (!(await this.holds(at))) return null;
    for (const r of await this.run(`UID FETCH ${at.uid} (UID BODYSTRUCTURE)`)) {
      const s = this.fetched(r)?.get("BODYSTRUCTURE");
      if (s) return s;
    }
    return null;
  }

  /** A part of one mail as it was sent, its first `most` bytes. */
  async part(at: Spot, section: string, most: number): Promise<Buffer> {
    if (await this.holds(at)) for (const r of await this.run(`UID FETCH ${at.uid} (UID BODY.PEEK[${section}]<0.${most}>)`)) {
      const b = this.fetched(r)?.get(`BODY[${section}]`.toUpperCase());
      if (b !== undefined) return Buffer.isBuffer(b) ? b : Buffer.from(words(b), "latin1");
    }
    return Buffer.alloc(0);
  }

  /** How many mails a folder holds and what they take in all, as their host counts it. */
  async sizes(path: string): Promise<{ mails: number; bytes: number }> {
    const { messages } = await this.state(path);
    if (!messages) return { mails: 0, bytes: 0 };
    await this.open(path, false, true);
    const all = (await this.run("UID FETCH 1:* (UID RFC822.SIZE)")).map((r) => this.fetched(r)?.get("RFC822.SIZE")).filter((s) => s !== undefined);
    return { mails: all.length, bytes: all.reduce((n: number, s) => n + Number(words(s)), 0) };
  }

  /** One mail as it was sent, byte for byte, with its marks and, on Gmail, its labels; null when it is not there any more. */
  async whole(at: Spot): Promise<{ raw: Buffer; at: string; flags: string[]; labels: string[] } | null> {
    if (await this.holds(at)) for (const r of await this.run(`UID FETCH ${at.uid} (UID FLAGS INTERNALDATE${this.abilities.has("X-GM-EXT-1") ? " X-GM-LABELS" : ""} BODY.PEEK[])`)) {
      const of = this.fetched(r), raw = of?.get("BODY[]");
      if (!of || !raw || Array.isArray(raw)) continue;
      const list = (name: string) => ((of.get(name) as Value[] | undefined) ?? []).map(words);
      return { raw: Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "latin1"), at: words(of.get("INTERNALDATE")).trim(), flags: list("FLAGS"), labels: list("X-GM-LABELS").map(folderName) };
    }
    return null;
  }

  async create(path: string): Promise<void> { await this.run(`CREATE ${quoted(path)}`); }

  /** Sets or takes the flag a person sees on a mail (ML23). */
  async flag(at: Spot, on: boolean): Promise<void> {
    if (await this.holds(at, true)) await this.run(`UID STORE ${at.uid} ${on ? "+" : "-"}FLAGS.SILENT (\\Flagged)`);
  }

  /**
   * Moves one mail and gives where it lies in `to`; null when it is in neither folder any more (ML33). `to` is as that
   * folder was before the first try, so a try that broke off after its copy is found by it and the mail is never copied
   * twice; `known` is where the mail lies there already. It leaves `from` only once `is` has known it in `to`, and not at all when it `stays`.
   */
  async move(from: Spot, to: Numbered & { next: number }, known: Spot | null, is: (head: Buffer) => boolean, stays = false): Promise<Spot | null> {
    const seen = async (at: Numbered, uids: number[]): Promise<Spot | null> => {
      let uid: number | null = null;
      await this.heads(at, uids, (heads) => { uid = heads.find((h) => h.head && is(h.head))?.uid ?? null; return uid !== null; });
      return uid === null ? null : { ...at, uid };
    };
    const there = async (): Promise<Spot | null> => {
      const at = { path: to.path, validity: await this.open(to.path, false, true) };
      // In a folder numbered afresh since, `next` says nothing: all of it is looked through, the newest first.
      return (known?.validity === at.validity ? await seen(at, [known.uid]) : null) ?? await seen(at, (await this.from(at.validity === to.validity ? to.next : 1)).reverse());
    };
    let at = await there();
    const here = (await this.holds(from, false, true)) && (await seen(from, [from.uid])) !== null;
    if (!here) return at;
    const moves = this.abilities.has("MOVE") && !stays;
    // On Gmail a folder is a label, so a move to one the mail has already only takes the other off, where an expunge may
    // put the mail in the trash or delete it, as its person set. A host with no UIDPLUS has no expunge of one mail alone.
    if (at === null || (moves && (this.abilities.has("X-GM-EXT-1") || !this.abilities.has("UIDPLUS")))) {
      if (!(await this.holds(from, true))) return null;
      await this.run(`UID ${moves ? "MOVE" : "COPY"} ${from.uid} ${quoted(to.path)}`);
      at = await there();
      if (at === null) throw new MailError("no", "the moved mail is not in its folder");
      if (moves) return at;
    }
    if (!stays) {
      if (!(await this.holds(from, true))) throw new MailError("no", "the folder was numbered afresh");
      await this.run(`UID STORE ${from.uid} +FLAGS.SILENT (\\Deleted)`);
      await this.run(`UID EXPUNGE ${from.uid}`);
    }
    return at;
  }
}
