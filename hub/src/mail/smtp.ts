import { connect as plain, type Socket } from "node:net";
import { connect as tls } from "node:tls";

// Hands 1 mail to its host to deliver (RFC 5321, RFC 4954, RFC 3207), and says for certain whether the host took it, or
// that nobody can tell (ML39). The password goes to that host alone, over TLS with its certificate checked (ML03).

/** Where mail is handed over: TLS from the start or by STARTTLS; none only for the tests' own host. */
export interface Outgoing { host: string; port: number; secure: "tls" | "starttls" | "none" }

/** `unknown` when the line broke after the whole mail was handed over and before its host answered. */
export class SmtpError extends Error {
  constructor(readonly went: "no" | "unknown", said: string) { super(said); this.name = "SmtpError"; }
}

const SILENCE_MS = 60_000;
const TLS = { minVersion: "TLSv1.2" } as const;

/** Reads a host's answers off one socket, each whole. */
class Line {
  private held = "";
  private broken: string | null = null;
  private wake: (() => void) | null = null;
  constructor(readonly socket: Socket, silence: number) {
    const end = (why: string) => { this.broken ??= why; this.wake?.(); };
    socket.setTimeout(silence, () => { end("no answer"); socket.destroy(); });
    socket.on("data", (b: Buffer) => { this.held += b.toString("utf8"); this.wake?.(); });
    socket.on("error", (e: Error) => end(e.message));
    socket.on("close", () => end("connection closed"));
  }
  async answer(): Promise<{ code: number; text: string }> {
    for (;;) {
      const whole = /^(?:\d{3}-[^\r\n]*\r?\n)*\d{3}(?: [^\r\n]*)?\r?\n/.exec(this.held)?.[0];
      if (whole) { this.held = this.held.slice(whole.length); return { code: Number(whole.trimEnd().split("\n").at(-1)!.slice(0, 3)), text: whole.trim().replace(/\r?\n/g, " ") }; }
      if (this.broken) throw new SmtpError("no", this.broken);
      await new Promise<void>((resolve) => { this.wake = resolve; });
      this.wake = null;
    }
  }
  async say(command: string, wanted: number): Promise<string> {
    this.socket.write(`${command}\r\n`);
    return await this.wants(wanted);
  }
  async wants(wanted: number): Promise<string> {
    const { code, text } = await this.answer();
    if (Math.floor(code / 100) !== wanted) throw new SmtpError("no", text);
    return text;
  }
}

/** Signs in, and says nothing of the password before the line is encrypted. */
export async function signIn(at: Outgoing, name: string, password: string, silence = SILENCE_MS): Promise<Line> {
  let line = new Line(at.secure === "tls" ? tls({ ...TLS, host: at.host, port: at.port, servername: at.host }) : plain({ host: at.host, port: at.port }), silence);
  // The machine's own name is nobody's business.
  const hello = () => line.say("EHLO [127.0.0.1]", 2);
  try {
    await line.wants(2);
    await hello();
    if (at.secure === "starttls") {
      await line.say("STARTTLS", 2);
      line.socket.removeAllListeners();
      // Nothing said before the encryption counts, so what is left of it is dropped with its reader.
      line = new Line(tls({ ...TLS, socket: line.socket, servername: at.host }), silence);
      await hello();
    }
    await line.say(`AUTH PLAIN ${Buffer.from(`\0${name}\0${password}`).toString("base64")}`, 2);
    return line;
  } catch (e) {
    line.socket.destroy();
    throw e instanceof SmtpError ? new SmtpError("no", e.message.replaceAll(password, "***")) : e;
  }
}

/** Hands over 1 mail for 1 recipient; it returns only once the host accepted it. */
export async function handOver(at: Outgoing, name: string, password: string, from: string, to: string, raw: string, silence = SILENCE_MS): Promise<void> {
  const line = await signIn(at, name, password, silence);
  try {
    await line.say(`MAIL FROM:<${from}>`, 2);
    await line.say(`RCPT TO:<${to}>`, 2);
    await line.say("DATA", 3);
    line.socket.write(`${raw.replace(/^\./gm, "..")}\r\n.\r\n`);
    const { code, text } = await line.answer().catch((e) => { throw new SmtpError("unknown", e instanceof Error ? e.message : String(e)); });
    if (Math.floor(code / 100) !== 2) throw new SmtpError("no", text);
    line.socket.end("QUIT\r\n");
  } catch (e) {
    line.socket.destroy();
    throw e;
  }
}

/** Text as quoted-printable (RFC 2045, 6.7): read back, it is the same text to the byte. */
export function quotedPrintable(text: string): string {
  return text.split("\n").map((l) => {
    const out: string[] = [""];
    const bytes = Buffer.from(l, "utf8");
    bytes.forEach((b, i) => {
      const c = (b >= 33 && b <= 126 && b !== 61) || (b === 32 && i < bytes.length - 1) ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, "0")}`;
      if (out.at(-1)!.length + c.length > 75) { out[out.length - 1] += "="; out.push(""); }
      out[out.length - 1] += c;
    });
    return out.join("\r\n");
  }).join("\r\n");
}

/** A header's words, those beyond ASCII in pieces a header may hold (RFC 2047). */
function headerText(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s) && s.length < 900) return s;
  const pieces: string[] = [""];
  for (const c of s) { if (Buffer.byteLength(pieces.at(-1)! + c) > 45) pieces.push(""); pieces[pieces.length - 1] += c; }
  return pieces.map((p) => `=?UTF-8?B?${Buffer.from(p).toString("base64")}?=`).join("\r\n ");
}

export interface Letter { from: string; to: string; subject: string; text: string; id: string; answers: string | null; refs: string[]; at: Date }

/** A whole mail as it goes out. No value can start a line of its own, so none can add a header. */
export function letter(l: Letter): string {
  const one = (s: string) => s.replace(/[\r\n\0]+/g, " ").trim();
  const refs = l.refs.map(one);
  return [
    `From: ${one(l.from)}`, `To: ${one(l.to)}`, `Subject: ${headerText(one(l.subject))}`, `Date: ${l.at.toUTCString().replace("GMT", "+0000")}`, `Message-ID: ${one(l.id)}`,
    ...(l.answers ? [`In-Reply-To: ${one(l.answers)}`] : []), ...(refs.length ? [`References: ${refs.join("\r\n ")}`] : []),
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable", "", quotedPrintable(l.text), "",
  ].join("\r\n");
}
