import type { SQL, TransactionSQL } from "bun";
import type { Clock } from "../clock.ts";
import { findPreset, presetName, type Agents } from "../engines/presets.ts";
import type { Home } from "../home.ts";
import { readSettings, type Read, type Settings } from "../settings/settings.ts";
import { settleWarnings, type Finding } from "../store/store.ts";
import { line, type LineKey } from "../text/catalog.ts";
import type { ChatApp, Platform } from "../chat/app.ts";
import { listed, toGeneral, type ChatRow } from "../chat/posts.ts";
import { setupOf } from "../chat/setup.ts";
import { providerOf } from "./cost.ts";
import { moveFailed } from "./fallback.ts";
import { chatsOnPlans, effectiveSetup, fallbackOf, holdOf, providerName, when, withLogin, type PlanChat } from "./state.ts";

// What people hear of their logins, plans and keys, on the main machine (LG04 LG11 LG13 LG16 LG23 LG28 LG40 EN32): each
// cause is one line per person who uses it, never one per chat (X35), kept in `told` so its end reaches exactly the
// people told of it, and each goes to General as the Hub's other lines do, quiet hours and all (X26). The Board's
// warnings follow the same causes, kept to what is true each pass (X06).

export interface LinesDeps { sql: SQL; clock: Clock; machine: string; home: Home; apps: Partial<Record<Platform, ChatApp>> }

/** The Board's address as a line names it: the address set for it, else its first other name, else the main machine's name, which Tailscale's names answer to. */
export function boardAddress(s: Settings, machine: string): string {
  return `http://${s.address ?? s.otherNames[0] ?? machine}:${s.port}`;
}

const tell = (d: LinesDeps, person: number, key: LineKey, slots: Record<string, string | number>) => toGeneral(d.sql, d.apps, person, key, slots, d.clock.now());

/** Marks a person told of a cause: true when they were not told of it yet. */
const toldNow = async (d: LinesDeps, cause: string, person: number): Promise<boolean> =>
  (await d.sql`insert into told (cause, person, at) values (${cause}, ${person}, ${d.clock.now()}) on conflict do nothing returning person`).length > 0;

/** A marker and its post commit together: a savepoint inside the usage pass's transaction, else a transaction of its own. */
const together = (sql: SQL, fn: (tx: SQL) => Promise<void>): Promise<void> =>
  ("savepoint" in sql ? (sql as TransactionSQL).savepoint(fn) : sql.begin(fn)) as Promise<void>;

/** Tells each person once of a cause. */
async function tellOnce(d: LinesDeps, cause: string, person: number, key: LineKey, slots: Record<string, string | number>): Promise<void> {
  await together(d.sql, async (sql) => {
    const tx = { ...d, sql };
    if (await toldNow(tx, cause, person)) await tell(tx, person, key, slots);
  });
}

/** Ends a cause with its recovery post in the same transaction; only the pass that deletes it tells. */
async function tellEnded(d: LinesDeps, t: { cause: string; person: number }, key: LineKey, slots: Record<string, string | number>): Promise<void> {
  await together(d.sql, async (sql) => {
    if ((await sql`delete from told where cause = ${t.cause} and person = ${t.person} returning person`).length) {
      await tell({ ...d, sql }, t.person, key, slots);
    }
  });
}

/** The people told of each cause that starts so, with when. */
async function toldOf(sql: SQL, prefix: string): Promise<{ cause: string; person: number; at: Date }[]> {
  return await sql`select cause, person, at from told where cause like ${prefix + "%"} order by cause, person` as { cause: string; person: number; at: Date }[];
}

const forget = (sql: SQL, t: { cause: string; person: number }) => sql`delete from told where cause = ${t.cause} and person = ${t.person}`;

/**
 * The people who use a provider, each with their chats on it: every open chat whose setup runs on it now, its fallback's
 * while it is on that, on its login and machine where those are named (LG11 X35 EN32).
 */
export async function usersOf(sql: SQL, a: Agents, provider: string, login: string | null, machine: string | null): Promise<Map<number, ChatRow[]>> {
  const chats = await sql`select * from chats where state = 'open' and gone_at is null order by id` as ChatRow[];
  const out = new Map<number, ChatRow[]>();
  for (const c of chats) {
    const s = effectiveSetup(a, c);
    if (!s || providerOf(s.preset) !== provider) continue;
    if (login !== null && s.preset.pays === "plan" && s.login !== login) continue;
    if (machine !== null && c.machine !== machine) continue;
    out.set(Number(c.person), [...(out.get(Number(c.person)) ?? []), c]);
  }
  return out;
}

const names = (chats: ChatRow[]) => listed(chats.map((c) => c.name));

/** One pass of the lines and warnings of page 208 and EN32, on the main machine. */
export async function usageLines(d: LinesDeps): Promise<void> {
  // Most passes have nothing to say: one look first, so the chats' other steps are not held up.
  const look = await d.sql`select exists (select 1 from logins where state <> 'works') or exists (select 1 from told) or exists (select 1 from windows)
                                or exists (select 1 from plan_logins where state = 'waiting' and not told) or exists (select 1 from chats where fallback_said is not null)
                                or exists (select 1 from warnings where kind in ('login-broken', 'out-of-credit', 'provider-failing', 'plan-notice')) as any` as { any: boolean }[];
  if (!look[0]?.any) return;
  // The machine decision, General lines and warnings commit together. Retirement's machine update
  // waits for the shared row locks below, then removes any warnings this pass published (IH31).
  await d.sql.begin(async (sql) => {
    const tx = { ...d, sql };
    const read = readSettings(d.home.settings);
    const findings: Finding[] = [];
    await loginLines(tx, read, findings);
    await creditLines(tx, read, findings);
    await planLines(tx, read, findings);
    await fallbackLines(tx, read);
    await linkLines(tx, read);
    await settleWarnings(sql, d.machine, ["login-broken", "out-of-credit", "provider-failing", "plan-notice"], findings, d.clock.now());
  });
}

/** A refused or missing login: one line per person who uses it, per machine (LG11); a real reply that works ends it (LG13). */
async function loginLines(d: LinesDeps, read: Read, findings: Finding[]): Promise<void> {
  const rows = await d.sql`select l.* from logins l join machines m on m.machine = l.machine where m.state = 'joined' for share of m` as { provider: string; login: string; machine: string; state: string; why: string | null; since: Date | null; failures: number }[];
  const address = boardAddress(read.settings, d.machine);
  for (const r of rows) {
    const provider = providerName(read.agents, r.provider);
    if (r.state === "broken" || r.state === "missing") {
      findings.push({ kind: "login-broken", subject: `${r.provider}/${r.login}/${r.machine}`, what: { key: "loginBrokenWhat", slots: { provider, machine: r.machine, why: r.why ?? "" } }, todo: { key: "loginBrokenTodo" }, facts: [] });
      const users = await usersOf(d.sql, read.agents, r.provider, r.login, r.machine);
      const broken = r.state === "broken";
      for (const person of users.keys()) {
        await tellOnce(d, `login-${r.state}|${r.provider}|${r.login}|${r.machine}`, person, broken ? "lineLoginBroken" : "lineLoginMissing",
          { provider, machine: r.machine, address, button: line(broken ? "buttonLogInAgain" : "buttonLogIn") });
      }
    } else if (r.state === "works") {
      // Each person told hears once that it works, then the cause is over.
      for (const t of await toldOf(d.sql, `login-`)) {
        const [kind, of, login, machine] = t.cause.split("|");
        if (of !== r.provider || login !== r.login || machine !== r.machine) continue;
        await tellEnded(d, t, kind === "login-missing" ? "lineLoginFirst" : "lineLoginWorks", { provider, machine: r.machine });
      }
    }
    if (r.state === "failing" && r.failures >= read.settings.failuresBeforeTelling) {
      // A provider that fails is told on its second failure, on the Board and on each waiting card (LG28).
      findings.push({ kind: "provider-failing", subject: `${r.provider}/${r.machine}`, what: { key: r.failures === 1 ? "failingWhatOne" : "failingWhat", slots: { provider, count: r.failures, cause: r.why ?? "" } }, todo: { key: "failingTodo", slots: { minutes: read.settings.providerRetry } }, facts: [] });
    }
  }
}

/**
 * A key out of credit: one line per person naming their chats that wait, once one of them waits, the Board's warning,
 * and, once a real reply on it works, one line that it is back (LG40).
 */
async function creditLines(d: LinesDeps, read: Read, findings: Finding[]): Promise<void> {
  const rows = await d.sql`select * from logins where machine = ''` as { provider: string; state: string; why: string | null; since: Date | null; failures: number }[];
  for (const r of rows) {
    const provider = providerName(read.agents, r.provider);
    if (r.state === "broken" || r.state === "missing") {
      findings.push({ kind: "login-broken", subject: r.provider, what: { key: "keyRefusedWhat", slots: { provider } }, todo: { key: "keyRefusedTodo" }, facts: [] });
      for (const [person, chats] of await usersOf(d.sql, read.agents, r.provider, null, null)) {
        await tellOnce(d, `key-refused|${r.provider}`, person, "lineKeyRefused", { provider, chats: names(chats) });
      }
    } else if (r.state === "credit") {
      findings.push({ kind: "out-of-credit", subject: r.provider, what: { key: "creditWhat", slots: { provider, time: when(new Date(r.since ?? d.clock.now()), read.settings.timeZone) } }, todo: { key: "creditTodo" }, facts: [] });
      for (const [person, chats] of await usersOf(d.sql, read.agents, r.provider, null, null)) {
        const waiting = [];
        for (const c of chats) if ((await d.sql`select 1 from messages where chat = ${c.id} and outcome is null and answer is null and kind <> 'replied' limit 1`).length) waiting.push(c);
        if (waiting.length) await tellOnce(d, `credit|${r.provider}`, person, "lineOutOfCredit", { provider, chats: names(waiting), n: read.settings.creditRetry });
      }
    } else if (r.state === "works") {
      for (const t of await toldOf(d.sql, `key-refused|${r.provider}`)) {
        if (t.cause !== `key-refused|${r.provider}`) continue;
        await tellEnded(d, t, "lineKeyWorks", { provider });
      }
      for (const t of await toldOf(d.sql, `credit|${r.provider}`)) {
        if (t.cause !== `credit|${r.provider}`) continue;
        await tellEnded(d, t, "lineCreditBack", { provider });
      }
    }
    if (r.state === "failing" && r.failures >= read.settings.failuresBeforeTelling) {
      findings.push({ kind: "provider-failing", subject: r.provider, what: { key: r.failures === 1 ? "failingWhatOne" : "failingWhat", slots: { provider, count: r.failures, cause: r.why ?? "" } }, todo: { key: "failingTodo", slots: { minutes: read.settings.providerRetry } }, facts: [] });
    }
  }
}

/**
 * A plan filling up (LG23 LG16), each chat measured against its own preset's lines: at the notice line each person
 * with such a chat gets one line, which a higher reading does not repeat; at the hold line each person with a chat that
 * cannot move to their fallback gets one line. Those told of the hold hear once a real reply on the plan works again.
 */
async function planLines(d: LinesDeps, read: Read, findings: Finding[]): Promise<void> {
  const now = d.clock.now();
  const a = read.agents;
  const plans = await chatsOnPlans(d.sql, a, now);
  const groups = new Map<string, PlanChat[]>();
  for (const p of plans) groups.set(`${p.engine}|${p.login}`, [...(groups.get(`${p.engine}|${p.login}`) ?? []), p]);
  const noticed = new Set<string>();
  for (const [plan, chats] of groups) {
    const provider = providerName(a, chats[0]!.engine);
    const notice = chats.filter((c) => c.notice && !c.held);
    const top = Math.max(...chats.filter((c) => c.notice).map((c) => c.use!.used));
    if (Number.isFinite(top)) findings.push({ kind: "plan-notice", subject: plan, what: { key: "planNoticeWhat", slots: { provider, percent: Math.round(top) } }, todo: { key: "planNoticeTodo" }, facts: [] });
    for (const c of notice) {
      const cause = `notice|${plan}|${c.use!.name}|${c.use!.resets?.toISOString() ?? ""}`;
      noticed.add(cause);
      await tellOnce(d, cause, Number(c.chat.person), "linePlanNotice", { provider, percent: Math.round(c.use!.used) });
    }
    for (const c of chats.filter((x) => x.held)) {
      if (await canMove(d, read, c)) continue;
      await tellOnce(d, `hold|${plan}`, Number(c.chat.person), "linePlanHold", { provider, n: read.settings.providerRetry * 60 });
    }
  }
  // A notice of an earlier window, or of a reading that went back below its line, is over.
  for (const t of await toldOf(d.sql, "notice|")) if (!noticed.has(t.cause)) await forget(d.sql, t);
  // Those told of a hold hear it works once none of their chats on it is held and a real reply on it worked since.
  for (const t of await toldOf(d.sql, "hold|")) {
    const [, engine, login] = t.cause.split("|");
    if (plans.some((p) => p.held && p.engine === engine && p.login === login && Number(p.chat.person) === Number(t.person))) continue;
    const worked = (await d.sql`select machine from logins where provider = ${engine} and login = ${login} and state = 'works' and checked_at > ${t.at} order by checked_at limit 1` as { machine: string }[])[0];
    if (!worked) continue;
    await tellEnded(d, t, "lineLoginWorks", { provider: providerName(a, engine!), machine: worked.machine });
  }
}

/** Whether a held chat moves to its person's fallback: it runs on its own setup, and its fallback is there, not held, and did not fail to move (EN32). */
async function canMove(d: LinesDeps, read: Read, c: PlanChat): Promise<boolean> {
  if (c.chat.fallback) return false;
  const own = setupOf(read.agents, c.chat);
  const fb = fallbackOf(read.agents, String(c.chat.person));
  if (!own || !fb) return false;
  const now = d.clock.now();
  return !(await holdOf(d.sql, withLogin(read.agents, fb, own, String(c.chat.person)), now)).held && !(await moveFailed(d.sql, c.chat.id, "on", now, read.settings.providerRetry));
}

/**
 * The moves to and from a person's fallback that completed (EN32): once none of the person's moves is still on its way,
 * one line each way naming exactly the chats that moved (X35); a chat that moves later, to the fallback while its person
 * was told of the hold or back after the person was told of the return, adds no second line. The return's mark goes once
 * none of the person's chats is on a fallback, so the next hold's return is told again.
 */
async function fallbackLines(d: LinesDeps, read: Read): Promise<void> {
  const a = read.agents;
  const marked = await d.sql`select * from chats where fallback_said is not null order by id` as ChatRow[];
  const groups = new Map<string, { person: number; way: string; engine: string; login: string; chats: ChatRow[] }>();
  for (const c of marked) {
    const own = setupOf(a, c);
    const mine = own ? withLogin(a, own, own, String(c.person)) : null;
    const key = `${c.person}|${c.fallback_said}|${mine?.preset.engine ?? ""}|${mine?.login ?? ""}`;
    const g = groups.get(key) ?? { person: Number(c.person), way: c.fallback_said!, engine: mine?.preset.engine ?? "", login: mine?.login ?? "", chats: [] };
    g.chats.push(c);
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    const pending = await d.sql`select 1 from requests r join chats c on c.id = r.chat where c.person = ${g.person} and r.state = 'open'
                                and r.kind = 'change' and r.args->>'fallback' = ${g.way} limit 1`;
    if (pending.length) continue;
    const provider = providerName(a, g.engine);
    const cause = `fallback|${g.engine}|${g.login}`;
    if (g.way === "on") {
      const fb = findPreset(a, g.chats[0]!.fallback ?? "");
      const own = setupOf(a, g.chats[0]!);
      const until = own ? (await holdOf(d.sql, withLogin(a, own, own, String(g.person)), d.clock.now())).until : null;
      if (await toldNow(d, cause, g.person)) {
        await tell(d, g.person, "lineFallbackOn", { provider, chats: names(g.chats), fallback: fb ? presetName(fb) : g.chats[0]!.fallback ?? "", reset: until ? when(until, read.settings.timeZone) : line("quotaNoReading") });
      }
      await d.sql`delete from told where cause = ${`fallback-off|${g.engine}|${g.login}`} and person = ${g.person}`;
    } else {
      await d.sql`delete from told where cause = ${cause} and person = ${g.person}`;
      if (await toldNow(d, `fallback-off|${g.engine}|${g.login}`, g.person)) await tell(d, g.person, "lineFallbackOff", { provider, chats: names(g.chats) });
    }
    await d.sql`update chats set fallback_said = null where id in ${d.sql(g.chats.map((c) => c.id))}`;
  }
  await d.sql`delete from told t where cause like 'fallback-off|%'
              and not exists (select 1 from chats c where c.person = t.person and (c.fallback is not null or c.fallback_said is not null))`;
}

/**
 * A login's link and code, once its machine read them, in General of each person who uses that login there, or of every
 * person when nobody does yet (LG04 LG05). A Claude login's code is pasted on the Board.
 */
async function linkLines(d: LinesDeps, read: Read): Promise<void> {
  const rows = await d.sql`select * from plan_logins where state = 'waiting' and not told and link is not null` as { id: number; engine: string; login: string; machine: string; link: string; code: string | null }[];
  for (const r of rows) {
    const users = [...(await usersOf(d.sql, read.agents, r.engine, r.login, r.machine)).keys()];
    const people = users.length ? users : (await d.sql`select id from people order by id` as { id: number }[]).map((p) => Number(p.id));
    const provider = providerName(read.agents, r.engine);
    await d.sql`update plan_logins set told = true where id = ${r.id}`;
    for (const person of people) {
      if (r.code) await tell(d, person, "lineLoginLinkCode", { provider, machine: r.machine, link: r.link, code: r.code });
      else await tell(d, person, "lineLoginLinkPaste", { provider, machine: r.machine, link: r.link, address: boardAddress(read.settings, d.machine) });
    }
  }
}
