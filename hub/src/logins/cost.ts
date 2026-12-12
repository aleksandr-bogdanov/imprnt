import type { SQL } from "bun";
import type { Preset, Price } from "../engines/presets.ts";

// A turn's cost (LG19 LG22): Claude Code's turn costs what Claude Code reports, at API prices also on a plan; any other
// engine's costs its tokens times its model's recorded price in force on the turn's date. With no price known the cost
// is null, which the Board shows as "no price recorded", never 0.

/** Who a turn's provider is: a plan's engine, or a key by its name (LG17). */
export const providerOf = (p: Pick<Preset, "pays" | "engine" | "key">): string => (p.pays === "key" ? `key:${p.key}` : p.engine);

/** The price of a model in force on a day: the one with the latest start on or before it. */
export function priceOn(prices: readonly Price[], model: string, at: Date): Price | null {
  const day = at.toISOString().slice(0, 10);
  return prices.filter((p) => p.model === model && p.from <= day).sort((a, b) => (a.from < b.from ? 1 : -1))[0] ?? null;
}

export interface Tokens { input: number | null; output: number | null; cached: number | null }

/**
 * A turn's own tokens, and the running total it came with. Codex reports its thread's running total at each turn's end
 * (exec's event_processor_with_jsonl_output.rs, usage_from_last_total reads ThreadTokenUsage.total), and a resumed thread
 * starts from the total its rollout recorded (core/src/session/mod.rs, last_token_info_from_rollout seeds it on resume;
 * rust-v0.163.0): a Codex turn's tokens are what that total grew by since the session's last recorded turn, and the
 * total is kept apart for the next one. A total smaller than the last is a new count. Every other engine reports the
 * turn's own.
 */
export async function turnTokens(sql: SQL, r: { engine: string; session: string | null; tokens: Tokens }): Promise<{ tokens: Tokens; run: Tokens | null }> {
  if (r.engine !== "codex") return { tokens: r.tokens, run: null };
  const before = r.session === null ? undefined : (await sql`select run_input, run_output, run_cached from turns where engine = 'codex' and session = ${r.session}
                                                             and run_input is not null order by id desc limit 1` as { run_input: string; run_output: string | null; run_cached: string | null }[])[0];
  const grew = (now: number | null, was: string | null | undefined) => (now === null || was == null ? now : now - Number(was));
  const fresh = !before || (r.tokens.input ?? 0) < Number(before.run_input);
  return {
    tokens: fresh ? r.tokens : { input: grew(r.tokens.input, before!.run_input), output: grew(r.tokens.output, before!.run_output), cached: grew(r.tokens.cached, before!.run_cached) },
    run: r.tokens,
  };
}

/**
 * What a turn cost, and the price it was worked out from, which the turn records beside it (LG19): Claude Code's as it
 * reports it, with no price of the Hub's; any other engine's tokens times its model's price in force on the turn's day.
 * Codex's input counts cached input too (protocol.rs, TokenUsage); only the uncached remainder takes the full price.
 */
export function turnCost(prices: readonly Price[], r: { engine: string; model: string; tokens: Tokens; cost: number | null }, at: Date): { cost: number | null; price: Price | null } {
  if (r.engine === "claude-code") return { cost: r.cost, price: null };
  const price = priceOn(prices, r.model, at);
  if (!price || r.tokens.input === null || r.tokens.output === null) return { cost: null, price };
  const cached = r.tokens.cached ?? 0;
  if (cached > 0 && price.cached === undefined) return { cost: null, price };
  const fresh = r.engine === "codex" ? Math.max(0, r.tokens.input - cached) : r.tokens.input;
  return { cost: (fresh * price.input + cached * (price.cached ?? 0) + r.tokens.output * price.output) / 1_000_000, price };
}
