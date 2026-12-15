import { listed } from "../../chat/posts.ts";
import { DEFAULT_MODEL, DEFAULT_ROOM, ENGINE_NAMES, KEY_ENDPOINTS, linesOf, modelsOf, effortsOf, PAYS, PLAN_LINES, PLAN_PROVIDER, presetId, presetName, roomOf, usesOf, type Engine, type Preset } from "../../engines/presets.ts";
import { line, type LineKey } from "../../text/catalog.ts";
import { confirm, esc, t, type Page } from "../html.ts";
import type { SettingKey } from "../../settings/settings.ts";
import { numberInput } from "./fields.ts";
import { paneHead } from "./shell.ts";
import type { SettingsView } from "./view.ts";

// The Agent presets tab (EN03 EN04 EN07 EN23 EN25 EN26 EN27 IH16): a card per preset with its engine, model, effort, who
// pays and who uses it, each changed in place; the rest of it under one fold; whether it is the household default, or the
// press that makes it so; and the prices at the foot. Adding a preset is two pages: four combinations of engine and
// payment, then a form that asks only what that combination needs, with the rest implied and posted as hidden fields.

/** The four combinations an engine and its payment make, as the add flow's addresses name them; a pair PAYS refuses is not one. */
export const COMBOS = (Object.entries(PAYS) as [Engine, readonly ("plan" | "key")[]][]).flatMap(([engine, pays]) => pays.map((p) => ({ engine, pays: p, id: `${engine}-${p}` })));
export const comboOf = (engine: string, pays: string) => COMBOS.find((c) => c.engine === engine && c.pays === pays)?.id ?? "";

const TILES: Record<string, [LineKey, LineKey]> = {
  "claude-code-plan": ["tileClaudePlan", "tileClaudePlanLine"], "codex-plan": ["tileCodexPlan", "tileCodexPlanLine"],
  "codex-key": ["tileCodexKey", "tileCodexKeyLine"], "opencode-key": ["tileOpenCodeKey", "tileOpenCodeKeyLine"],
};

/** Claude Code's models by their short names, each always the newest of its name; the first is recommended (EN06). */
export const CLAUDE_MODELS = ["opus", "fable", "sonnet", "haiku"] as const;
const CLAUDE_MODEL_NAMES: Record<string, LineKey> = { opus: "modelOpus", fable: "modelFable", sonnet: "modelSonnet", haiku: "modelHaiku" };
const PLAN_NAMES: Partial<Record<Engine, LineKey>> = { "claude-code": "planClaude", codex: "planChatGPT" };

/** The effort a new setup starts on before its engine listed any (EN25): OpenCode's own default, else medium, which both plan engines take. */
const START_EFFORT: Record<Engine, string> = { "claude-code": "medium", codex: "medium", opencode: "default" };

const modelWords = (page: Page, model: string) => CLAUDE_MODEL_NAMES[model] ? t(page, CLAUDE_MODEL_NAMES[model]!) : esc(model);
const effortWords = (page: Page, effort: string) => effort === "default" ? t(page, "effortEngineDefault") : esc(effort);
const providerWords = (provider: string) => provider === "openrouter" ? "OpenRouter" : provider === "openai" ? "OpenAI" : provider.charAt(0).toUpperCase() + provider.slice(1);

/** The name Add a preset gives a preset when the person leaves Name empty (EN23). */
export function generatedName(p: { engine: string; pays: string; model: string; provider: string }): string {
  const model = CLAUDE_MODEL_NAMES[p.model] ? line(CLAUDE_MODEL_NAMES[p.model]!) : p.model;
  if (p.pays === "plan") return p.engine === "claude-code" ? line("nameClaudePlan", { model }) : line("nameCodexPlan", { model });
  return line("nameKey", { model, provider: providerWords(p.provider) });
}

/** Who uses a preset: who follows it as the household's, who has it set, whose chats fall back to it, how many chats run on it. */
function usedBy(page: Page, v: SettingsView, p: Preset): string {
  const id = presetId(p);
  const a = v.agents;
  const people = v.people ?? [];
  const own = (person: number) => a.people[String(person)]?.preset;
  const follow = a.household === id ? people.filter((x) => !own(x.id) || !a.presets.some((q) => presetId(q) === own(x.id))).map((x) => x.name) : [];
  const set = people.filter((x) => own(x.id) === id).map((x) => x.name);
  const fallback = people.filter((x) => a.people[String(x.id)]?.fallback === id).map((x) => x.name);
  const chats = people.reduce((n, x) => n + (x.chats ?? []).filter((c) => c.preset === id).length, 0);
  const parts = [
    follow.length ? t(page, follow.length === 1 ? "usersFollowOne" : "usersFollowMany", { names: listed(follow) }) : "",
    set.length ? t(page, "usersSetFor", { names: listed(set) }) : "",
    fallback.length ? t(page, fallback.length === 1 ? "usersSwitchToOne" : "usersSwitchTo", { names: listed(fallback) }) : "",
    chats ? (chats === 1 ? t(page, "usersChatsOne") : t(page, "usersChatsMany", { n: chats })) : "",
  ].filter(Boolean);
  return parts.length ? parts.join(". ") : t(page, "usersNone");
}

/** Whether a key setup's key holds a value; undefined when the secret store could not be read. */
const keySet = (v: SettingsView, key: string | undefined) => key === undefined ? false : v.panes?.keysSet === undefined ? undefined : Boolean(v.panes.keysSet[key]);

/** Problems that need a person, by setup: an engine missing or failing on a machine, or a key with no value. */
function problems(v: SettingsView, p: Preset): number {
  return (v.panes?.engineProblems?.[p.engine] ?? 0) + (p.pays === "key" && keySet(v, p.key) === false ? 1 : 0);
}

/** Whether the tab waits on a person: no preset, none for the household, or one that cannot run. */
export const agentsNeed = (v: SettingsView): boolean =>
  !v.agents.presets.some((p) => presetId(p) === v.agents.household) || v.agents.presets.some((p) => problems(v, p) > 0);

const hiddenOf = (v: SettingsView) => `<input type="hidden" name="version" value="${esc(v.version)}">` +
  (v.people ?? []).map((p) => `<input type="hidden" name="person-label-${p.id}" value="${esc(p.name)}">`).join("") +
  v.agents.presets.map((p) => `<input type="hidden" name="setup-label-${esc(presetId(p))}" value="${esc(presetName(p))}">`).join("");

const field = (id: string, label: string, control: string, hint = "") => `<div class="f"><label for="${id}">${label}</label>${control}${hint ? `<p class="hint">${hint}</p>` : ""}</div>`;
const PLAN_LINE_LABELS = { background: "planLineBackground", notice: "planLineNotice", hold: "planLineHold" } as const;

/** The stored keys a key setup may pay with: the one named like the provider first (F7). */
function keyChoices(v: SettingsView, provider: string, chosen?: string): string[] {
  const names = Object.keys(v.panes?.keysSet ?? {});
  const all = [...new Set([provider, ...names, ...(chosen ? [chosen] : [])])];
  return all.filter((k) => k === provider || names.includes(k) || k === chosen);
}

/** A preset's model: Claude's by name, any other typed with the models known here offered (EN26). */
function modelControl(page: Page, v: SettingsView, p: Preset, id: string): string {
  if (p.engine === "claude-code") return `<select id="${id}" name="model">${[...new Set([...CLAUDE_MODELS, p.model])].map((m) => `<option value="${esc(m)}"${m === p.model ? " selected" : ""}>${modelWords(page, m)}</option>`).join("")}</select>`;
  return `<input id="${id}" name="model" value="${esc(p.model)}" list="${id}-list" autocomplete="off" autocapitalize="off" spellcheck="false"><datalist id="${id}-list">${modelChoices(v, p.engine, p.pays, p.provider).map((m) => `<option value="${esc(m)}">`).join("")}</datalist>`;
}

const listedEfforts = (v: SettingsView, engine: Engine) => (v.efforts ?? []).filter((e) => e.engine === engine).map((e) => e.effort);
const effortSelect = (page: Page, id: string, efforts: string[], now: string) =>
  `<select id="${id}" name="effort">${efforts.map((e) => `<option value="${esc(e)}"${e === now ? " selected" : ""}>${effortWords(page, e)}</option>`).join("")}</select>`;

const row = (label: string, value: string, id?: string) => `<div class="at-row">${id ? `<label for="${id}">${label}</label>` : `<span class="at-l">${label}</span>`}<div class="at-v">${value}</div></div>`;

/** A preset's card as one form, saved by one press (`/presets/edit`): what it is, then the rest of it under one fold (EN04). */
function editForm(page: Page, v: SettingsView, p: Preset, i: number): string {
  const id = presetId(p);
  const own = (k: string) => `${k}-${i}`;
  const unset = p.pays === "key" && keySet(v, p.key) === false;
  // The sign-in itself, with its link and its pasted code, has one home: the provider's page (LG10).
  const pays = p.pays === "plan" ? `${t(page, PLAN_NAMES[p.engine] ?? "payPlan")} <a href="/providers/${esc(p.engine)}">${t(page, "readySignIns")}</a>`
    : `${t(page, "keyOfProvider", { provider: providerWords(p.provider) })}${unset ? ` <span class="at-need"><span class="ring" aria-hidden="true"></span>${t(page, "readyKeyNotSet")}</span> <a href="/settings/keys#secret-keys-${esc((p.key ?? "").replace(/[^a-zA-Z0-9-]/g, "-"))}">${t(page, "readyKeyAdd")}</a>` : ""}`;
  const price = v.agents.prices.filter((x) => x.model === p.model).sort((a, b) => b.from.localeCompare(a.from))[0];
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
    row(t(page, "presetEffort"), effortSelect(page, own("effort"), effortsOf(p.engine, listedEfforts(v, p.engine), p.effort), p.effort), own("effort")) +
    row(t(page, "presetPays"), pays) +
    (p.pays === "key" ? row(t(page, "presetPrice"), `${price ? t(page, "setupPrice", { input: money(price.input), output: money(price.output) }) : t(page, "setupNoPrice")} <a href="#prices">${t(page, "pricesHeading")}</a>`) : "") +
    row(t(page, "presetUsedBy"), usedBy(page, v, p)) +
    `<details class="more" data-opens="setup-${esc(id)}"><summary>${t(page, "detailsOpen")}</summary><div class="more-body">` +
    field(own("description"), t(page, "presetDescription"), `<input id="${own("description")}" name="description" value="${esc(p.description ?? "")}" placeholder="${esc(generatedName(p))}">`, t(page, "nameHint")) +
    keys + models +
    field(own("room"), t(page, "presetRoom"), numberInput(page, own("room"), "room", roomOf(p), "unitTokens", { min: 1 }), t(page, "presetRoomAboutBoard", { tokens: DEFAULT_ROOM.toLocaleString("en-US") })) +
    lines + `</div></details><div class="actions group-save"><button type="submit" formaction="/presets/edit#setup-${esc(id)}" formnovalidate>${t(page, "settingsSave")}</button></div></form>`;
}

/** Remove, at the card's foot, only when nothing uses the preset: the card's Used by says what does (EN27). */
function removePart(page: Page, v: SettingsView, p: Preset): string {
  const id = presetId(p);
  if (usesOf(v.agents, id).length || (v.people ?? []).some((x) => (x.chats ?? []).some((c) => c.preset === id))) return "";
  return `<div class="actions">${confirm(t(page, "presetRemove"), t(page, "confirmRemoveSetup", { setup: presetName(p) }),
    `<form method="post" action="/presets/remove">${hiddenOf(v)}<input type="hidden" name="preset" value="${esc(id)}"><button type="submit" formaction="/presets/remove#setup-${esc(id)}">${t(page, "presetRemove")}</button></form>`)}</div>`;
}

/** The chats that run on something else now, so a person can move them all here in one press. */
const otherChats = (v: SettingsView, id: string) => (v.people ?? []).reduce((n, x) => n + (x.chats ?? []).filter((c) => c.preset !== id).length, 0);

/**
 * The household default, in one place on every card: the card that is it says so and offers to move every other chat to
 * it; any other offers to become it, for new chats only or for every chat too, asked once in place (EN07 EN08).
 */
function household(page: Page, v: SettingsView, p: Preset): string {
  const a = v.agents;
  const id = presetId(p);
  const n = otherChats(v, id);
  const press = (key: LineKey, all: boolean, pri: boolean) => `<button type="submit"${pri ? ` class="pri"` : ` class="quiet"`} name="chats" value="${all ? "all" : "new"}" formaction="/presets/household#setup-${esc(id)}">${t(page, key, { n })}</button>`;
  const form = (buttons: string) => `<form method="post" action="/presets/household">${hiddenOf(v)}<input type="hidden" name="preset" value="${esc(id)}"><div class="actions">${buttons}</div></form>`;
  if (a.household === id) return `<span class="hd-is">${t(page, "setupBadge")}</span>` +
    (n ? confirm(t(page, "chatsSwitchAll"), t(page, "chatsSwitchConfirm", { n, setup: presetName(p) }), form(press("chatsSwitchYes", true, true))) : "");
  const people = v.people ?? [];
  const own = (x: { id: number }) => { const s = a.people[String(x.id)]?.preset; return s !== undefined && a.presets.some((q) => presetId(q) === s); };
  const others = people.filter(own).map((x) => x.name);
  const sentence = t(page, "householdChangeConfirm", { setup: presetName(p) }) + (others.length ? ` ${t(page, "householdChangeKeep", { others: listed(others) })}` : "") + (n ? ` ${t(page, "householdChangeChats", { n })}` : "");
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

/** The prices, at the foot of the tab: one row per model and date, Remove, and Add a price (LG22). */
function prices(page: Page, v: SettingsView): string {
  const a = v.agents;
  const day = (from: string) => { const d = new Date(`${from}T00:00:00Z`); return Number.isNaN(d.getTime()) ? from : new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium" }).format(d); };
  const rows = a.prices.map((p) => `<li class="line-row"><span>${p.cached === undefined ? t(page, "priceEntry", { model: p.model, input: money(p.input), output: money(p.output), from: day(p.from) })
    : t(page, "priceCachedEntry", { model: p.model, input: money(p.input), output: money(p.output), cached: money(p.cached), from: day(p.from) })}</span>` +
    confirm(t(page, "settingRemove"), t(page, "confirmRemovePrice", { model: p.model, from: day(p.from) }), `<form method="post" action="/presets/price">${hiddenOf(v)}<input type="hidden" name="remove" value="yes">` +
      `<input type="hidden" name="model" value="${esc(p.model)}"><input type="hidden" name="from" value="${esc(p.from)}"><input type="hidden" name="input" value=""><input type="hidden" name="output" value=""><button type="submit" formaction="/presets/price#prices">${t(page, "settingRemove")}</button></form>`) + `</li>`).join("");
  const models = [...new Set([...a.presets.flatMap(modelsOf), ...a.prices.map((p) => p.model)])].map((m) => `<option value="${esc(m)}">`).join("");
  const dollars = (k: string) => `<input id="price-${k}" type="number" inputmode="decimal" min="0" step="any" name="${k}" value="">`;
  const labels = { input: "priceInput", output: "priceOutput", cached: "priceCached" } as const;
  const adding = v.presetDraft?.action === "/presets/price" && v.presetDraft.fields.remove !== "yes";
  const add = `<details class="more"${adding ? " open" : ""}><summary>${t(page, "settingsAddPrice")}</summary><form method="post" action="/presets/price" class="form">${hiddenOf(v)}` +
    field("price-model", t(page, "presetModel"), `<input id="price-model" list="price-models" autocomplete="off" autocapitalize="off" spellcheck="false" name="model" value=""><datalist id="price-models">${models}</datalist>`) +
    field("price-from", t(page, "priceFrom"), `<input id="price-from" type="date" name="from" value="">`) +
    (["input", "output", "cached"] as const).map((k) => field(`price-${k}`, t(page, labels[k]), dollars(k))).join("") +
    `<div class="actions"><button type="submit" formaction="/presets/price#prices" formnovalidate>${t(page, "presetAdd")}</button></div></form></details>`;
  return `<details class="sgrp-fold" id="prices" data-opens="prices"${adding ? " open" : ""}><summary><span class="sgrp-h">${t(page, "pricesHeading")}</span></summary><div data-land="prices"><p class="hint">${t(page, "pricesAbout")}</p>` +
    (rows ? `<ul class="lines">${rows}</ul>` : `<p class="empty">${t(page, "pricesNone")}</p>`) + add + `</div></details>`;
}

/** The first page of Add a preset: the four combinations, each a link to its own form (F1 F2). */
function tiles(page: Page): string {
  return `<p class="lead">${t(page, "addStep1Lead")}</p><ul class="tiles">` + COMBOS.map((c) => {
    const [title, about] = TILES[c.id]!;
    return `<li><a class="tile" href="/settings/agents/new/${c.id}"><span class="c-t">${t(page, title)}</span><span class="c-l">${t(page, about)}</span></a></li>`;
  }).join("") + `</ul>`;
}

/** The models a preset may name here, the recommended one first: the ones used, run or priced here, then its provider's list (EN06 EN26). */
function modelChoices(v: SettingsView, engine: Engine, pays: string, provider?: string): string[] {
  if (engine === "claude-code") return [...CLAUDE_MODELS];
  const used = v.agents.presets.filter((p) => p.engine === engine && p.pays === pays).flatMap(modelsOf);
  const ran = (v.ranModels ?? []).filter((m) => m.engine === engine).map((m) => m.model);
  const priced = pays === "key" ? v.agents.prices.map((p) => p.model) : [];
  return [...new Set([...(pays === "key" ? [DEFAULT_MODEL] : []), ...used, ...ran, ...priced, ...(provider === "openrouter" ? (v.listedModels ?? []).map((m) => m.id) : [])])];
}

/** The second page of Add a preset: what the combination needs, its defaults chosen, the implied parts hidden (F3 to F11). */
function addForm(page: Page, v: SettingsView, combo: { engine: Engine; pays: "plan" | "key"; id: string }): string {
  const { engine, pays } = combo;
  const engineName = line(ENGINE_NAMES[engine]);
  const models = modelChoices(v, engine, pays);
  const recommended = models[0];
  const modelSelect = models.length
    ? `<select id="model" name="model" data-name-part>${models.map((m, i) => `<option value="${esc(m)}" data-words="${modelWords(page, m)}"${i === 0 ? " selected" : ""}>${i === 0 ? t(page, "modelRecommended", { model: "\u0001" }).replace("\u0001", modelWords(page, m)) : modelWords(page, m)}</option>`).join("")}<option value="">${t(page, "modelOther")}</option></select>` : "";
  // Another model is typed; with no script the field is always there, and a typed name wins over the list.
  const other = `<div class="sub" ${models.length ? `data-when="model="` : ""}><label for="model-other">${t(page, "modelOtherLabel")}</label><input id="model-other" list="model-others" name="${models.length ? "model-other" : "model"}" autocomplete="off" autocapitalize="off" spellcheck="false" value="" placeholder="${t(page, "modelOtherPlaceholder", { engine: engineName })}" data-name-part><datalist id="model-others">${pays === "key" ? (v.listedModels ?? []).map((m) => `<option value="${esc(m.id)}">`).join("") : ""}</datalist><p class="hint">${t(page, "modelOtherChecked", { engine: engineName })}</p></div>`;
  const providers = pays === "key" ? [...new Set([...(engine === "opencode" ? ["openrouter"] : Object.keys(KEY_ENDPOINTS)), ...v.agents.presets.filter((p) => p.engine === engine && p.pays === "key").map((p) => p.provider)])] : [];
  const provider = pays === "plan" ? `<input type="hidden" name="provider" value="${esc(PLAN_PROVIDER[engine] ?? "")}">`
    : field("provider", t(page, "presetProvider"), `<select id="provider" name="provider" data-name-part>${providers.map((p) => `<option value="${esc(p)}">${esc(providerWords(p))}</option>`).join("")}</select>`, t(page, "providerHint"));
  const efforts = effortsOf(engine, listedEfforts(v, engine));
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
  const name = generatedName({ engine, pays, model: recommended ?? "", provider: providers[0] ?? PLAN_PROVIDER[engine] ?? "" });
  const [title] = TILES[combo.id]!;
  return `<div class="chosen"><div><span class="soft">${t(page, "addStepFirst")}</span><p class="c-t">${t(page, title)}</p></div><a class="btn" href="/settings/agents/new">${t(page, "addChange")}</a></div>` +
    `<form method="post" action="/presets/add" class="form" data-add>${hiddenOf(v)}<input type="hidden" name="from-add" value="yes"><input type="hidden" name="engine" value="${engine}"><input type="hidden" name="pays" value="${pays}">${provider}` +
    `<div class="f">${models.length ? `<label for="model">${t(page, "presetModel")}</label>${modelSelect}` : `<span class="f-l">${t(page, "presetModel")}</span>`}${other}</div>` +
    effort + key +
    field("description", t(page, "presetDescription"), `<input id="description" name="description" value="" placeholder="${esc(name)}" data-name="${esc(generatedName({ engine, pays, model: "\u0001", provider: "\u0002" }).replace("\u0001", "{model}").replace("\u0002", "{provider}"))}">`, t(page, "nameHintAdd")) +
    offered +
    `<details class="more"><summary>${t(page, "addDetails")}</summary><div class="more-body">` +
    field("room", t(page, "presetRoom"), numberInput(page, "room", "room", DEFAULT_ROOM, "unitTokens", { min: 1 }), t(page, "presetRoomAboutBoard", { tokens: DEFAULT_ROOM.toLocaleString("en-US") })) +
    lines + `</div></details>` +
    `<div class="actions add-bar"><button type="submit" class="pri" formaction="/presets/add" formnovalidate>${t(page, "addSetupButton")}</button><a class="btn quiet" href="/settings/agents">${t(page, "addCancel")}</a></div></form>`;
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
  return { title: t(page, "tabAgents"), body: `<span class="set-at" id="agents-top"></span>${noDefault}${none}<ul class="setups">${rows}</ul>` +
    `<a class="add-row" href="/settings/agents/new">${t(page, "presetAddHeading")}</a>${prices(page, v)}` };
}
