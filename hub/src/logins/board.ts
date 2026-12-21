import { householdName } from "../chat/names.ts";
import type { SQL } from "bun";
import { esc, fold, lab, layoutNamed, meter, pill, t, time, toast, type Page } from "../board/html.ts";
import { costWords } from "../board/chats.ts";
import { inTouch } from "../chat/cards.ts";
import type { Agents } from "../engines/presets.ts";
import type { Read } from "../settings/settings.ts";
import type { ProviderUsage } from "../board/api/types.ts";
import { line, type LineKey } from "../text/catalog.ts";
import { usersOf } from "./lines.ts";
import { HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import type { Home } from "../home.ts";
import { codeName, pasteCode } from "./command.ts";
import { takeSecret } from "../secrets/store.ts";
import { chatsOnPlans, loginRow, providerName } from "./state.ts";

// The Board's view of logins and usage (LG10 LG17 LG18 LG20 LG40 LG09 LG03 to LG07): the Status page lists every
// provider with its windows or its spend, its logins per machine and its chats; a provider's own page has each machine's
// login with its Log in button, a login on its way with its link, code, Cancel and, for Claude, the pasted code, and
// the provider's usage by day from the turns.

/**
 * A provider the settings set up: a plan by its engine, a key by its name for the accounting, shown by the provider its
 * presets name (LG17). `id` is its page's address.
 */
export interface Provider { id: string; provider: string; engine: string | null; key: string | null; name: string }

/** A key's provider as its own name is written, where the catalog has it; else its word with a capital. */
const KEY_PROVIDERS: Partial<Record<string, LineKey>> = { openai: "statusProviderOpenai", openrouter: "statusProviderOpenrouter" };
const keyProvider = (provider: string) => { const k = KEY_PROVIDERS[provider]; return k ? line(k) : provider.charAt(0).toUpperCase() + provider.slice(1); };

export function providersOf(a: Agents): Provider[] {
  const out = new Map<string, Provider>();
  for (const p of a.presets) {
    if (p.pays === "plan") out.set(p.engine, { id: p.engine, provider: p.engine, engine: p.engine, key: null, name: line("providerPlan", { provider: String(providerName(a, p.engine)) }) });
    else if (p.key) out.set(`key:${p.key}`, { id: `key-${p.key}`, provider: `key:${p.key}`, engine: null, key: p.key, name: line("providerKey", { provider: keyProvider(p.provider) }) });
  }
  return [...out.values()];
}

/**
 * The machines that can hold a plan's logins, each with the login it keeps there (LG10 LG02): the household's login and
 * each person's own, each on the machines its setting names, else on every machine the household's chats run on.
 */
export async function machinesOf(sql: SQL, a: Agents, engine: string): Promise<{ machine: string; login: string }[]> {
  const running = (await sql`select machine from in_touch order by machine` as { machine: string }[]).map((r) => r.machine);
  const settings = a.logins.filter((l) => l.engine === engine);
  const household = settings.find((l) => !l.person);
  const logins = [{ login: HOUSEHOLD_LOGIN, machines: household?.machines }, ...settings.filter((l) => l.person).map((l) => ({ login: `person-${l.person}`, machines: l.machines }))];
  return logins.flatMap((l) => (l.machines?.length ? l.machines : running).map((machine) => ({ machine, login: l.login })));
}

/** What the page's script compares with a fresh read of the page: it draws the page again once the login moved on. */
const watch = (o: OpenLogin) => `data-watch="${o.id}:${o.state}"`;
const watched = (o: OpenLogin) => `<span hidden ${watch(o)}></span>`;

export interface OpenLogin { id: number; state: string; link: string | null; code: string | null; why: string | null; cancel: boolean }

/** A login's state dot: teal when a real reply proved it, ink when it needs a person, breathing while one is on its way. */
const loginDot = (state: "ok" | "bad" | "on" | "idle") => `<span class="dot${state === "idle" ? "" : ` ${state}`}" aria-hidden="true"></span>`;

/**
 * One machine's login as its row decides it (LG09 LG41): a login on its way with its link or code, or its state in a
 * few words with the one press that starts a new one, and why the last one failed. The provider's page draws it as HTML
 * and the API as data. `full`: the provider's own page, which names an account even when none is known; `sent`: the
 * login whose code was just sent, which shows as being checked.
 */
export interface LoginRow {
  machine: string; login: string; person?: string; personId?: number;
  /** A login on its way: asked, running, or waiting for the person's sign-in. */
  open?: OpenLogin;
  checking: boolean;
  state: "ok" | "bad" | "on" | "idle";
  said: string;
  /** The press that starts a new login, and whether a login is there, which makes it a change of account. */
  button: LineKey; there: boolean;
  failed?: string;
}

export async function loginOf(sql: SQL, page: Page, here: string, p: Provider, m: { machine: string; login: string }, now: Date, full: boolean, sent?: number): Promise<LoginRow> {
  const open = (await sql`select id, state, link, code, why, cancel from plan_logins where engine = ${p.engine} and login = ${m.login} and machine = ${m.machine}
                          order by id desc limit 1` as OpenLogin[])[0];
  const row = await loginRow(sql, { provider: p.provider, login: m.login, machine: m.machine });
  const touch = (await sql`select logins from in_touch where machine = ${m.machine}` as { logins: string[] }[])[0];
  const person = m.login === HOUSEHOLD_LOGIN ? {} : { person: await personOf(sql, m.login), personId: Number(m.login.replace("person-", "")) };
  const base = { machine: m.machine, login: m.login, ...person };
  // A login that never worked is pressed in for the first time: Log in, as its line in General says (LG11).
  const button: LineKey = row?.worked ? "buttonLogInAgain" : "buttonLogIn";
  if (open && ["asked", "running", "waiting"].includes(open.state)) {
    const waiting = open.state === "waiting";
    const checking = full && waiting && sent === Number(open.id);
    return { ...base, open: { ...open, id: Number(open.id) }, checking, state: checking ? "on" : waiting ? "bad" : "on",
      said: t(page, checking ? "loginRowChecking" : waiting ? "loginRowWaiting" : "loginRowAsked"), button, there: false };
  }
  let said: string;
  let state: LoginRow["state"] = "idle";
  const offline = !(await inTouch(sql, m.machine, here, now));
  const held = m.login === HOUSEHOLD_LOGIN ? p.engine! : `${p.engine}/${m.login}`;
  if (row && (row.state === "broken" || row.state === "missing")) {
    said = t(page, "loginRowBroken", { why: row.why ?? "", time: time(page, new Date(row.since ?? now)) });
    state = "bad";
  }
  else if (offline) said = t(page, "loginRowOffline");
  // Logged in only as a real reply proved it, when it did (LG09).
  else if (row?.worked && row.checked_at && ["works", "failing", "credit"].includes(row.state)) { said = t(page, "loginRowWorks", { time: time(page, new Date(row.checked_at)) }); state = "ok"; }
  else if (row || touch?.logins.includes(held)) said = t(page, "loginRowUnverified");
  else said = t(page, "loginRowNone");
  // A login there is shows the account its engine named, and Change starts a new one, for another account (LG41).
  const there = !!row && row.state !== "broken" && row.state !== "missing" && !offline;
  // Status's card names an account only when one is known; the provider's own page says when none is.
  if (there && (row.account || full)) said += ` · ${row.account ? t(page, "toolAccount", { account: row.account }) : t(page, "toolAccountUnknown")}`;
  const failed = open?.state === "failed" ? t(page, open.cancel ? "loginCancelFailed" : "loginRowFailed", { why: open.why ?? line("loginFailedWhy") }) : undefined;
  return { ...base, checking: false, state, said, button, there, ...(failed ? { failed } : {}) };
}

/** One machine's login as a row reads (LG09), with its button or its login on its way. */
async function loginRowHtml(sql: SQL, page: Page, read: Read, here: string, p: Provider, m: { machine: string; login: string }, now: Date, full: boolean, sent?: number): Promise<string> {
  const l = await loginOf(sql, page, here, p, m, now, full, sent);
  const head = `${esc(m.machine)}${l.person === undefined ? "" : ` (${esc(l.person)})`}: `;
  const action = `/providers/${esc(p.id)}`;
  const hidden = `<input type="hidden" name="machine" value="${esc(m.machine)}"><input type="hidden" name="login" value="${esc(m.login)}">`;
  // The row: its dot, the machine and what its login is, and the one press at the right.
  const rowOf = (state: Parameters<typeof loginDot>[0], said: string, press = "", more = "") =>
    `<li class="st-lg"><div class="st-lg-row">${loginDot(state)}<span class="st-lg-st">${head}${said}</span>${press}</div>${more}</li>`;
  const open = l.open;
  if (open) {
    const waiting = open.state === "waiting";
    // While the machine works on it the page reads itself again; one with a code to paste is watched by the script
    // instead, which never takes a half-typed code away.
    if (full) { page.refresh = waiting ? page.refresh : 3; page.refreshTo = action; }
    if (l.checking) return rowOf(l.state, l.said, "", watched(open));
    const cancel = `<form method="post" action="${action}/cancel"><input type="hidden" name="id" value="${open.id}"><button type="submit" class="quiet">${t(page, "buttonLoginCancel")}</button></form>`;
    if (!full || !waiting || !open.link) return rowOf(l.state, l.said, full ? cancel : "");
    const link = `<p class="st-lg-link"><a href="${esc(open.link)}">${t(page, "loginOpenLink")}</a> <span class="mono">${esc(open.link)}</span></p>`;
    const code = open.code ? `<p class="st-lg-code">${t(page, "loginCodeIs", { code: open.code })}</p>`
      : `<form method="post" action="${action}/code"><input type="hidden" name="id" value="${open.id}"><div class="field"><label for="code-${open.id}">${t(page, "loginPasteLabel")}</label>` +
        `<div class="with-unit"><input id="code-${open.id}" class="mono" name="code" value="" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="send"><button type="submit">${t(page, "buttonPasteCode")}</button></div></div></form>`;
    return rowOf(l.state, l.said, "", `<div class="st-lg-wait" ${watch(open)}>${link}${code}<div class="actions">${cancel}</div></div>`);
  }
  // A machine out of touch is offered Log in too: its login waits for it, and runs once it is back (LG10).
  const press = full ? `<form method="post" action="${action}/login">${hidden}<button type="submit"${l.there ? ` class="quiet"` : ""}>${t(page, l.there ? "buttonToolChange" : l.button)}</button></form>` : "";
  const failure = l.failed ? `<p class="note">${l.failed}</p>` : "";
  return rowOf(l.state, l.said, press, failure);
}

export const personOf = async (sql: SQL, login: string) =>
  (await sql`select name from people where id = ${Number(login.replace("person-", "")) || 0}` as { name: string }[])[0]?.name ?? login;

/** A count of tokens, turns or chats with its thousands marked. */
const counted = (n: number) => Math.round(n).toLocaleString("en-GB");

/** One window's words with its bar beside them; a window at nine tenths or more says it is nearly full in words too. */
const windowRow = (page: Page, words: string, percent: number | null) =>
  `<div class="st-q"><span>${words}${percent !== null && percent >= 90 ? ` ${pill(t(page, "statusNearlyFull"), "bad")}` : ""}</span>${percent === null ? "" : meter(percent)}</div>`;

/**
 * A plan's windows, or a key's spend over the Spend period, as the quota rows read (LG17 LG18). The 5-hour and week
 * sentences keep their dot between them for whoever reads the page as text; on screen each is its own row with its bar.
 */
async function quota(sql: SQL, page: Page, read: Read, p: Provider, now: Date): Promise<string> {
  if (p.key) {
    const since = new Date(now.getTime() - read.settings.spendPeriod * 86_400_000);
    const r = (await sql`select sum(cost)::float8 as sum from turns where provider = ${p.provider} and at >= ${since}` as { sum: number | null }[])[0];
    const out = `<div class="st-quota">${windowRow(page, t(page, "quotaSpent", { days: read.settings.spendPeriod, cost: costWords(page, { sum: r?.sum ?? null, plan: false, any: true }) }), null)}</div>`;
    return out + (await notesOf(sql, page, read, p, now)).map((n) => `<p class="note strong">${n.line}</p>`).join("");
  }
  const notes = await notesOf(sql, page, read, p, now);
  const parts: string[] = [];
  for (const login of [HOUSEHOLD_LOGIN, ...read.agents.logins.filter((l) => l.engine === p.engine && l.person).map((l) => `person-${l.person}`)]) {
    const rows = await sql`select name, used, resets_at, absent from windows where engine = ${p.engine} and login = ${login}` as { name: string; used: number | null; resets_at: Date | null; absent: boolean }[];
    // A reading counts until its window resets; a window the engine said the plan has none of says so (LG17 LG18).
    const live = (r: (typeof rows)[number]) => !r.absent && r.used !== null && (r.resets_at === null || new Date(r.resets_at) > now);
    const five = rows.find((r) => r.name === "five_hour");
    const weeks = rows.filter((r) => r.name.startsWith("seven_day") && live(r)).map((r) => Number(r.used));
    const said: string[] = [];
    if (five && live(five)) said.push(windowRow(page, t(page, "quotaFiveHours", { percent: Math.round(Number(five.used)), when: five.resets_at ? time(page, new Date(five.resets_at)) : t(page, "quotaNoReading") }), Number(five.used)));
    else said.push(windowRow(page, t(page, five?.absent ? "quotaNoFiveHours" : "quotaNoReading"), null));
    if (weeks.length) said.push(windowRow(page, t(page, "quotaWeek", { percent: Math.round(Math.max(...weeks)) }), Math.max(...weeks)));
    const who = login === HOUSEHOLD_LOGIN ? "" : `<p class="st-who">${t(page, "statusQuotaWho", { person: await personOf(sql, login) })}</p>`;
    parts.push(`<div class="st-quota">${who}${said.join(`<span class="st-sep" aria-hidden="true"> · </span>`)}</div>`);
    // The card is the provider's already, and its bar shows the share: the note says what that share does.
    for (const n of notes.filter((n) => n.login === login)) parts.push(`<p class="note strong">${n.line}</p>`);
  }
  return parts.join("");
}

/**
 * What a provider's use means for a person, beside its windows or spend (LG23 LG18): a key out of credit, and each plan
 * login at a chat's own preset's notice line, by its login.
 */
export async function notesOf(sql: SQL, page: Page, read: Read, p: Provider, now: Date): Promise<{ login?: string; line: string }[]> {
  if (p.key) {
    const credit = await loginRow(sql, { provider: p.provider, login: "key", machine: "" });
    return credit?.state === "credit" ? [{ line: t(page, "boardOutOfCredit", { time: time(page, new Date(credit.since ?? now)) }) }] : [];
  }
  const plans = await chatsOnPlans(sql, read.agents, now);
  const out: { login?: string; line: string }[] = [];
  for (const login of [HOUSEHOLD_LOGIN, ...read.agents.logins.filter((l) => l.engine === p.engine && l.person).map((l) => `person-${l.person}`)]) {
    // The warning holds when a chat on this login is at its own preset's notice line (LG23).
    const noticed = plans.filter((c) => c.engine === p.engine && c.login === login && c.notice).map((c) => c.use!.used);
    if (noticed.length) out.push({ login, line: t(page, "statusPlanNotice", { percent: Math.round(Math.max(...noticed)) }) });
  }
  return out;
}

/** A provider's use by day, newest first, from its turns: the day in the household's zone, turns, tokens and cost (LG20). */
export async function daysOf(sql: SQL, page: Page, p: Provider): Promise<{ day: string; turns: number; tokens: number; cost: number | null; plan: boolean }[]> {
  return (await sql`select to_char(at at time zone ${page.zone}, 'YYYY-MM-DD') as day, count(*)::int as turns,
                    coalesce(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0)::float8 as tokens, sum(cost)::float8 as cost, bool_or(pays = 'plan') as plan
                    from turns where provider = ${p.provider} group by 1 order by 1 desc limit 60` as { day: string; turns: number; tokens: number; cost: number | null; plan: boolean }[])
    .map((d) => ({ ...d, turns: Number(d.turns), tokens: Number(d.tokens), cost: d.cost === null ? null : Number(d.cost), plan: !!d.plan }));
}

/** One day of a provider's use as its page says it (LG20). */
export const dayWords = (page: Page, d: { day: string; turns: number; tokens: number; cost: number | null; plan: boolean }) =>
  t(page, "providerDay", { day: d.day, turns: counted(d.turns), tokens: counted(d.tokens), cost: costWords(page, { sum: d.cost, plan: d.plan, any: true }) });

/**
 * The chats on a provider, each with its tokens over the Spend period (LG17 LG20): the ones that used some, most first,
 * then one folded line for the rest, which opens to their names. On its own page each has its share of the whole.
 */
async function chatsOn(sql: SQL, page: Page, read: Read, p: Provider, now: Date, full = false): Promise<string> {
  const users = await usersOf(sql, read.agents, p.provider, null, null);
  const chats = [...users.values()].flat();
  if (!chats.length) return `<p class="empty">${t(page, "providerNoChats")}</p>`;
  const since = new Date(now.getTime() - read.settings.spendPeriod * 86_400_000);
  const rows: { id: number; name: string; n: number }[] = [];
  const people = new Map((await sql`select id, name from people` as { id: number; name: string }[]).map((p) => [Number(p.id), p.name]));
  for (const c of chats) {
    const r = (await sql`select coalesce(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0)::float8 as n from turns where chat = ${c.id} and provider = ${p.provider} and at >= ${since}` as { n: number }[])[0];
    rows.push({ id: c.id, name: householdName(c, people.get(Number(c.person)) ?? ""), n: Math.round(r?.n ?? 0) });
  }
  const used = rows.filter((r) => r.n > 0).sort((a, b) => b.n - a.n);
  const idle = rows.filter((r) => r.n === 0);
  const total = used.reduce((sum, r) => sum + r.n, 0);
  const li = (r: (typeof rows)[number]) => `<li><a href="/chats/${r.id}">${t(page, "providerTokens", { chat: r.name, tokens: counted(r.n) })}</a>${full && r.n ? meter(r.n / total * 100) : ""}</li>`;
  return (used.length ? `<ul class="st-chats">${used.map(li).join("")}</ul>` : "") +
    (idle.length ? fold(t(page, idle.length === 1 ? "statusProviderMoreIdleOne" : "statusProviderMoreIdle", { n: idle.length }), `<ul class="st-chats">${idle.map(li).join("")}</ul>`) : "");
}

/** A provider's use as values a program formats (LG17 LG18 BD69): a plan's windows per login, a key's spend over the Spend period. */
export interface Usage { id: string; bad: boolean; usage: ProviderUsage }

/** Each provider's use, read as Status's cards read it; `bad` when a login of it is broken or its key is out of credit (LG09). */
export async function usageOf(sql: SQL, read: Read, now: Date): Promise<Usage[]> {
  const out: Usage[] = [];
  for (const p of providersOf(read.agents)) {
    if (p.key) {
      const since = new Date(now.getTime() - read.settings.spendPeriod * 86_400_000);
      const r = (await sql`select sum(cost)::float8 as sum from turns where provider = ${p.provider} and at >= ${since}` as { sum: number | null }[])[0];
      const credit = await loginRow(sql, { provider: p.provider, login: "key", machine: "" });
      out.push({ id: p.id, bad: credit?.state === "credit", usage: { kind: "key", spent: r?.sum ?? null } });
      continue;
    }
    const windows: NonNullable<ProviderUsage["windows"]> = [];
    for (const login of [HOUSEHOLD_LOGIN, ...read.agents.logins.filter((l) => l.engine === p.engine && l.person).map((l) => `person-${l.person}`)]) {
      const rows = await sql`select name, used, resets_at, absent from windows where engine = ${p.engine} and login = ${login}` as { name: string; used: number | null; resets_at: Date | null; absent: boolean }[];
      // A reading counts until its window resets, as the card's rows read it (LG17 LG18).
      const live = rows.filter((r) => !r.absent && r.used !== null && (r.resets_at === null || new Date(r.resets_at) > now));
      const person = login === HOUSEHOLD_LOGIN ? {} : { personId: Number(login.replace("person-", "")), person: await personOf(sql, login) };
      const five = live.find((r) => r.name === "five_hour");
      // The five-hour window always has its row, as on the card: its reading, or none yet, or none in this plan.
      if (five) windows.push({ window: "fiveHours", used: Number(five.used), resetsAt: five.resets_at ? new Date(five.resets_at).toISOString() : null, ...person });
      else windows.push({ window: "fiveHours", used: null, ...(rows.some((r) => r.name === "five_hour" && r.absent) ? { absent: true as const } : {}), resetsAt: null, ...person });
      const week = live.filter((r) => r.name.startsWith("seven_day")).sort((x, y) => Number(y.used) - Number(x.used))[0];
      if (week) windows.push({ window: "week", used: Number(week.used), resetsAt: week.resets_at ? new Date(week.resets_at).toISOString() : null, ...person });
    }
    const logins = await Promise.all((await machinesOf(sql, read.agents, p.engine!)).map((m) => loginRow(sql, { provider: p.provider, login: m.login, machine: m.machine })));
    out.push({ id: p.id, bad: logins.some((r) => r?.state === "broken" || r?.state === "missing"), usage: { kind: "plan", windows } });
  }
  return out;
}

/** The Status page's providers: a card each, side by side, with its windows or spend, its logins per machine, and its chats (LG10 LG17). */
export async function providersSection(sql: SQL, page: Page, read: Read, here: string, now: Date): Promise<string> {
  const list = providersOf(read.agents);
  if (!list.length) return `<p class="empty">${t(page, "noProviders")}</p>`;
  const out: string[] = [];
  for (const p of list) {
    const logins = p.engine ? await Promise.all((await machinesOf(sql, read.agents, p.engine)).map((m) => loginRowHtml(sql, page, read, here, p, m, now, false))) : [];
    out.push(`<article class="card st-prov"><h3><a href="/providers/${esc(p.id)}">${esc(p.name)}</a></h3>${await quota(sql, page, read, p, now)}` +
      (p.engine ? `<ul class="st-logins">${logins.join("") || `<li class="empty">${t(page, "loginNoMachines")}</li>`}</ul>` : "") +
      `${await chatsOn(sql, page, read, p, now)}<p class="st-more"><a href="/providers/${esc(p.id)}">${t(page, "providerOpen")}</a></p></article>`);
  }
  return `<div class="st-provs">${out.join("")}</div>`;
}

/** The newest days of a provider's usage shown open; older ones fold under them. */
const USAGE_OPEN = 14;

/** A provider's own page (LG10 LG20): every machine that can hold its login, its windows or spend, its chats and its usage by day. */
export async function providerPage(sql: SQL, page: Page, read: Read, here: string, id: string, now: Date, notice?: string, sent?: number): Promise<string | null> {
  const p = providersOf(read.agents).find((x) => x.id === id);
  if (!p) return null;
  // It sits under Status, where its card is, and is headed by the provider's own name.
  page.here = "/";
  page.crumb = `<a href="/">${t(page, "navStatus")}</a> / ${t(page, "providersHeading")}`;
  if (notice) toast(page, esc(notice), providerStays(notice));
  const machines = p.engine ? await machinesOf(sql, read.agents, p.engine) : [];
  const rows = await Promise.all(machines.map((m) => loginRowHtml(sql, page, read, here, p, m, now, true, sent)));
  const days = await daysOf(sql, page, p);
  const day = (d: (typeof days)[number]) => `<li>${dayWords(page, d)}</li>`;
  const older = days.slice(USAGE_OPEN);
  const usage = days.length
    ? `<div class="card"><ul class="rows st-days">${days.slice(0, USAGE_OPEN).map(day).join("")}</ul>` +
      (older.length ? fold(t(page, older.length === 1 ? "statusUsageMoreOne" : "statusUsageMore", { n: older.length }), `<ul class="rows st-days">${older.map(day).join("")}</ul>`) : "") + `</div>`
    : `<p class="empty">${t(page, "providerNoUsage")}</p>`;
  const body = `<div class="card st-prov">${await quota(sql, page, read, p, now)}</div>` +
    (p.engine ? lab(t(page, "providerMachines")) + `<div class="card"><ul class="st-logins full">${rows.join("") || `<li class="empty">${t(page, "loginNoMachines")}</li>`}</ul></div>` : "") +
    lab(t(page, "providerChats")) + `<div class="card">${await chatsOn(sql, page, read, p, now, true)}</div>` +
    lab(t(page, "providerUsage")) + usage;
  // The script watches a sign-in on its way; the page's own timed read is only for one with no field to type into.
  page.script = true;
  if (body.includes("data-watch=")) page.refresh = undefined;
  return layoutNamed(page, p.name, `<div data-url="/providers/${esc(p.id)}" data-page>${body}</div>`);
}

/** Whether a provider press's line stays on screen: the provider page and the API say the same (BD64). */
export const providerStays = (notice: string): boolean => notice !== line("loginSent");

/**
 * A press on a provider's page: Log in asks the machine for the engine's own login, Cancel ends a login on its way, and
 * a pasted code goes to the login that waits for it. Null for a press that names nothing there.
 */
export async function providerPress(sql: SQL, home: Home, read: Read, machine: string, id: string, action: string, form: { get(name: string): unknown }, now: Date): Promise<string | null> {
  const p = providersOf(read.agents).find((x) => x.id === id);
  if (!p?.engine) return null;
  const text = (name: string) => { const v = form.get(name); return typeof v === "string" ? v.trim() : ""; };
  if (action === "login") {
    // Only a machine and login the page lists: nothing typed names a folder of its own (LG10).
    const machine = text("machine");
    const login = text("login") || HOUSEHOLD_LOGIN;
    if (!(await machinesOf(sql, read.agents, p.engine)).some((m) => m.machine === machine && m.login === login)) return null;
    await sql`insert into plan_logins (engine, login, machine, asked_at) values (${p.engine}, ${login}, ${machine}, ${now}) on conflict do nothing`;
    return line("loginSent");
  }
  const row = Number(text("id"));
  if (action === "cancel") {
    // A login its machine has not started yet ends here, so a machine that is off holds no press open (LG06).
    const ended = await sql`update plan_logins set state = 'cancelled', ended_at = ${now} where id = ${row} and engine = ${p.engine} and state = 'asked' returning id`;
    const done = ended.length ? ended : await sql`update plan_logins set cancel = true where id = ${row} and engine = ${p.engine} and state in ('running', 'waiting') returning id, engine, login`;
    // A code pasted for it goes now, on this machine, whether or not its own machine is there to end it (LG06 SE04).
    if (!ended.length && done.length) await takeSecret(sql, home, codeName({ id: row, engine: p.engine, login: String((done[0] as { login: string }).login) }));
    return line(done.length ? "loginSent" : "loginNotOpen");
  }
  if (action === "code") {
    const code = text("code");
    if (!code) return null;
    // Into the secret store on this, the main machine, never the database, until the login's machine takes it (SE04).
    const open = (await sql`select id, engine, login from plan_logins where id = ${row} and engine = ${p.engine} and state = 'waiting'` as { id: number; engine: string; login: string }[])[0];
    return line(open && (await pasteCode(sql, home, machine, open, code, now)) ? "loginSent" : "loginNotOpen");
  }
  return null;
}

