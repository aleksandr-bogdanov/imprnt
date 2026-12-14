import { listed } from "../../chat/posts.ts";
import { DEFAULT_MODEL, DEFAULT_ROOM, ENGINE_NAMES, KEY_ENDPOINTS, linesOf, modelsOf, PAYS, PLAN_LINES, PLAN_PROVIDER, presetId, presetName, roomOf, usesOf, type Engine, type Preset } from "../../engines/presets.ts";
import { line, type LineKey } from "../../text/catalog.ts";
import { confirm, esc, t, type Page } from "../html.ts";
import type { SettingKey } from "../../settings/settings.ts";
import { numberInput, switchControl } from "./fields.ts";
import { paneHead } from "./shell.ts";
import type { SettingsView } from "./view.ts";

// The Agents tab (EN03 EN04 EN07 EN23 EN25 EN26 EN27 IH16): one row per setup with what it is, who uses it and whether
// it is ready on each machine, its details and Remove under one disclosure, Make household default on every other row,
// and the prices at the foot. Adding a setup is two pages: four combinations of engine and payment, then a form that
// asks only what that combination needs, with the rest implied and posted as hidden fields.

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

/** The name Add a setup gives a setup when the person leaves Name empty (EN23). */
export function generatedName(p: { engine: string; pays: string; model: string; provider: string }): string {
  const model = CLAUDE_MODEL_NAMES[p.model] ? line(CLAUDE_MODEL_NAMES[p.model]!) : p.model;
  if (p.pays === "plan") return p.engine === "claude-code" ? line("nameClaudePlan", { model }) : line("nameCodexPlan", { model });
  return line("nameKey", { model, provider: providerWords(p.provider) });
}

/** One sentence that says what a setup is: engine and model, how it pays, how hard it thinks. */
function summary(page: Page, p: Preset): string {
  const effort = effortWords(page, p.effort);
  if (p.pays === "plan") return t(page, "setupSummaryPlan", { engine: line(ENGINE_NAMES[p.engine]), model: "\u0001", plan: line(PLAN_NAMES[p.engine] ?? "payPlan"), effort: "\u0002" }).replace("\u0001", modelWords(page, p.model)).replace("\u0002", effort);
  return t(page, "setupSummaryKey", { model: "\u0001", provider: providerWords(p.provider), key: p.key ?? p.provider, effort: "\u0002" }).replace("\u0001", modelWords(page, p.model)).replace("\u0002", effort);
}

/** Who uses a setup: who follows it as the household's, who has it set, whose chats fall back to it, how many chats run on it. */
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

/** A setup's state on the household's machines (IH16), with its one fix: Install, or a link to where the key or the sign-in is. */
function readiness(page: Page, v: SettingsView, p: Preset): string {
  const engine = v.engineOffers?.[p.engine] ?? "";
  const key = p.pays === "key" && keySet(v, p.key) === false
    ? `<p class="sr-status"><span class="ring" aria-hidden="true"></span>${t(page, "readyKeyNotSet")} <a href="/settings/keys#secret-keys-${esc((p.key ?? "").replace(/[^a-zA-Z0-9-]/g, "-"))}">${t(page, "readyKeyAdd")}</a></p>` : "";
  // The sign-in itself, with its link and its pasted code, has one home: the provider's page (LG10).
  const plan = p.pays === "plan" ? `<p class="sr-status soft"><a href="/providers/${esc(p.engine)}">${t(page, "readySignIns")}</a></p>` : "";
  return engine + key + plan;
}

/** Problems that need a person, by setup: an engine missing or failing on a machine, or a key with no value. */
function problems(v: SettingsView, p: Preset): number {
  return (v.panes?.engineProblems?.[p.engine] ?? 0) + (p.pays === "key" && keySet(v, p.key) === false ? 1 : 0);
}

export function agentsStatus(page: Page, v: SettingsView): { text: string; needs: boolean } {
  const n = v.agents.presets.length;
  if (!n) return { text: t(page, "railAgentsNone"), needs: true };
  const k = v.agents.presets.filter((p) => problems(v, p) > 0).length;
  if (k) return { text: t(page, "railAgentsNeed", { n, k }), needs: true };
  if (!v.agents.household || !v.agents.presets.some((p) => presetId(p) === v.agents.household)) return { text: t(page, "railAgentsNoDefault", { n }), needs: true };
  return { text: n === 1 ? t(page, "railAgentsOne") : t(page, "railAgentsMany", { n }), needs: false };
}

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

/** The edit form under a setup's Details: everything not part of its ID (EN04), saved by one press (`/presets/edit`). */
function editForm(page: Page, v: SettingsView, p: Preset, i: number): string {
  const id = presetId(p);
  const own = (k: string) => `${k}-${i}`;
  const keys = p.pays === "key" ? field(own("key"), t(page, "presetKey"), `<select id="${own("key")}" name="key">${keyChoices(v, p.provider, p.key).map((k) => `<option value="${esc(k)}"${k === p.key ? " selected" : ""}>${esc(k)}</option>`).join("")}</select>`) : "";
  const offered = modelsOf(p);
  const models = p.engine !== "claude-code" ? "" : `<fieldset class="f"><legend>${t(page, "presetModels")}</legend><div class="checks">` +
    [...new Set([...CLAUDE_MODELS, ...offered])].map((m) => `<label><input type="checkbox" name="models" value="${esc(m)}"${offered.includes(m) ? " checked" : ""}>${modelWords(page, m)}</label>`).join("") +
    `</div><input type="hidden" name="models" value=""></fieldset>`;
  const l = linesOf(p);
  const lines = p.pays !== "plan" ? "" : `<fieldset class="f"><legend>${t(page, "detailPlanLines")}</legend><div class="plan-lines">` +
    (["background", "notice", "hold"] as const).map((k) => field(own(k), t(page, PLAN_LINE_LABELS[k]), numberInput(page, own(k), k, l[k], "unitPlanPercent", { min: 1, max: 100 }))).join("") +
    `</div><p class="hint">${t(page, "presetLinesAbout")}</p></fieldset>`;
  return `<form method="post" action="/presets/edit" class="form" data-group>${hiddenOf(v)}<input type="hidden" name="preset" value="${esc(id)}">` +
    field(own("description"), t(page, "presetDescription"), `<input id="${own("description")}" name="description" value="${esc(p.description ?? "")}" placeholder="${esc(presetName({ ...p, description: undefined }))}">`, t(page, "nameHint")) +
    keys + models +
    `<div class="f"><span class="f-l">${t(page, "presetSeesImages")}</span>${switchControl(page, own("images"), "images", p.images === true, t(page, "presetSeesImages")).replace(/value="on"/, `value="yes"`).replace(/value="off"/, `value="no"`)}</div>` +
    field(own("room"), t(page, "presetRoom"), numberInput(page, own("room"), "room", roomOf(p), "unitTokens", { min: 1 }), t(page, "presetRoomAboutBoard", { tokens: DEFAULT_ROOM.toLocaleString("en-US") })) +
    lines + `<div class="actions group-save"><button type="submit" formaction="/presets/edit#setup-${esc(id)}" formnovalidate>${t(page, "settingsSave")}</button></div></form>`;
}

/** Remove, at the foot of Details: offered only when nothing uses the setup; otherwise the line names what does (EN27). */
function removePart(page: Page, v: SettingsView, p: Preset): string {
  const id = presetId(p);
  const names = Object.fromEntries((v.people ?? []).map((x) => [String(x.id), x.name]));
  const uses = usesOf(v.agents, id, names);
  if (uses.length) return `<p class="hint">${t(page, "removeInUse", { uses: listed(uses) })}</p>`;
  return `<div class="actions">${confirm(t(page, "presetRemove"), t(page, "confirmRemoveSetup", { setup: presetName(p) }),
    `<form method="post" action="/presets/remove">${hiddenOf(v)}<input type="hidden" name="preset" value="${esc(id)}"><button type="submit" formaction="/presets/remove#setup-${esc(id)}">${t(page, "presetRemove")}</button></form>`)}</div>`;
}

/** Make household default, asked once in place, naming who moves and who keeps their own (EN07 EN08). */
function makeHousehold(page: Page, v: SettingsView, p: Preset): string {
  const a = v.agents;
  const people = v.people ?? [];
  const own = (x: { id: number }) => { const s = a.people[String(x.id)]?.preset; return s !== undefined && a.presets.some((q) => presetId(q) === s); };
  const followers = people.filter((x) => !own(x)).map((x) => x.name);
  const others = people.filter(own).map((x) => x.name);
  const sentence = (followers.length ? t(page, "householdChangeConfirm", { followers: listed(followers), setup: presetName(p) }) : t(page, "householdChangeAll", { setup: presetName(p) })) +
    (others.length ? ` ${t(page, "householdChangeKeep", { others: listed(others) })}` : "");
  return confirm(t(page, "setupMakeHousehold"), sentence,
    `<form method="post" action="/presets/household">${hiddenOf(v)}<input type="hidden" name="preset" value="${esc(presetId(p))}"><button type="submit" formaction="/presets/household#setup-${esc(presetId(p))}">${t(page, "setupMakeHousehold")}</button></form>`);
}

/** The facts of a setup that make its ID, read-only (EN03 EN04). */
function facts(page: Page, p: Preset): string {
  const rows: [LineKey, string][] = [["presetEngine", t(page, ENGINE_NAMES[p.engine])], ["presetModel", `${modelWords(page, p.model)} <span class="mono soft">${esc(p.model)}</span>`],
    ...(p.pays === "key" ? [["presetProvider", esc(providerWords(p.provider))] as [LineKey, string]] : []), ["presetEffort", effortWords(page, p.effort)],
    ["presetPays", p.pays === "plan" ? t(page, PLAN_NAMES[p.engine] ?? "payPlan") : t(page, "keyNamed", { key: p.key ?? p.provider })]];
  return `<dl class="kv">${rows.map(([k, value]) => `<div><dt>${t(page, k)}</dt><dd>${value}</dd></div>`).join("")}</dl>`;
}

function setupRow(page: Page, v: SettingsView, p: Preset, i: number, first: boolean): string {
  const id = presetId(p);
  const household = v.agents.household === id;
  const price = v.agents.prices.filter((x) => x.model === p.model).sort((a, b) => b.from.localeCompare(a.from))[0];
  const priceLine = p.pays === "key" ? `<p class="hint">${price ? t(page, "setupPrice", { input: money(price.input), output: money(price.output) }) : t(page, "setupNoPrice")} <a href="#prices">${t(page, "pricesHeading")}</a></p>` : "";
  return `<li class="setup-row" id="setup-${esc(id)}" data-land="setup-${esc(id)}">${first ? `<span class="anchor" id="engine-${p.engine}"></span>` : ""}<div class="sr-main"><div class="sr-head"><h3>${esc(presetName(p))}</h3>${household ? `<span class="pill solid">${t(page, "setupBadge")}</span>` : ""}</div>` +
    `<p class="sr-sum">${summary(page, p)}</p><p class="sr-users">${usedBy(page, v, p)}</p>${readiness(page, v, p)}</div>` +
    (household ? "" : `<div class="sr-act">${makeHousehold(page, v, p)}</div>`) +
    `<details class="sr-details" data-opens="setup-${esc(id)}"><summary>${t(page, "detailsOpen")}</summary><div class="more-body">${facts(page, p)}${priceLine}${editForm(page, v, p, i)}${removePart(page, v, p)}</div></details></li>`;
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

/** The first page of Add a setup: the four combinations, each a link to its own form (F1 F2). */
function tiles(page: Page): string {
  return `<p class="lead">${t(page, "addStep1Lead")}</p><ul class="tiles">` + COMBOS.map((c) => {
    const [title, about] = TILES[c.id]!;
    return `<li><a class="tile" href="/settings/agents/new/${c.id}"><span class="c-t">${t(page, title)}</span><span class="c-l">${t(page, about)}</span></a></li>`;
  }).join("") + `</ul>`;
}

/** The models Add a setup offers for a combination, the recommended one first (EN06). */
function modelChoices(v: SettingsView, engine: Engine, pays: string): string[] {
  if (engine === "claude-code") return [...CLAUDE_MODELS];
  const used = v.agents.presets.filter((p) => p.engine === engine && p.pays === pays).flatMap(modelsOf);
  const priced = pays === "key" ? v.agents.prices.map((p) => p.model) : [];
  return [...new Set([...(pays === "key" ? [DEFAULT_MODEL] : []), ...used, ...priced])];
}

/** The second page of Add a setup: what the combination needs, its defaults chosen, the implied parts hidden (F3 to F11). */
function addForm(page: Page, v: SettingsView, combo: { engine: Engine; pays: "plan" | "key"; id: string }): string {
  const { engine, pays } = combo;
  const engineName = line(ENGINE_NAMES[engine]);
  const models = modelChoices(v, engine, pays);
  const recommended = models[0];
  const modelSelect = models.length
    ? `<select id="model" name="model" data-name-part>${models.map((m, i) => `<option value="${esc(m)}" data-words="${modelWords(page, m)}"${i === 0 ? " selected" : ""}>${i === 0 ? t(page, "modelRecommended", { model: "\u0001" }).replace("\u0001", modelWords(page, m)) : modelWords(page, m)}</option>`).join("")}<option value="">${t(page, "modelOther")}</option></select>` : "";
  // Another model is typed; with no script the field is always there, and a typed name wins over the list.
  const other = `<div class="sub" ${models.length ? `data-when="model="` : ""}><label for="model-other">${t(page, "modelOtherLabel")}</label><input id="model-other" name="${models.length ? "model-other" : "model"}" autocomplete="off" autocapitalize="off" spellcheck="false" value="" placeholder="${t(page, "modelOtherPlaceholder", { engine: engineName })}" data-name-part><p class="hint">${t(page, "modelOtherChecked", { engine: engineName })}</p></div>`;
  const providers = pays === "key" ? [...new Set([...(engine === "opencode" ? ["openrouter"] : Object.keys(KEY_ENDPOINTS)), ...v.agents.presets.filter((p) => p.engine === engine && p.pays === "key").map((p) => p.provider)])] : [];
  const provider = pays === "plan" ? `<input type="hidden" name="provider" value="${esc(PLAN_PROVIDER[engine] ?? "")}">`
    : field("provider", t(page, "presetProvider"), `<select id="provider" name="provider" data-name-part>${providers.map((p) => `<option value="${esc(p)}">${esc(providerWords(p))}</option>`).join("")}</select>`, t(page, "providerHint"));
  // The efforts the engine listed on the household's machines are the only choices (EN25); before any list, the one it starts on.
  // Shown from least to most, as the engines' own words rise; a word not in that order comes last.
  const rank = (e: string) => { const i = ["minimal", "low", "medium", "high", "xhigh", "max"].indexOf(e); return i < 0 ? 99 : i; };
  const listed = (v.efforts ?? []).filter((e) => e.engine === engine).map((e) => e.effort).sort((a, b) => rank(a) - rank(b));
  const efforts = [...new Set([...(engine === "opencode" ? ["default"] : []), ...(listed.length ? listed : [START_EFFORT[engine]])])];
  const start = efforts.includes(START_EFFORT[engine]) ? START_EFFORT[engine] : efforts[0];
  const effort = field("effort", t(page, "presetEffort"), `<select id="effort" name="effort">${efforts.map((e) => `<option value="${esc(e)}"${e === start ? " selected" : ""}>${effortWords(page, e)}</option>`).join("")}</select>`,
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
    `<div class="f"><span class="f-l">${t(page, "presetSeesImages")}</span>${switchControl(page, "images", "images", engine === "claude-code", t(page, "presetSeesImages")).replace(/value="on"/, `value="yes"`).replace(/value="off"/, `value="no"`)}</div>` +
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
