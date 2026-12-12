import type { ServerWebSocket, WebSocketHandler } from "bun";
import type { Clock } from "../clock.ts";
import { line } from "../text/catalog.ts";

/** One piece in flight, acknowledged only after the receiver asks for another (WK32).
 * Bun buffers HTTP request/response streams ahead of their reader. A stop-and-wait socket bounds both
 * ends even on a slow disk: no next file read until the previous piece has reached disk. */
export const FILE_PIECE = 256 * 1024;
export const FILE_IDLE_MS = 60_000;
export interface FileIO {
  open(path: string): Blob;
  write(fd: number, bytes: Uint8Array): Promise<void>;
}
type Peer = { send(data: string | Uint8Array): unknown; close(): unknown; terminate?(): unknown };
export class FileChannel {
  private peer?: Peer;
  private opened = Promise.withResolvers<void>();
  private waiting?: { resolve(value: string | Uint8Array): void; reject(error: Error): void };
  private held?: string | Uint8Array;
  private failed?: Error;
  private moved: number;
  private timer: () => void;
  private signal?: AbortSignal;
  private abort = () => this.close();
  constructor(private clock: Clock, signal?: AbortSignal) {
    this.moved = clock.now().getTime();
    this.timer = clock.every(1000, () => { if (clock.now().getTime() - this.moved >= FILE_IDLE_MS) this.close(); });
    this.signal = signal;
    signal?.addEventListener("abort", this.abort, { once: true });
    if (signal?.aborted) this.close();
  }
  attach(peer: Peer) { this.peer = peer; this.opened.resolve(); if (this.failed) peer.close(); }
  message(data: string | Uint8Array) {
    if (this.failed) return;
    if (typeof data !== "string" && data.byteLength > FILE_PIECE || this.held !== undefined) { this.close(); return; }
    this.moved = this.clock.now().getTime();
    if (this.waiting) { const w = this.waiting; this.waiting = undefined; w.resolve(data); }
    else this.held = data;
  }
  next(): Promise<string | Uint8Array> {
    if (this.failed) return Promise.reject(this.failed);
    if (this.held !== undefined) { const value = this.held; this.held = undefined; return Promise.resolve(value); }
    return new Promise((resolve, reject) => { this.waiting = { resolve, reject }; });
  }
  send(data: string | Uint8Array) { if (this.failed) throw this.failed; this.peer!.send(data); }
  close() {
    if (this.failed) return;
    this.failed = new Error(line("copyFailed"));
    this.timer?.();
    this.signal?.removeEventListener("abort", this.abort);
    this.waiting?.reject(this.failed); this.waiting = undefined; this.held = undefined;
    if (this.peer?.terminate) this.peer.terminate(); else this.peer?.close();
  }
  /** highWaterMark zero keeps pull/ack behind the caller's awaited disk write. */
  stream(): ReadableStream<Uint8Array> {
    return new ReadableStream({
      pull: async c => {
        await this.opened.promise;
        this.send("next");
        const piece = await this.next();
        if (piece === "end") c.close();
        else if (typeof piece === "string") throw new Error(line("copyFailed"));
        else c.enqueue(piece);
      },
      cancel: () => this.close(),
    }, { highWaterMark: 0 });
  }
  async file(file: Blob): Promise<void> {
    let offset = 0;
    for (;;) {
      if (await this.next() !== "next") throw new Error(line("copyFailed"));
      if (offset >= file.size) { this.send("end"); return; }
      const piece = new Uint8Array(await file.slice(offset, offset + FILE_PIECE).arrayBuffer());
      this.send(piece);
      offset += piece.length;
    }
  }
}

export const fileSockets: WebSocketHandler<FileChannel> = {
  idleTimeout: 0, // FileChannel owns the same 60 s inactivity deadline at both ends.
  maxPayloadLength: FILE_PIECE,
  backpressureLimit: FILE_PIECE * 2,
  closeOnBackpressureLimit: true,
  open(ws: ServerWebSocket<FileChannel>) { ws.data.attach(ws); },
  message(ws, message) { ws.data.message(typeof message === "string" ? message : new Uint8Array(message)); },
  close(ws) { ws.data.close(); },
};

export async function connectFile(url: string, headers: Record<string, string>, clock: Clock, signal?: AbortSignal): Promise<FileChannel> {
  const channel = new FileChannel(clock, signal);
  const ws = new WebSocket(url.replace(/^http/, "ws"), { headers });
  ws.binaryType = "arraybuffer";
  channel.attach(ws);
  ws.addEventListener("message", e => channel.message(typeof e.data === "string" ? e.data : new Uint8Array(e.data)));
  ws.addEventListener("close", () => channel.close());
  ws.addEventListener("error", () => channel.close());
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("close", () => reject(new Error(line("copyFailed"))), { once: true });
    ws.addEventListener("error", () => reject(new Error(line("copyFailed"))), { once: true });
  });
  return channel;
}
