import { householdName } from "../chat/names.ts";
import type { SQL } from "bun";
import { pluginNamed, pluginsOn } from "../plugins/registry.ts";
import { ENGINE_NAMES, type Agents, type Engine } from "../engines/presets.ts";
import { loginOf } from "../chat/setup.ts";
import { effectiveSetup, keyName, planName } from "../logins/state.ts";
import { PLATFORM_NAMES } from "../chat/intake.ts";
import type { Platform } from "../chat/app.ts";
import { ADMIN_LOGIN, machineLogin, type Home } from "../home.ts";
import type { Read } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { readKey, toolOf, toolsOf } from "../tools/logins.ts";
import { kindOf, readValue, secretRows, valueTime } from "./store.ts";
import { GRAFANA_LOGIN } from "../grafana/views.ts";

// The store's list as people read it (SE01 SE02 SE12): every secret listed on each holder, every plan login a machine
// holds, which the store lists and never holds (SE03), and every secret a part of the Hub needs that is not set yet,
// each with its owner, when and by whom it was set, and which chats and parts use it.

export interface Entry {
  name: string;
  holder: string;
  /** The holder as the Board calls it (IH14). */
  holderName: string;
  setAt: Date | null;
  /** install, join, board, sign-in, or account:<account>. */
  setBy: string | null;
  /** The secret as people read it inside a sentence, on this holder (SE02). */
  what: string;
  /** Its name as it stands alone, a row's title (SE12). */
  title: string;
}

/** The cluster administrator's password, by its name in the store. */
const ADMIN_PASSWORD = `passwords/${ADMIN_LOGIN}`;
/** Grafana's read-only login's password, by its name in the store (GF03). */
const GRAFANA_PASSWORD = `passwords/${GRAFANA_LOGIN}`;

/** A secret as people read it, from its name (SE02). */
export function secretName(name: string): Line {
  const [, a = "", b = ""] = name.split("/");
  switch (kindOf(name)) {
    case "bot": return line("secretBot", { app: line(PLATFORM_NAMES[a as Platform]) });
    case "key": return line("secretKey", { key: a });
    case "tool-key": return line("secretToolKey", { tool: b });
    case "tool-login": return line("secretToolLogin", { tool: b });
    case "plan-login": return line("secretPlanLogin", { engine: line(ENGINE_NAMES[a as Engine]) });
    case "password": return line(name === ADMIN_PASSWORD ? "secretAdminPassword" : name === GRAFANA_PASSWORD ? "secretGrafanaLogin" : "secretPassword");
    case "grafana-admin": return line("secretGrafanaAdmin");
    case "machine-key": return line("secretMachineKey");
    case "sign-in": return line("secretSignIn", { tool: b });
    case "code": return line("secretCode", { engine: line(ENGINE_NAMES[a as Engine]) });
    case "plugin-secret": return line("secretPlugin", { plugin: pluginNamed(a)?.name ?? a });
    case "backup-key": return line("secretBackupKey", { archive: line(a === "notes" ? "backupNotes" : "backupChats") });
    case "backup-login": return line(a === "rclone" ? "secretBackupLogin" : "secretRecoveryFile");
    default: return line("secretUnknown");
  }
}

/** A secret's name as it stands alone (SE12): a key and a plan login by the name Status gives the provider they pay. */
export function secretTitle(name: string, a: Agents): Line {
  const [, x = "", y = ""] = name.split("/");
  switch (kindOf(name)) {
    case "bot": return line("secretBotName", { app: line(PLATFORM_NAMES[x as Platform]) });
    case "key": return keyName(a, x);
    case "tool-key": return line("secretToolKeyName", { tool: y });
    case "tool-login": return line("secretToolLoginName", { tool: y });
    case "plan-login": return line("secretPlanLoginName", { plan: planName(a, x) });
    case "password": return line(name === ADMIN_PASSWORD ? "secretAdminPasswordName" : name === GRAFANA_PASSWORD ? "secretGrafanaLogin" : "secretPasswordName");
    case "grafana-admin": return line("secretGrafanaAdmin");
    case "machine-key": return line("secretMachineKeyName");
    case "sign-in": return line("secretSignInName", { tool: y });
    case "code": return line("secretCodeName", { plan: planName(a, x) });
    case "plugin-secret": return line("secretPluginName", { plugin: pluginNamed(x)?.name ?? x });
    case "backup-key": return line(x === "notes" ? "secretBackupKeyNotesName" : "secretBackupKeyChatsName");
    case "backup-login": return line(x === "rclone" ? "secretBackupLoginName" : "secretRecoveryFileName");
    default: return line("secretUnknown");
  }
}

/** Whose a secret is: a person, by name, or the household (SE02); a plan login set up for everyone is everyone's (LG02). */
export function ownerName(name: string, people: Map<number, string>): Line | string {
  const k = kindOf(name);
  if (k === "tool-key" || k === "tool-login" || k === "sign-in") return people.get(Number(name.split("/")[1])) ?? line("secretOwnerHousehold");
  if (k === "plugin-secret") return people.get(Number(name.split("/")[2])) ?? line("secretOwnerHousehold");
  if (k === "plan-login" || k === "code") {
    const login = name.split("/")[2] ?? "";
    const person = login.match(/^person-(\d+)$/);
    return person ? people.get(Number(person[1])) ?? line("secretOwnerEveryone") : line("secretOwnerEveryone");
  }
  return line("secretOwnerHousehold");
}

/**
 * What may use a secret (SE12 SE15 SE19): an open chat, a worker that has not ended, and a seat of a council still
 * running, each by the setup it runs on: its own, or the fallback it moved to (`fallback`, a preset's id; EN32 WK36).
 * `person` is whose chat it is, which a setup that names none follows; `logins` whose plan logins it runs on, a seat's
 * council's asker's (CO07); `tools` whose tools it may use: a chat's person, and a worker's proxy's, its chat's person,
 * only when that person asked for it (X43).
 */
export interface Consumer { name: string; person: number; logins: number; tools: number | null; preset: string | null; model: string | null; effort: string | null; fallback: string | null }

/** Every consumer of a secret, by one query: the Board, Remove and the check all read this. */
export async function consumers(sql: SQL): Promise<Consumer[]> {
  const chats = (await sql`select c.name, c.general, c.platform, p.name as person_name, c.person, c.preset, c.model, c.effort, c.fallback
                           from chats c join people p on p.id = c.person where c.state in ('making', 'open') order by c.id` as (Omit<Consumer, "logins" | "tools"> & { general: boolean; platform: string; person_name: string })[])
    .map(({ general, platform, person_name, ...c }) => ({ ...c, name: householdName({ name: c.name, general, platform }, person_name) }));
  const workers = await sql`select w.name, c.person, w.preset, w.model, w.effort, w.asker, w.council, w.seat, w.ran_on, k.label
                            from workers w join chats c on c.id = w.chat left join councils k on k.id = w.council
                            where w.state in ('waiting', 'working') or (w.council is not null and not w.left_out and k.state = 'running') order by w.id` as
    { name: string; person: number; preset: string; model: string; effort: string | null; asker: number | null; council: number | null; seat: number | null; ran_on: string | null; label: string | null }[];
  return [
    ...chats.map((c) => ({ ...c, person: Number(c.person), logins: Number(c.person), tools: Number(c.person) })),
    ...workers.map((w) => ({
      name: w.council !== null ? line("partSeat", { seat: Number(w.seat), label: w.label ?? "" }) : line("jobWorker", { name: w.name }),
      person: Number(w.person), logins: Number(w.council !== null && w.asker !== null ? w.asker : w.person),
      tools: w.asker !== null && Number(w.asker) === Number(w.person) ? Number(w.person) : null,
      preset: w.preset, model: w.model, effort: w.effort, fallback: w.ran_on,
    })),
  ];
}

/** The chats and parts a secret's value reaches (SE12 SE15). */
export function usersOf(name: string, read: Read, users: Consumer[], machines: Map<string, string>, holder: string): string[] {
  const [, a = "", b = ""] = name.split("/");
  const k = kindOf(name);
  const bySetup = (fits: (engine: Engine, pays: string, key: string | undefined, logins: number) => boolean) => users.filter((u) => {
    const s = effectiveSetup(read.agents, u);
    return !!s && fits(s.preset.engine, s.preset.pays, s.preset.key, u.logins);
  }).map((u) => u.name);
  switch (k) {
    case "bot": return [line("partChatApp", { app: line(PLATFORM_NAMES[a as Platform]) })];
    case "key": return [...bySetup((_e, pays, key) => pays === "key" && key === a), ...(a === "deepgram" && read.settings.recognizer === "deepgram" ? [line("partVoiceNotes")] : [])];
    case "tool-key": case "tool-login": return users.filter((u) => u.tools === Number(a) && toolsOf(read.agents).some((t) => t.person === Number(a) && t.name === b)).map((u) => u.name);
    case "plan-login": return bySetup((engine, pays, _key, person) => engine === a && pays === "plan" && loginOf(read.agents, engine, String(person)) === b);
    case "code": return [line("secretPlanLogin", { engine: line(ENGINE_NAMES[a as Engine]) })];
    case "password": return name === GRAFANA_PASSWORD ? [line("partGrafana", { machine: machines.get(holder) ?? holder })] : [line("partHubPrograms", { machine: machines.get(loginOwner(name, machines) ?? holder) ?? holder })];
    case "grafana-admin": return [line("partGrafana", { machine: machines.get(holder) ?? holder })];
    case "machine-key": return [line("partHubPrograms", { machine: machines.get(holder) ?? holder })];
    case "plugin-secret": return [pluginNamed(a)?.name ?? a];
    case "backup-key": case "backup-login": return [line("partBackup", { machine: machines.get(holder) ?? holder })];
    default: return [];
  }
}

/**
 * Whether this machine holds a secret's value as the part that needs it reads it (SE12 SE19): a tool's fixed key only
 * when the tool's own reader takes it for the tool's address now (LG33), every other one when its value reads.
 */
export function isSet(home: Home, read: Read, name: string): boolean {
  if (kindOf(name) !== "tool-key") return readValue(home, name) !== null;
  const [, person = "", tool = ""] = name.split("/");
  const spec = toolOf(read.agents, Number(person), tool);
  return spec ? readKey(home, spec) !== null : readValue(home, name) !== null;
}

/** The machine a database password lets in, by its login; null for the administrator's. */
const loginOwner = (name: string, machines: Map<string, string>): string | null =>
  [...machines.keys()].find((m) => `passwords/${machineLogin(m)}` === name) ?? null;

/** Every secret a part of the Hub needs on the main machine (SE19): each chat app's token, each key a preset pays with, each person's tool's key or login. */
export async function neededHere(sql: SQL, read: Read): Promise<string[]> {
  const out = new Set<string>();
  for (const b of await sql`select platform from bots order by platform` as { platform: string }[]) out.add(`bots/${b.platform}`);
  for (const p of read.agents.presets) if (p.pays === "key" && p.key) out.add(`keys/${p.key}`);
  if (read.settings.recognizer === "deepgram") out.add("keys/deepgram");
  for (const t of toolsOf(read.agents)) out.add(t.login === "key" ? `tool-keys/${t.person}/${t.name}` : `tool-logins/${t.person}/${t.name}`);
  return [...out];
}

/**
 * The whole list (SE02 SE12): the store's rows on every machine the household has, each plan login a machine holds by
 * the Hub's own records with the account it signed in to (SE03 LG41), and each secret a part needs on the main machine
 * that is listed nowhere, as not set (SE18 SE19). A tool login is set while the store holds its tokens.
 */
export async function entries(sql: SQL, home: Home, read: Read, main: string): Promise<Entry[]> {
  const machines = new Map((await sql`select machine, name from machines where state <> 'retired'` as { machine: string; name: string }[]).map((m) => [m.machine, m.name]));
  if (!machines.has(main)) machines.set(main, main);
  const out = new Map<string, Entry>();
  // A machine's password the main machine keeps for it says whose it is (SE03).
  // A machine's password the main machine keeps names that machine, alone or in a sentence alike.
  const theirs = (name: string, holder: string): Line | null => {
    const of = kindOf(name) === "password" ? loginOwner(name, machines) : null;
    return of && of !== holder ? line("secretPasswordOf", { machine: machines.get(of)! }) : null;
  };
  const own = new Map<string, string>();
  for (const p of pluginsOn(home.settings)) for (const [name, what] of await p.secrets?.(sql) ?? []) own.set(`plugins/${p.id}/${name}`, what);
  const put = (e: Omit<Entry, "holderName" | "what" | "title">) => {
    if (machines.has(e.holder)) out.set(`${e.name}\n${e.holder}`, { ...e, holderName: machines.get(e.holder)!, what: theirs(e.name, e.holder) ?? own.get(e.name) ?? secretName(e.name), title: theirs(e.name, e.holder) ?? own.get(e.name) ?? secretTitle(e.name, read.agents) });
  };
  for (const r of await secretRows(sql)) put({ name: r.name, holder: r.holder, setAt: r.set_at ? new Date(r.set_at) : null, setBy: r.set_by });
  const plans = await sql`select provider, login, machine, account, coalesce(since, checked_at) as at from logins where worked and provider in ('claude-code', 'codex')
                          union all select engine, login, machine, null, ended_at from plan_logins p where state = 'done'
                          and not exists (select 1 from logins l where l.provider = p.engine and l.login = p.login and l.machine = p.machine and l.worked)` as { provider: string; login: string; machine: string; account: string | null; at: Date | null }[];
  // A plan login a restore found gone stays not set, as its row says, until its engine signs in again (SE18).
  for (const p of plans) if (out.get(`plan/${p.provider}/${p.login}\n${p.machine}`)?.setAt !== null) put({ name: `plan/${p.provider}/${p.login}`, holder: p.machine, setAt: p.at ? new Date(p.at) : new Date(0), setBy: p.account ? `account:${p.account}` : null });
  // A needed value the main machine holds that the list does not name yet is shown as the install's, as the install's
  // listing would name it (listHeld); one it does not hold is not set.
  for (const name of await neededHere(sql, read)) {
    if ([...out.values()].some((e) => e.name === name)) continue;
    const at = isSet(home, read, name) ? valueTime(home, name) : null;
    put({ name, holder: main, setAt: at, setBy: at ? "install" : null });
  }
  // A tool login is set while its tokens are held, and a tool's key while its tool takes it: the store's row says when
  // it was set (SE12 LG41 LG33).
  for (const e of out.values()) if (["tool-login", "tool-key"].includes(kindOf(e.name) ?? "") && e.holder === main && !isSet(home, read, e.name)) e.setAt = null;
  return [...out.values()].sort((x, y) => x.name.localeCompare(y.name) || x.holderName.localeCompare(y.holderName));
}

/** A secret by the words a person or an agent names it with: its name in the list, or as the list shows it (SE13). */
export function namedBy(list: Entry[], words: string): Entry | null {
  const w = words.trim().toLowerCase().replace(/^the\s+/, "");
  return list.find((e) => e.name === words.trim()) ?? list.find((e) => secretName(e.name).toLowerCase().replace(/^the\s+/, "") === w) ?? null;
}

