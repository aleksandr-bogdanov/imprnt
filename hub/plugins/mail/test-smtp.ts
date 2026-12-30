// Test-only: the server a host takes outgoing mail at, on this machine's loopback. It keeps what it was handed, and
// refuses or breaks off where a test asks it to.
import { createServer, type Server, type Socket } from "node:net";

export class FakeSmtp {
  readonly taken: { from: string; to: string; raw: string }[] = [];
  readonly commands: string[] = [];
  password = "app-password";
  /** The largest mail it says it takes; it says nothing when null. */
  size: number | null = null;
  /** Whether the line breaks as soon as a mail begins to come. */
  breaksIn = false;
  /** What the next command that fits is answered with; `drop` breaks the line instead. "." is the end of a mail. */
  fault: { when: RegExp; how: "drop" | string } | null = null;
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private constructor() { this.server = createServer((s) => this.serve(s)); }
  static async start(): Promise<FakeSmtp> { const f = new FakeSmtp(); await new Promise<void>((done) => f.server.listen(0, "127.0.0.1", done)); return f; }
  get port(): number { return (this.server.address() as { port: number }).port; }
  stop(): void { for (const s of this.sockets) s.destroy(); this.server.close(); }

  private serve(s: Socket): void {
    this.sockets.add(s);
    s.on("close", () => this.sockets.delete(s));
    s.on("error", () => {});
    let held = "", data: string[] | null = null, from = "", to = "";
    s.write("220 ready\r\n");
    s.on("data", (b) => {
      if (data && this.breaksIn) return void s.destroy();
      held += b.toString("utf8");
      for (let end = held.indexOf("\r\n"); end >= 0; end = held.indexOf("\r\n")) {
        const l = held.slice(0, end);
        held = held.slice(end + 2);
        if (data && l !== ".") { data.push(l.replace(/^\./, "")); continue; }
        this.commands.push(l.replace(/^(AUTH \w+).*/, "$1"));
        if (this.fault?.when.test(l)) { const { how } = this.fault; this.fault = null; data = null; if (how === "drop") return void s.destroy(); s.write(`${how}\r\n`); continue; }
        if (data) { this.taken.push({ from, to, raw: data.join("\r\n") }); data = null; s.write("250 taken\r\n"); }
        else if (l.startsWith("EHLO")) s.write(`250-hello\r\n${this.size === null ? "" : `250-SIZE ${this.size}\r\n`}250 AUTH PLAIN\r\n`);
        else if (l.startsWith("AUTH PLAIN ")) s.write(Buffer.from(l.slice(11), "base64").toString().endsWith(`\0${this.password}`) ? "235 in\r\n" : "535 bad credentials\r\n");
        else if (l.startsWith("MAIL FROM:")) { from = l.slice(11, -1); s.write("250 ok\r\n"); }
        else if (l.startsWith("RCPT TO:")) { to = l.slice(9, -1); s.write("250 ok\r\n"); }
        else if (l === "DATA") { data = []; s.write("354 go on\r\n"); }
        else if (l === "QUIT") s.end("221 bye\r\n");
        else s.write("502 unknown\r\n");
      }
    });
  }
}
