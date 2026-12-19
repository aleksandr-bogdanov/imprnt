import { randomUUID } from "node:crypto";
import type { SQL } from "bun";
import type { Page } from "../board/html.ts";
import { confirm, dot, esc, field, layout, refused, s as said, section, t, time, toast } from "../board/html.ts";
import { DEFAULTS, ON_OFF, readSettings, saveSettings, underSettingsLock, SETTING_KEYS, SETTINGS, type SettingKey } from "../settings/settings.ts";
import { settleWarnings, warnings } from "../store/store.ts";
import { machineShown } from "../sync/copies.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { ticksOf } from "./contents.ts";
import { failureSubject, workFailed, workOk, type BackupDeps } from "./copy.ts";
import { installTools } from "./programs.ts";
import { destinationList, relayYandex, setUp, startYandex, switchLine, type SignIn } from "./destinations.ts";
import { goodRuns, lastGood as lastGood_ } from "./keep.ts";
import { ARCHIVES, inUse, readRecovery } from "./keys.ts";
import { askNow } from "./loop.ts";
import { archivedHistory, filesIn, restoreOne, restoreAction, recoveryForCopy } from "./restore.ts";

// The Backup page of the Board (page 214): the destination and the switch to a new one, today's good copies, the counts
// kept, failures with their Retry, Back up now, what each machine copies, the settings with their switches, the
// recovery file, and a file restored from any machine's copy. Every line from the catalog (X18).

/** What a press on the page said, and what it shows besides. */
export interface Pressed { notice?: Line; recovery?: string; copy?: number; history?: boolean; signin?: SignIn | null; draft?: Partial<Record<SettingKey, string>> }

const BACKUP_KEYS = SETTING_KEYS.filter((k) => SETTINGS[k].where === "backup");

/** The settings of the page that are switches: on or off, shown as a box to tick (BK06 BK24). */
const SWITCHES = BACKUP_KEYS.filter((k) => (ON_OFF as readonly unknown[]).includes(DEFAULTS()[k]));

/**
 * The number settings of the page, each with the word its number counts (BK06): a number field for the phone's number
 * pad, its form sent with no browser check, so the server's own refusal is the only one.
 */
const UNITS: Partial<Record<SettingKey, LineKey>> = {
  backupDailyKeep: "backupUnitCopies", backupFullKeep: "backupUnitCopies", backupFirstRetry: "backupUnitMinutes",
  backupLongestRetry: "backupUnitMinutes", backupCheckPeriod: "backupUnitDays", backupWarningTime: "backupUnitHours",
};

/** The lines that only confirm a press: they fade; a failure, a refusal or a restore's outcome stays to be read. */
const FADES = () => new Set<string>([line("settingsSaved"), line("backupNowAsked"), line("backupRetried"), line("backupYandexSent")]);
/** Whether a press's line stays on screen: the Backup page's toast and the API's notice say the same (BD64). */
export const backupStays = (notice: string): boolean => refused(notice) || !FADES().has(notice);

/** Periods a full copy is often made after, offered as suggestions: any period the setting takes may be typed. */
const PERIODS = ["1 week", "2 weeks", "1 month", "3 months"];

/** A setting's field: a switch is a box to tick (its press maps an unticked box to off), a time a time, a number a number. */
function settingField(page: Page, k: SettingKey, value: string): string {
  const label = t(page, SETTINGS[k].label);
  const about = t(page, SETTINGS[k].about);
  if (SWITCHES.includes(k)) {
    return `<div class="field bk-switch"><label><input type="checkbox" id="${k}" name="${k}" value="on"${value === "on" ? " checked" : ""}> ${label}</label><p class="hint">${about}</p></div>`;
  }
  const unit = UNITS[k];
  const control = k === "backupTime" ? `<input id="${k}" name="${k}" type="time" value="${esc(value)}" class="short">`
    : k === "backupZone" ? `<input id="${k}" name="${k}" value="${esc(value)}" list="bk-zones" autocomplete="off">`
    : k === "backupFullPeriod" ? `<input id="${k}" name="${k}" value="${esc(value)}" list="bk-periods" autocomplete="off" class="short">`
    : unit ? `<div class="with-unit"><input id="${k}" name="${k}" value="${esc(value)}" type="number" inputmode="numeric" min="1" step="1" class="short"><span class="unit">${t(page, unit)}</span></div>`
    : `<input id="${k}" name="${k}" value="${esc(value)}">`;
  return field(k, label, control, about);
}

/** Every zone this machine knows, the one set kept even when it is an alias the list lacks. */
const zonesList = (now: string) => {
  const all = Intl.supportedValuesOf("timeZone");
  return `<datalist id="bk-zones">${(all.includes(now) ? all : [now, ...all]).map((z) => `<option value="${esc(z)}"></option>`).join("")}</datalist>`;
};

export async function backupPage(page: Page, d: BackupDeps, p: Pressed = {}, signal?: AbortSignal): Promise<string> {
  const s = readSettings(d.home.settings);
  const parts: string[] = [];
  // What the press did, at the foot of the screen; a line that says it did not happen stays.
  if (p.notice) toast(page, esc(p.notice), backupStays(p.notice));
  if (p.recovery !== undefined) {
    // The recovery file, shown whole, and where to keep it (BK39 BK40): the answer to the press, so it comes first.
    parts.push(`<div class="card bk-recovery"><h2>${t(page, "backupRecoveryHeading")}</h2><p class="note strong">${t(page, "backupKeepRecovery")}</p><textarea readonly rows="12" cols="80">${esc(p.recovery)}</textarea></div>`);
  }
  // Each failed action with its Retry, which names that one failure, until it is pressed or the same work succeeds (BK21 BK32).
  const failures: string[] = [];
  for (const w of (await warnings(d.sql)).filter((x) => x.kind === "backup-failed")) {
    const subject = w.key.slice(w.key.indexOf(":") + 1);
    const row = (await d.sql`select work, attempt from backup_work where machine = ${w.machine} and (case when action = '' then work else work || ':' || action end) = ${subject}` as { work: string; attempt: string | null }[])[0];
    if (!row?.attempt) continue;
    const { work, attempt } = row;
    failures.push(`<li><form method="post" action="/backup/retry"><p class="bk-fail">${dot("bad")}<span>${said(page, w.what)}</span> <input type="hidden" name="machine" value="${esc(w.machine)}"><input type="hidden" name="work" value="${esc(work)}"><input type="hidden" name="attempt" value="${esc(attempt)}"><button type="submit" class="quiet">${t(page, "backupRetry")}</button></p></form></li>`);
  }
  const failed = failures.length ? `<ul class="rows bk-fails">${failures.join("")}</ul>` : "";
  const dests = await inUse(d.sql);
  const choices = destinationList(d);
  const ready = choices.filter((c) => c.ready);
  const signin = p.signin;
  // With no destination ready there is nothing to pick: the page says so and offers the one way to get one.
  const pickForm = ready.length
    ? `<form method="post" action="/backup/setup"><div class="bk-choices" role="radiogroup">${ready.map((c, i) => `<label><input type="radio" name="destination" value="${esc(c.remote)}"${ready.length === 1 && i === 0 && !dests.length ? " checked" : ""}> ${esc(c.name)}</label>`).join("")}</div>` +
      `<div class="actions"><button type="submit">${t(page, dests.length ? "backupUse" : "backupSetUp")}</button></div></form>`
    : `<p class="note">${t(page, dests.length ? "backupNoOtherRemote" : "backupNoRemote")}</p>`;
  const yandex = (choices.some((c) => !c.ready) ? `<form method="post" action="/backup/yandex"><button type="submit"${ready.length ? ` class="quiet"` : ""}>${t(page, "backupYandexStart")}</button></form>` : "")
    // The link is the Board's own, which works from any machine's browser, and the address it ends on comes back here.
    + (signin?.state === "waiting" && signin.link ? `<ol class="trail bk-signin"><li data-state="running"><a href="/backup/yandex/auth">${t(page, "backupYandexOpen")}</a></li><li data-state="pending"><form method="post" action="/backup/yandex-done"><input type="hidden" name="signin" value="${esc(signin.action)}">${field("bk-address", t(page, "backupYandexPaste"), `<input id="bk-address" name="address" type="url" inputmode="url" autocomplete="off">`)}<div class="actions"><button type="submit">${t(page, "backupYandexSend")}</button></div></form></li></ol>` : "")
    + (signin?.state === "done" ? `<p class="note">${t(page, "backupYandexDone")}</p>` : "");
  const pickInner = `<p class="soft">${t(page, "backupPickAbout")}</p>${pickForm}${yandex}`;
  if (!dests.length) {
    return layout(page, "navBackup", parts.join("") + (failed ? `<div class="card">${failed}</div>` : "") +
      `<div class="empty-state"><p>${t(page, "noBackups")}</p><p>${t(page, "backupNoneAbout")}</p></div>` +
      `<div class="card bk-pick"><h2>${t(page, "backupPick")}</h2>${pickInner}</div>`);
  }
  const active = dests.find((x) => x.state === "active") ?? dests[0]!;
  const now = d.clock.now().getTime();
  const late = Number(s.settings.backupWarningTime) * 3_600_000;
  const machines = (await d.sql`select machine from machines where state = 'joined' order by machine` as { machine: string }[]).map((m) => m.machine);
  // The state first: where the copies go, then each machine's last good copy of each archive, then what failed.
  // A machine late with a copy, or with none, is named first, in words that say so; one whose two archives landed in the
  // same minute takes one line.
  const behind: string[] = [];
  const lastGood: string[] = [];
  const ok = `<span class="dot ok" aria-hidden="true"></span>`;
  for (const m of machines) {
    const name = await machineShown(d.sql, m);
    const goods = await Promise.all(ARCHIVES.map(async (a) => ({ a, good: await lastGood_(d, active.id, m, a) })));
    const fine = goods.filter((g) => g.good && now - g.good.getTime() <= late);
    const at = fine.map((g) => time(page, g.good!));
    if (fine.length === 2 && at[0] === at[1]) lastGood.push(`<li>${ok}<span>${t(page, "backupBothCopies", { machine: name, time: at[0]! })}</span></li>`);
    for (const { a, good } of goods) {
      const archive = line(a === "notes" ? "backupNotes" : "backupChats");
      if (!good) behind.push(`<li>${dot("bad")}<span>${t(page, "backupNoGoodYet", { machine: name, archive })}</span></li>`);
      else if (now - good.getTime() > late) behind.push(`<li>${dot("bad")}<span>${t(page, "backupLate", { machine: name, archive, time: time(page, good), hours: Number(s.settings.backupWarningTime) })}</span></li>`);
      else if (!(fine.length === 2 && at[0] === at[1])) lastGood.push(`<li>${ok}<span>${t(page, "backupTodayCopies", { machine: name, archive, time: time(page, good) })}</span></li>`);
    }
  }
  const sw = await switchLine(d.sql);
  const kept = (await d.sql`select kind, count(distinct run)::int as n from backup_copies where destination = ${active.id} and removed_at is null group by kind` as { kind: string; n: number }[]);
  const both = s.settings.backupDaily === "off" && s.settings.backupFull === "off" ? `<p class="note strong">${t(page, "backupBothOff")}</p>` : "";
  const state = `<div class="card bk-state"><div class="card-head"><h2>${t(page, "backupDestination", { name: active.name })}</h2></div>` +
    (sw ? `<p class="note">${esc(sw)}</p>` : "") + both +
    failed + (behind.length || lastGood.length ? `<ul class="rows bk-good">${behind.join("")}${lastGood.join("")}</ul>` : "") +
    `<p class="soft small">${t(page, "backupKeeps", { daily: s.settings.backupDailyKeep, full: s.settings.backupFullKeep })} ${t(page, "backupCopiesKept", { daily: kept.find((k) => k.kind === "daily")?.n ?? 0, full: kept.find((k) => k.kind === "full")?.n ?? 0 })}</p>` +
    `<div class="actions"><form method="post" action="/backup/now"><button type="submit">${t(page, "backupNow")}</button></form>` +
    `<form method="post" action="/backup/recovery"><button type="submit" class="quiet">${t(page, "backupShowRecovery")}</button></form></div></div>`;
  // What each machine copies (BK04).
  const ticks: string[] = [];
  for (const m of machines) {
    const tk = await ticksOf(d.sql, m);
    const box = (k: "notes" | "chats" | "settings", label: "backupTickNotes" | "backupTickChats" | "backupTickSettings") =>
      `<label><input type="checkbox" name="${esc(m)}:${k}" value="on"${tk[k] ? " checked" : ""}> ${t(page, label)}</label>`;
    ticks.push(`<fieldset class="bk-ticks"><legend>${esc(await machineShown(d.sql, m))}</legend>${box("notes", "backupTickNotes")}${box("chats", "backupTickChats")}${box("settings", "backupTickSettings")}</fieldset>`);
  }
  const ticksForm = `<form method="post" action="/backup/ticks#ticks">${ticks.join("")}<div class="actions"><button type="submit">${t(page, "backupTicksSave")}</button></div></form>`;
  // The settings of page 214; the two copies and Back up secrets are switches (BK06 BK24).
  // A refused save shows what was typed again, in its open section, so nothing typed is lost.
  const fields = BACKUP_KEYS.map((k) => settingField(page, k, p.draft?.[k] ?? (SETTINGS[k].text as (v: unknown) => string)(s.settings[k]))).join("");
  const settingsForm = `<form method="post" action="/backup/settings#settings"><input type="hidden" name="version" value="${esc(s.version)}"><div class="fields c2">${fields}</div>` +
    `${zonesList(String(s.settings.backupZone))}<datalist id="bk-periods">${PERIODS.map((x) => `<option value="${x}"></option>`).join("")}</datalist>` +
    `<div class="actions"><button type="submit" formnovalidate>${t(page, "backupSettingsSave")}</button></div></form>`;
  // A file from any machine's daily or full copy (BK15); one on another machine is restored there.
  const copies = await d.sql`select c.id, c.destination, d.name as destination_name, c.machine, c.archive, c.kind, c.run, c.made_at from backup_copies c join backup_destinations d on d.id = c.destination where c.removed_at is null order by c.made_at desc, c.id desc` as { id: number; destination: number; destination_name: string; machine: string; archive: string; kind: string; run: string; made_at: Date }[];
  const list: string[] = [];
  const places = new Set(copies.map((c) => c.destination)).size;
  const eligible = new Map<string, Awaited<ReturnType<typeof goodRuns>>>();
  for (const c of copies) {
    const group = `${c.destination}:${c.machine}`;
    if (!eligible.has(group)) eligible.set(group, await goodRuns(d.sql, c.destination, c.machine, { checked: false }));
    if (!eligible.get(group)!.some((r) => r.run === c.run && r.kind === c.kind)) continue;
    const picked = p.copy === Number(c.id);
    // The destination is named only when the copies are at more than one.
    const words = t(page, places > 1 ? "backupRestoreCopyAt" : "backupRestoreCopy", { destination: c.destination_name, machine: await machineShown(d.sql, c.machine), kind: c.kind === "full" ? line("backupActionFull") : line("backupActionDaily"), archive: line(c.archive === "notes" ? "backupNotes" : "backupChats"), time: time(page, new Date(c.made_at)) });
    list.push(`<li${picked ? ` class="bk-picked"` : ""}><a href="/backup?copy=${Number(c.id)}#restore"${picked ? ` aria-current="true"` : ""}>${words}</a></li>`);
  }
  const restore: string[] = [];
  if (p.copy !== undefined && p.history) {
    const rows = await archivedHistory(d, p.copy, signal);
    restore.push(rows === null ? `<p class="note">${t(page, "backupHistoryUnavailable")}</p>`
      : `<h3>${t(page, "chatHistoryHeading")}</h3>` + (`<ul class="rows">${rows.map((r) => `<li><strong>${esc(r.name)}</strong> <time>${esc(time(page, new Date(r.at)))}</time><p>${esc(r.text)}</p>${r.answer === null ? "" : `<p>${esc(r.answer)}</p>`}</li>`).join("")}</ul>`));
  }
  if (p.copy !== undefined) {
    const root = (await d.sql`select machine, archive from backup_copies where id = ${p.copy}` as { machine: string; archive: string }[])[0];
    const more = [
      root?.archive === "chats" && !p.history ? `<a class="btn quiet" href="/backup?copy=${p.copy}&amp;history=1#restore">${t(page, "backupReadHistory")}</a>` : "",
      copies.some((c) => Number(c.id) === p.copy) ? `<form method="post" action="/backup/recovery"><input type="hidden" name="copy" value="${p.copy}"><button type="submit" class="quiet">${t(page, "backupCopyRecovery")}</button></form>` : "",
    ].join("");
    if (more) restore.push(`<div class="actions">${more}</div>`);
    // Restoring replaces the file on its machine, so the press asks once, in place.
    const files = (await filesIn(d, p.copy, signal)).map((f) => {
      const shown = esc(shownPath(f, root?.machine === d.machine ? d.home.root : null));
      return `<li><span class="mono bk-file">${shown}</span>${confirm(t(page, "backupRestoreThis"), t(page, "backupConfirmRestore", { file: shownPath(f, root?.machine === d.machine ? d.home.root : null) }),
        `<form method="post" action="/backup/restore"><input type="hidden" name="copy" value="${p.copy}"><input type="hidden" name="file" value="${esc(f)}"><button type="submit">${t(page, "backupRestoreThis")}</button></form>`)}</li>`;
    });
    if (files.length) restore.push(`<ul class="rows bk-files">${files.join("")}</ul>`);
    else if (!p.history) restore.push(`<p class="note">${t(page, "backupFilesNone")}</p>`);
  }
  const asked = await d.sql`select machine, file, said from backup_restores where asked_at > ${new Date(d.clock.now().getTime() - 86_400_000)} order by id` as { machine: string; file: string; said: { text: string } | null }[];
  const answers = asked.map((q) => `<p class="note">${q.said ? esc(q.said.text) : t(page, "backupRestoreWaiting", { machine: q.machine })}</p>`).join("");
  const restoreInner = `<p class="soft">${t(page, "backupRestorePick")}</p>${answers}<ul class="rows bk-copies">${list.join("")}</ul>${restore.join("")}`;
  const restoreSection = section("restore", t(page, "backupRestoreHeading"), restoreInner, { open: p.copy !== undefined || asked.length > 0 });
  const setup = section("ticks", t(page, "backupTicks"), ticksForm) + section("settings", t(page, "backupSettingsHeading"), settingsForm, { open: !!p.draft }) +
    section("destination", t(page, "backupPick"), pickInner, { open: !!signin });
  // A picked copy is what the person is working on, so its files come right after the state.
  return layout(page, "navBackup", parts.join("") + state + restoreSection + `<h2 class="lab"><span>${t(page, "backupSetupHeading")}</span></h2>` + setup);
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
      return recovery === null ? { notice: line(selected ? "backupRestoreGone" : "backupRecoveryMissing") } : { recovery, ...(selected ? { notice: line("backupCopyRecoveryAbout") } : {}) };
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
      return saved.ok ? { notice: line("settingsSaved") } : { notice: saved.line, draft: typed };
    }
    case "restore": {
      const copy = Number(text("copy"));
      if (!Number.isInteger(copy)) return null;
      return await restore(copy, text("file"));
    }
  }
  return null;
}
