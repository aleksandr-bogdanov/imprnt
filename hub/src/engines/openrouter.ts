import type { Price } from "./presets.ts";

// OpenRouter's public list of models, read without a key: which models there are, who makes them, which of them see
// images, the efforts each takes and what each costs, so the Board offers real names and nobody types a model, an effort
// or a price (EN25 EN26 LG22 VN20). Kept for an hour; a list that cannot be read is tried again after a minute, and the
// Board goes on without it.

export interface ListedModel {
  id: string;
  images: boolean;
  /** Its name without its maker's, and the maker, as OpenRouter writes both. */
  name?: string;
  group?: string;
  /** The efforts it takes besides its own default. */
  efforts?: string[];
  /** Dollars per million tokens; missing on a route whose price depends on the model it picks. */
  price?: { input: number; output: number; cached?: number };
  /** Prices at set times, in UTC, which replace `price` while they hold. */
  timed?: { days?: string[]; from?: number; to?: number; price: NonNullable<ListedModel["price"]> }[];
}

const LIST = "https://openrouter.ai/api/v1/models";
const KEPT = 60 * 60_000;
const AGAIN = 60_000;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
let kept: { until: number; models: Promise<ListedModel[]> } | null = null;

interface RawPrice { prompt?: string; completion?: string; input_cache_read?: string }
interface RawModel {
  id?: unknown; name?: string; created?: number; supported_parameters?: string[];
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  reasoning?: { supported_efforts?: string[] } | null;
  pricing?: RawPrice & { overrides?: (RawPrice & { utc_days?: string[]; utc_start?: number; utc_end?: number })[] };
}

/** OpenRouter prices one token, as text; a route that picks a model itself is priced below zero. */
function priceOf(p: RawPrice | undefined): ListedModel["price"] {
  const million = (v: string | undefined) => v === undefined ? NaN : Math.round(Number(v) * 1e12) / 1e6;
  const [input, output, cached] = [million(p?.prompt), million(p?.completion), million(p?.input_cache_read)];
  if (!(input >= 0) || !(output >= 0)) return undefined;
  return { input, output, ...(cached >= 0 ? { cached } : {}) };
}

/** The models an agent can run on: they call tools and answer in text, and are no batch variant, which answers hours later. */
export function modelsIn(body: { data?: RawModel[] }): ListedModel[] {
  const vendor = (id: unknown) => String(id).split("/")[0]!.replace("~", "");
  // A few names leave their maker out; another model of the same maker names it.
  const makers = new Map((body.data ?? []).flatMap((m) => m.name?.includes(": ") ? [[vendor(m.id), m.name.split(": ")[0]!] as const] : []));
  return (body.data ?? [])
    .filter((m) => typeof m.id === "string" && !m.id.endsWith(":batch") && (m.supported_parameters?.includes("tools") ?? true) && (m.architecture?.output_modalities?.includes("text") ?? true))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
    .map((m) => {
      const id = m.id as string;
      const [maker, ...rest] = (m.name ?? id).split(": ");
      const price = priceOf(m.pricing);
      const timed = (m.pricing?.overrides ?? []).flatMap((o) => { const at = priceOf(o); return at ? [{ days: o.utc_days, from: o.utc_start, to: o.utc_end, price: at }] : []; });
      return { id, images: m.architecture?.input_modalities?.includes("image") ?? false,
        name: rest.length ? rest.join(": ") : maker!, group: rest.length ? maker! : makers.get(vendor(id)) ?? (vendor(id) === "openrouter" ? "OpenRouter" : vendor(id)),
        ...(m.reasoning?.supported_efforts ? { efforts: m.reasoning.supported_efforts } : {}), ...(price ? { price } : {}), ...(timed.length ? { timed } : {}) };
    });
}

async function listed(): Promise<ListedModel[]> {
  const r = await fetch(LIST, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(String(r.status));
  return modelsIn(await r.json() as { data?: RawModel[] });
}

export function openRouterModels(): Promise<ListedModel[]> {
  if (!kept || kept.until < Date.now()) {
    const mine = { until: Date.now() + KEPT, models: listed().catch(() => { mine.until = Date.now() + AGAIN; return []; }) };
    kept = mine;
  }
  return kept.models;
}

/** What a listed model costs at a moment, as a turn records it; its hours are HHMM in UTC, an end of 0 being midnight (LG22). */
export function priceAt(m: ListedModel | undefined, at: Date): Price | null {
  if (!m?.price) return null;
  const now = at.getUTCHours() * 100 + at.getUTCMinutes();
  const held = m.timed?.find((t) => (!t.days || t.days.includes(DAYS[at.getUTCDay()]!)) && now >= (t.from ?? 0) && now < (t.to || 2400));
  return { model: m.id, ...(held?.price ?? m.price), from: at.toISOString().slice(0, 10) };
}
