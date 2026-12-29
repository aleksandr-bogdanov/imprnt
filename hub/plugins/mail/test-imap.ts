// Test-only: a mailbox host on this machine's loopback that answers as iCloud, Gmail or Yandex do where they differ. It
// holds its mails in memory, records each command it was sent, and fails where a test asks it to.
//   icloud  "/" between folders, none may sit under the inbox, Junk and Archive carry no flag, no MOVE is offered, and a
//           command that ends in a space is refused
//   gmail   folders are labels: one mail has a number in each, All Mail holds every mail but spam and trash, and leaving
//           the inbox leaves the mail in its other labels
//   yandex  "|" between folders, every special folder has its flag, MOVE is offered
import { createServer, type Server as NetServer, type Socket } from "node:net";
import { folderPath, Imap } from "./imap.ts";

// Where real hosts may be less kind than this one is by itself, each unkindness is a switch of its own (`Unkind`).

//   other   every folder sits under "INBOX.", none has a flag, MOVE is offered but no expunge of one mail alone
export type HostKind = "icloud" | "gmail" | "yandex" | "other";

interface Mail { raw: Buffer; at: Date; flags: Set<string>; in: Map<string, number>; sent?: true; draft?: true; /** Shown only once the host was sent this many commands. */ from?: number }
interface Session { in: boolean; open: string | null; write: boolean; view: Set<number>; was: string }
interface Box { flags: string[]; validity: number; next: number }

const START: Record<HostKind, { delimiter: string; before: string; after: string; boxes: Record<string, string[]> }> = {
  icloud: {
    delimiter: "/", before: "IMAP4 IMAP4rev1 SASL-IR AUTH=ATOKEN AUTH=PLAIN", after: "IMAP4 IMAP4rev1 CONDSTORE ENABLE QRESYNC UIDPLUS SPECIAL-USE IDLE",
    boxes: { "INBOX": ["\\Noinferiors"], "Sent Messages": ["\\Sent"], "Deleted Messages": ["\\Trash"], "Drafts": ["\\Drafts"], "Junk": [], "Archive": [] },
  },
  gmail: {
    delimiter: "/", before: "IMAP4rev1 UNSELECT IDLE NAMESPACE QUOTA ID XLIST CHILDREN X-GM-EXT-1 AUTH=PLAIN", after: "IMAP4rev1 UNSELECT IDLE NAMESPACE QUOTA ID XLIST CHILDREN X-GM-EXT-1 UIDPLUS ENABLE MOVE CONDSTORE",
    boxes: { "INBOX": [], "[Gmail]": ["\\Noselect"], "[Gmail]/All Mail": ["\\All"], "[Gmail]/Drafts": ["\\Drafts"], "[Gmail]/Important": ["\\Important"], "[Gmail]/Sent Mail": ["\\Sent"], "[Gmail]/Spam": ["\\Junk"], "[Gmail]/Starred": ["\\Flagged"], "[Gmail]/Trash": ["\\Trash"] },
  },
  yandex: {
    delimiter: "|", before: "IMAP4rev1 CHILDREN UNSELECT LITERAL+ NAMESPACE XLIST UIDPLUS ENABLE ID AUTH=PLAIN IDLE MOVE", after: "IMAP4rev1 CHILDREN UNSELECT LITERAL+ NAMESPACE XLIST UIDPLUS ENABLE ID IDLE MOVE",
    boxes: { "INBOX": [], "Drafts": ["\\Drafts"], "Sent": ["\\Sent"], "Spam": ["\\Junk"], "Trash": ["\\Trash"] },
  },
  other: {
    delimiter: ".", before: "IMAP4rev1 AUTH=PLAIN", after: "IMAP4rev1 NAMESPACE MOVE",
    boxes: { "INBOX": [], "INBOX.Drafts": [], "INBOX.Sent": [], "INBOX.Junk": [], "INBOX.Trash": [] },
  },
};
const under = (kind: HostKind): string => kind === "other" ? "INBOX." : "";
const ALL = "[Gmail]/All Mail";

/** A mail as its sender's server hands it over: `lines` are more header lines, `body` everything after the header. */
export function mail(o: { from?: string; subject?: string; id?: string; to?: string; date?: string; lines?: string[]; body?: string; type?: string; route?: string }): string {
  return [
    `Received: from mx.example by host.example; ${o.route ?? o.id ?? o.subject ?? "one"}`, ...(o.lines ?? []),
    `From: ${o.from ?? "Office <office@example.com>"}`, `To: ${o.to ?? "me@example.org"}`, `Subject: ${o.subject ?? "Hello"}`,
    `Date: ${o.date ?? "Mon, 05 Jan 2026 10:00:00 +0000"}`, `Message-ID: <${o.id ?? "one"}@example.com>`, "MIME-Version: 1.0",
    `Content-Type: ${o.type ?? "text/plain; charset=utf-8"}`, "", o.body ?? "Hello.", "",
  ].join("\r\n");
}

/** Several parts as one body, with the content type that names their boundary. */
export function multipart(kind: string, parts: string[], boundary = `b${kind}`): { type: string; body: string } {
  return { type: `multipart/${kind}; boundary="${boundary}"`, body: `${parts.map((p) => `--${boundary}\r\n${p}\r\n`).join("")}--${boundary}--` };
}

const str = (s: string | null | undefined): string => s === null || s === undefined ? "NIL" : /^[\x20-\x7e]*$/.test(s) ? `"${s.replace(/[\\"]/g, "\\$&")}"` : `{${Buffer.byteLength(s, "latin1")}}\r\n${s}`;
const parameters = (rest: string[]): string => rest.length ? `(${rest.map((p) => { const i = p.indexOf("="); return `${str(p.slice(0, i).trim())} ${str(p.slice(i + 1).trim().replace(/^"|"$/g, ""))}`; }).join(" ")})` : "NIL";

interface Piece { body: string; structure: string; kids: Piece[] }
/** A mail's part, read as a host reads it: its bytes, its line in BODYSTRUCTURE and its own parts. */
function piece(raw: string): Piece {
  const cut = raw.indexOf("\r\n\r\n");
  const head = raw.slice(0, cut).replace(/\r\n[ \t]+/g, " "), body = raw.slice(cut + 4);
  const of = (n: string) => new RegExp(`^${n}:\\s*(.*)$`, "im").exec(head)?.[1] ?? null;
  const [type = "text/plain", ...rest] = (of("content-type") ?? "text/plain; charset=us-ascii").split(/;\s*/);
  const [main = "", sub = ""] = type.split("/");
  const [disposition, ...named] = (of("content-disposition") ?? "").split(/;\s*/);
  const boundary = /boundary="?([^";]+)"?/i.exec(rest.join(";"))?.[1];
  if (main.toLowerCase() === "multipart" && boundary) {
    const kids = body.split(`--${boundary}`).slice(1, -1).map((p) => piece(p.replace(/^\r\n/, "").replace(/\r\n$/, "")));
    return { body, kids, structure: `(${kids.map((k) => k.structure).join("")} ${str(sub)} ${parameters(rest)} NIL NIL)` };
  }
  const lines = main.toLowerCase() === "text" ? ` ${body.split("\r\n").length}` : "";
  return { body, kids: [], structure: `(${str(main)} ${str(sub)} ${parameters(rest)} ${str(of("content-id"))} NIL ${str(of("content-transfer-encoding") ?? "7BIT")} ${body.length}${lines} NIL ${disposition ? `(${str(disposition)} ${parameters(named)})` : "NIL"} NIL NIL)` };
}

interface Unkind {
  /** A line the host adds to the header of a copy. */ stamps?: boolean;
  /** A copy shows only after this many more commands. */ late?: number;
  /** A copy's number is not said (COPYUID). */ mute?: boolean;
  /** Mails left out of every answer about headers, by their subjects; `batches` only where more than 1 mail is asked for. */ omits?: string[]; batches?: boolean;
  /** Folders left out of the list. */ hides?: string[];
  /** A search leaves out the last mail. */ short?: boolean;
  /** MOVE is not offered. */ noMove?: boolean;
  /** A mail's bytes come in this many pieces, each this many ms after the last. */ slow?: { pieces: number; ms: number };
  /** STATUS of the folder that is open says what was so when it was opened. */ stale?: boolean;
}

export class FakeImap {
  unkind: Unkind = {};
  /** The host's clock, by which a mail arrives. */
  now = (): Date => new Date("2026-01-05T10:00:00Z");
  /** The folders a mail program that shows only these would show. */
  readonly subscribed = new Set<string>();
  readonly boxes = new Map<string, Box>();
  mails: Mail[] = [];
  /** Every command it was sent, without its tag; a sign-in without its password. */
  readonly commands: string[] = [];
  password = "app-password";
  name = "me@example.org";
  /** The next command that fits is refused with these words, or the connection breaks before or after it is done. */
  faults: { when: RegExp; how: "before" | "after" | string; always?: true }[] = [];
  /** Whether a folder that is open shows its mails as they were when it was opened, as a host may. */
  freezes = false;
  private readonly server: NetServer;
  private readonly sockets = new Set<Socket>();
  private validity = 100;

  private constructor(readonly kind: HostKind) {
    for (const [path, flags] of Object.entries(START[kind].boxes)) this.boxes.set(path, { flags, validity: this.validity++, next: 1 });
    this.server = createServer((s) => this.serve(s));
  }
  static async start(kind: HostKind): Promise<FakeImap> {
    const f = new FakeImap(kind);
    await new Promise<void>((done) => f.server.listen(0, "127.0.0.1", done));
    return f;
  }
  get at(): { host: string; port: number; secure: boolean } { return { host: "127.0.0.1", port: (this.server.address() as { port: number }).port, secure: false }; }
  stop(): void { for (const s of this.sockets) s.destroy(); this.server.close(); }

  folder(name: string): void { this.boxes.set(under(this.kind) + folderPath(name), { flags: [], validity: this.validity++, next: 1 }); }
  /** Puts a mail in a folder, as a delivery, a filter or a person's own program does. */
  put(folder: string, raw: string | Buffer, at = this.now(), more: { sent?: true; draft?: true; flags?: string[] } = {}): void {
    const m: Mail = { raw: typeof raw === "string" ? Buffer.from(raw, "utf8") : raw, at, flags: new Set(more.flags ?? []), in: new Map(), ...(more.sent ? { sent: true } : {}), ...(more.draft ? { draft: true } : {}) };
    this.mails.push(m);
    this.enter(m, folder);
  }
  /** A person's own move, by hand in their mail program. */
  carry(subject: string, from: string, to: string): void { const m = this.find(subject, from); this.enter(m, to); this.leave(m, from); }
  /** The subjects in a folder, in the order it holds them. */
  in(folder: string): string[] { return this.list(folder).map(([, m]) => this.subject(m)); }
  find(subject: string, folder?: string): Mail { const m = this.mails.find((x) => this.subject(x) === subject && (!folder || x.in.has(folder))); if (!m) throw new Error(`no mail ${subject}`); return m; }
  /** A host that numbers a folder's mails afresh, as one may after a repair. */
  renumber(folder: string): void {
    const b = this.boxes.get(folder)!;
    b.validity = this.validity++;
    b.next = 1;
    for (const [, m] of this.list(folder)) m.in.set(folder, b.next++);
  }

  private subject(m: Mail): string { return /^Subject: (.*?)\r?$/m.exec(m.raw.toString("utf8"))?.[1] ?? ""; }
  /** What a host does by itself with what lay in its own junk and trash for long. */
  empties(): void { for (const [path, b] of this.boxes) if (["Junk", "Deleted Messages"].includes(path) || b.flags.some((f) => ["\\Junk", "\\Trash"].includes(f))) for (const [, m] of this.list(path)) this.leave(m, path); }
  private list(folder: string): [number, Mail][] { return this.mails.filter((m) => m.in.has(folder) && (m.from ?? 0) <= this.commands.length).map((m) => [m.in.get(folder)!, m] as [number, Mail]).sort((a, b) => a[0] - b[0]); }
  private enter(m: Mail, folder: string): number {
    const b = this.boxes.get(folder);
    if (!b) throw new Error(`no folder ${folder}`);
    const apart = ["\\Junk", "\\Trash"].some((f) => b.flags.includes(f));
    if (this.kind === "gmail") {
      if (apart) m.in.clear();
      else if (!m.in.has(ALL) && folder !== ALL) m.in.set(ALL, this.boxes.get(ALL)!.next++);
    }
    if (!m.in.has(folder)) m.in.set(folder, b.next++);
    return m.in.get(folder)!;
  }
  private leave(m: Mail, folder: string): void {
    m.in.delete(folder);
    if (!m.in.size) this.mails.splice(this.mails.indexOf(m), 1);
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", () => {});
    const say = (s: string) => socket.write(Buffer.from(s + "\r\n", "latin1"));
    say("* OK ready");
    let inbox = "", waiting = "", held = "", given: { path: string; left: number; tag: string } | null = null;
    const session: Session = { in: false, open: null, write: false, view: new Set<number>(), was: "" };
    let line = Promise.resolve();
    socket.on("data", (d) => {
      waiting += d.toString("utf8");
      // The bytes of a mail that is put in a folder (APPEND), then the end of its command.
      if (given) {
        if (Buffer.byteLength(waiting) < given.left + 2) return;
        const all = Buffer.from(waiting);
        this.put(given.path, all.subarray(0, given.left), this.now(), { sent: true, flags: ["\\Seen"] });
        waiting = all.subarray(given.left + 2).toString("utf8");
        say(`${given.tag} OK done`);
        given = null;
      }
      for (let end = waiting.indexOf("\r\n"); end >= 0; end = waiting.indexOf("\r\n")) {
        inbox = held + waiting.slice(0, end);
        waiting = waiting.slice(end + 2);
        // A literal is on its way: what follows its count is part of the same command.
        if (/ TEXT \{\d+\}$/.test(inbox)) { held = inbox.replace(/\{\d+\}$/, "\u0001"); say("+ go on"); continue; }
        held = "";
        const [tag = ""] = inbox.split(" ", 1);
        const command = inbox.slice(tag.length + 1);
        this.commands.push(command.replace(/^(LOGIN "[^"]*").*/, "$1"));
        const at = this.faults.findIndex((f) => f.when.test(command));
        const fault = at < 0 ? null : this.faults[at]!;
        if (fault && !fault.always) this.faults.splice(at, 1);
        if (fault?.how === "before") return void socket.destroy();
        if (fault && fault.how !== "after") { say(`${tag} ${fault.how}`); continue; }
        const append = /^APPEND "([^"]*)" \(\\Seen\) \{(\d+)\}$/.exec(command);
        if (append) { given = { path: append[1]!, left: Number(append[2]), tag }; say("+ go on"); continue; }
        const slow = / BODY\.PEEK\[\]/.test(command) ? this.unkind.slow : undefined, held_: string[] = [];
        const answer = this.kind === "icloud" && command.endsWith(" ") ? "BAD unexpected space at the end of line" : this.answer(command, session, slow ? (s) => held_.push(s) : say);
        if (fault?.how === "after") return void socket.destroy();
        if (slow) {
          const all = Buffer.from([...held_, `${tag} ${answer}`, ""].join("\r\n"), "latin1"), n = Math.ceil(all.length / slow.pieces);
          line = line.then(async () => { for (let i = 0; i < all.length; i += n) { socket.write(all.subarray(i, i + n)); await Bun.sleep(slow.ms); } });
          continue;
        }
        say(`${tag} ${answer}`);
        if (command === "LOGOUT") socket.end();
      }
    });
  }

  private answer(command: string, session: Session, say: (s: string) => void): string {
    const names = [...command.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!.replace(/\\(.)/g, "$1"));
    const verb = /^(UID )?\S+/.exec(command)![0].toUpperCase();
    if (verb === "LOGIN") {
      if (names[0] !== this.name || names[1] !== this.password) return "NO [AUTHENTICATIONFAILED] Authentication failed";
      session.in = true;
      return "OK signed in";
    }
    if (verb === "CAPABILITY") { say(`* CAPABILITY ${START[this.kind][session.in ? "after" : "before"].split(" ").filter((a) => a !== "MOVE" || !this.unkind.noMove).join(" ")}`); return "OK done"; }
    if (verb === "LOGOUT") { say("* BYE bye"); return "OK bye"; }
    if (!session.in) return "BAD sign in first";
    if (verb === "NAMESPACE") { say(`* NAMESPACE (("${under(this.kind)}" "${START[this.kind].delimiter}")) NIL NIL`); return "OK done"; }
    if (verb === "LIST") { for (const [path, b] of this.boxes) if (!this.unkind.hides?.includes(path)) say(`* LIST (${b.flags.join(" ")}) "${START[this.kind].delimiter}" ${str(path)}`); return "OK done"; }
    if (verb === "CREATE") {
      const path = names[0]!;
      if (this.boxes.has(path)) return "NO [ALREADYEXISTS] it exists";
      if (this.kind === "icloud" && path.startsWith("INBOX/")) return "NO no folder may sit under INBOX";
      if (!path.startsWith(under(this.kind))) return "NO every folder sits under INBOX";
      this.boxes.set(path, { flags: [], validity: this.validity++, next: 1 });
      return "OK made";
    }
    if (verb === "SUBSCRIBE") { this.subscribed.add(names[0]!); return "OK done"; }
    if (["STATUS", "SELECT", "EXAMINE"].includes(verb)) {
      const b = this.boxes.get(names[0]!);
      if (!b || b.flags.includes("\\Noselect")) { session.open = null; return "NO [NONEXISTENT] no such folder"; }
      const n = this.list(names[0]!).length;
      const now = `(MESSAGES ${n} UIDNEXT ${b.next} UIDVALIDITY ${b.validity})`;
      if (verb === "STATUS") { say(`* STATUS ${str(names[0])} ${this.unkind.stale && session.open === names[0] ? session.was : now}`); return "OK done"; }
      session.was = now;
      Object.assign(session, { open: names[0]!, write: verb === "SELECT", view: new Set(this.list(names[0]!).map(([u]) => u)) });
      say(`* ${n} EXISTS`); say("* FLAGS (\\Seen \\Flagged \\Deleted)"); say(`* OK [UIDVALIDITY ${b.validity}] valid`); say(`* OK [UIDNEXT ${b.next}] next`);
      return `OK [READ-${session.write ? "WRITE" : "ONLY"}] open`;
    }
    const open = session.open;
    if (!open || !this.boxes.has(open)) return "BAD no folder is open";
    const all = this.list(open).filter(([u]) => !this.freezes || session.view.has(u));
    const last = all[all.length - 1]?.[0] ?? 0;
    const within = (set: string) => { const wanted = set.split(",").map((p) => p.split(":").map((x) => x === "*" ? last : Number(x))); return all.filter(([u]) => wanted.some(([a = 0, b = a]) => u >= Math.min(a, b) && u <= Math.max(a, b))); };
    const search = /^UID SEARCH UID (\S+)$/i.exec(command);
    if (search) { say(`* SEARCH${within(search[1]!).slice(0, this.unkind.short && search[1]!.includes("*") ? -1 : undefined).map(([u]) => ` ${u}`).join("")}`); return "OK done"; }
    if (/^UID SEARCH UNSEEN$/i.test(command)) { say(`* SEARCH${all.filter(([, m]) => !m.flags.has("\\Seen")).map(([u]) => ` ${u}`).join("")}`); return "OK done"; }
    const since = /^UID SEARCH SINCE (\d+-\w{3}-\d{4})$/i.exec(command);
    if (since) { say(`* SEARCH${all.filter(([, m]) => m.at >= new Date(`${since[1]!.replaceAll("-", " ")} UTC`)).map(([u]) => ` ${u}`).join("")}`); return "OK done"; }
    const before = /^UID SEARCH BEFORE (\d+-\w{3}-\d{4})$/i.exec(command);
    if (before) { say(`* SEARCH${all.filter(([, m]) => m.at < new Date(`${before[1]!.replaceAll("-", " ")} UTC`)).map(([u]) => ` ${u}`).join("")}`); return "OK done"; }
    const text = /^UID SEARCH (?:CHARSET UTF-8 )?(TEXT .*)$/i.exec(command);
    if (text) {
      const wanted = [...text[1]!.matchAll(/TEXT (?:"([^"]*)"|\u0001(\S+))/g)].map((m) => (m[1] ?? m[2])!.toLowerCase());
      say(`* SEARCH${all.filter(([, m]) => wanted.every((w) => m.raw.toString("utf8").toLowerCase().includes(w))).map(([u]) => ` ${u}`).join("")}`);
      return "OK done";
    }
    const id = /^UID SEARCH HEADER MESSAGE-ID "([^"]*)"$/i.exec(command);
    if (id) { say(`* SEARCH${all.filter(([, m]) => m.raw.toString("utf8").includes(id[1]!)).map(([u]) => ` ${u}`).join("")}`); return "OK done"; }
    const fetch = /^UID FETCH (\S+) \((.*)\)$/i.exec(command);
    if (fetch) {
      if (/ X-GM-/.test(fetch[2]!) && this.kind !== "gmail") return "BAD unknown item";
      const some = within(fetch[1]!), out = (m: Mail) => fetch[2]!.includes("[HEADER]") && this.unkind.omits?.includes(this.subject(m)) && !(this.unkind.batches && some.length === 1);
      for (const [u, m] of some) if (!out(m)) say(`* ${all.findIndex(([x]) => x === u) + 1} FETCH (${this.fetch(m, u, open, fetch[2]!)})`);
      return "OK done";
    }
    if (!session.write) return "NO [READ-ONLY] opened to read";
    const store = /^UID STORE (\S+) ([+-])FLAGS(?:\.SILENT)? \((.*)\)$/i.exec(command);
    if (store) { for (const [, m] of within(store[1]!)) for (const f of store[3]!.split(" ")) m.flags[store[2] === "+" ? "add" : "delete"](f); return "OK done"; }
    const take = /^UID (COPY|MOVE) (\S+) "/i.exec(command);
    if (take) {
      const to = names[0]!;
      if (!this.boxes.has(to)) return "NO [TRYCREATE] no such folder";
      const moves = take[1]!.toUpperCase() === "MOVE", given: [number, number][] = [];
      for (const [u, m] of within(take[2]!)) {
        if (moves) { given.push([u, this.enter(m, to)]); this.leave(m, open); }
        else if (this.kind === "gmail") given.push([u, this.enter(m, to)]);
        else {
          const { stamps, late } = this.unkind;
          const copy: Mail = { ...m, ...(stamps ? { raw: Buffer.concat([Buffer.from(`X-Host-Copied: ${this.mails.length}\r\n`), m.raw]) } : {}), ...(late ? { from: this.commands.length + late } : {}), flags: new Set(m.flags), in: new Map() };
          this.mails.push(copy);
          given.push([u, this.enter(copy, to)]);
        }
      }
      const said = given.length && !this.unkind.mute && this.kind !== "other" ? `[COPYUID ${this.boxes.get(to)!.validity} ${given.map(([a]) => a).join(",")} ${given.map(([, b]) => b).join(",")}] ` : "";
      // RFC 6851 has it before the end of a MOVE, RFC 4315 with the end of a COPY.
      if (moves && said) { say(`* OK ${said}moved`); return "OK done"; }
      return `OK ${said}done`;
    }
    // This Gmail account is set to put what is expunged in the trash.
    const expunge = /^UID EXPUNGE (\S+)$/i.exec(command);
    if (expunge && this.kind === "other") return "BAD unknown command";
    if (expunge) { for (const [, m] of within(expunge[1]!)) if (m.flags.delete("\\Deleted")) { if (this.kind === "gmail") this.enter(m, "[Gmail]/Trash"); else this.leave(m, open); } return "OK done"; }
    return "BAD unknown command";
  }

  private fetch(m: Mail, uid: number, folder: string, asked: string): string {
    const raw = m.raw.toString("latin1");
    const out: string[] = [];
    for (const [, item = ""] of asked.matchAll(/((?:[^\s[]+(?:\[[^\]]*\](?:<[^>]*>)?)?))/g)) {
      const body = /^BODY(\.PEEK)?\[([^\]]*)\](?:<0\.(\d+)>)?$/i.exec(item);
      if (item === "UID") out.push(`UID ${uid}`);
      else if (item === "INTERNALDATE") {
        const [, d, mon, y, t] = /^\w+, (\d+) (\w+) (\d+) ([\d:]+)/.exec(m.at.toUTCString())!;
        out.push(`INTERNALDATE "${d}-${mon}-${y} ${t} +0000"`);
      } else if (item === "RFC822.SIZE") out.push(`RFC822.SIZE ${m.raw.length}`);
      else if (item === "X-GM-LABELS") out.push(`X-GM-LABELS (${[...(m.sent ? ["\\\\Sent"] : []), ...(m.draft ? ["\\\\Draft"] : []), ...[...m.in.keys()].filter((f) => f !== folder && f !== ALL).map((f) => f === "INBOX" ? "\\\\Inbox" : f)].map((l) => `"${l}"`).join(" ")})`);
      else if (item === "FLAGS") out.push(`FLAGS (${[...m.flags].join(" ")})`);
      else if (item === "BODYSTRUCTURE") out.push(`BODYSTRUCTURE ${piece(raw).structure}`);
      else if (body) {
        if (!body[1]) m.flags.add("\\Seen");
        const cut = raw.indexOf("\r\n\r\n") + 4;
        let p: Piece | undefined = piece(raw);
        if (body[2] && body[2] !== "HEADER" && p.kids.length) for (const n of body[2]!.split(".")) p = p?.kids[Number(n) - 1];
        const s = (body[2] === "HEADER" ? raw.slice(0, cut) : body[2] === "" ? raw : p?.body ?? "").slice(0, body[3] ? Number(body[3]) : undefined);
        out.push(`BODY[${body[2]}]${body[3] ? "<0>" : ""} {${s.length}}\r\n${s}`);
      }
    }
    return out.join(" ");
  }
}

/** An open connection to a fake host. */
export const signedIn = (f: FakeImap, silence?: number): Promise<Imap> => Imap.signIn(f.at, f.name, f.password, silence);
