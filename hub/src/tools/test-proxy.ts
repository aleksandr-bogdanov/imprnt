// Test-only: the Hub's tool proxy started as an engine starts it, from the entry the chat's MCP list names, and talked
// to over stdio as MCP's stdio transport says; and a tool sign-in done as a person does it, the link opened on the
// fake tool's own site and the redirect brought back to the Hub.
import type { Subprocess } from "bun";
import type { McpEntry } from "../engines/driver.ts";
import { pgEnv } from "../store/postgres.ts";
import type { TestHome } from "../test-home.ts";

export class ProxySession {
  private child: Subprocess<"pipe", "pipe", "ignore">;
  private readonly replies = new Map<unknown, any>();
  /** The notifications the proxy sent, by method, in order. */
  readonly notes: string[] = [];
  private waiters: (() => void)[] = [];
  private next = 10;

  constructor(t: TestHome, entry: McpEntry) {
    if (!entry.command) throw new Error(`${entry.name} is an address, not a program`);
    this.child = Bun.spawn([entry.command, ...(entry.args ?? [])], {
      env: { ...pgEnv(), PATH: t.bin, HOME: t.fakeHome, IMPRNT_HUB_FAKES: "1", TMPDIR: t.root, ...(entry.env ?? {}) },
      stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    void this.read();
    this.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-engine", version: "0" } } });
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  private async read(): Promise<void> {
    const reader = this.child.stdout.getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += new TextDecoder().decode(value);
      let cut: number;
      while ((cut = buffer.indexOf("\n")) >= 0) {
        const m = JSON.parse(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 1);
        if (m.id === undefined) this.notes.push(m.method);
        else this.replies.set(m.id, m);
        for (const w of this.waiters.splice(0)) w();
      }
    }
  }

  private send(m: unknown): void { this.child.stdin.write(JSON.stringify(m) + "\n"); this.child.stdin.flush(); }

  /** Sends a request and gives its id, to await its answer later: a call in flight. */
  start(method: string, params: Record<string, unknown> = {}): number {
    const id = this.next++;
    this.send({ jsonrpc: "2.0", id, method, params });
    return id;
  }

  async reply(id: number, limitMs = 30_000): Promise<any> {
    const end = Date.now() + limitMs;
    while (!this.replies.has(id)) {
      if (Date.now() > end) throw new Error(`no answer to ${id}`);
      await new Promise<void>((resolve) => { this.waiters.push(resolve); setTimeout(resolve, 50); });
    }
    return this.replies.get(id);
  }

  /** Waits for the proxy to send a notification, as an engine reads it. */
  async note(method: string, limitMs = 15_000): Promise<boolean> {
    const end = Date.now() + limitMs;
    while (!this.notes.includes(method)) {
      if (Date.now() > end) return false;
      await new Promise<void>((resolve) => { this.waiters.push(resolve); setTimeout(resolve, 50); });
    }
    this.notes.splice(this.notes.indexOf(method), 1);
    return true;
  }

  async request(method: string, params: Record<string, unknown> = {}): Promise<any> { return await this.reply(this.start(method, params)); }
  async initialized(): Promise<any> { return await this.reply(1); }

  /** A tools/call's text, as the agent reads it, with whether it is an error. */
  async call(tool = "list_tasks"): Promise<{ text: string; error: boolean }> {
    const r = await this.request("tools/call", { name: tool, arguments: {} });
    return { text: (r.result?.content ?? []).map((c: { text?: string }) => c.text ?? "").join("\n") || r.error?.message || "", error: !!r.result?.isError || !!r.error };
  }

  async close(): Promise<void> {
    this.child.stdin.end();
    const done = await Promise.race([this.child.exited.then(() => true), Bun.sleep(5000).then(() => false)]);
    if (!done) this.child.kill("SIGKILL");
    await this.child.exited;
  }
}
