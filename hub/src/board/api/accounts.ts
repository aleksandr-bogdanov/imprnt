import { ENGINE_NAMES } from "../../engines/presets.ts";
import { type LoginRow, type Provider } from "../../logins/board.ts";
import { setByWho, toolWhereWords, usedWords, whereWords, type SecretRowData, type SecretsView } from "../../secrets/board.ts";
import { secretName, secretTitle } from "../../secrets/list.ts";
import { line } from "../../text/catalog.ts";
import { listed } from "../../chat/posts.ts";
import { time, type Page } from "../html.ts";
import type { SettingsView } from "../settings/view.ts";
import { ln, plain, press } from "./kit.ts";
import type { Form, ProviderUsage } from "./types.ts";
import type { KeysView, PlanLoginRow, ProviderLogin, ProviderView, SecretRow } from "./types-accounts.ts";

// Keys and logins and a provider's page as data (SE12 SE13 SE15 LG02 LG09 LG10 LG20): the rows the pages draw, from the
// same decisions (`secretsData`, `loginOf`), with the same presses and fields.

const GROUP_TITLES = { needs: "keysGroupNeeds", keys: "keysGroupKeys", apps: "keysGroupApps", plans: "keysGroupPlans", tools: "keysGroupTools", internal: "keysGroupInternal" } as const;
const SECTION = { key: "keys", bot: "apps", "plan-login": "plans", "tool-key": "tools", "tool-login": "tools", "plugin-secret": "tools" } as const;

function secretOf(page: Page, d: SecretRowData, people: Map<number, string>): SecretRow {
  const e = d.e;
  const isSet = e.setAt !== null;
  const personId = d.person !== undefined ? Number(d.person) : undefined;
  return {
    id: `secret:${e.name}@${e.holder}`, secret: e.name, kind: d.kind,
    group: d.group as SecretRow["group"], section: SECTION[d.kind as keyof typeof SECTION] ?? "internal",
    title: e.title, where: plain(whereWords(page, d)), owner: d.owner, ...(personId !== undefined ? { personId } : {}),
    holder: e.holder, holderName: e.holderName,
    setAt: e.setAt ? e.setAt.toISOString() : null, setBy: e.setBy, setLine: plain(isSet ? setWordsOf(page, d) : ln(page, "secretNotSet")),
    usedBy: d.users, usedLine: plain(usedWords(page, d.users)),
    ...(d.servers ? { server: ln(page, "secretDiscordServer", { server: d.servers }) } : {}),
    controls: [
      ...(d.show ? [press("show", ln(page, "buttonShow"), "/secrets/show", { name: e.name }, "quiet")] : []),
      ...(d.remove ? [press("remove", ln(page, "buttonSecretRemove"), "/secrets/remove", { name: e.name }, "danger")] : []),
    ],
    ...(d.set ? {
      set: {
        id: `set:${e.name}@${e.holder}`, title: e.title,
        inputs: [{ id: "value", name: "value", label: ln(page, "secretValueLabel"), kind: "text", value: [] }],
        submit: press("set", ln(page, isSet ? "buttonSecretChange" : "buttonSecretSet"), "/secrets/set", { name: e.name }),
      } satisfies Form,
    } : {}),
    ...(d.person !== undefined ? { tool: { personId: personId!, tool: e.name.split("/")[2] ?? "", line: plain(toolWhereWords(page, d, people)) } } : {}),
  };
}

/** "Set {time} by {who}" or "Set {time} on the Board", as the row says it (SE12). */
const setWordsOf = (page: Page, d: SecretRowData): string =>
  d.e.setBy === "board" ? ln(page, "secretSetOnBoard", { time: when(page, d.e.setAt!) }) : ln(page, "secretSetBy", { time: when(page, d.e.setAt!), who: setByWho(d.e.setBy) });
const when = (page: Page, at: Date) => plain(time(page, at));

/** The plan logins and Add a plan login (LG02 LG10), with the same fields as the tab's forms. */
function planLoginsOf(page: Page, v: SettingsView): KeysView["planLogins"] {
  const people = v.people ?? [];
  const machines = v.machines ?? [];
  // The fields every form of the tab posts: the version, and each person's name.
  const labels = { version: v.version, ...Object.fromEntries(people.map((p) => [`person-label-${p.id}`, p.name])) };
  const who = (person?: string) => person ? people.find((p) => String(p.id) === person)?.name ?? person : ln(page, "loginEveryone");
  const named = (ids?: string[]) => ids?.length ? ids.map((m) => machines.find((x) => x.machine === m)?.name ?? m).join(", ") : ln(page, "loginEveryMachine");
  const items = v.agents.logins.map((l): PlanLoginRow => ({
    id: `login:${l.engine}:${l.person ?? ""}`, engine: l.engine, engineName: line(ENGINE_NAMES[l.engine]), ...(l.person ? { personId: Number(l.person) } : {}),
    person: who(l.person), machines: l.machines ?? [], provider: l.engine,
    line: ln(page, "loginEntry", { engine: line(ENGINE_NAMES[l.engine]), person: who(l.person), machines: named(l.machines) }),
    remove: press("remove", ln(page, "settingRemove"), "/presets/login", { ...labels, remove: "yes", engine: l.engine, person: l.person ?? "", machines: "" }, "danger", { confirm: ln(page, "confirmRemoveLogin") }),
  }));
  return {
    title: ln(page, "planLoginsWho"), about: ln(page, "loginsAbout"), ...(items.length ? {} : { empty: ln(page, "loginsNone") }), items,
    add: {
      id: "plan-login", title: ln(page, "settingsAddLogin"),
      inputs: [
        { id: "engine", name: "engine", label: ln(page, "presetEngine"), kind: "choice", value: ["claude-code"], choices: (["claude-code", "codex"] as const).map((e) => ({ value: e, label: line(ENGINE_NAMES[e]) })) },
        { id: "person", name: "person", label: ln(page, "loginPerson"), kind: "choice", value: [""], choices: [{ value: "", label: ln(page, "loginEveryone") }, ...people.map((p) => ({ value: String(p.id), label: p.name }))] },
        { id: "machines", name: "machines", label: ln(page, "loginMachines"), kind: "checks", value: [], choices: machines.map((m) => ({ value: m.machine, label: m.name })), help: ln(page, "loginMachinesNone") },
      ],
      // The page posts an empty value after the boxes, so none ticked is every machine.
      submit: press("add", ln(page, "presetAdd"), "/presets/login", { ...labels, machines: "" }, "primary"),
    },
  };
}

/** Keys and logins as data. Undefined rows: the store did not answer. */
export function keysView(page: Page, v: SettingsView, got: { rows: SecretRowData[]; people: Map<number, string> } | undefined, s: SecretsView = {}): KeysView {
  const base = { type: "keys" as const, path: "/settings/keys", title: ln(page, "tabKeys"), zoneLine: ln(page, "timesAre", { zone: page.zone }) };
  const planLogins = planLoginsOf(page, v);
  if (!got) return { ...base, complete: false, unread: ln(page, "storeUnreadable"), groups: [], secrets: [], planLogins };
  const secrets = got.rows.map((d) => secretOf(page, d, got.people));
  const shown = s.shown ? got.rows.find((d) => d.e.name === s.shown!.name) : undefined;
  return {
    ...base, complete: true, ...(got.rows.length ? {} : { empty: ln(page, "secretsNone") }),
    groups: (Object.keys(GROUP_TITLES) as (keyof typeof GROUP_TITLES)[]).filter((g) => secrets.some((x) => x.group === g)).map((g) => ({ id: g, title: ln(page, GROUP_TITLES[g]) })),
    secrets, planLogins,
    ...(s.confirm ? {
      confirm: {
        secret: s.confirm.name, users: s.confirm.users,
        line: ln(page, "secretBeforeRemove", { secret: secretName(s.confirm.name), users: s.confirm.users.length ? listed(s.confirm.users) : line("partNothing") }),
        control: press("remove", ln(page, "buttonSecretRemove"), "/secrets/remove", { name: s.confirm.name, yes: "yes" }, "danger"),
      },
    } : {}),
    ...(s.shown ? { shown: { secret: s.shown.name, title: shown?.e.title ?? secretTitle(s.shown.name, v.agents), value: s.shown.value } } : {}),
  };
}

/** One machine's login as data, with the presses its row has on the provider's own page. */
function loginOfRow(page: Page, p: Provider, l: LoginRow): ProviderLogin {
  const at = `/providers/${p.id}`;
  const o = l.open;
  const waiting = o?.state === "waiting";
  return {
    id: `login:${l.machine}:${l.login}`, machine: l.machine, login: l.login, ...(l.person !== undefined ? { person: l.person, personId: l.personId! } : {}),
    state: l.state, line: plain(l.said), ...(l.failed ? { failed: plain(l.failed) } : {}),
    ...(o ? {
      pending: {
        id: o.id, state: o.state as "asked" | "running" | "waiting", checking: l.checking,
        ...(waiting && o.link && !l.checking ? { link: o.link } : {}),
        ...(waiting && o.link && !l.checking && o.code ? { code: o.code, codeLine: ln(page, "loginCodeIs", { code: o.code }) } : {}),
        ...(waiting && o.link && !l.checking && !o.code ? {
          codeForm: {
            id: `code:${o.id}`, title: ln(page, "loginPasteLabel"),
            inputs: [{ id: "code", name: "code", label: ln(page, "loginPasteLabel"), kind: "text", value: [] }],
            submit: press("code", ln(page, "buttonPasteCode"), `${at}/code`, { id: o.id }, "primary"),
          } satisfies Form,
        } : {}),
        // A code just sent is being checked: nothing to cancel on the page then.
        ...(l.checking ? {} : { cancel: press("cancel", ln(page, "buttonLoginCancel"), `${at}/cancel`, { id: o.id }, "quiet") }),
      },
    } : {}),
    controls: o ? [] : [press("login", ln(page, l.there ? "buttonToolChange" : l.button), `${at}/login`, { machine: l.machine, login: l.login }, l.there ? "quiet" : "default")],
  };
}

export interface ProviderData {
  p: Provider; usage: ProviderUsage; notes: { login?: string; line: string }[]; logins: LoginRow[];
  days: { day: string; turns: number; tokens: number; cost: number | null; plan: boolean; line: string }[];
}

/** A provider's page as data (LG10 LG17 LG20). Undefined data: the store did not answer. */
export function providerView(page: Page, id: string, d: ProviderData | undefined): ProviderView {
  const base = { type: "provider" as const, path: `/providers/${id}`, zoneLine: ln(page, "timesAre", { zone: page.zone }), usageTitle: ln(page, "providerUsage") };
  if (!d) return { ...base, title: ln(page, "providersHeading"), complete: false, id, provider: "", engine: null, key: null, name: "", usage: { kind: "plan" }, notes: [], logins: [], days: [] };
  const logins = d.logins.map((l) => loginOfRow(page, d.p, l));
  return {
    ...base, title: d.p.name, complete: true, id, provider: d.p.provider, engine: d.p.engine, key: d.p.key, name: d.p.name,
    // A login on its way is read again soon, as the page's script watches it.
    ...(logins.some((l) => l.pending) ? { refresh: 3 } : {}),
    usage: d.usage, notes: d.notes.map((n) => ({ ...n, line: plain(n.line) })),
    ...(d.p.engine ? { machinesTitle: ln(page, "providerMachines"), ...(logins.length ? {} : { loginsEmpty: ln(page, "loginNoMachines") }) } : {}),
    logins,
    ...(d.days.length ? {} : { usageEmpty: ln(page, "providerNoUsage") }),
    days: d.days.map((x) => ({ ...x, line: plain(x.line) })),
  };
}
