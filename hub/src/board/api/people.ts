import { LATE_OFFERS, suggested } from "../settings/amounts.ts";
import { unitOf } from "../units.ts";
import { lineTypes, listed } from "../../chat/posts.ts";
import { councilsFields } from "../../councils/board.ts";
import { KIND_WORDS, INSTRUCTION_CHARACTERS, INSTRUCTION_KINDS } from "../../instructions/instructions.ts";
import type { PersonChats, InstructionsData } from "../../instructions/board.ts";
import { line } from "../../text/catalog.ts";
import { TOOL_PRESSES, type ToolRow } from "../../tools/board.ts";
import { DEFAULT_SEATS } from "../../councils/councils.ts";
import type { Page } from "../html.ts";
import { hiddenFields } from "../settings/agents.ts";
import { appLine, backToHousehold, planLoginWords, quietData, runsOnData, runsOnLine, type Pick } from "../settings/people.ts";
import { LIMITS, type PersonRow, type SettingsView } from "../settings/view.ts";
import { link, ln, plain, press } from "./kit.ts";
import type { Form, Input } from "./types.ts";
import type { PeopleView, PersonAddView, PersonView, PluginRowView, PluginsView, InstructionItem, ToolLogin } from "./types-accounts.ts";

// The People tab, a person's page and Add a person as data (EN07 EN08 EN32 BD49 BD60 X26 HV31 CO07 LG30 LG33 LG38 PL06):
// the same decisions as the pages (`runsOnLine`, `runsOnData`, `quietData`, `toolRowOf`, `instructionsData`), with the same
// presses and fields. Each form carries what the page's form posts hidden: the version and the people's and setups' names.

const base = (page: Page, path: string, title: string) => ({ path, title, zoneLine: ln(page, "timesAre", { zone: page.zone }) });
const choices = (picks: Pick[]) => picks.map((x) => ({ value: x.value, label: plain(x.label) }));
const picked = (picks: Pick[]) => [picks.find((x) => x.selected)?.value ?? ""];

/** The People tab as data. Undefined people: the store did not answer. */
export function peopleView(page: Page, v: SettingsView): PeopleView {
  const b = { type: "people" as const, ...base(page, "/settings/people", ln(page, "settingsGroupPeople")), addLabel: ln(page, "personAddHeading") };
  if (v.people === undefined) return { ...b, complete: false, unread: ln(page, "storeUnreadable"), people: [] };
  const labels = hiddenFields(v);
  return {
    ...b, complete: true, ...(v.people.length ? {} : { empty: ln(page, "peopleNone") }),
    people: v.people.map((p) => {
      const r = runsOnLine(page, v, p);
      const back = backToHousehold(v, p);
      const app = p.app === "discord" || p.app === "telegram" ? p.app : undefined;
      const words = plain(appLine(page, p));
      return {
        id: `person:${p.id}`, personId: Number(p.id), name: p.name, ...(app ? { app } : {}), ...(words ? { appLine: words } : {}),
        runsOn: plain(r.text), ...(r.pillWords ? { pill: plain(r.pillWords) } : {}), own: r.own, none: r.none,
        ...(r.setup ? { setup: r.setup } : {}), ...(r.machine ? { machine: r.machine } : {}),
        openChats: (p.chats ?? []).length, ...(p.zone_join ? { needs: p.zone_join } : {}),
        controls: back ? [press("household", ln(page, "personActionHousehold"), "/presets/person", { ...labels, ...back.fields }, "quiet")] : [],
      };
    }),
  };
}

const text = (id: string, label: string, value: string, more: Partial<Input> = {}): Input => ({ id, name: id, label, kind: "text", value: [value], ...more });

/** Runs on, saved together with Save (EN07 EN32): each field the page draws as a choice, the rest kept as they are. */
function runsOnOf(page: Page, v: SettingsView, p: PersonRow): PersonView["runsOn"] {
  const d = runsOnData(page, v, p);
  const kept: Record<string, string> = {};
  const inputs: Input[] = [{ id: "preset", name: "preset", label: ln(page, "personDefault"), kind: "choice", value: picked(d.setups), choices: choices(d.setups) }];
  if ("picks" in d.machine) inputs.push({ id: "machine", name: "machine", label: ln(page, "personMachine"), kind: "choice", value: picked(d.machine.picks), choices: choices(d.machine.picks) });
  else kept.machine = d.machine.kept;
  if ("picks" in d.fallback) inputs.push({ id: "fallback", name: "fallback", label: plain(d.fallback.label), kind: "choice", value: picked(d.fallback.picks), choices: choices(d.fallback.picks) });
  else kept.fallback = d.fallback.kept;
  const w = planLoginWords(page, v, p);
  return {
    form: { id: `runs-on:${p.id}`, title: ln(page, "personRunsOn"), version: v.version, inputs, submit: press("save", ln(page, "settingsSave"), "/presets/person", { ...hiddenFields(v), person: p.id, ...kept }, "primary") },
    ...(d.note ? { note: plain(d.note) } : {}), ...("only" in d.machine ? { only: plain(d.machine.only) } : {}),
    login: { line: plain(w.line), link: link("logins", plain(w.link), "/settings/keys", false) },
  };
}

/** Quiet hours, applied as they change (X26 MS13): from, until, what still reaches the person, and the late limits. */
function quietOf(page: Page, p: PersonRow): PersonView["quiet"] {
  const q = quietData(p);
  const limits: Input[] = LIMITS.map(([name, label]) => ({ id: name, name, label: ln(page, label), kind: "number", value: [String((p as unknown as Record<string, number>)[name] ?? "")], ...unitOf(page, "unitSeconds"), measure: "seconds", suggestions: suggested(LATE_OFFERS), min: 1, max: 86_400 }));
  return {
    form: {
      id: `quiet:${p.id}`, title: ln(page, "personQuietName"), apply: true,
      inputs: [
        text("quiet-from", ln(page, "quietFrom"), q.from, { placeholder: "22:00" }),
        text("quiet-to", ln(page, "quietUntil"), q.until, { placeholder: "07:00" }),
        { id: "important-mode", name: "important-mode", label: ln(page, "quietReaches", { person: p.name }), kind: "choice", value: [q.mode],
          choices: [{ value: "answers", label: ln(page, "quietOnlyAnswers", { person: p.name }) }, { value: "urgent", label: ln(page, "quietUrgent") }, { value: "custom", label: ln(page, "quietCustom") }] },
        { id: "important", name: "important", label: ln(page, "personImportant"), kind: "checks", value: q.important, choices: lineTypes().map(([key, label]) => ({ value: key, label: ln(page, label) })) },
        ...limits,
      ],
      // The page posts an empty value after the boxes, so none ticked is none.
      submit: press("save", ln(page, "settingsSave"), "/people/quiet", { person: p.id, important: "" }),
    },
    hint: ln(page, "personQuietHint"),
    limits: { title: ln(page, "personLimitsName"), about: ln(page, "personLimitsAbout"), names: LIMITS.map(([name]) => name) },
  };
}

/** Harvest, applied as it changes (HV31 X32): the model the person's chats are harvested with, and whether its line alerts. */
function harvestOf(page: Page, v: SettingsView, p: PersonRow): Form {
  const s = v.agents.people[String(p.id)] ?? {};
  return {
    id: `harvest:${p.id}`, title: ln(page, "chatHarvestHeading"), version: v.version, apply: true,
    inputs: [
      text("harvest-model", ln(page, "personHarvestModel"), s.harvestModel ?? "", { placeholder: ln(page, "personHarvestModelChat"), help: ln(page, "personHarvestModelAbout", { person: p.name }) }),
      { id: "harvest-alert", name: "harvest-alert", label: ln(page, "personHarvestAlert"), kind: "choice", value: [s.harvestAlert ?? "on"],
        choices: [{ value: "on", label: ln(page, "personHarvestAlertOn") }, { value: "off", label: ln(page, "personHarvestAlertOff") }] },
    ],
    submit: press("save", ln(page, "settingsSave"), "/presets/harvest", { ...hiddenFields(v), person: p.id }),
  };
}

/** Councils, saved with Save (CO07): the default council, the named ones, and the default seats. */
function councilsOf(page: Page, v: SettingsView, p: PersonRow): Form {
  const c = councilsFields(page, v.agents, String(p.id), (v.machines ?? []).map((m) => m.name));
  return {
    id: `councils:${p.id}`, title: ln(page, "councilsHeading"), about: ln(page, "councilsAbout"), version: v.version, ...(c.names ? { lines: [plain(c.names)] } : {}),
    inputs: [
      { id: "council", name: "council", label: ln(page, "personCouncil"), kind: "textarea", value: [c.council], help: ln(page, "personCouncilAbout") },
      { id: "councils", name: "councils", label: ln(page, "personCouncils"), kind: "textarea", value: [c.councils], help: ln(page, "personCouncilsAbout") },
      { id: "seats", name: "seats", label: ln(page, "personSeats"), kind: "number", value: [c.seats], ...unitOf(page, "unitSeats"), min: 1, max: 100,
        placeholder: ln(page, "councilSeatsPlaceholder", { n: DEFAULT_SEATS }), help: ln(page, "personSeatsAbout") },
    ],
    submit: press("save", ln(page, "settingsSave"), "/presets/councils", { ...hiddenFields(v), person: p.id }, "primary"),
  };
}

/** A tool's login as data, with its one press and a key tool's key (LG30 LG33 LG41 LG06). */
function toolOf(page: Page, r: ToolRow): ToolLogin {
  const s = r.spec;
  const fields = { person: s.person, tool: s.name };
  return {
    id: `tool:${s.person}:${s.name}`, personId: s.person, tool: s.name, url: s.url, login: s.login === "key" ? "key" : "sign-in",
    state: r.state, line: r.said.length ? r.said.map(plain).join(" · ") : ln(page, "statusToolNever"), ...(r.keySet ? { setAt: r.keySet.toISOString() } : {}),
    ...(r.waiting ? { waiting: { link: r.waiting.link, linkLabel: ln(page, "toolOpenLink") } } : {}),
    controls: r.press ? [press(r.press, ln(page, TOOL_PRESSES[r.press]), `/tools/${r.press}`, fields, r.press === "login" ? "primary" : "default")] : [],
    ...(s.login === "key" ? {
      key: { id: `key:${s.person}:${s.name}`, title: s.name, inputs: [{ id: "key", name: "key", label: ln(page, "toolKeyLabel"), kind: "text", value: [] }],
        submit: press("key", ln(page, "buttonToolKey"), "/tools/key", fields) } satisfies Form,
    } : {}),
  };
}

const HOW = { "sign-in": "toolFormSignIn", key: "toolFormKey", "": "toolFormNeither" } as const;

/** The person's tools: their logins, the list of tools with Remove, and Add a tool (LG30 LG33 LG38). */
function toolsOf(page: Page, v: SettingsView, p: PersonRow, rows: ToolRow[], https: string | null): PersonView["tools"] {
  const labels = hiddenFields(v);
  const own = v.agents.people[String(p.id)]?.mcp ?? {};
  const entries = Object.entries(own).flatMap(([tool, server]) => ("url" in server ? [{ tool, server }] : []));
  return {
    title: ln(page, "toolSettingsHeading"), about: ln(page, "toolSettingsAbout", { person: p.name }), ...(https ? { https: plain(https) } : {}),
    logins: rows.map((r) => toolOf(page, r)),
    entries: entries.map(({ tool, server }) => ({
      id: `entry:${p.id}:${tool}`, tool, url: server.url, how: server.login ?? "",
      line: ln(page, "toolEntry", { person: p.name, tool, url: server.url, how: line(HOW[server.login ?? ""]) }),
      remove: press("remove", ln(page, "settingRemove"), "/presets/tool", { ...labels, remove: "yes", person: p.id, name: tool }, "danger", { confirm: ln(page, "confirmRemoveTool", { tool, person: p.name }) }),
    })),
    add: {
      id: `tool:${p.id}`, title: ln(page, "settingsAddTool"),
      inputs: [
        text("name", ln(page, "toolFormName"), ""),
        text("url", ln(page, "toolFormUrl"), ""),
        { id: "login", name: "login", label: ln(page, "toolFormHow"), kind: "choice", value: ["sign-in"], choices: (["sign-in", "key", ""] as const).map((x) => ({ value: x, label: ln(page, HOW[x]) })) },
        text("clientId", ln(page, "toolFormClientId"), ""),
        text("scopes", ln(page, "toolFormScopes"), ""),
      ],
      submit: press("add", ln(page, "presetAdd"), "/presets/tool", { ...labels, person: p.id }, "primary"),
    },
  };
}

/** An instruction's switch: one press per choice, the one in force pressed and not pressable again (PL06). */
const switchOf = (page: Page, id: string, title: string, version: string, person: number, name: string, chat: number | null, now: string, on: boolean): Form => ({
  id, title, pick: true,
  inputs: [{ id: "to", name: "to", label: title, kind: "segmented", value: [now],
    choices: [{ value: "on", label: ln(page, "instructionOn") }, { value: "off", label: ln(page, "instructionOffButton") },
      ...(chat === null ? [] : [{ value: "default", label: ln(page, "instructionChatDefault", { state: line(on ? "instructionStateOn" : "instructionStateOff") }) }])] }],
  submit: press("switch", title, "/instructions/switch", { version, person, name, chat: chat ?? "" }),
});

/** An instruction's form: Edit by the name it has, or a new one, which a name already taken refuses (PL06). */
const instructionForm = (page: Page, id: string, title: string, version: string, person: number, p?: { name: string; kind: string; text: string }): Form => ({
  id, title,
  inputs: [
    text("name", ln(page, "instructionName"), p?.name ?? ""),
    { id: "kind", name: "kind", label: ln(page, "instructionKind"), kind: "choice", value: [p?.kind ?? INSTRUCTION_KINDS[0]], choices: INSTRUCTION_KINDS.map((k) => ({ value: k, label: ln(page, KIND_WORDS[k]) })) },
    { id: "text", name: "text", label: ln(page, "instructionText"), kind: "textarea", value: [p?.text ?? ""] },
  ],
  submit: press("save", ln(page, "instructionSave"), "/instructions/save", { version, person, ...(p ? { was: p.name } : { fresh: "yes" }) }, "primary"),
});

function instructionsOf(page: Page, p: PersonRow, chats: PersonChats | undefined, d: InstructionsData | undefined): PersonView["instructions"] {
  const head = { title: ln(page, "instructionsHeading"), about: ln(page, "instructionsAbout", { person: p.name }) };
  if (!chats || !d) return { ...head, unread: ln(page, "storeUnreadable"), items: [] };
  const items = d.instructions.map(({ instruction, where, all, chats: each }, i): InstructionItem => {
    const card = `instruction:${p.id}:${i + 1}`;
    return {
      id: card, name: instruction.name, kind: instruction.kind, kindLine: ln(page, KIND_WORDS[instruction.kind]), where,
      all: switchOf(page, `${card}:all`, ln(page, "instructionForAll"), d.version, p.id, instruction.name, null, all, all === "on"),
      chats: each.map((c) => ({ id: c.id, chat: c.name, form: switchOf(page, `${card}:${c.id}`, ln(page, "instructionForChat", { chat: c.name }), d.version, p.id, instruction.name, c.id, c.now, all === "on") })),
      edit: instructionForm(page, `${card}:edit`, ln(page, "instructionEdit"), d.version, p.id, instruction),
    };
  });
  return {
    ...head, items,
    ...(d.over ? { over: ln(page, "instructionsOverWarning", { person: p.name, over: d.over, limit: INSTRUCTION_CHARACTERS }) } : {}),
    ...(d.old.length ? { old: ln(page, d.old.length === 1 ? "instructionsOldOne" : "instructionsOld", { chats: listed(d.old) }) } : {}),
    ...(items.length ? {} : { empty: ln(page, "instructionsNone") }),
    add: instructionForm(page, `instruction:${p.id}:new`, ln(page, "instructionNew"), d.version, p.id),
  };
}
export interface PersonData { rows: ToolRow[]; https: string | null; chats?: PersonChats; instructions?: InstructionsData }

/** A person's page as data (BD60 EN07 X26 HV31 CO07 LG38 PL06). */
export function personView(page: Page, v: SettingsView, p: PersonRow, d: PersonData): PersonView {
  return {
    type: "person", ...base(page, `/settings/people/${p.id}`, p.name), complete: true, personId: Number(p.id), name: p.name,
    about: ln(page, "personBlurb", { app: plain(appLine(page, p)) || line("personAppUnknown"), person: p.name }), ...(p.zone_join ? { needs: p.zone_join } : {}),
    rename: { id: `name:${p.id}`, title: ln(page, "personRename"), inputs: [text("name", ln(page, "personNameLabel"), p.name)], submit: press("rename", ln(page, "personRename"), "/people/name", { person: p.id }) },
    runsOn: runsOnOf(page, v, p), quiet: quietOf(page, p), harvest: harvestOf(page, v, p), councils: councilsOf(page, v, p),
    tools: toolsOf(page, v, p, d.rows, d.https), instructions: instructionsOf(page, p, d.chats, d.instructions),
  };
}

/** Add a person (BD49): what was typed comes back after a refused Add, with the choice about a General already there. */
export function personAddView(page: Page, v: SettingsView, invite?: string): PersonAddView {
  const pressed = v.press?.action === "/people/add" ? v.press : undefined;
  const [lineApp, lineAccount, lineServer] = (pressed?.accounts ?? "").split(/\s+/);
  const app = pressed?.app || lineApp || "discord";
  const general = v.notice !== undefined && v.notice.includes(line("personGeneralUse")) || (v.notice ?? "").startsWith(line("personGeneralThere").split(",")[0]!);
  return {
    type: "person-add", ...base(page, "/settings/people/new", ln(page, "personAddHeading")), complete: true, about: ln(page, "personAddAbout"),
    form: {
      id: "person-add", title: ln(page, "personAddHeading"),
      inputs: [
        { id: "app", name: "app", label: ln(page, "personAddApp"), kind: "segmented", value: [app], choices: [{ value: "discord", label: ln(page, "appDiscord") }, { value: "telegram", label: ln(page, "appTelegram") }] },
        text("account", ln(page, "personAddAccountId"), pressed?.account || lineAccount || "", { help: ln(page, "personAddAccountHint") }),
        text("server", ln(page, "personAddDiscordServer"), pressed?.server || lineServer || "", { help: ln(page, "personAddServerHint") }),
        ...(general ? [{ id: "general", name: "general", label: ln(page, "personGeneralChoice"), kind: "choice" as const, value: [],
          choices: [{ value: "use", label: ln(page, "personGeneralUse") }, { value: "rename", label: ln(page, "personGeneralRename") }] }] : []),
        text("name", ln(page, "personAddNameLabel"), pressed?.name ?? "", { help: ln(page, "personAddNameHint") }),
        text("vault", ln(page, "personVaultLabel"), pressed?.vault ?? "", { help: ln(page, "personVaultAbout") }),
      ],
      submit: press("add", ln(page, "personAddButton"), "/people/add", {}, "primary"),
    },
    ...(invite ? { invite: { label: ln(page, "discordInviteLink"), url: invite } } : {}),
  };
}

/** Every plugin with its switch and settings, as data (PG03 PG06); undefined rows: the store did not answer. */
export function pluginsView(page: Page, rows: PluginRowView[] | undefined): PluginsView {
  return { type: "plugins", ...base(page, "/settings/plugins", ln(page, "pluginsHeading")), complete: rows !== undefined, about: ln(page, "pluginsAbout"), noSettings: ln(page, "pluginNoSettings"),
    ...(rows === undefined ? { unread: ln(page, "storeUnreadable") } : rows.length ? {} : { empty: ln(page, "pluginsNone") }), plugins: rows ?? [] };
}
