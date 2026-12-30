import { connect as plain, type Socket } from "node:net";
import { connect as tls } from "node:tls";
import { line } from "imprnt-hub/plugin";

// The connector to a mailbox (ML02 ML11 ML18 ML33): the few IMAP commands mail needs (RFC 3501, with MOVE from RFC 6851,
// UIDPLUS from RFC 4315 and special folders from RFC 6154), on one connection that does one thing after another. It
// reads with BODY.PEEK, so reading marks no mail as read, and no command here can remove a mail without its copy checked.
// An answer that is OK may still leave something out, so this is the one place that establishes that it is whole (ML63):
// a list has the inbox, a search has as many mails as its folder, and each mail asked for is given, gone, or named as
// not given.

/** How a mailbox failed: its host refused the sign-in, could not be reached or broke off, is set up so that mail would be missed or lost, or answered no to a command. */
type MailTrouble = "refused" | "away" | "setup" | "no";

export class MailError extends Error {
  /** `message` is the host's own words, for the log and a warning's facts; for `setup` the Hub's, saying what to change. */
  constructor(readonly trouble: MailTrouble, said: string) { super(said); this.name = "MailError"; }
}

/** Where a mailbox is signed in to; not over TLS only for the tests' own host. */
export interface Server { host: string; port: number; secure: boolean }

export type Role = "inbox" | "sent" | "drafts" | "spam" | "trash" | "archive" | "all" | "view";
export interface Folder { path: string; name: string; role: Role | null; opens: boolean }
interface FolderState { messages: number; next: number; validity: number }
/** A folder as its host numbers it now. Numbers it gave under another validity mean nothing (RFC 3501, 2.3.1.1). */
export interface Numbered { path: string; validity: number }
/** Where one mail lies: its number, which counts only with its folder's validity. */
export interface Spot extends Numbered { uid: number }
/** One mail's header; null, with nothing else known, when its host will not serve that mail. */
export interface Head { uid: number; head: Buffer | null; at: Date | null; labels: string[]; deleted: boolean }

/** How far a move came: whether the command that makes the copy was sent, or answered, and the number its host gave the copy. */
export interface Made { step: "sent" | "made" | null; made: { validity: number; uid: number } | null }

/** A response's parts: an atom or a quoted string, a literal's bytes, nothing, or a list. */
export type Value = string | Buffer | null | Value[];

/** How long a host may say nothing while a command waits for it. A large mail that keeps coming is no silence. */
const SILENCE_MS = 60_000;
const PIECE = 64 * 1024;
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
export const NAMED_ROLES: Record<string, Role> = {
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
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private tag = 0;
  private abilities = new Set<string>();
  private opened: (Numbered & { write: boolean; /** How many mails it holds, as its host last said. */ count: number }) | null = null;
  /** What this host wants before the name of every folder but the inbox, such as `INBOX.` (RFC 2342). */
  prefix = "";

  private constructor(private readonly socket: Socket, private readonly silence: number) {
    socket.on("data", (d: Buffer) => this.got(d));
    socket.on("error", (e: Error) => this.end(e.message));
    // While a mail is still going out, a host that hangs up is seen by its end alone.
    for (const gone of ["end", "close"]) socket.on(gone, () => this.end("connection closed"));
  }

  private got(d: Buffer): void { if (!d.length) return; this.quiet?.refresh(); this.chunks.push(d); this.held += d.length; if (this.held >= this.need) this.wake?.(); }
  private end(why: string): void { this.broken ??= new MailError("away", why); this.wake?.(); }

  /** Signs in. The password goes to this host alone, over TLS with the host's certificate checked, and is in no error also when the host says it back (ML03). */
  static async signIn(at: Server, name: string, password: string, silence = SILENCE_MS): Promise<Imap> {
    const imap = new Imap(at.secure ? tls({ host: at.host, port: at.port, servername: at.host, minVersion: "TLSv1.2" }) : plain({ host: at.host, port: at.port }), silence);
    try {
      const hello = await imap.within(() => imap.response());
      if (words(hello[1]).toUpperCase() !== "OK") throw new MailError("away", imap.said(hello));
      await imap.run(`LOGIN ${quoted(name)} ${quoted(password)}`, "refused");
      for (const r of await imap.run("CAPABILITY")) if (words(r[1]).toUpperCase() === "CAPABILITY") for (const a of r.slice(2)) imap.abilities.add(words(a).toUpperCase());
      if (imap.abilities.has("NAMESPACE")) for (const r of await imap.run("NAMESPACE")) if (words(r[1]).toUpperCase() === "NAMESPACE") imap.prefix = words(((r[2] as Value[] | null)?.[0] as Value[] | undefined)?.[0]);
      return imap;
    } catch (e) {
      imap.socket.destroy();
      throw e instanceof MailError ? new MailError(e.trouble, e.message.replaceAll(password, "***")) : e;
    }
  }

  get gmail(): boolean { return this.abilities.has("X-GM-EXT-1"); }
  /** Whether a mail can leave a folder without touching any other: by MOVE, or by an expunge of that mail alone. On Gmail an expunge may delete the mail or put it in the trash, as its person set, so there it is MOVE alone. */
  get canMove(): boolean { return this.abilities.has("MOVE") || (this.abilities.has("UIDPLUS") && !this.gmail); }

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
    return await this.within(() => this.answered(command, no, rest));
  }

  /** Only while the host is waited for: between two commands, a model may read for longer than any host may be silent. */
  private async within<T>(work: () => Promise<T>): Promise<T> {
    this.quiet = setTimeout(() => { this.end("no answer"); this.socket.destroy(); }, this.silence);
    try { return await work(); } finally { clearTimeout(this.quiet); }
  }

  /** Hands over a mail a piece at a time: one that goes slowly is no silence. */
  private async give(mail: string): Promise<void> {
    const all = Buffer.from(mail);
    for (let i = 0; i < all.length && !this.broken; i += PIECE) {
      if (!this.socket.write(all.subarray(i, i + PIECE))) await new Promise<void>((resolve) => { this.wake = resolve; this.socket.once("drain", resolve); });
      this.wake = null;
      this.quiet?.refresh();
    }
  }

  private async answered(command: string, no: MailTrouble, rest: string[]): Promise<Value[][]> {
    const tag = `a${++this.tag}`;
    this.socket.write([tag, command].join(" ") + "\r\n");
    const out: Value[][] = [];
    for (;;) {
      const r = await this.response();
      if (words(r[0]) === "+" && rest.length) { await this.give(rest.shift()! + "\r\n"); continue; }
      if (words(r[0]) !== tag) {
        out.push(r);
        const what = words(r[2]).toUpperCase();
        if (this.opened && what === "EXISTS") this.opened.count = Number(words(r[1]));
        if (this.opened && what === "EXPUNGE") this.opened.count--;
        if (words(r[1]).toUpperCase() === "BYE" && command !== "LOGOUT") throw this.broken = new MailError("away", this.said(r));
        continue;
      }
      if (words(r[1]).toUpperCase() === "OK") return [...out, r];
      const said = this.said(r);
      // A host that is busy or has too many connections says so in a code of its own (RFC 5530), which is no refusal.
      throw new MailError(/\[(UNAVAILABLE|INUSE|LIMIT|SERVERBUG)\]|too many/i.test(said) ? "away" : no, said);
    }
  }

  async folders(): Promise<Folder[]> {
    const found: Folder[] = [];
    for (const r of await this.run('LIST "" "*"')) {
      if (words(r[1]).toUpperCase() !== "LIST") continue;
      const flags = (Array.isArray(r[2]) ? r[2] : []).map((f) => words(f).toLowerCase());
      const path = words(r[4]);
      const byFlag = flags.map((f) => FLAG_ROLES[f]).find(Boolean) ?? null;
      const role = path.toUpperCase() === "INBOX" ? "inbox" : byFlag;
      found.push({ path, name: folderName(this.prefix && path.startsWith(this.prefix) ? path.slice(this.prefix.length) : path), role, opens: !flags.includes("\\noselect") && !flags.includes("\\nonexistent") });
    }
    const has = new Set(found.map((f) => f.role));
    if (!has.has("inbox")) throw new MailError("away", "its list of folders has no inbox");
    // Everything a person archives is in All Mail alone, so a Gmail that hides it hides their mail.
    if (this.gmail && !has.has("all")) throw new MailError("setup", line("mailGmailNoAll"));
    return found.map((f) => {
      const named = NAMED_ROLES[f.name.toLowerCase()];
      return f.role === null && named && !has.has(named) ? { ...f, role: named } : f;
    });
  }

  async state(path: string): Promise<FolderState> {
    // Of the folder that is open a host may answer STATUS with old numbers (RFC 3501, 6.3.10), so that one is opened afresh.
    if (this.opened?.path === path) {
      const { write } = this.opened;
      let next = 0;
      const validity = await this.open(path, write, true, (key, n) => { if (key === "UIDNEXT") next = n; });
      if (next) return { messages: this.opened!.count, next, validity };
      this.opened = null;
    }
    for (const r of await this.run(`STATUS ${quoted(path)} (MESSAGES UIDNEXT UIDVALIDITY)`)) {
      if (words(r[1]).toUpperCase() !== "STATUS") continue;
      const of = items(r[3] as Value[]);
      return { messages: Number(words(of.get("MESSAGES"))), next: Number(words(of.get("UIDNEXT"))), validity: Number(words(of.get("UIDVALIDITY"))) };
    }
    throw new MailError("no", "STATUS gave no answer");
  }

  /** Opens a folder and gives the validity its numbers have now; `fresh` when what its host said of it before may be old. */
  private async open(path: string, write = false, fresh = false, says?: (key: string, n: number) => void): Promise<number> {
    if (!fresh && this.opened?.path === path && (this.opened.write || !write)) return this.opened.validity;
    this.opened = null;
    let validity = 0, count = 0;
    for (const r of await this.run(`${write ? "SELECT" : "EXAMINE"} ${quoted(path)}`)) {
      const [, key, n] = /^\[([A-Z]+) (\d+)\]$/i.exec(words(r[2])) ?? [];
      if (key) says?.(key.toUpperCase(), Number(n));
      if (key?.toUpperCase() === "UIDVALIDITY") validity = Number(n);
      if (words(r[2]).toUpperCase() === "EXISTS") count = Number(words(r[1]));
    }
    this.opened = { path, validity, write, count };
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

  /** How many mails the inbox holds now, and how many of them are unread. */
  async inbox(): Promise<{ mails: number; unread: number }> {
    await this.open("INBOX", false, true);
    const mails = this.opened!.count;
    return { mails, unread: mails ? (await this.found("UNSEEN")).length : 0 };
  }

  /** The numbers of a folder's mails, in order, as many as it holds; null when its host has numbered it afresh. */
  async uids(at: Numbered): Promise<number[] | null> {
    let named = 0;
    for (let i = 0; i < 2; i++) {
      if (!(await this.holds(at, false, true))) return null;
      const all = await this.from(1);
      if (all.length === this.opened!.count) return all;
      named = all.length;
    }
    throw new MailError("no", `its search named ${named} of ${this.opened!.count} mails`);
  }

  /** The numbers of a folder's mails that arrived on this day or later, in the host's own time; all of them when its host's search by day leaves some out. */
  async since(path: string, day: Date): Promise<{ at: Numbered; uids: number[] }> {
    const at = { path, validity: await this.open(path, false, true) };
    const on = `${day.getUTCDate()}-${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][day.getUTCMonth()]}-${day.getUTCFullYear()}`;
    const uids = await this.found(`SINCE ${on}`);
    if (uids.length + (await this.found(`BEFORE ${on}`)).length === this.opened!.count) return { at, uids };
    const all = await this.uids(at);
    if (!all) throw new MailError("no", "the folder was numbered afresh");
    return { at, uids: all };
  }

  /** The numbers of a folder's mails that hold every one of these words, anywhere in them, as the host finds them. */
  async search(at: Numbered, find: string[]): Promise<number[]> {
    if (!(await this.holds(at))) return [];
    // Words beyond ASCII go as literals, each sent once the host is ready for it (RFC 3501, 7.5).
    const plain = find.every((w) => /^[\x20-\x7e]*$/.test(w));
    const pieces = plain ? [find.map((w) => `TEXT ${quoted(w)}`).join(" ")] : find.reduce((p, w) => [...p.slice(0, -1), `${p.at(-1)} TEXT {${Buffer.byteLength(w)}}`, w], ["CHARSET UTF-8"]);
    return await this.found(pieces[0]!, pieces.slice(1));
  }

  /** Whether a folder has a mail of this id. */
  async knows(at: Numbered, id: string): Promise<boolean> { return await this.holds(at) && (await this.found(`HEADER MESSAGE-ID ${quoted(id)}`)).length > 0; }

  /** Mails' whole headers with the time each arrived, given to `each` a batch at a time, until it says it has enough. Each mail that is still there is given, with no header when its host will not serve it. */
  async heads(at: Numbered, uids: number[], each: (heads: Head[]) => Promise<boolean | void> | boolean | void): Promise<void> {
    for (let i = 0; i < uids.length; i += BATCH) {
      if (!(await this.holds(at)) || await each((await this.headsOf(uids.slice(i, i + BATCH))).sort((a, b) => a.uid - b.uid))) return;
    }
  }

  private async headsOf(uids: number[]): Promise<Head[]> {
    const out: Head[] = [];
    try {
      for (const r of await this.run(`UID FETCH ${uids.join(",")} (UID FLAGS INTERNALDATE${this.gmail ? " X-GM-LABELS" : ""} BODY.PEEK[HEADER])`)) {
        const of = this.fetched(r);
        const head = of?.get("BODY[HEADER]");
        if (!of || head === undefined || head === null || Array.isArray(head)) continue;
        const list = (name: string) => ((of.get(name) as Value[] | undefined) ?? []).map(words);
        const flags = list("FLAGS").map((f) => f.toLowerCase());
        out.push({
          uid: Number(words(of.get("UID"))), head: Buffer.isBuffer(head) ? head : Buffer.from(head, "latin1"),
          at: new Date(words(of.get("INTERNALDATE")).trim().replace(/^(\d+)-(\w+)-(\d+)/, "$1 $2 $3")), labels: list("X-GM-LABELS"), deleted: flags.includes("\\deleted"),
        });
      }
    } catch (e) { if (!(e instanceof MailError) || e.trouble !== "no") throw e; }
    const given = new Set(out.map((h) => h.uid)), left = uids.filter((u) => !given.has(u));
    // One mail its host cannot serve holds up no other, and one it leaves out of an answer is no mail less: each is asked for alone.
    if (uids.length > 1) for (const u of left) out.push(...await this.headsOf([u]));
    else if (left.length && (await this.found(`UID ${left[0]}`)).includes(left[0]!)) out.push({ uid: left[0]!, head: null, at: null, labels: [], deleted: false });
    return out;
  }

  private fetched(r: Value[]): Map<string, Value> | null {
    return words(r[2]).toUpperCase() === "FETCH" && Array.isArray(r[3]) ? items(r[3]) : null;
  }

  /** What a host says of one mail, asked twice before it counts as refused; null when the mail is not there any more. */
  private async given(at: Spot, items: string, key: string): Promise<Map<string, Value> | null> {
    for (let i = 0; i < 2; i++) {
      if (!(await this.holds(at))) return null;
      for (const r of await this.run(`UID FETCH ${at.uid} (UID ${items})`)) { const of = this.fetched(r); if (of?.has(key)) return of; }
    }
    if (!(await this.found(`UID ${at.uid}`)).includes(at.uid)) return null;
    throw new MailError("no", "the host holds the mail and does not give it");
  }

  /** One mail's structure (BODYSTRUCTURE), or null when it is not there any more. */
  async structure(at: Spot): Promise<Value | null> { return (await this.given(at, "BODYSTRUCTURE", "BODYSTRUCTURE"))?.get("BODYSTRUCTURE") ?? null; }

  /** Whether its person answered a mail, as their mail program marks it. */
  async replied(at: Spot): Promise<boolean> { return ((await this.given(at, "FLAGS", "FLAGS"))?.get("FLAGS") as Value[] | undefined)?.some((f) => words(f).toLowerCase() === "\\answered") ?? false; }

  /** A part of one mail as it was sent, its first `most` bytes. */
  async part(at: Spot, section: string, most: number, size = 0): Promise<Buffer> {
    const key = `BODY[${section}]`.toUpperCase(), b = (await this.given(at, `BODY.PEEK[${section}]<0.${most}>`, key))?.get(key);
    // A move can take the mail away between parts. Only a part sent empty may come back empty.
    if (b == null || Array.isArray(b) || (size > 0 && !b.length)) throw new MailError("no", "the host did not return the mail part");
    return Buffer.isBuffer(b) ? b : Buffer.from(b, "latin1");
  }

  /** Makes a folder, and has a person's mail programs show it: many show only those subscribed to. */
  async create(path: string): Promise<void> {
    await this.run(`CREATE ${quoted(path)}`);
    await this.run(`SUBSCRIBE ${quoted(path)}`).catch((e) => { if (!(e instanceof MailError) || e.trouble !== "no") throw e; });
  }

  /** Puts a mail its person sent in a folder, read (ML39). */
  async append(path: string, raw: string): Promise<void> { await this.run(`APPEND ${quoted(path)} (\\Seen) {${Buffer.byteLength(raw)}}`, "no", [raw]); }

  /** Sets or takes the flag a person sees on a mail (ML23). False for one that has the flag already, which is its person's own. */
  async flag(at: Spot, on: boolean): Promise<boolean> {
    if (!(await this.holds(at, true))) throw new MailError("no", "the folder was numbered afresh");
    if (on && ((await this.given(at, "FLAGS", "FLAGS"))?.get("FLAGS") as Value[] | undefined)?.some((f) => words(f).toLowerCase() === "\\flagged")) return false;
    await this.run(`UID STORE ${at.uid} ${on ? "+" : "-"}FLAGS.SILENT (\\Flagged)`);
    return true;
  }

  /** Marks a mail as read (ML77). */
  async read(at: Spot): Promise<void> {
    if (!(await this.holds(at, true))) throw new MailError("no", "the folder was numbered afresh");
    await this.run(`UID STORE ${at.uid} +FLAGS.SILENT (\\Seen)`);
  }

  /** Takes one mail out of its folder, and no other: only ever one whose other copy was just seen (ML33). */
  private async leave(at: Spot): Promise<void> {
    if (!(await this.holds(at, true))) throw new MailError("no", "the folder was numbered afresh");
    await this.run(`UID STORE ${at.uid} +FLAGS.SILENT (\\Deleted)`);
    await this.run(`UID EXPUNGE ${at.uid}`);
  }

  /** Clears up a copy the Hub made of a mail that lies in `kept` as well, which is looked at first. False when it is not there. */
  async drop(copy: Spot, kept: Spot, is: (head: Buffer) => boolean): Promise<boolean> {
    if (!this.abilities.has("UIDPLUS") || this.gmail || !(await this.holds(kept, false, true))) return false;
    if (!(await this.headsOf([kept.uid])).some((h) => h.head && is(h.head))) return false;
    await this.leave(copy);
    return true;
  }

  /**
   * Moves one mail and gives where it lies in `to`, with its header there; null when it is in neither folder any more
   * (ML33). `to` is as that folder was before the first try, with how far the move came: `note` writes that down before
   * and after the one command that makes a copy, so it is never given twice for one move. The copy is known by the number
   * its host gave it (COPYUID, RFC 4315), else by its header. `known` is where the mail lies there already. It leaves
   * `from` only once it was seen in `to`, and not at all when it `stays`.
   */
  async move(from: Spot, to: Numbered & { next: number } & Made, known: Spot | null, is: (head: Buffer) => boolean, note: (made: Made) => Promise<void>, stays = false): Promise<{ at: Spot; head: Buffer } | null> {
    const source = (await this.holds(from, false, true)) ? (await this.headsOf([from.uid])).find((h) => h.head && is(h.head)) : undefined;
    // A host may add lines of its own to a copy's header, and takes none away.
    const same = (head: Buffer) => is(head) || (!!source && holdsAll(head, source.head!));
    const seen = async (at: Numbered, uids: number[], fits: (head: Buffer) => boolean): Promise<{ at: Spot; head: Buffer } | null> => {
      let it: { at: Spot; head: Buffer } | null = null;
      await this.heads(at, uids, (heads) => { const h = heads.find((x) => x.head && fits(x.head)); if (h) it = { at: { ...at, uid: h.uid }, head: h.head! }; return it !== null; });
      return it;
    };
    let made = to.made;
    const there = async () => {
      const at = { path: to.path, validity: await this.open(to.path, false, true) };
      if (made && made.validity === at.validity) { const it = await seen(at, [made.uid], () => true); if (it) return it; }
      // In a folder numbered afresh since, `next` says nothing: all of it is looked through, the newest first.
      return (known?.validity === at.validity ? await seen(at, [known.uid], same) : null) ?? await seen(at, (await this.from(at.validity === to.validity ? to.next : 1)).reverse(), same);
    };
    let it = await there();
    if (!source) return it;
    if (source.deleted && !to.step) throw new MailError("no", "another mail program marked it as deleted");
    const moves = this.abilities.has("MOVE") && !stays;
    if (this.gmail && !moves && !stays) throw new MailError("no", "Gmail does not offer MOVE");
    // On Gmail a folder is a label, so a move to one the mail has already only takes the other off. A host with no UIDPLUS
    // has no expunge of one mail alone.
    if (it === null || (moves && (this.gmail || !this.abilities.has("UIDPLUS")))) {
      if (it === null && to.step === "made") throw new MailError("no", "its copy was made and does not show yet");
      // The line broke on the command. A folder whose next number stands still got no copy; in one that went on, nobody can tell.
      if (it === null && to.step === "sent" && !moves) {
        const now = await this.state(to.path);
        if (now.next !== to.next || now.validity !== to.validity) throw new MailError("no", "whether its copy was made is not known");
      }
      if (!(await this.holds(from, true))) return null;
      await note({ step: "sent", made: null });
      let said: Value[][];
      try { said = await this.run(`UID ${moves ? "MOVE" : "COPY"} ${from.uid} ${quoted(to.path)}`); } catch (e) {
        // Refused, so nothing was made.
        if (e instanceof MailError && e.trouble === "no") await note({ step: null, made: null });
        throw e;
      }
      const code = said.map((r) => /^\[COPYUID (\d+) \d+ (\d+)\]$/i.exec(words(r[2]))).find(Boolean);
      if (code) made = { validity: Number(code[1]), uid: Number(code[2]) };
      await note({ step: "made", made });
      it = await there();
      if (it === null) throw new MailError("no", "its copy was made and does not show yet");
      if (moves) return it;
    }
    if (!stays) await this.leave(from);
    return it;
  }
}

/** Whether a header has every line of another. */
function holdsAll(head: Buffer, of: Buffer): boolean {
  const lines = (b: Buffer) => b.toString("latin1").split("\r\n").filter(Boolean);
  const has = new Set(lines(head));
  return lines(of).every((l) => has.has(l));
}
