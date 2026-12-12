import type { ServerWebSocket } from "bun";
/** A loopback door that can delay a real Board's file handshake in transfer race tests. */
export function fileDoor(port: number, before: (req: Request) => Promise<void>) {
  type Bridge = { remote: WebSocket; local?: ServerWebSocket<Bridge>; held: (string | ArrayBuffer)[] };
  return Bun.serve<Bridge>({
    hostname: "127.0.0.1", port: 0,
    async fetch(req, server) {
      await before(req);
      const headers = Object.fromEntries([...req.headers].filter(([key]) => key.startsWith("x-imprnt-") || key === "content-type"));
      if (req.headers.get("upgrade") !== "websocket") return fetch(`http://127.0.0.1:${port}${new URL(req.url).pathname}`, { method: req.method, headers, body: req.body });
      const remote = new WebSocket(`ws://127.0.0.1:${port}/files`, { headers });
      remote.binaryType = "arraybuffer";
      const data: Bridge = { remote, held: [] };
      remote.onmessage = e => { if (data.local) data.local.send(e.data); else data.held.push(e.data); };
      remote.onclose = () => data.local?.close();
      try {
        await new Promise<void>((resolve, reject) => { remote.onopen = () => resolve(); remote.onerror = () => reject(new Error("file handshake refused")); });
        if (server.upgrade(req, { data })) return new Response(null);
      } catch { /* The real Board refused this transfer. */ }
      remote.close();
      return new Response(null, { status: 404 });
    },
    websocket: {
      idleTimeout: 0,
      open(ws) { ws.data.local = ws; for (const piece of ws.data.held) ws.send(piece); ws.data.held = []; },
      message(ws, data) { ws.data.remote.send(data); },
      close(ws) { ws.data.remote.close(); },
    },
  });
}
