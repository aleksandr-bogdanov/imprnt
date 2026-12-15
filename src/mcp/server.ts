import { createInterface } from "node:readline";
import { settleAtStart } from "../vault/pair.ts";
import { CoreError } from "../errors.ts";
import { VAULT_BRIEF } from "../rules/brief.ts";
import { setup } from "../setup/setup.ts";
import { line } from "../text/catalog.ts";
import { show } from "../text/out.ts";
import { CORE_VERSION } from "../version.ts";
import { enclosingVault, isVault, machineVault, realPlace, recordedVault } from "../vault/locate.ts";
import { Session } from "./session.ts";
import { toolsFor } from "./tools.ts";

// `imprnt mcp`: core's MCP server over stdio, hand-written JSON-RPC 2.0, one message per line (SU16). It serves one
// vault, chosen once when it starts. Its output carries only the protocol; a line for a person goes to its error stream.

/** The protocol versions this server speaks, oldest first; a client asking for another gets the newest. */
const PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"] as const;

type Reply = Record<string, unknown>;
type Message = { jsonrpc?: string; id?: string | number | null; method?: unknown; params?: unknown };

/**
 * The vault this start serves: `--vault`, else the machine's vault (SU10 SU16). With neither, the server makes
 * `~/imprnt` the way setup does, and says so. A named folder that holds no vault, the folder the machine file names
 * included, is refused in one line and never swapped for another vault (X09). No tool can make a vault (SU09).
 */
export function vaultToServe(named: string | undefined): string {
  if (named !== undefined) {
    const outer = enclosingVault(named);
    if (outer) throw new CoreError("INSIDE_VAULT", line("insideVault", { folder: realPlace(named), vault: outer }));
    if (!isVault(realPlace(named))) throw new CoreError("NO_VAULT", line("namedVaultMissing", { folder: realPlace(named) }));
    return realPlace(named);
  }
  const recorded = recordedVault();
  if (recorded !== undefined && !isVault(realPlace(recorded))) throw new CoreError("NO_VAULT", line("namedVaultMissing", { folder: recorded }));
  const machine = machineVault();
  if (machine) return realPlace(machine);
  const made = setup({});
  show("err", line("serverMadeVault", { folder: made.vault }));
  return made.vault;
}

/** The answer to one message, or null for a notification. */
export async function answer(session: Session, msg: unknown): Promise<Reply | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request: one JSON-RPC object per line" } };
  const m = msg as Message;
  if (!("id" in m)) return null;
  const id = m.id ?? null;
  const ok = (result: unknown): Reply => ({ jsonrpc: "2.0", id, result });
  const params = (m.params && typeof m.params === "object" ? m.params : {}) as Record<string, unknown>;
  switch (m.method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const protocolVersion = typeof asked === "string" && (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[PROTOCOL_VERSIONS.length - 1];
      // The Vault Brief is the session's instructions; the Vault Rules come with the save tool's description (RL02 RL03).
      return ok({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "imprnt", version: CORE_VERSION }, instructions: VAULT_BRIEF });
    }
    case "ping": return ok({});
    case "tools/list": return ok({ tools: toolsFor(session.vault) });
    case "tools/call": {
      try {
        const result = await session.call(String(params.name), params.arguments);
        return ok({ content: [{ type: "text", text: JSON.stringify(result) }] });
      } catch (e) {
        // A refusal is the tool's answer, with its stable code and its reason (X05); anything else is a fault, said as it is.
        const error = e instanceof CoreError ? { code: e.code, message: e.message } : { code: "FAULT", message: e instanceof Error ? e.message : String(e) };
        return ok({ content: [{ type: "text", text: JSON.stringify({ error }) }], isError: true });
      }
    }
    default: return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${String(m.method)}` } };
  }
}

/**
 * Answers one line at a time until its input closes, each in turn, so a save is written before the search after it
 * reads (RC15). Only the protocol goes to its output.
 */
export function serve(vault: string, receipts?: string): Promise<void> {
  // A pair of writes a killed Core left half done is finished or taken back as the server starts (SZ17).
  settleAtStart(vault);
  const session = new Session(vault, undefined, receipts);
  const send = (reply: Reply) => { process.stdout.write(`${JSON.stringify(reply)}\n`); };
  let chain = Promise.resolve();
  return new Promise((done) => {
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    lines.on("line", (text) => {
      if (!text.trim()) return;
      chain = chain.then(async () => {
        let msg: unknown;
        try { msg = JSON.parse(text); } catch {
          send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error: each line is one JSON-RPC message" } });
          return;
        }
        const reply = await answer(session, msg);
        if (reply) send(reply);
      });
    });
    lines.on("close", () => { chain.then(done, done); });
  });
}
