import { unitOf } from "../units.ts";
import { listed } from "../../chat/posts.ts";
import { compactionText, DEFAULT_MODEL, DEFAULT_ROOM, ENGINE_NAMES, KEY_ENDPOINTS, linesOf, modelsOf, PLAN_LINES, PLAN_PROVIDER, presetId, roomOf, type Engine, type Preset } from "../../engines/presets.ts";
import { oldestTried } from "../../engines/programs.ts";
import { line, type LineKey } from "../../text/catalog.ts";
import type { Offer } from "../engine-install.ts";
import { time, type Page } from "../html.ts";
import {
  CLAUDE_MODEL_NAMES, CLAUDE_MODELS, COMBOS, effortsFor, madeByOf, generatedName, hiddenFields, nameForm, priceFor, pricePair, typedName, householdAsk, keyChoices, keySet, known, modelChoices, modelsByMaker, otherChats,
  PLAN_LINE_LABELS, PLAN_NAMES, providerWords, removeWords, START_EFFORT, TILES, usedByOf,
} from "../settings/agents.ts";
import type { SettingsView } from "../settings/view.ts";
import { link, ln, press } from "./parts.ts";
import { compactionModes } from "./settings.ts";
import type { Action, AgentsView, EngineOffer, Form, Input, PresetRow } from "./types.ts";

// Settings' Agents tab as data (EN03 EN04 EN07 EN08 EN23 EN25 EN26 EN27 IH16): the same cards with the same presses and
// fields, each preset's values beside its words, and Add a preset's four combinations with the form each add page shows.

type Choices = { value: string; label: string }[];

const modelWords = (m: string) => CLAUDE_MODEL_NAMES[m] ? line(CLAUDE_MODEL_NAMES[m]!) : m;
const effortWords = (e: string) => e === "default" ? line("effortEngineDefault") : e;
const efforts = (list: string[]): Choices => list.map((e) => ({ value: e, label: effortWords(e) }));

/**
 * A model's choices as the page offers them: Claude's by name, a listed model by its own name, the recommended one
 * marked; for Codex, Other model last, which a typed name stands in for.
 */
function modelList(v: SettingsView, p: { engine: Engine; pays: string; provider?: string }, now: string | undefined, recommended?: string, other = false): Choices {
  const words = (m: string) => known(v, { ...p, model: m })?.name ?? modelWords(m);
  const loose = [...new Set([...modelChoices(v, p.engine, p.pays), ...(now ? [now] : [])])];
  return [...loose.map((m) => ({ value: m, label: m === recommended ? line("modelRecommended", { model: words(m) }) : words(m) })),
    ...(p.provider === "openrouter" ? modelsByMaker(v, loose) : []).flatMap(({ maker, models }) => models.map((m) => ({ value: m.id, label: words(m.id), ...(maker ? { group: maker } : {}) }))),
    ...(other ? [{ value: "", label: line("modelOther") }] : [])];
}

const number = (page: Page, name: string, label: string, value: string | number, unit: LineKey, min?: number, max?: number, help?: string): Input =>
  ({ id: name, name, label, kind: "number", value: [String(value)], ...unitOf(page, unit), ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }), ...(help ? { help } : {}) });

/** A model's price in one line, for a preset paid by key; none where nobody lists one. */
const priced = (page: Page, v: SettingsView, p: { provider?: string; model: string }): { price?: string } => { const price = priceFor(v, p); return price ? { price: ln(page, "setupPrice", pricePair(price)) } : {}; };

/** A Claude Code preset's models, the ones chats may switch to, as boxes. */
const modelsInput = (page: Page, offered: readonly string[]): Input => ({
  id: "models", name: "models", label: ln(page, "presetModels"), kind: "checks", value: [...offered],
  choices: [...new Set([...CLAUDE_MODELS, ...offered])].map((m) => ({ value: m, label: modelWords(m) })),
});

const planLines = (page: Page, l: Record<"background" | "notice" | "hold", number>): Input[] =>
  (["background", "notice", "hold"] as const).map((k) => number(page, k, ln(page, PLAN_LINE_LABELS[k]), l[k], "unitPlanPercent", 1, 100));

const roomInput = (page: Page, value: number) => number(page, "room", ln(page, "presetRoom"), value, "unitTokens", 1, undefined, ln(page, "presetRoomAboutBoard", { tokens: DEFAULT_ROOM.toLocaleString("en-US") }));

/** A preset's card as one form, saved by Save: model, effort and name, then the rest under More (EN04). */
function editForm(page: Page, v: SettingsView, p: Preset): { form: Form; more: string[] } {
  const id = presetId(p);
  const inputs: Input[] = [
    { id: "model", name: "model", label: ln(page, "presetModel"), kind: "choice", value: [p.model], choices: modelList(v, p, p.model, undefined, p.engine === "codex") },
    // The card names the typed model by its choice, Other model, as the page shows it.
    ...(p.engine === "codex" ? [{ id: "model-other", name: "model-other", label: ln(page, "modelOther"), kind: "text" as const, value: [""], placeholder: ln(page, "modelOtherPlaceholder", { engine: line(ENGINE_NAMES[p.engine]) }) }] : []),
    { id: "effort", name: "effort", label: ln(page, "presetEffort"), kind: "choice", value: [p.effort], choices: efforts(effortsFor(v, p, p.effort)) },
    { id: "description", name: "description", label: ln(page, "presetDescription"), kind: "text", value: [typedName(p, known(v, p)?.name)], placeholder: generatedName(p, known(v, p)?.name), naming: { form: nameForm(p) }, help: ln(page, "nameHint") },
    ...(p.pays === "key" ? [{ id: "key", name: "key", label: ln(page, "presetKey"), kind: "choice" as const, value: [p.key ?? ""], choices: keyChoices(v, p.provider, p.key).map((k) => ({ value: k, label: k })) }] : []),
    ...(p.engine === "claude-code" ? [modelsInput(page, modelsOf(p))] : []),
    { id: "compaction", name: "compaction", label: ln(page, "settingCompaction"), kind: "modes", value: [p.compaction ?? ""],
      modes: [{ value: "", label: ln(page, "settingEmptyDefault") }, ...compactionModes(page)], help: ln(page, "presetCompactionAbout", { value: compactionText(v.settings.compaction) }),
      tip: ln(page, "chatCompactionTip"), resolved: compactionText(v.settings.compaction) },
    roomInput(page, roomOf(p)),
    ...(p.pays === "plan" ? planLines(page, linesOf(p)) : []),
  ];
  // The boxes post an empty marker first, so a card that offers no model still says so.
  const marker = p.engine === "claude-code" ? { models: "" } : {};
  return {
    form: { id: `preset:${id}`, title: p.description ?? generatedName(p), inputs, submit: press("save", ln(page, "settingsSave"), "/presets/edit", { ...hiddenFields(v), preset: id, ...marker }) },
    more: inputs.map((i) => i.name).filter((n) => !["model", "model-other", "effort", "description"].includes(n)),
  };
}

/** One machine's offer, its Install, then its question and yes once Install was pressed (IH16). */
function offerOf(page: Page, o: Offer): EngineOffer {
  const slots = { program: line(ENGINE_NAMES[o.engine]), machine: o.name, version: oldestTried(o.engine) };
  const key = o.what ?? (o.state === "unknown" ? "engineInstallUnknown" : o.state === "asked" ? "engineInstallWaiting" : "engineInstallRunning");
  const at = (answer: string, label: string, style: Action["style"] = "default") => press(answer === "preview" ? "install" : answer, label, "/engine-install", { machine: o.machine, engine: o.engine, answer }, style);
  const controls = o.state !== "missing" ? [] : o.asked ? [at("yes", ln(page, "engineInstallYes"), "primary"), at("no", ln(page, "engineInstallNo"), "quiet")] : [at("preview", ln(page, "engineInstallButton"))];
  return { id: `${o.engine}:${o.machine}`, machine: o.machine, name: o.name, line: ln(page, key, slots), state: o.state, ...(o.asked ? { ask: ln(page, "engineInstallConfirm", slots) } : {}), controls };
}

function presetOf(page: Page, v: SettingsView, p: Preset, offers: Offer[]): PresetRow {
  const id = presetId(p);
  const a = v.agents;
  const u = usedByOf(v, p);
  const n = otherChats(v, id);
  const fields = { ...hiddenFields(v), preset: id };
  const at = (chats: "all" | "new", label: string, style: Action["style"]) => press(chats === "all" ? "all" : "new", label, "/presets/household", { ...fields, chats }, style);
  const household: PresetRow["household"] = a.household === id
    ? { is: true, line: ln(page, "setupBadge"), ...(n ? { ask: ln(page, "chatsSwitchConfirm", { n, setup: p.description ?? generatedName(p) }) } : {}), controls: n ? [at("all", ln(page, "chatsSwitchYes", { n }), "primary")] : [] }
    : { is: false, line: ln(page, "setupMakeHousehold"), ask: householdAsk(v, p),
      controls: n ? [at("all", ln(page, "chatsSwitchToo"), "primary"), at("new", ln(page, "chatsNewOnly"), "default")] : [at("new", ln(page, "setupMakeHousehold"), "primary")] };
  const words = removeWords(v, p);
  const by = madeByOf(v, p);
  const unset = p.pays === "key" && keySet(v, p.key) === false;
  const shown = offers.map((o) => offerOf(page, o));
  const { form, more } = editForm(page, v, p);
  const price = p.pays === "key" ? priceFor(v, p) : undefined;
  return {
    id, name: p.description ?? generatedName(p), engine: p.engine, engineLine: ln(page, ENGINE_NAMES[p.engine]), pays: p.pays,
    paysLine: p.pays === "plan" ? ln(page, PLAN_NAMES[p.engine] ?? "payPlan") : ln(page, "keyOfProvider", { provider: providerWords(p.provider) }),
    provider: p.provider, model: p.model, effort: p.effort, ...(price ? { price: { line: ln(page, "setupPriceShort", pricePair(price)), input: price.input, output: price.output } } : {}), ...(p.compaction !== undefined ? { compaction: p.compaction } : {}),
    ...(p.madeBy !== undefined ? { madeBy: Number(p.madeBy) } : {}), ...(p.madeAt !== undefined ? { madeAt: p.madeAt } : {}), form, more,
    efforts: [...new Set([...modelChoices(v, p.engine, p.pays), p.model, ...(p.provider === "openrouter" ? v.listedModels ?? [] : []).map((m) => m.id)])].map((m) => ({ model: m, choices: efforts(effortsFor(v, { ...p, model: m }, m === p.model ? p.effort : undefined)), ...(p.pays === "key" ? priced(page, v, { ...p, model: m }) : {}) })),
    usedBy: {
      people: [...u.defaults.map((x) => ({ id: Number(x.id), name: x.name, role: "default" as const })), ...u.fallback.map((x) => ({ id: Number(x.id), name: x.name, role: "fallback" as const }))],
      chats: u.chats,
      lines: [
        ...(u.defaults.length ? [{ id: "default", label: ln(page, "presetDefaultFor"), value: listed(u.defaults.map((x) => x.name)) }] : []),
        ...(u.fallback.length ? [{ id: "fallback", label: ln(page, "presetFallbackFor"), value: listed(u.fallback.map((x) => x.name)) }] : []),
        { id: "chats", label: ln(page, "presetChats"), value: String(u.chats), number: u.chats },
        ...(by ? [{ id: "made-by", label: ln(page, "presetMadeBy"), value: by }] : []),
        ...(p.madeAt ? [{ id: "made", label: ln(page, "presetMade"), value: time(page, new Date(p.madeAt)), at: p.madeAt }] : []),
      ],
    },
    household,
    remove: { line: words, control: press("remove", ln(page, "presetRemove"), "/presets/remove", fields, "danger", { confirm: words }) },
    problems: [...shown.filter((o) => o.state === "missing").map((o) => o.line), ...(unset ? [ln(page, "readyKeyNotSet")] : [])],
    offers: shown,
    links: [
      ...(p.pays === "plan" ? [link("sign-ins", ln(page, "readySignIns"), `/providers/${p.engine}`, true)] : []),
      ...(unset ? [link("key", ln(page, "readyKeyAdd"), `/settings/keys#secret-keys-${(p.key ?? "").replace(/[^a-zA-Z0-9-]/g, "-")}`, true)] : []),
    ],
  };
}

/** Add a preset's form for one combination: what it needs, its defaults chosen, the implied parts sent as they are (F3 to F11). */
function addForm(page: Page, v: SettingsView, combo: { engine: Engine; pays: "plan" | "key"; id: string }): Form {
  const { engine, pays } = combo;
  const engineName = line(ENGINE_NAMES[engine]);
  const models = modelChoices(v, engine, pays);
  const recommended = models[0];
  const maker = engine === "opencode" ? "openrouter" : PLAN_PROVIDER[engine];
  const providers = pays === "key" ? [...new Set([...(engine === "opencode" ? ["openrouter"] : Object.keys(KEY_ENDPOINTS)), ...v.agents.presets.filter((p) => p.engine === engine && p.pays === "key").map((p) => p.provider)])] : [];
  const list = efforts(effortsFor(v, { engine, provider: maker, model: recommended ?? "" }));
  const start = list.some((e) => e.value === START_EFFORT[engine]) ? START_EFFORT[engine] : list[0]!.value;
  const stored = keyChoices(v, providers[0] ?? "openrouter").filter((k) => v.panes?.keysSet?.[k] !== undefined);
  const inputs: Input[] = [
    ...(pays === "key" ? [{ id: "provider", name: "provider", label: ln(page, "presetProvider"), kind: "choice" as const, value: [providers[0] ?? ""], choices: providers.map((p) => ({ value: p, label: providerWords(p) })), help: ln(page, "providerHint") }] : []),
    ...(models.length ? [{ id: "model", name: "model", label: ln(page, "presetModel"), kind: "choice" as const, value: [recommended ?? ""], choices: modelList(v, { engine, pays, provider: maker }, recommended, recommended, true) }] : []),
    // Another model is typed; with no list it is the model itself.
    { id: "model-other", name: models.length ? "model-other" : "model", label: ln(page, "modelOtherLabel"), kind: "text", value: [""], placeholder: ln(page, "modelOtherPlaceholder", { engine: engineName }), help: ln(page, "modelOtherChecked", { engine: engineName }) },
    { id: "effort", name: "effort", label: ln(page, "presetEffort"), kind: "choice", value: [start], choices: list,
      help: ln(page, engine === "opencode" ? "effortHintDefault" : pays === "plan" ? "effortHintPlan" : "effortHintKey", { engine: engineName }) },
    ...(pays === "key" ? [
      { id: "key", name: "key", label: ln(page, "presetKey"), kind: "choice" as const, value: [stored[0] ?? ""],
        choices: [...stored.map((k) => ({ value: k, label: v.panes?.keysSet?.[k] ? ln(page, "keyStored", { key: k, date: v.panes.keysSet[k]!.toISOString().slice(0, 10) }) : ln(page, "keyStoredNotSet", { key: k }) })),
          { value: "", label: ln(page, "keyPasteNew") }] },
      { id: "key-value", name: "key-value", label: ln(page, "keyPasteLabel"), kind: "secret" as const, value: [""], placeholder: ln(page, "keyPastePlaceholder"), help: ln(page, "keyPasteHint") },
    ] : []),
    { id: "description", name: "description", label: ln(page, "presetDescription"), kind: "text", value: [""],
      placeholder: generatedName({ engine, pays, model: recommended ?? "", provider: providers[0] ?? PLAN_PROVIDER[engine] ?? "" }, known(v, { provider: maker, model: recommended ?? "" })?.name), help: ln(page, "nameHintAdd"),
      naming: { form: nameForm({ engine, pays }), ...(recommended ? { recommended: { value: recommended, label: known(v, { provider: maker, model: recommended })?.name ?? modelWords(recommended) } } : {}) } },
    ...(engine === "claude-code" ? [modelsInput(page, CLAUDE_MODELS)] : []),
    roomInput(page, DEFAULT_ROOM),
    ...(pays === "plan" ? planLines(page, PLAN_LINES) : []),
  ];
  return {
    id: `add:${combo.id}`, title: ln(page, TILES[combo.id]![0]), about: ln(page, "addStepSecond"), inputs,
    submit: press("add", ln(page, "addSetupButton"), "/presets/add", {
      ...hiddenFields(v), "from-add": "yes", engine, pays, ...(pays === "plan" ? { provider: PLAN_PROVIDER[engine] ?? "" } : {}), ...(engine === "claude-code" ? { models: "" } : {}),
    }, "primary"),
  };
}

/** The efforts each model Add offers takes, as the web page's model options carry them (EN25). */
function addEfforts(page: Page, v: SettingsView, combo: { engine: Engine; pays: "plan" | "key" }) {
  const maker = combo.engine === "opencode" ? "openrouter" : PLAN_PROVIDER[combo.engine];
  return [...new Set([...modelChoices(v, combo.engine, combo.pays), ...(maker === "openrouter" ? v.listedModels ?? [] : []).map((m) => m.id)])].map((m) => ({ model: m, choices: efforts(effortsFor(v, { engine: combo.engine, provider: maker, model: m })), ...(combo.pays === "key" ? priced(page, v, { provider: maker, model: m }) : {}) }));
}

/** The household's default machine, chosen by name, where the household has more than one (CH06). */
function machineForm(page: Page, v: SettingsView): Form | undefined {
  const machines = v.machines ?? [];
  const chosen = v.agents.householdMachine ?? machines[0]?.machine;
  if (machines.length < 2 && (!chosen || machines.some((m) => m.machine === chosen))) return undefined;
  const choices = machines.map((m, i) => ({ value: m.machine, label: i === 0 ? ln(page, "personMachineMainNamed", { machine: m.name }) : m.name }));
  if (chosen && !machines.some((m) => m.machine === chosen)) choices.push({ value: chosen, label: chosen });
  return {
    id: "household-machine", title: ln(page, "householdMachineLabel"),
    inputs: [{ id: "machine", name: "machine", label: ln(page, "householdMachineLabel"), kind: "choice", value: chosen ? [chosen] : [], choices, help: ln(page, "householdMachineAbout") }],
    submit: press("save", ln(page, "settingsSave"), "/presets/machine", hiddenFields(v)), apply: true, version: v.version,
  };
}

export function agentsView(page: Page, v: SettingsView, offers: Partial<Record<Engine, Offer[]>>, landed?: string): AgentsView {
  const a = v.agents;
  return {
    type: "agents", path: "/settings/agents", title: ln(page, "tabAgents"), zoneLine: ln(page, "timesAre", { zone: page.zone }), complete: true, version: v.version,
    ...(a.presets.length ? {} : { empty: ln(page, "agentsNone") }),
    ...(a.presets.length && !a.presets.some((p) => presetId(p) === a.household) ? { noHousehold: ln(page, "agentsNoHousehold") } : {}),
    presets: a.presets.map((p) => presetOf(page, v, p, offers[p.engine] ?? [])),
    ...(machineForm(page, v) ? { machine: machineForm(page, v)! } : {}),
    add: {
      title: ln(page, "presetAddHeading"), lead: ln(page, "addStep1Lead"),
      combos: COMBOS.map((c) => ({ id: c.id, engine: c.engine, pays: c.pays, label: ln(page, TILES[c.id]![0]), line: ln(page, TILES[c.id]![1]), form: addForm(page, v, c), efforts: addEfforts(page, v, c) })),
    },
    ...(landed && a.presets.some((p) => presetId(p) === landed) ? { landed } : {}),
  };
}
