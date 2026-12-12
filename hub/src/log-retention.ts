import { line } from "./text/catalog.ts";
import { HubError } from "./errors.ts";
import { closeSync, existsSync, ftruncateSync, openSync, readFileSync, readSync, readdirSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { linkFree, writeInHome, type Home } from "./home.ts";

// X25: the supervisor rotates each log daily or at 10 MB and removes the oldest pieces first. Copy-and-truncate
// keeps the active inode: launchd, systemd and PostgreSQL can keep their output descriptors open across a rotation.
export const LOG_BYTES = 100_000_000;
export const LOG_DAYS = 30;
const DAY = 86_400_000;
const PIECE = 10_000_000;

export function retainLogs(home: Home, now: Date): void {
  const folder = linkFree(home.root, home.logs);
  if (folder === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: home.logs }));
  if (folder === "absent") return;
  const names = readdirSync(home.logs);
  const logs = new Set(names.flatMap(n => n.match(/^(.*\.log)(?:\.|$)/)?.[1] ?? []));
  const cutoff = now.getTime() - LOG_DAYS * DAY;
  for (const name of logs) {
    const path = (n: string) => {
      const p = join(home.logs, n);
      if (linkFree(home.root, p, "file") === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: p }));
      return p;
    };
    const active = path(name);
    const sinceFile = path(`${name}.since`);
    const pieces = names.filter(n => n.startsWith(`${name}.`) && n.endsWith(".rotated")).map(n => {
      const file = path(n);
      return { file, at: Number(n.slice(name.length + 1).split(".")[0]), bytes: statSync(file).size };
    });
    let since = existsSync(sinceFile) ? Number(readFileSync(sinceFile, "utf8")) : existsSync(active) ? statSync(active).mtimeMs : now.getTime();
    if (!Number.isFinite(since)) since = now.getTime();
    if (existsSync(active)) {
      const bytes = statSync(active).size;
      if (bytes && (bytes >= PIECE || now.getTime() - since >= DAY)) {
        // Bound memory and the retained copy even when a noisy service grew past the limit between passes.
        const fd = openSync(active, "r+");
        try {
          if (since >= cutoff) {
            const length = Math.min(bytes, LOG_BYTES);
            const file = path(`${name}.${Math.floor(since)}.${randomUUID()}.rotated`);
            writeInHome(home, file, "", { fresh: true });
            const out = openSync(file, "r+");
            let copied = 0;
            try {
              const chunk = Buffer.alloc(Math.min(length, 1_000_000));
              while (copied < length) {
                const got = readSync(fd, chunk, 0, Math.min(chunk.length, length - copied), bytes - length + copied);
                if (!got) break;
                let written = 0;
                while (written < got) written += writeSync(out, chunk, written, got - written);
                copied += got;
              }
            } finally { closeSync(out); }
            pieces.push({ file, at: since, bytes: copied });
          }
          ftruncateSync(fd, 0);
        } finally { closeSync(fd); }
        since = now.getTime();
      } else if (!bytes) since = now.getTime();
    }
    let total = pieces.reduce((n, p) => n + p.bytes, 0) + (existsSync(active) ? statSync(active).size : 0);
    for (const p of pieces.sort((a, b) => a.at - b.at || a.file.localeCompare(b.file))) {
      if (!Number.isFinite(p.at) || p.at < cutoff || total > LOG_BYTES) { unlinkSync(p.file); total -= p.bytes; }
    }
    writeInHome(home, sinceFile, String(since));
  }
}
