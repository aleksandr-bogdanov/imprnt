// OpenRouter's public list of models, read without a key: which models there are and which of them see images, so the
// Board offers real names and nobody has to say what a model can do (EN26 VN20). Kept for an hour; a list that cannot be
// read is tried again after a minute, and the Board goes on without it.

export interface ListedModel { id: string; images: boolean }

const LIST = "https://openrouter.ai/api/v1/models";
const KEPT = 60 * 60_000;
const AGAIN = 60_000;
let kept: { until: number; models: Promise<ListedModel[]> } | null = null;

async function listed(): Promise<ListedModel[]> {
  const r = await fetch(LIST, { signal: AbortSignal.timeout(4_000) });
  if (!r.ok) throw new Error(String(r.status));
  const body = await r.json() as { data?: { id?: unknown; architecture?: { input_modalities?: unknown } }[] };
  return (body.data ?? []).flatMap((m) => typeof m.id === "string"
    ? [{ id: m.id, images: Array.isArray(m.architecture?.input_modalities) && m.architecture.input_modalities.includes("image") }] : []);
}

export function openRouterModels(): Promise<ListedModel[]> {
  if (!kept || kept.until < Date.now()) {
    const mine = { until: Date.now() + KEPT, models: listed().catch(() => { mine.until = Date.now() + AGAIN; return []; }) };
    kept = mine;
  }
  return kept.models;
}
