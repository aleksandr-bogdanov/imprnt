import { randomUUID } from "node:crypto";
import type { SQL } from "bun";
import type { Page } from "../board/html.ts";
import { esc, layout, s as said, t, time } from "../board/html.ts";
import { DEFAULTS, ON_OFF, readSettings, saveSettings, underSettingsLock, SETTING_KEYS, SETTINGS, type SettingKey } from "../settings/settings.ts";
import { settleWarnings, warnings } from "../store/store.ts";
import { machineShown } from "../sync/copies.ts";
import { line, type Line } from "../text/catalog.ts";
import { ticksOf } from "./contents.ts";
import { failureSubject, workFailed, workOk, type BackupDeps } from "./copy.ts";
import { installTools } from "./programs.ts";
import { destinationList, relayYandex, setUp, startYandex, switchLine, type SignIn } from "./destinations.ts";
import { goodRuns, lastGood } from "./keep.ts";
import { ARCHIVES, inUse, readRecovery } from "./keys.ts";
import { askNow } from "./loop.ts";
import { archivedHistory, filesIn, restoreOne, restoreAction, recoveryForCopy } from "./restore.ts";

// The Backup page of the Board (page 214): the destination and the switch to a new one, today's good copies, the counts
// kept, failures with their Retry, Back up now, what each machine copies, the settings with their switches, the
// recovery file, and a file restored from any machine's copy. Every line from the catalog (X18).

/** What a press on the page said, and what it shows besides. */
export interface Pressed { notice?: Line; recovery?: string; copy?: number; history?: boolean; signin?: SignIn | null }

const BACKUP_KEYS = SETTING_KEYS.filter((k) => SETTINGS[k].where === "backup");

/** The settings of the page that are switches: on or off, shown as a box to tick (BK06 BK24). */
const SWITCHES = BACKUP_KEYS.filter((k) => (ON_OFF as readonly unknown[]).includes(DEFAULTS()[k]));

export async function backupPage(page: Page, d: BackupDeps, p: Pressed = {}, signal?: AbortSignal): Promise<string> {
  const s = readSettings(d.home.settings);
  const parts: string[] = [];
  if (p.notice) parts.push(`<p>${esc(p.notice)}</p>`);
  if (p.recovery !== undefined) {
    // The recovery file, shown whole, and where to keep it (BK39 BK40).
    parts.push(`<h2>${t(page, "backupRecoveryHeading")}</h2><p>${t(page, "backupKeepRecovery")}</p><textarea readonly rows="12" cols="80">${esc(p.recovery)}</textarea>`);
  }
  // Each failed action with its Retry, which names that one failure, until it is pressed or the same work succeeds (BK21 BK32).
  for (const w of (await warnings(d.sql)).filter((x) => x.kind === "backup-failed")) {
    const subject = w.key.slice(w.key.indexOf(":") + 1);
    const row = (await d.sql`select work, attempt from backup_work where machine = ${w.machine} and (case when action = '' then work else work || ':' || action end) = ${subject}` as { work: string; attempt: string | null }[])[0];
    if (!row?.attempt) continue;
    const { work, attempt } = row;
    parts.push(`<form method="post" action="/backup/retry"><p>${said(page, w.what)} <input type="hidden" name="machine" value="${esc(w.machine)}"><input type="hidden" name="work" value="${esc(work)}"><input type="hidden" name="attempt" value="${esc(attempt)}"><button type="submit">${t(page, "backupRetry")}</button></p></form>`);
  }
  const dests = await inUse(d.sql);
  const choices = destinationList(d);
  const signin = p.signin;
  const pick = `<h2>${t(page, "backupPick")}</h2><p>${t(page, "backupPickAbout")}</p><form method="post" action="/backup/setup">${choices
    .filter((c) => c.ready).map((c) => `<label><input type="radio" name="destination" value="${esc(c.remote)}"> ${esc(c.name)}</label>`).join(" ")}
    <button type="submit">${t(page, dests.length ? "backupUse" : "backupSetUp")}</button></form>`
    + (choices.some((c) => !c.ready) ? `<form method="post" action="/backup/yandex"><button type="submit">${t(page, "backupYandexStart")}</button></form>` : "")
    // The link is the Board's own, which works from any machine's browser, and the address it ends on comes back here.
    + (signin?.state === "waiting" && signin.link ? `<p><a href="/backup/yandex/auth">${t(page, "backupYandexOpen")}</a></p><form method="post" action="/backup/yandex-done"><input type="hidden" name="signin" value="${esc(signin.action)}"><p>${t(page, "backupYandexPaste")}</p><input name="address"> <button type="submit">${t(page, "backupYandexSend")}</button></form>` : "")
    + (signin?.state === "done" ? `<p>${t(page, "backupYandexDone")}</p>` : "");
  if (!dests.length) return layout(page, "navBackup", parts.join("") + `<p>${t(page, "noBackups")}</p>` + pick);
  const active = dests.find((x) => x.state === "active") ?? dests[0]!;
  parts.push(`<p>${t(page, "backupDestination", { name: active.name })}</p>`);
  const sw = await switchLine(d.sql);
  if (sw) parts.push(`<p>${esc(sw)}</p>`);
  if (s.settings.backupDaily === "off" && s.settings.backupFull === "off") parts.push(`<p>${t(page, "backupBothOff")}</p>`);
  parts.push(`<p>${t(page, "backupKeeps", { daily: s.settings.backupDailyKeep, full: s.settings.backupFullKeep })}</p>`);
  const kept = (await d.sql`select kind, count(distinct run)::int as n from backup_copies where destination = ${active.id} and removed_at is null group by kind` as { kind: string; n: number }[]);
  parts.push(`<p>${t(page, "backupCopiesKept", { daily: kept.find((k) => k.kind === "daily")?.n ?? 0, full: kept.find((k) => k.kind === "full")?.n ?? 0 })}</p>`);
  const machines = (await d.sql`select machine from machines where state = 'joined' order by machine` as { machine: string }[]).map((m) => m.machine);
  for (const m of machines) {
    const name = await machineShown(d.sql, m);
    for (const a of ARCHIVES) {
      const good = await lastGood(d, active.id, m, a);
      const archive = line(a === "notes" ? "backupNotes" : "backupChats");
      parts.push(`<p>${good ? t(page, "backupTodayCopies", { machine: name, archive, time: time(page, good) }) : t(page, "backupNoGoodYet", { machine: name, archive })}</p>`);
    }
  }
  parts.push(`<form method="post" action="/backup/now"><button type="submit">${t(page, "backupNow")}</button></form>`);
  parts.push(`<form method="post" action="/backup/recovery"><button type="submit">${t(page, "backupShowRecovery")}</button></form>`);
  // What each machine copies (BK04).
  const ticks: string[] = [];
  for (const m of machines) {
    const tk = await ticksOf(d.sql, m);
    const box = (k: "notes" | "chats" | "settings", label: "backupTickNotes" | "backupTickChats" | "backupTickSettings") =>
      `<label><input type="checkbox" name="${esc(m)}:${k}" value="on"${tk[k] ? " checked" : ""}> ${t(page, label)}</label>`;
    ticks.push(`<p>${esc(await machineShown(d.sql, m))}: ${box("notes", "backupTickNotes")} ${box("chats", "backupTickChats")} ${box("settings", "backupTickSettings")}</p>`);
  }
  parts.push(`<h2>${t(page, "backupTicks")}</h2><form method="post" action="/backup/ticks">${ticks.join("")}<button type="submit">${t(page, "backupTicksSave")}</button></form>`);
  // The settings of page 214; the two copies and Back up secrets are switches (BK06 BK24).
  const fields = BACKUP_KEYS.map((k) => {
    const value = (SETTINGS[k].text as (v: unknown) => string)(s.settings[k]);
    const input = SWITCHES.includes(k)
      ? `<input type="checkbox" id="${k}" name="${k}" value="on"${value === "on" ? " checked" : ""}>`
      : `<input id="${k}" name="${k}" value="${esc(value)}">`;
    return `<div><h3><label for="${k}">${t(page, SETTINGS[k].label)}</label></h3><p>${t(page, SETTINGS[k].about)}</p>${input}</div>`;
  }).join("");
  parts.push(`<form method="post" action="/backup/settings"><input type="hidden" name="version" value="${esc(s.version)}">${fields}<button type="submit">${t(page, "backupSettingsSave")}</button></form>`);
  // A file from any machine's daily or full copy (BK15); one on another machine is restored there.
  const copies = await d.sql`select c.id, c.destination, d.name as destination_name, c.machine, c.archive, c.kind, c.run, c.made_at from backup_copies c join backup_destinations d on d.id = c.destination where c.removed_at is null order by c.made_at desc, c.id desc` as { id: number; destination: number; destination_name: string; machine: string; archive: string; kind: string; run: string; made_at: Date }[];
  const list: string[] = [];
  const eligible = new Map<string, Awaited<ReturnType<typeof goodRuns>>>();
  for (const c of copies) {
    const group = `${c.destination}:${c.machine}`;
    if (!eligible.has(group)) eligible.set(group, await goodRuns(d.sql, c.destination, c.machine, { checked: false }));
    if (!eligible.get(group)!.some((r) => r.run === c.run && r.kind === c.kind)) continue;
    list.push(`<li><a href="/backup?copy=${Number(c.id)}">${t(page, "backupRestoreCopy", { destination: c.destination_name, machine: await machineShown(d.sql, c.machine), kind: c.kind === "full" ? line("backupActionFull") : line("backupActionDaily"), archive: line(c.archive === "notes" ? "backupNotes" : "backupChats"), time: time(page, new Date(c.made_at)) })}</a></li>`);
  }
  let files = "";
  if (p.copy !== undefined && p.history) {
    const rows = await archivedHistory(d, p.copy, signal);
    parts.push(`<h2>${t(page, "chatHistoryHeading")}</h2>` + (rows === null ? `<p>${t(page, "backupHistoryUnavailable")}</p>`
      : `<ul>${rows.map((r) => `<li><strong>${esc(r.name)}</strong> <time>${esc(time(page, new Date(r.at)))}</time><p>${esc(r.text)}</p>${r.answer === null ? "" : `<p>${esc(r.answer)}</p>`}</li>`).join("")}</ul>`));
  }
  if (p.copy !== undefined) {
    const root = (await d.sql`select machine, archive from backup_copies where id = ${p.copy}` as { machine: string; archive: string }[])[0];
    if (root?.archive === "chats") parts.push(`<p><a href="/backup?copy=${p.copy}&history=1">${t(page, "backupReadHistory")}</a></p>`);
    if (copies.some((c) => Number(c.id) === p.copy)) parts.push(`<form method="post" action="/backup/recovery"><input type="hidden" name="copy" value="${p.copy}"><button type="submit">${t(page, "backupCopyRecovery")}</button></form>`);
    files = (await filesIn(d, p.copy, signal)).map((f) => `<form method="post" action="/backup/restore"><input type="hidden" name="copy" value="${p.copy}"><input type="hidden" name="file" value="${esc(f)}">${esc(shownPath(f, root?.machine === d.machine ? d.home.root : null))} <button type="submit">${t(page, "backupRestoreThis")}</button></form>`).join("");
  }
  const asked = await d.sql`select machine, file, said from backup_restores where asked_at > ${new Date(d.clock.now().getTime() - 86_400_000)} order by id` as { machine: string; file: string; said: { text: string } | null }[];
  const answers = asked.map((q) => `<p>${q.said ? esc(q.said.text) : t(page, "backupRestoreWaiting", { machine: q.machine })}</p>`).join("");
  parts.push(`<h2>${t(page, "backupRestoreHeading")}</h2><p>${t(page, "backupRestorePick")}</p>${answers}<ul>${list.join("")}</ul>${files}`);
  parts.push(pick);
  return layout(page, "navBackup", parts.join(""));
}

/** A file as the picker shows it: no path of the machine's own (X03), a shared note by its place in the zone. */
function shownPath(f: string, root: string | null): string {
  if (f.startsWith("zone:")) return f.slice(5);
  if (root && f.startsWith(root + "/")) return f.slice(root.length + 1);
  return f.replace(/^.*?\/(people|files)\//, "$1/");
}

/** The Board's own part a press needs: the Yandex sign-in it runs, ended with the Board, and how a late outcome is kept. */
export interface BackupBoard { signin: SignIn | null; signing?: Promise<void>; later?: (work: (sql: SQL) => Promise<void>) => Promise<void> }

/** A press on the Backup page; what it said. */
export async function backupPress(d: BackupDeps, b: BackupBoard, action: string, form: { get(name: string): unknown }, signal?: AbortSignal): Promise<Pressed | null> {
  const text = (k: string) => String(form.get(k) ?? "");
  const s = readSettings(d.home.settings).settings;
  const yandex = async (action: string = randomUUID()): Promise<Pressed> => {
    const before = b.signing;
    let release!: () => void;
    b.signing = new Promise<void>((resolve) => { release = resolve; });
    await before;
    try {
      if (b.signin) { await b.signin.run.end(); await b.signin.finished; }
      const tools = await installTools(d, signal);
      b.signin = tools === true ? startYandex(d, async (ok) => {
        await b.later?.((sql) => ok ? workOk(sql, d.machine, "yandex", d.clock.now(), action) : workFailed(sql, s, d.machine, "yandex", { key: "backupReasonYandex" }, d.clock.now(), { action }).then(() => {}));
      }, action) : null;
      if (!b.signin) await workFailed(d.sql, s, d.machine, "yandex", typeof tools === "object" ? tools : { key: "backupToolsMissing" }, d.clock.now(), { action });
      return {};
    } finally { release(); }
  };
  const setup = async (destination: string): Promise<Pressed> => {
    // One press: the tools, the keys, the archives and the recovery file it ends by showing (BK20 BK39).
    const done = await setUp(d, destination, signal);
    return done.ok ? { recovery: done.recovery, ...(done.switching ? { notice: (await switchLine(d.sql)) ?? undefined } : {}) } : { notice: done.line };
  };
  const restore = async (copy: number, file: string, again = false): Promise<Pressed> => {
    // One handed to its own machine is that machine's to do, and to fail.
    const { said, done } = await restoreOne(d, copy, file, signal, again);
    if (done === "restored") await workOk(d.sql, d.machine, "restore", d.clock.now(), restoreAction(copy, file));
    if (done === "failed") await workFailed(d.sql, s, d.machine, "restore", { key: "backupReasonRestore" }, d.clock.now(), { args: { copy, file }, action: restoreAction(copy, file) });
    return { notice: said, copy };
  };
  switch (action) {
    case "setup": return await setup(text("destination"));
    case "yandex": return await yandex();
    case "yandex-done": {
      // The address the browser ended on, handed back to rclone where it listens (BK18); one it does not take, a refusal
      // with no code in it among them, is a failed sign-in, which stays with its Retry (BK21).
      const signin = b.signin;
      if (!signin || text("signin") !== signin.action) return { notice: line("backupYandexNotTaken") };
      if (await relayYandex(signin, text("address"), signal)) return { notice: line("backupYandexSent") };
      await workFailed(d.sql, s, d.machine, "yandex", { key: "backupReasonYandex" }, d.clock.now(), { action: signin.action });
      return { notice: line("backupYandexNotTaken") };
    }
    case "now": {
      await askNow(d);
      return { notice: line("backupNowAsked") };
    }
    case "recovery": {
      const selected = text("copy");
      const recovery = selected ? await recoveryForCopy(d, Number(selected)) : readRecovery(d.home);
      return recovery === null ? { notice: line("backupRestoreGone") } : { recovery, ...(selected ? { notice: line("backupCopyRecoveryAbout") } : {}) };
    }
    case "retry": {
      // A Retry runs the work again now, with what it was asked to do; its line goes with the very failure it was pressed
      // on, named by its own attempt, in one transaction, so one that fails again meanwhile stays (BK21).
      const machine = text("machine");
      const work = text("work");
      const attempt = text("attempt");
      if (!["daily", "full", "remove", "cleanup", "check", "setup", "restore", "yandex"].includes(work) || !attempt) return null;
      const args = await d.sql.begin(async (tx) => {
        const row = (await tx`update backup_work set attempt = null, next_try_at = ${d.clock.now()}, not_before = null where machine = ${machine} and work = ${work} and attempt = ${attempt} and due returning args, action` as { args: Record<string, unknown> | null; action: string }[])[0];
        if (!row) return undefined;
        if (work === "daily" || work === "full") await tx`insert into backup_requests (machine, asked_at, manual) values (${machine}, ${d.clock.now()}, true)`;
        await settleWarnings(tx as unknown as SQL, machine, ["backup-failed"], [], d.clock.now(), failureSubject(work, row.action));
        return { ...row.args, action: row.action } as Record<string, unknown>;
      });
      if (args === undefined) return { notice: line("backupRetried") };
      if (work === "setup" && typeof args.destination === "string") return await setup(args.destination);
      if (work === "yandex") return await yandex(String(args.action));
      if (work === "restore" && typeof args.copy === "number" && typeof args.file === "string") return await restore(args.copy, args.file, true);
      return { notice: line("backupRetried") };
    }
    case "ticks": {
      const machines = (await d.sql`select machine from machines where state = 'joined'` as { machine: string }[]).map((m) => m.machine);
      for (const m of machines) {
        const on = (k: string) => form.get(`${m}:${k}`) === "on";
        await d.sql`insert into backup_ticks (machine, notes, chats, settings) values (${m}, ${on("notes")}, ${on("chats")}, ${on("settings")})
                    on conflict (machine) do update set notes = excluded.notes, chats = excluded.chats, settings = excluded.settings`;
      }
      return { notice: line("settingsSaved") };
    }
    case "settings": {
      const typed: Partial<Record<SettingKey, string>> = {};
      for (const k of BACKUP_KEYS) {
        const v = form.get(k);
        // A switch not ticked sends nothing: it is off.
        if (SWITCHES.includes(k)) typed[k] = v === "on" ? ON_OFF[0] : ON_OFF[1];
        else if (typeof v === "string") typed[k] = v;
      }
      const saved = await underSettingsLock(d.sql, () => saveSettings(d.home.settings, typed, text("version")));
      return { notice: saved.ok ? line("settingsSaved") : saved.line };
    }
    case "restore": {
      const copy = Number(text("copy"));
      if (!Number.isInteger(copy)) return null;
      return await restore(copy, text("file"));
    }
  }
  return null;
}
