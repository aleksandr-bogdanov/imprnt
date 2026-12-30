import { listed } from "../../chat/posts.ts";
import { compactionText, DEFAULT_MODEL, DEFAULT_ROOM, ENGINE_NAMES, KEY_ENDPOINTS, linesOf, modelsOf, effortsOf, PAYS, PLAN_LINES, PLAN_PROVIDER, presetId, presetName, roomOf, type Engine, type Preset } from "../../engines/presets.ts";
import type { ListedModel } from "../../engines/openrouter.ts";
import { line, type LineKey } from "../../text/catalog.ts";
import { confirm, esc, t, time, type Page } from "../html.ts";
import type { SettingKey } from "../../settings/settings.ts";
import { machineOptions, numberInput } from "./fields.ts";
import { paneHead } from "./shell.ts";
import type { SettingsView } from "./view.ts";

// The AI presets tab (EN03 EN04 EN07 EN23 EN25 EN26 EN27 IH16): a card per preset with its engine, model, effort, who
// pays and who uses it, each changed in place; the rest of it under one fold; and whether it is the household default, or the
// press that makes it so. Adding a preset is two pages: four combinations of engine and
// payment, then a form that asks only what that combination needs, with the rest implied and posted as hidden fields.

/** The four combinations an engine and its payment make, as the add flow's addresses name them; a pair PAYS refuses is not one. */
export const COMBOS = (Object.entries(PAYS) as [Engine, readonly ("plan" | "key")[]][]).flatMap(([engine, pays]) => pays.map((p) => ({ engine, pays: p, id: `${engine}-${p}` })));
export const comboOf = (engine: string, pays: string) => COMBOS.find((c) => c.engine === engine && c.pays === pays)?.id ?? "";

export const TILES: Record<string, [LineKey, LineKey]> = {
  "claude-code-plan": ["tileClaudePlan", "tileClaudePlanLine"], "codex-plan": ["tileCodexPlan", "tileCodexPlanLine"],
  "codex-key": ["tileCodexKey", "tileCodexKeyLine"], "opencode-key": ["tileOpenCodeKey", "tileOpenCodeKeyLine"],
};

/** Claude Code's models by their short names, each always the newest of its name; the first is recommended (EN06). */
export const CLAUDE_MODELS = ["opus", "fable", "sonnet", "haiku"] as const;
export const CLAUDE_MODEL_NAMES: Record<string, LineKey> = { opus: "modelOpus", fable: "modelFable", sonnet: "modelSonnet", haiku: "modelHaiku" };
export const PLAN_NAMES: Partial<Record<Engine, LineKey>> = { "claude-code": "planClaude", codex: "planChatGPT" };

/** The effort a new setup starts on before its engine listed any (EN25): OpenCode's own default, else medium, which both plan engines take. */
export const START_EFFORT: Record<Engine, string> = { "claude-code": "medium", codex: "medium", opencode: "default" };

const modelWords = (page: Page, model: string) => CLAUDE_MODEL_NAMES[model] ? t(page, CLAUDE_MODEL_NAMES[model]!) : esc(model);
const effortWords = (page: Page, effort: string) => effort === "default" ? t(page, "effortEngineDefault") : esc(effort);
export const providerWords = (provider: string) => provider === "openrouter" ? "OpenRouter" : provider === "openai" ? "OpenAI" : provider.charAt(0).toUpperCase() + provider.slice(1);

/** The name a preset has while its person leaves Name empty, by its model, as its provider's list `listed` it, and its provider (EN23). */
export function generatedName(p: { engine: string; pays: string; model: string; provider: string }, listed?: string): string {
  const model = CLAUDE_MODEL_NAMES[p.model] ? line(CLAUDE_MODEL_NAMES[p.model]!) : listed ?? p.model;
  if (p.pays === "plan") return p.engine === "claude-code" ? line("nameClaudePlan", { model }) : line("nameCodexPlan", { model });
  return line("nameKey", { model, provider: providerWords(p.provider) });
}

/** The name typed for a preset; empty for one made from its choices, which follows them as they change (EN23). */
export const typedName = (p: Preset, listed?: string): string => !p.description || [generatedName(p), generatedName(p, listed)].includes(p.description) ? "" : p.description;
/** A generated name with its model, and its provider unless that is known, still to be filled in by the form. */
export const nameForm = (p: { engine: string; pays: string; provider?: string }): string => generatedName({ ...p, model: "{model}", provider: p.provider ?? "{provider}" });

/** The people a preset is the default of, those it is the fallback of, and how many chats run on it. */
export function usedByOf(v: SettingsView, p: Preset): { defaults: { id: number; name: string }[]; fallback: { id: number; name: string }[]; chats: number } {
  const id = presetId(p);
  const a = v.agents;
  const people = v.people ?? [];
  const own = (person: number) => a.people[String(person)]?.preset;
  const defaults = people.filter((x) => own(x.id) === id || (a.household === id && (!own(x.id) || !a.presets.some((q) => presetId(q) === own(x.id)))));
  const fallback = people.filter((x) => a.people[String(x.id)]?.fallback === id);
  return { defaults, fallback, chats: chatsOn(v, id) };
}

/** Who a preset is the default or the fallback of, each on a row of its own, how many chats run it, and who made it and when (EN27 EN34). */
function usedBy(page: Page, v: SettingsView, p: Preset): string {
  const u = usedByOf(v, p);
  const by = madeByOf(v, p);
  return (u.defaults.length ? row(t(page, "presetDefaultFor"), esc(listed(u.defaults.map((x) => x.name)))) : "") +
    (u.fallback.length ? row(t(page, "presetFallbackFor"), esc(listed(u.fallback.map((x) => x.name)))) : "") +
    row(t(page, "presetChats"), String(u.chats)) +
    (by ? row(t(page, "presetMadeBy"), esc(by)) : "") + (p.madeAt ? row(t(page, "presetMade"), time(page, new Date(p.madeAt))) : "");
}

/** The name of the person who asked a chat for this preset, by their ID; their ID when the household no longer has them (EN34). */
export const madeByOf = (v: SettingsView, p: Preset): string | null =>
  p.madeBy === undefined ? null : (v.people ?? []).find((x) => String(x.id) === p.madeBy)?.name ?? p.madeBy;

/** The usual compactions, offered by what they do; any other may be typed (CH49). */
export const COMPACTIONS: [string, LineKey][] = [["off", "chatCompactionNever"], ["share 80", "chatCompactionShare"], ["quiet 60", "chatCompactionQuiet"]];

export const chatsOn = (v: SettingsView, id: string) => (v.people ?? []).reduce((n, x) => n + (x.chats ?? []).filter((c) => c.preset === id).length, 0);

/** Whether a key setup's key holds a value; undefined when the secret store could not be read. */
export const keySet = (v: SettingsView, key: string | undefined) => key === undefined ? false : v.panes?.keysSet === undefined ? undefined : Boolean(v.panes.keysSet[key]);

/** Problems that need a person, by setup: an engine missing or failing on a machine, or a key with no value. */
function problems(v: SettingsView, p: Preset): number {
  return (v.panes?.engineProblems?.[p.engine] ?? 0) + (p.pays === "key" && keySet(v, p.key) === false ? 1 : 0);
}

/** Whether the tab waits on a person: no preset, none for the household, or one that cannot run. */
export const agentsNeed = (v: SettingsView): boolean =>
  !v.agents.presets.some((p) => presetId(p) === v.agents.household) || v.agents.presets.some((p) => problems(v, p) > 0);

/** The fields AI presets and People forms send: the settings version, and the names of the people and the presets, which its lines use. */
export const hiddenFields = (v: SettingsView): Record<string, string> => ({
  version: v.version,
  ...Object.fromEntries((v.people ?? []).map((p) => [`person-label-${p.id}`, p.name])),
  ...Object.fromEntries(v.agents.presets.map((p) => [`setup-label-${presetId(p)}`, presetName(p)])),
});
export const hiddenOf = (v: SettingsView) => Object.entries(hiddenFields(v)).map(([k, x]) => `<input type="hidden" name="${esc(k)}" value="${esc(x)}">`).join("");

const field = (id: string, label: string, control: string, hint = "") => `<div class="f"><label for="${id}">${label}</label>${control}${hint ? `<p class="hint">${hint}</p>` : ""}</div>`;
export const PLAN_LINE_LABELS = { background: "planLineBackground", notice: "planLineNotice", hold: "planLineHold" } as const;

/** The stored keys a key setup may pay with: the one named like the provider first (F7). */
export function keyChoices(v: SettingsView, provider: string, chosen?: string): string[] {
  const names = Object.keys(v.panes?.keysSet ?? {});
  const all = [...new Set([provider, ...names, ...(chosen ? [chosen] : [])])];
  return all.filter((k) => k === provider || names.includes(k) || k === chosen);
}

export const known = (v: SettingsView, p: { provider?: string; model: string }) => p.provider === "openrouter" ? v.listedModels?.find((m) => m.id === p.model) : undefined;

/** The efforts a model takes: what its engine listed for it on a run, else what OpenRouter says of it, else what the engine is known to take (EN25). */
export function effortsFor(v: SettingsView, p: { engine: Engine; provider?: string; model: string }, now?: string): string[] {
  const ran = (v.efforts ?? []).filter((e) => e.engine === p.engine && e.model === p.model).map((e) => e.effort);
  return effortsOf(p.engine, ran.length ? ran : known(v, p)?.efforts ?? [], now);
}

/** A model's price in one short line, in dollars per million tokens. */
const priceWords = (page: Page, price: { input: number; output: number } | undefined) => price ? t(page, "setupPrice", pricePair(price)) : t(page, "setupNoPrice");
/** The two amounts of a price, as its lines name them. */
export const pricePair = (price: { input: number; output: number }): { input: string; output: string } => ({ input: money(price.input), output: money(price.output) });
/** What a model paid by key costs: by its provider's list, else as the settings hold it. */
export const priceFor = (v: SettingsView, p: { provider?: string; model: string }): { input: number; output: number } | undefined => known(v, p)?.price ?? v.agents.prices.find((x) => x.model === p.model);

const byName = (a: string, b: string): number => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });
/** OpenRouter's models but `loose` ones, by maker, both in the order of their names (EN26). */
export function modelsByMaker(v: SettingsView, loose: readonly string[]): { maker: string; models: ListedModel[] }[] {
  const makers = new Map<string, ListedModel[]>();
  for (const m of v.listedModels ?? []) if (!loose.includes(m.id)) makers.set(m.group ?? "", [...(makers.get(m.group ?? "") ?? []), m]);
  return [...makers].sort(([a], [b]) => byName(a, b)).map(([maker, models]) => ({ maker, models: models.sort((a, b) => byName(a.name ?? a.id, b.name ?? b.id)) }));
}

/**
 * A model's options: Claude's by name, any other engine's under its maker, each with the efforts it takes and its price,
 * which the page's script shows as another model is picked (EN25 EN26 LG22). A model no list holds stays offered.
 */
export function modelOptions(page: Page, v: SettingsView, p: { engine: Engine; pays: string; provider?: string }, now?: string, recommended?: string): string {
  const named = (m: string) => { const name = known(v, { ...p, model: m })?.name; return name ? esc(name) : modelWords(page, m); };
  const words = (m: string) => m === recommended ? t(page, "modelRecommended", { model: "\u0001" }).replace("\u0001", named(m)) : named(m);
  const option = (m: string) => `<option value="${esc(m)}" data-words="${named(m)}" data-efforts="${esc(effortsFor(v, { ...p, model: m }).join(" "))}"` +
    `${p.pays === "key" ? ` data-price="${priceWords(page, known(v, { ...p, model: m })?.price)}"` : ""}${m === now ? " selected" : ""}>${words(m)}</option>`;
  const choices = [...new Set([...modelChoices(v, p.engine, p.pays), ...(now ? [now] : [])])];
  const list = p.provider === "openrouter" ? v.listedModels ?? [] : [];
  const loose = choices.filter((m) => !list.some((x) => x.id === m) || m === recommended);
  return loose.map(option).join("") + (list.length ? modelsByMaker(v, loose) : [])
    .map(({ maker, models }) => `<optgroup label="${esc(maker)}">${models.map((m) => option(m.id)).join("")}</optgroup>`).join("");
}

/** A preset's model, picked from its provider's list; with no such list another one may be typed (EN26). */
function modelControl(page: Page, v: SettingsView, p: Preset, id: string): string {
  const select = `<select id="${id}" name="model">${modelOptions(page, v, p, p.model)}${p.engine === "codex" ? `<option value="">${t(page, "modelOther")}</option>` : ""}</select>`;
  return p.engine !== "codex" ? select : select + `<input name="model-other" data-when="model=" value="" aria-label="${t(page, "modelOtherLabel")}" placeholder="${t(page, "modelOtherPlaceholder", { engine: line(ENGINE_NAMES[p.engine]) })}" autocomplete="off" autocapitalize="off" spellcheck="false">`;
}

const effortSelect = (page: Page, id: string, efforts: string[], now: string) =>
  `<select id="${id}" name="effort" data-default="${t(page, "effortEngineDefault")}">${efforts.map((e) => `<option value="${esc(e)}"${e === now ? " selected" : ""}>${effortWords(page, e)}</option>`).join("")}</select>`;

const row = (label: string, value: string, id?: string) => `<div class="at-row">${id ? `<label for="${id}">${label}</label>` : `<span class="at-l">${label}</span>`}<div class="at-v">${value}</div></div>`;

/** A preset's card as one form, saved by one press (`/presets/edit`): what it is, then the rest of it under one fold (EN04). */
function editForm(page: Page, v: SettingsView, p: Preset, i: number): string {
  const id = presetId(p);
  const own = (k: string) => `${k}-${i}`;
  const unset = p.pays === "key" && keySet(v, p.key) === false;
  // The sign-in itself, with its link and its pasted code, has one home: the provider's page (LG10).
  const pays = p.pays === "plan" ? `${t(page, PLAN_NAMES[p.engine] ?? "payPlan")} <a href="/providers/${esc(p.engine)}">${t(page, "readySignIns")}</a>`
    : `${t(page, "keyOfProvider", { provider: providerWords(p.provider) })}${unset ? ` <span class="at-need"><span class="ring" aria-hidden="true"></span>${t(page, "readyKeyNotSet")}</span> <a href="/settings/keys#secret-keys-${esc((p.key ?? "").replace(/[^a-zA-Z0-9-]/g, "-"))}">${t(page, "readyKeyAdd")}</a>` : ""}`;
  const keys = p.pays === "key" ? field(own("key"), t(page, "presetKey"), `<select id="${own("key")}" name="key">${keyChoices(v, p.provider, p.key).map((k) => `<option value="${esc(k)}"${k === p.key ? " selected" : ""}>${esc(k)}</option>`).join("")}</select>`) : "";
  const offered = modelsOf(p);
  const models = p.engine !== "claude-code" ? "" : `<fieldset class="f"><legend>${t(page, "presetModels")}</legend><div class="checks">` +
    [...new Set([...CLAUDE_MODELS, ...offered])].map((m) => `<label><input type="checkbox" name="models" value="${esc(m)}"${offered.includes(m) ? " checked" : ""}>${modelWords(page, m)}</label>`).join("") +
    `</div><input type="hidden" name="models" value=""></fieldset>`;
  const l = linesOf(p);
  const lines = p.pays !== "plan" ? "" : `<fieldset class="f"><legend>${t(page, "detailPlanLines")}</legend><div class="plan-lines">` +
    (["background", "notice", "hold"] as const).map((k) => field(own(k), t(page, PLAN_LINE_LABELS[k]), numberInput(page, own(k), k, l[k], "unitPlanPercent", { min: 1, max: 100 }))).join("") +
    `</div><p class="hint">${t(page, "presetLinesAbout")}</p></fieldset>`;
  return `<form method="post" action="/presets/edit" class="at" data-group>${hiddenOf(v)}<input type="hidden" name="preset" value="${esc(id)}">` +
    row(t(page, "presetEngine"), t(page, ENGINE_NAMES[p.engine])) +
    row(t(page, "presetModel"), modelControl(page, v, p, own("model")), own("model")) +
    row(t(page, "presetEffort"), effortSelect(page, own("effort"), effortsFor(v, p, p.effort), p.effort), own("effort")) +
    row(t(page, "presetPays"), pays) +
    (p.pays === "key" ? row(t(page, "presetPrice"), `<span data-price-now>${priceWords(page, priceFor(v, p))}</span>`) : "") +
    usedBy(page, v, p) +
    `<details class="more" data-opens="setup-${esc(id)}"><summary>${t(page, "detailsOpen")}</summary><div class="more-body">` +
    field(own("description"), t(page, "presetDescription"), `<input id="${own("description")}" name="description" value="${esc(typedName(p, known(v, p)?.name))}" placeholder="${esc(generatedName(p, known(v, p)?.name))}" data-name="${esc(nameForm(p))}">`, t(page, "nameHint")) +
    keys + models +
    field(own("compaction"), t(page, "settingCompaction"), `<input id="${own("compaction")}" name="compaction" value="${esc(p.compaction ?? "")}" placeholder="${esc(compactionText(v.settings.compaction))}" list="${own("compactions")}" autocomplete="off" spellcheck="false">` +
      `<datalist id="${own("compactions")}">${COMPACTIONS.map(([c, k]) => `<option value="${esc(c)}" label="${t(page, k)}"></option>`).join("")}</datalist>`,
      t(page, "presetCompactionAbout", { value: compactionText(v.settings.compaction) })) +
    field(own("room"), t(page, "presetRoom"), numberInput(page, own("room"), "room", roomOf(p), "unitTokens", { min: 1 }), t(page, "presetRoomAboutBoard", { tokens: DEFAULT_ROOM.toLocaleString("en-US") })) +
    lines + `</div></details><div class="actions group-save"><button type="submit" formaction="/presets/edit#setup-${esc(id)}" formnovalidate>${t(page, "settingsSave")}</button></div></form>`;
}

/**
 * Remove, at every card's foot (EN27): nothing a preset is used by is left without one, so its chats and the people set
 * to it move to the household default in the same press; the household default's own press is refused with what comes first.
 */
/** What Remove says first, naming the chats that move. */
export function removeWords(v: SettingsView, p: Preset): string {
  const id = presetId(p);
  const to = v.agents.presets.find((q) => presetId(q) === v.agents.household);
  const n = chatsOn(v, id);
  return n && to && presetId(to) !== id ? line(n === 1 ? "confirmRemoveMovesOne" : "confirmRemoveMoves", { setup: presetName(p), n, to: presetName(to) }) : line("confirmRemoveSetup", { setup: presetName(p) });
}

function removePart(page: Page, v: SettingsView, p: Preset): string {
  const id = presetId(p);
  const what = esc(removeWords(v, p));
  return `<div class="actions">${confirm(t(page, "presetRemove"), what,
    `<form method="post" action="/presets/remove">${hiddenOf(v)}<input type="hidden" name="preset" value="${esc(id)}"><button type="submit" formaction="/presets/remove#agents-top">${t(page, "presetRemove")}</button></form>`)}</div>`;
}

/** The chats that run on something else now, so a person can move them all here in one press. */
export const otherChats = (v: SettingsView, id: string) => (v.people ?? []).reduce((n, x) => n + (x.chats ?? []).filter((c) => c.preset !== id).length, 0);

/** What Make household default asks: where new chats run, who keeps their own preset, and how many chats are on another. */
export function householdAsk(v: SettingsView, p: Preset): string {
  const a = v.agents;
  const n = otherChats(v, presetId(p));
  const own = (x: { id: number }) => { const s = a.people[String(x.id)]?.preset; return s !== undefined && a.presets.some((q) => presetId(q) === s); };
  const others = (v.people ?? []).filter(own).map((x) => x.name);
  return line("householdChangeConfirm", { setup: presetName(p) }) + (others.length ? ` ${line("householdChangeKeep", { others: listed(others) })}` : "") + (n ? ` ${line("householdChangeChats", { n })}` : "");
}

/**
 * The household default, in one place on every card: the card that is it says so and offers to move every other chat to
 * it; any other offers to become it, for the chats that follow it or for every chat too, asked once in place (EN07 EN08 EN37).
 */
function household(page: Page, v: SettingsView, p: Preset): string {
  const a = v.agents;
  const id = presetId(p);
  const n = otherChats(v, id);
  const press = (key: LineKey, all: boolean, pri: boolean) => `<button type="submit"${pri ? ` class="pri"` : ` class="quiet"`} name="chats" value="${all ? "all" : "new"}" formaction="/presets/household#setup-${esc(id)}">${t(page, key, { n })}</button>`;
  const form = (buttons: string) => `<form method="post" action="/presets/household">${hiddenOf(v)}<input type="hidden" name="preset" value="${esc(id)}"><div class="actions">${buttons}</div></form>`;
  if (a.household === id) return `<span class="hd-is">${t(page, "setupBadge")}</span>` +
    (n ? confirm(t(page, "chatsSwitchAll"), t(page, "chatsSwitchConfirm", { n, setup: presetName(p) }), form(press("chatsSwitchYes", true, true))) : "");
  const sentence = esc(householdAsk(v, p));
  return confirm(t(page, "setupMakeHousehold"), sentence, form(n ? press("chatsSwitchToo", true, true) + press("chatsNewOnly", false, false) : press("setupMakeHousehold", false, true)));
}

function setupRow(page: Page, v: SettingsView, p: Preset, i: number, first: boolean): string {
  const id = presetId(p);
  return `<li class="preset-card" id="setup-${esc(id)}" data-land="setup-${esc(id)}">${first ? `<span class="anchor" id="engine-${p.engine}"></span>` : ""}` +
    `<div class="pc-head"><h3>${esc(p.description ?? generatedName(p))}</h3><div class="pc-act">${household(page, v, p)}</div></div>` +
    (v.engineOffers?.[p.engine] ?? "") + editForm(page, v, p, i) + removePart(page, v, p) + `</li>`;
}

/** A price as money, with as many decimals as it was given. */
const money = (n: number) => Number.isInteger(n) ? String(n) : n.toFixed(Math.max(2, (String(n).split(".")[1] ?? "").length));

/** The first page of Add a preset: the four combinations, each a link to its own form (F1 F2). */
function tiles(page: Page): string {
  return `<p class="lead">${t(page, "addStep1Lead")}</p><ul class="tiles">` + COMBOS.map((c) => {
    const [title, about] = TILES[c.id]!;
    return `<li><a class="tile" href="/settings/agents/new/${c.id}"><span class="c-t">${t(page, title)}</span><span class="c-l">${t(page, about)}</span></a></li>`;
  }).join("") + `</ul>`;
}

/** The models used or run here, the recommended one first; a provider's own list adds the rest (EN06 EN26). */
export function modelChoices(v: SettingsView, engine: Engine, pays: string): string[] {
  if (engine === "claude-code") return [...CLAUDE_MODELS];
  const used = v.agents.presets.filter((p) => p.engine === engine && p.pays === pays).flatMap(modelsOf);
  const ran = (v.ranModels ?? []).filter((m) => m.engine === engine).map((m) => m.model);
  return [...new Set([...(pays === "key" ? [DEFAULT_MODEL] : []), ...used, ...ran])];
}

/** The second page of Add a preset: what the combination needs, its defaults chosen, the implied parts hidden (F3 to F11). */
function addForm(page: Page, v: SettingsView, combo: { engine: Engine; pays: "plan" | "key"; id: string }): string {
  const { engine, pays } = combo;
  const engineName = line(ENGINE_NAMES[engine]);
  const models = modelChoices(v, engine, pays);
  const recommended = models[0];
  const maker = engine === "opencode" ? "openrouter" : PLAN_PROVIDER[engine];
  const modelSelect = models.length
    ? `<select id="model" name="model" data-name-part>${modelOptions(page, v, { engine, pays, provider: maker }, recommended, recommended)}<option value="">${t(page, "modelOther")}</option></select>` : "";
  // Another model is typed; with no script the field is always there, and a typed name wins over the list.
  const other = `<div class="sub" ${models.length ? `data-when="model="` : ""}><label for="model-other">${t(page, "modelOtherLabel")}</label><input id="model-other" name="${models.length ? "model-other" : "model"}" autocomplete="off" autocapitalize="off" spellcheck="false" value="" placeholder="${t(page, "modelOtherPlaceholder", { engine: engineName })}" data-name-part><p class="hint">${t(page, "modelOtherChecked", { engine: engineName })}</p></div>`;
  const providers = pays === "key" ? [...new Set([...(engine === "opencode" ? ["openrouter"] : Object.keys(KEY_ENDPOINTS)), ...v.agents.presets.filter((p) => p.engine === engine && p.pays === "key").map((p) => p.provider)])] : [];
  const provider = pays === "plan" ? `<input type="hidden" name="provider" value="${esc(PLAN_PROVIDER[engine] ?? "")}">`
    : field("provider", t(page, "presetProvider"), `<select id="provider" name="provider" data-name-part>${providers.map((p) => `<option value="${esc(p)}">${esc(providerWords(p))}</option>`).join("")}</select>`, t(page, "providerHint"));
  const efforts = effortsFor(v, { engine, provider: maker, model: recommended ?? "" });
  const effort = field("effort", t(page, "presetEffort"), effortSelect(page, "effort", efforts, efforts.includes(START_EFFORT[engine]) ? START_EFFORT[engine] : efforts[0]!),
    t(page, engine === "opencode" ? "effortHintDefault" : pays === "plan" ? "effortHintPlan" : "effortHintKey", { engine: engineName }));
  const stored = keyChoices(v, providers[0] ?? "openrouter").filter((k) => v.panes?.keysSet?.[k] !== undefined);
  const key = pays !== "key" ? "" : `<fieldset class="f"><legend>${t(page, "presetKey")}</legend><div class="checks">` +
    stored.map((k, i) => `<label><input type="radio" name="key" value="${esc(k)}"${i === 0 ? " checked" : ""}>${v.panes?.keysSet?.[k] ? t(page, "keyStored", { key: k, date: v.panes.keysSet[k]!.toISOString().slice(0, 10) }) : t(page, "keyStoredNotSet", { key: k })}</label>`).join("") +
    `<label><input type="radio" name="key" value=""${stored.length ? "" : " checked"}>${t(page, "keyPasteNew")}</label></div>` +
    `<div class="sub" data-when="key="><label for="key-value">${t(page, "keyPasteLabel")}</label><input id="key-value" type="password" name="key-value" autocomplete="off" value="" placeholder="${t(page, "keyPastePlaceholder")}"><p class="hint">${t(page, "keyPasteHint")}</p></div></fieldset>`;
  const offered = engine !== "claude-code" ? "" : `<fieldset class="f"><legend>${t(page, "presetModels")}</legend><div class="checks">` +
    CLAUDE_MODELS.map((m) => `<label><input type="checkbox" name="models" value="${m}" checked>${modelWords(page, m)}</label>`).join("") + `</div><input type="hidden" name="models" value=""></fieldset>`;
  const lines = pays !== "plan" ? "" : `<fieldset class="f"><legend>${t(page, "detailPlanLines")}</legend><div class="plan-lines">` +
    (["background", "notice", "hold"] as const).map((k) => field(k, t(page, PLAN_LINE_LABELS[k]), numberInput(page, k, k, PLAN_LINES[k], "unitPlanPercent", { min: 1, max: 100 }))).join("") + `</div><p class="hint">${t(page, "presetLinesAbout")}</p></fieldset>`;
  const name = generatedName({ engine, pays, model: recommended ?? "", provider: providers[0] ?? PLAN_PROVIDER[engine] ?? "" }, known(v, { provider: maker, model: recommended ?? "" })?.name);
  const [title] = TILES[combo.id]!;
  return `<div class="chosen"><div><span class="soft">${t(page, "addStepFirst")}</span><p class="c-t">${t(page, title)}</p></div><a class="btn" href="/settings/agents/new">${t(page, "addChange")}</a></div>` +
    `<form method="post" action="/presets/add" class="form" data-add>${hiddenOf(v)}<input type="hidden" name="from-add" value="yes"><input type="hidden" name="engine" value="${engine}"><input type="hidden" name="pays" value="${pays}">${provider}` +
    `<div class="f">${models.length ? `<label for="model">${t(page, "presetModel")}</label>${modelSelect}` : `<span class="f-l">${t(page, "presetModel")}</span>`}${other}</div>` +
    effort + key +
    field("description", t(page, "presetDescription"), `<input id="description" name="description" value="" placeholder="${esc(name)}" data-name="${esc(nameForm({ engine, pays }))}">`, t(page, "nameHintAdd")) +
    offered +
    `<details class="more"><summary>${t(page, "addDetails")}</summary><div class="more-body">` +
    field("room", t(page, "presetRoom"), numberInput(page, "room", "room", DEFAULT_ROOM, "unitTokens", { min: 1 }), t(page, "presetRoomAboutBoard", { tokens: DEFAULT_ROOM.toLocaleString("en-US") })) +
    lines + `</div></details>` +
    `<div class="actions add-bar"><button type="submit" class="pri" formaction="/presets/add" formnovalidate>${t(page, "addSetupButton")}</button><a class="btn quiet" href="/settings/agents">${t(page, "addCancel")}</a></div></form>`;
}

/**
 * The household's default machine beside its default setup (CH06): where a new chat runs when nobody names one, chosen
 * by name. A household with one machine has nothing to choose, so it is not drawn.
 */
function householdMachine(page: Page, v: SettingsView): string {
  const machines = v.machines ?? [];
  const chosen = v.agents.householdMachine ?? machines[0]?.machine;
  if (machines.length < 2 && (!chosen || machines.some((m) => m.machine === chosen))) return "";
  return `<form method="post" action="/presets/machine" class="form" id="household-machine-at" data-group data-land="household-machine-at">${hiddenOf(v)}` +
    field("household-machine", t(page, "householdMachineLabel"), `<select id="household-machine" name="machine">${machineOptions(page, v, chosen)}</select>`, t(page, "householdMachineAbout")) +
    `<div class="actions group-save"><button type="submit" formaction="/presets/machine#household-machine-at" formnovalidate>${t(page, "settingsSave")}</button></div></form>`;
}

/** The index of each engine's first setup. */
const ENGINES_SEEN = (presets: Preset[]) => presets.map((p, i) => presets.findIndex((q) => q.engine === p.engine) === i ? i : -1).filter((i) => i >= 0);

/** The Agents tab, or one of its add pages. */
export function agentsPane(page: Page, v: SettingsView, sub: string | undefined, _bad?: { key: SettingKey; reason: string }): { title: string; body: string } {
  const back = { href: "/settings/agents", label: t(page, "tabAgents") };
  if (sub === "new") return { title: t(page, "presetAddHeading"), body: paneHead(page, t(page, "presetAddHeading"), "", back) + `<span class="set-at" id="add"></span>` + tiles(page) };
  const combo = sub?.startsWith("new/") ? COMBOS.find((c) => c.id === sub.slice(4)) : undefined;
  if (combo) return { title: t(page, "presetAddHeading"), body: paneHead(page, t(page, "presetAddHeading"), t(page, "addStepSecond"), { href: "/settings/agents/new", label: t(page, "presetAddHeading") }) + `<span class="set-at" id="add"></span>` + addForm(page, v, combo) };
  if (sub?.startsWith("new/")) return { title: t(page, "presetAddHeading"), body: paneHead(page, t(page, "presetAddHeading"), "", back) + `<span class="set-at" id="add"></span>` + tiles(page) };
  const a = v.agents;
  const none = a.presets.length ? "" : `<p class="empty">${t(page, "agentsNone")}</p>`;
  const noDefault = a.presets.length && !a.presets.some((p) => presetId(p) === a.household) ? `<p class="note strong">${t(page, "agentsNoHousehold")}</p>` : "";
  // The first setup of each engine holds the anchor a missing program's warning links to.
  const firsts = new Set(ENGINES_SEEN(a.presets));
  const rows = a.presets.map((p, i) => setupRow(page, v, p, i, firsts.has(i))).join("");
  return { title: t(page, "tabAgents"), body: `<span class="set-at" id="agents-top"></span>${noDefault}${none}${householdMachine(page, v)}<ul class="setups">${rows}</ul>` +
    `<a class="add-row" href="/settings/agents/new">${t(page, "presetAddHeading")}</a>` };
}
