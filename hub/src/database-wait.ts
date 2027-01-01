import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { homeAt } from "./home.ts";

// At boot the database can start seconds before Tailscale has its address. Postgres then listens without it until its
// next start, so Grafana and every added machine are refused. Its start waits for the address first (IH20 IH34).

/** How long it waits: with Tailscale down for longer, the chats on this machine still work through the socket. */
const MOST_MS = 60_000;

/** The addresses the cluster is set to listen on that this machine has only once its network is up. */
const wanted = (conf: string): string[] => ([...conf.matchAll(/^\s*listen_addresses\s*=\s*'([^']*)'/gm)].at(-1)?.[1] ?? "").split(",").map((a) => a.trim())
  .filter((a) => /^\d+(\.\d+){3}$/.test(a) && !a.startsWith("127.") && a !== "0.0.0.0");

const here = (): string[] => Object.values(networkInterfaces()).flatMap((all) => (all ?? []).map((i) => i.address));

/** Waits until this machine has every address its database listens on; false when one did not come in time. */
export async function addressesUp(data: string, most = MOST_MS, addresses = here, step = 500): Promise<boolean> {
  let conf: string;
  try { conf = readFileSync(join(data, "postgresql.conf"), "utf8"); } catch { return true; }
  const all = wanted(conf);
  for (let waited = 0; ; waited += step) {
    const now = addresses();
    if (all.every((a) => now.includes(a))) return true;
    if (waited >= most) return false;
    await Bun.sleep(step);
  }
}

if (import.meta.main && process.argv[2]) await addressesUp(homeAt(process.argv[2]).data);
