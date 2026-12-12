import type { SQL } from "bun";
import { esc, layout, t, time, type Page } from "../board/html.ts";
import { costWords } from "../board/chats.ts";
import { inTouch } from "../chat/cards.ts";
import type { Agents } from "../engines/presets.ts";
import type { Read } from "../settings/settings.ts";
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

export function providersOf(a: Agents): Provider[] {
  const out = new Map<string, Provider>();
  for (const p of a.presets) {
    if (p.pays === "plan") out.set(p.engine, { id: p.engine, provider: p.engine, engine: p.engine, key: null, name: line("providerPlan", { provider: String(providerName(a, p.engine)) }) });
    else if (p.key) out.set(`key:${p.key}`, { id: `key-${p.key}`, provider: `key:${p.key}`, engine: null, key: p.key, name: line("providerKey", { provider: p.provider }) });
  }
  return [...out.values()];
}

/**
 * The machines that can hold a plan's logins, each with the login it keeps there (LG10 LG02): the household's login and
 * each person's own, each on the machines its setting names, else on every machine the household's chats run on.
 */
async function machinesOf(sql: SQL, a: Agents, engine: string): Promise<{ machine: string; login: string }[]> {
  const running = (await sql`select machine from in_touch order by machine` as { machine: string }[]).map((r) => r.machine);
  const settings = a.logins.filter((l) => l.engine === engine);
  const household = settings.find((l) => !l.person);
  const logins = [{ login: HOUSEHOLD_LOGIN, machines: household?.machines }, ...settings.filter((l) => l.person).map((l) => ({ login: `person-${l.person}`, machines: l.machines }))];
  return logins.flatMap((l) => (l.machines?.length ? l.machines : running).map((machine) => ({ machine, login: l.login })));
}

interface OpenLogin { id: number; state: string; link: string | null; code: string | null; why: string | null; cancel: boolean }

/** One machine's login as a row reads (LG09), with its button or its login on its way. */
async function loginRowHtml(sql: SQL, page: Page, read: Read, here: string, p: Provider, m: { machine: string; login: string }, now: Date, full: boolean): Promise<string> {
  const open = (await sql`select id, state, link, code, why, cancel from plan_logins where engine = ${p.engine} and login = ${m.login} and machine = ${m.machine}
                          order by id desc limit 1` as OpenLogin[])[0];
  const row = await loginRow(sql, { provider: p.provider, login: m.login, machine: m.machine });
  const touch = (await sql`select logins from in_touch where machine = ${m.machine}` as { logins: string[] }[])[0];
  const head = `${esc(m.machine)}${m.login === HOUSEHOLD_LOGIN ? "" : ` (${esc(await personOf(sql, m.login))})`}: `;
  const action = `/providers/${esc(p.id)}`;
  const hidden = `<input type="hidden" name="machine" value="${esc(m.machine)}"><input type="hidden" name="login" value="${esc(m.login)}">`;
  if (open && ["asked", "running", "waiting"].includes(open.state)) {
    const said = t(page, open.state === "waiting" ? "loginRowWaiting" : "loginRowAsked");
    const cancel = `<form method="post" action="${action}/cancel"><input type="hidden" name="id" value="${open.id}"><button type="submit">${t(page, "buttonLoginCancel")}</button></form>`;
    if (!full || open.state !== "waiting" || !open.link) return `<li>${head}${said}${full ? cancel : ""}</li>`;
    const link = `<p><a href="${esc(open.link)}">${t(page, "loginOpenLink")}</a> ${esc(open.link)}</p>`;
    const code = open.code ? `<p>${t(page, "loginCodeIs", { code: open.code })}</p>`
      : `<form method="post" action="${action}/code"><input type="hidden" name="id" value="${open.id}"><label>${t(page, "loginPasteLabel")} <input name="code" value=""></label><button type="submit">${t(page, "buttonPasteCode")}</button></form>`;
    return `<li>${head}${said}${link}${code}${cancel}</li>`;
  }
  let said: string;
  // A login that never worked is pressed in for the first time: Log in, as its line in General says (LG11).
  const button: LineKey = row?.worked ? "buttonLogInAgain" : "buttonLogIn";
  const offline = !(await inTouch(sql, m.machine, here, now));
  const held = m.login === HOUSEHOLD_LOGIN ? p.engine! : `${p.engine}/${m.login}`;
  if (row && (row.state === "broken" || row.state === "missing")) {
    said = t(page, "loginRowBroken", { why: row.why ?? "", time: time(page, new Date(row.since ?? now)) });
  }
  else if (offline) said = t(page, "loginRowOffline");
  // Logged in only as a real reply proved it, when it did (LG09).
  else if (row?.worked && row.checked_at && ["works", "failing", "credit"].includes(row.state)) said = t(page, "loginRowWorks", { time: time(page, new Date(row.checked_at)) });
  else if (row || touch?.logins.includes(held)) said = t(page, "loginRowUnverified");
  else said = t(page, "loginRowNone");
  // A login there is shows the account its engine named, and Change starts a new one, for another account (LG41).
  const there = !!row && row.state !== "broken" && row.state !== "missing" && !offline;
  if (there) said += ` · ${row.account ? t(page, "toolAccount", { account: row.account }) : t(page, "toolAccountUnknown")}`;
  // A machine out of touch is offered Log in too: its login waits for it, and runs once it is back (LG10).
  const press = full ? `<form method="post" action="${action}/login">${hidden}<button type="submit">${t(page, there ? "buttonToolChange" : button)}</button></form>` : "";
  const failure = open?.state === "failed" ? `<p>${t(page, open.cancel ? "loginCancelFailed" : "loginRowFailed", { why: open.why ?? line("loginFailedWhy") })}</p>` : "";
  return `<li>${head}${said}${failure}${press}</li>`;
}

const personOf = async (sql: SQL, login: string) =>
  (await sql`select name from people where id = ${Number(login.replace("person-", "")) || 0}` as { name: string }[])[0]?.name ?? login;

/** A plan's windows, or a key's spend over the Spend period, as the quota row reads (LG17 LG18). */
async function quota(sql: SQL, page: Page, read: Read, p: Provider, now: Date): Promise<string> {
  if (p.key) {
    const since = new Date(now.getTime() - read.settings.spendPeriod * 86_400_000);
    const r = (await sql`select sum(cost)::float8 as sum from turns where provider = ${p.provider} and at >= ${since}` as { sum: number | null }[])[0];
    const credit = await loginRow(sql, { provider: p.provider, login: "key", machine: "" });
    const out = `<p>${t(page, "quotaSpent", { days: read.settings.spendPeriod, cost: costWords(page, { sum: r?.sum ?? null, plan: false, any: true }) })}</p>`;
    return out + (credit?.state === "credit" ? `<p>${t(page, "boardOutOfCredit", { time: time(page, new Date(credit.since ?? now)) })}</p>` : "");
  }
  const parts: string[] = [];
  const plans = await chatsOnPlans(sql, read.agents, now);
  for (const login of [HOUSEHOLD_LOGIN, ...read.agents.logins.filter((l) => l.engine === p.engine && l.person).map((l) => `person-${l.person}`)]) {
    const rows = await sql`select name, used, resets_at, absent from windows where engine = ${p.engine} and login = ${login}` as { name: string; used: number | null; resets_at: Date | null; absent: boolean }[];
    // A reading counts until its window resets; a window the engine said the plan has none of says so (LG17 LG18).
    const live = (r: (typeof rows)[number]) => !r.absent && r.used !== null && (r.resets_at === null || new Date(r.resets_at) > now);
    const five = rows.find((r) => r.name === "five_hour");
    const weeks = rows.filter((r) => r.name.startsWith("seven_day") && live(r)).map((r) => Number(r.used));
    const said: string[] = [];
    if (five && live(five)) said.push(t(page, "quotaFiveHours", { percent: Math.round(Number(five.used)), when: five.resets_at ? time(page, new Date(five.resets_at)) : t(page, "quotaNoReading") }));
    else said.push(t(page, five?.absent ? "quotaNoFiveHours" : "quotaNoReading"));
    if (weeks.length) said.push(t(page, "quotaWeek", { percent: Math.round(Math.max(...weeks)) }));
    const who = login === HOUSEHOLD_LOGIN ? "" : `${esc(await personOf(sql, login))}: `;
    parts.push(`<p>${who}${said.join(" · ")}</p>`);
    // The warning holds when a chat on this login is at its own preset's notice line (LG23).
    const noticed = plans.filter((c) => c.engine === p.engine && c.login === login && c.notice).map((c) => c.use!.used);
    if (noticed.length) parts.push(`<p><strong>${t(page, "planNoticeWhat", { provider: String(providerName(read.agents, p.provider)), percent: Math.round(Math.max(...noticed)) })}</strong></p>`);
  }
  return parts.join("");
}

/** The chats on a provider, each with its tokens over the Spend period (LG17 LG20). */
async function chatsOn(sql: SQL, page: Page, read: Read, p: Provider, now: Date): Promise<string> {
  const users = await usersOf(sql, read.agents, p.provider, null, null);
  const chats = [...users.values()].flat();
  if (!chats.length) return `<p>${t(page, "providerNoChats")}</p>`;
  const since = new Date(now.getTime() - read.settings.spendPeriod * 86_400_000);
  const items: string[] = [];
  for (const c of chats) {
    const r = (await sql`select coalesce(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0)::float8 as n from turns where chat = ${c.id} and provider = ${p.provider} and at >= ${since}` as { n: number }[])[0];
    items.push(`<li><a href="/chats/${c.id}">${t(page, "providerTokens", { chat: c.name, tokens: Math.round(r?.n ?? 0) })}</a></li>`);
  }
  return `<ul>${items.join("")}</ul>`;
}

/** The Status page's providers: each with its windows or spend, its logins per machine, and its chats (LG10 LG17). */
export async function providersSection(sql: SQL, page: Page, read: Read, here: string, now: Date): Promise<string> {
  const list = providersOf(read.agents);
  if (!list.length) return `<p>${t(page, "noProviders")}</p>`;
  const out: string[] = [];
  for (const p of list) {
    const logins = p.engine ? await Promise.all((await machinesOf(sql, read.agents, p.engine)).map((m) => loginRowHtml(sql, page, read, here, p, m, now, false))) : [];
    out.push(`<section><h3><a href="/providers/${esc(p.id)}">${esc(p.name)}</a></h3>${await quota(sql, page, read, p, now)}` +
      (p.engine ? `<ul>${logins.join("") || `<li>${t(page, "loginNoMachines")}</li>`}</ul>` : "") +
      `${await chatsOn(sql, page, read, p, now)}<p><a href="/providers/${esc(p.id)}">${t(page, "providerOpen")}</a></p></section>`);
  }
  return out.join("");
}

/** A provider's own page (LG10 LG20): every machine that can hold its login, its windows or spend, its chats and its usage by day. */
export async function providerPage(sql: SQL, page: Page, read: Read, here: string, id: string, now: Date, notice?: string): Promise<string | null> {
  const p = providersOf(read.agents).find((x) => x.id === id);
  if (!p) return null;
  const machines = p.engine ? await machinesOf(sql, read.agents, p.engine) : [];
  const rows = await Promise.all(machines.map((m) => loginRowHtml(sql, page, read, here, p, m, now, true)));
  const days = await sql`select to_char(at at time zone ${page.zone}, 'YYYY-MM-DD') as day, count(*)::int as turns,
                         coalesce(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0)::float8 as tokens, sum(cost)::float8 as cost, bool_or(pays = 'plan') as plan
                         from turns where provider = ${p.provider} group by 1 order by 1 desc limit 60` as { day: string; turns: number; tokens: number; cost: number | null; plan: boolean }[];
  const usage = days.length ? `<ul>${days.map((d) => `<li>${t(page, "providerDay", { day: d.day, turns: d.turns, tokens: Math.round(d.tokens), cost: costWords(page, { sum: d.cost, plan: d.plan, any: true }) })}</li>`).join("")}</ul>`
    : `<p>${t(page, "providerNoUsage")}</p>`;
  const body = (notice ? `<p><strong>${esc(notice)}</strong></p>` : "") + `<h2>${esc(p.name)}</h2>${await quota(sql, page, read, p, now)}` +
    (p.engine ? `<h2>${t(page, "providerMachines")}</h2><ul>${rows.join("") || `<li>${t(page, "loginNoMachines")}</li>`}</ul>` : "") +
    `<h2>${t(page, "providerChats")}</h2>${await chatsOn(sql, page, read, p, now)}<h2>${t(page, "providerUsage")}</h2>${usage}`;
  return layout(page, "providersHeading", body);
}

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

