import { randomUUID } from "node:crypto";
import type { SQL } from "bun";
import type { Page } from "../board/html.ts";
import { confirm, dot, esc, field, layout, refused, s as said, section, t, time, toast } from "../board/html.ts";
import { unitSpan } from "../board/units.ts";
import { DEFAULTS, ON_OFF, readSettings, saveSettings, underSettingsLock, SETTING_KEYS, SETTINGS, type SettingKey, type Settings } from "../settings/settings.ts";
import { settleWarnings, warnings, type Said } from "../store/store.ts";
import { machineShown } from "../sync/copies.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { ticksOf } from "./contents.ts";
import { failureSubject, workFailed, workOk, type BackupDeps } from "./copy.ts";
import { installTools } from "./programs.ts";
import { destinationList, relayYandex, setUp, startYandex, switchLine, type Choice, type SignIn } from "./destinations.ts";
import { goodRuns } from "./keep.ts";
import { ARCHIVES, inUse, readRecovery, type Archive } from "./keys.ts";
import { askNow } from "./loop.ts";
import { archivedHistory, filesIn, restoreOne, restoreAction, recoveryForCopy } from "./restore.ts";
import type { HistoryEntry } from "./history-transcript.ts";

// The Backup page of the Board (page 214): the destination and the switch to a new one, today's good copies, the counts
// kept, failures with their Retry, Back up now, what each machine copies, the settings with their switches, the
// recovery file, and a file restored from any machine's copy. Every line from the catalog (X18).

/** What a press on the page said, and what it shows besides. */
export interface Pressed { notice?: Line; recovery?: string; copy?: number; history?: boolean; signin?: SignIn | null; draft?: Partial<Record<SettingKey, string>> }

export const BACKUP_KEYS = SETTING_KEYS.filter((k) => SETTINGS[k].where === "backup");

/** The settings of the page that are switches: on or off, shown as a box to tick (BK06 BK24). */
export const SWITCHES = BACKUP_KEYS.filter((k) => (ON_OFF as readonly unknown[]).includes(DEFAULTS()[k]));

/**
 * The number settings of the page, each with the word its number counts (BK06): a number field for the phone's number
 * pad, its form sent with no browser check, so the server's own refusal is the only one.
 */
export const UNITS: Partial<Record<SettingKey, LineKey>> = {
  backupDailyKeep: "unitCopies", backupFullKeep: "unitCopies", backupFirstRetry: "unitMinutes",
  backupLongestRetry: "unitMinutes", backupCheckPeriod: "unitDays", backupWarningTime: "unitHours",
};

/** What a time setting does, for the page and the API, which show its unit beside its value; the install's list says it in words. */
const HELP: Partial<Record<SettingKey, LineKey>> = {
  backupFirstRetry: "helpBackupFirstRetry", backupLongestRetry: "helpBackupLongestRetry", backupCheckPeriod: "helpBackupCheckPeriod", backupWarningTime: "helpBackupWarningTime",
};
export const backupHelp = (k: SettingKey): LineKey => HELP[k] ?? SETTINGS[k].about;

/** The lines that only confirm a press: they fade; a failure, a refusal or a restore's outcome stays to be read. */
const FADES = () => new Set<string>([line("settingsSaved"), line("backupNowAsked"), line("backupRetried"), line("backupYandexSent")]);
/** Whether a press's line stays on screen: the Backup page's toast and the API's notice say the same (BD64). */
export const backupStays = (notice: string): boolean => refused(notice) || !FADES().has(notice);

/** Periods a full copy is often made after, offered as suggestions: any period the setting takes may be typed. */
export const PERIODS = ["1 week", "2 weeks", "1 month", "3 months"];

/** A setting's field: a switch is a box to tick (its press maps an unticked box to off), a time a time, a number a number. */
function settingField(page: Page, k: SettingKey, value: string): string {
  const label = t(page, SETTINGS[k].label);
  const about = t(page, backupHelp(k));
  if (SWITCHES.includes(k)) {
    return `<div class="field bk-switch"><label><input type="checkbox" id="${k}" name="${k}" value="on"${value === "on" ? " checked" : ""}> ${label}</label><p class="hint">${about}</p></div>`;
  }
  const unit = UNITS[k];
  const control = k === "backupTime" ? `<input id="${k}" name="${k}" type="time" value="${esc(value)}" class="short">`
    : k === "backupZone" ? `<input id="${k}" name="${k}" value="${esc(value)}" list="bk-zones" autocomplete="off">`
    : k === "backupFullPeriod" ? `<input id="${k}" name="${k}" value="${esc(value)}" list="bk-periods" autocomplete="off" class="short">`
    : unit ? `<div class="with-unit"><input id="${k}" name="${k}" value="${esc(value)}" type="number" inputmode="numeric" min="1" step="1" class="short">${unitSpan(page, unit, value)}</div>`
    : `<input id="${k}" name="${k}" value="${esc(value)}">`;
  return field(k, label, control, about);
}

/** Every zone this machine knows, the one set kept even when it is an alias the list lacks. */
const zonesList = (now: string) => {
  const all = Intl.supportedValuesOf("timeZone");
  return `<datalist id="bk-zones">${(all.includes(now) ? all : [now, ...all]).map((z) => `<option value="${esc(z)}"></option>`).join("")}</datalist>`;
};

/** A machine's archive at the active destination: its last good copy, of which kind, and how many copies are kept (BK12 BK23). */
export interface ArchiveCopies { archive: Archive; good: Date | null; kind: string | null; kept: number }

/** A failed action with its Retry, named by its own attempt (BK21 BK32). */
export interface Failure { machine: string; work: string; attempt: string; what: Said }

/** A copy a file is restored from (BK15 BK35): only a good one, named by its destination when there are several. */
export interface RestoreCopy { id: number; destination: string; machine: string; machineName: string; archive: Archive; kind: string; at: Date }

/**
 * What the Backup page shows, read once for the page and for the API alike (BD61 BD62). `files` and `history` of a
 * picked copy are read from its archive only when asked for: null when they were not read.
 */
export interface BackupData {
  pressed: Pressed;
  version: string; settings: Settings;
  failures: Failure[];
  dests: { id: number; name: string; state: string }[];
  choices: Choice[];
  signin: SignIn | null;
  active?: { id: number; name: string };
  switching: string | null;
  kept: { daily: number; full: number };
  now: number; late: number;
  machines: { machine: string; name: string; archives: ArchiveCopies[]; ticks: { notes: boolean; chats: boolean; settings: boolean } }[];
  copies: RestoreCopy[];
  places: number;
  picked?: { copy: number; machine: string | null; archive: string | null; listed: boolean; files: { file: string; shown: string }[] | null; history?: HistoryEntry[] | null };
  asked: { machine: string; said: string | null }[];
}

/** Reads the Backup page's facts. `archives`: a picked copy's files and history are read from the archive too. */
export async function backupData(d: BackupDeps, p: Pressed = {}, signal?: AbortSignal, archives = true): Promise<BackupData> {
  const r = readSettings(d.home.settings);
  const failures: Failure[] = [];
  for (const w of (await warnings(d.sql)).filter((x) => x.kind === "backup-failed")) {
    const subject = w.key.slice(w.key.indexOf(":") + 1);
    const row = (await d.sql`select work, attempt from backup_work where machine = ${w.machine} and (case when action = '' then work else work || ':' || action end) = ${subject}` as { work: string; attempt: string | null }[])[0];
    if (row?.attempt) failures.push({ machine: w.machine, work: row.work, attempt: row.attempt, what: w.what });
  }
  const dests = await inUse(d.sql);
  const active = dests.find((x) => x.state === "active") ?? dests[0];
  const joined = (await d.sql`select machine from machines where state = 'joined' order by machine` as { machine: string }[]).map((m) => m.machine);
  const kept = active ? await d.sql`select machine, archive, count(*)::int as n from backup_copies where destination = ${active.id} and removed_at is null group by machine, archive` as { machine: string; archive: string; n: number }[] : [];
  const machines: BackupData["machines"] = [];
  for (const m of joined) {
    const runs = active ? await goodRuns(d.sql, active.id, m) : [];
    const archives = ARCHIVES.map((a): ArchiveCopies => {
      const run = runs.find((x) => x.parts.includes(a));
      return { archive: a, good: run?.at ?? null, kind: run?.kind ?? null, kept: kept.find((k) => k.machine === m && k.archive === a)?.n ?? 0 };
    });
    machines.push({ machine: m, name: await machineShown(d.sql, m), archives, ticks: await ticksOf(d.sql, m) });
  }
  const byKind = active ? await d.sql`select kind, count(distinct run)::int as n from backup_copies where destination = ${active.id} and removed_at is null group by kind` as { kind: string; n: number }[] : [];
  const rows = await d.sql`select c.id, c.destination, d.name as destination_name, c.machine, c.archive, c.kind, c.run, c.made_at from backup_copies c join backup_destinations d on d.id = c.destination where c.removed_at is null order by c.made_at desc, c.id desc` as { id: number; destination: number; destination_name: string; machine: string; archive: Archive; kind: string; run: string; made_at: Date }[];
  const eligible = new Map<string, Awaited<ReturnType<typeof goodRuns>>>();
  const copies: RestoreCopy[] = [];
  for (const c of rows) {
    const group = `${c.destination}:${c.machine}`;
    if (!eligible.has(group)) eligible.set(group, await goodRuns(d.sql, c.destination, c.machine, { checked: false }));
    if (!eligible.get(group)!.some((x) => x.run === c.run && x.kind === c.kind)) continue;
    copies.push({ id: Number(c.id), destination: c.destination_name, machine: c.machine, machineName: await machineShown(d.sql, c.machine), archive: c.archive, kind: c.kind, at: new Date(c.made_at) });
  }
  let picked: BackupData["picked"];
  if (p.copy !== undefined) {
    const root = (await d.sql`select machine, archive from backup_copies where id = ${p.copy}` as { machine: string; archive: string }[])[0];
    const here = root?.machine === d.machine ? d.home.root : null;
    picked = {
      copy: p.copy, machine: root?.machine ?? null, archive: root?.archive ?? null, listed: rows.some((c) => Number(c.id) === p.copy),
      files: archives ? (await filesIn(d, p.copy, signal)).map((f) => ({ file: f, shown: shownPath(f, here) })) : null,
      ...(p.history ? { history: archives ? await archivedHistory(d, p.copy, signal) : null } : {}),
    };
  }
  const asked = await d.sql`select coalesce(m.name, r.machine) as name, r.said from backup_restores r left join machines m on m.machine = r.machine where r.asked_at > ${new Date(d.clock.now().getTime() - 86_400_000)} order by r.id` as { name: string; said: { text: string } | null }[];
  return {
    pressed: p, version: r.version, settings: r.settings, failures, dests, choices: destinationList(d), signin: p.signin ?? null,
    ...(active ? { active: { id: active.id, name: active.name } } : {}),
    switching: await switchLine(d.sql),
    kept: { daily: byKind.find((k) => k.kind === "daily")?.n ?? 0, full: byKind.find((k) => k.kind === "full")?.n ?? 0 },
    now: d.clock.now().getTime(), late: Number(r.settings.backupWarningTime) * 3_600_000,
    machines, copies, places: new Set(rows.map((c) => c.destination)).size, ...(picked ? { picked } : {}),
    asked: asked.map((q) => ({ machine: q.name, said: q.said?.text ?? null })),
  };
}

/** A machine's archive as the page words its state: late or without a good copy is bad (BK23). */
export function archiveState(page: Page, x: BackupData, name: string, a: ArchiveCopies): { bad: boolean; line: string } {
  const archive = line(a.archive === "notes" ? "backupNotes" : "backupChats");
  const now = x.now;
  if (!a.good) return { bad: true, line: t(page, "backupNoGoodYet", { machine: name, archive }) };
  if (now - a.good.getTime() > x.late) return { bad: true, line: t(page, "backupLate", { machine: name, archive, time: time(page, a.good), hours: Number(x.settings.backupWarningTime) }) };
  return { bad: false, line: t(page, "backupTodayCopies", { machine: name, archive, time: time(page, a.good) }) };
}

/** The name of a copy a file is restored from, as the picker words it. */
export const copyWords = (page: Page, x: BackupData, c: RestoreCopy): string =>
  t(page, x.places > 1 ? "backupRestoreCopyAt" : "backupRestoreCopy", { destination: c.destination, machine: c.machineName, kind: c.kind === "full" ? line("backupActionFull") : line("backupActionDaily"), archive: line(c.archive === "notes" ? "backupNotes" : "backupChats"), time: time(page, c.at) });

export async function backupPage(page: Page, d: BackupDeps, p: Pressed = {}, signal?: AbortSignal): Promise<string> {
  return backupHtml(page, await backupData(d, p, signal));
}

function backupHtml(page: Page, x: BackupData): string {
  const p = x.pressed;
  const s = { settings: x.settings, version: x.version };
  const parts: string[] = [];
  // What the press did, at the foot of the screen; a line that says it did not happen stays.
  if (p.notice) toast(page, esc(p.notice), backupStays(p.notice));
  if (p.recovery !== undefined) {
    // The recovery file, shown whole, and where to keep it (BK39 BK40): the answer to the press, so it comes first.
    parts.push(`<div class="card bk-recovery"><h2>${t(page, "backupRecoveryHeading")}</h2><p class="note strong">${t(page, "backupKeepRecovery")}</p><textarea readonly rows="12" cols="80">${esc(p.recovery)}</textarea></div>`);
  }
  // Each failed action with its Retry, which names that one failure, until it is pressed or the same work succeeds (BK21 BK32).
  const failures = x.failures.map((f) =>
    `<li><form method="post" action="/backup/retry"><p class="bk-fail">${dot("bad")}<span>${said(page, f.what)}</span> <input type="hidden" name="machine" value="${esc(f.machine)}"><input type="hidden" name="work" value="${esc(f.work)}"><input type="hidden" name="attempt" value="${esc(f.attempt)}"><button type="submit" class="quiet">${t(page, "backupRetry")}</button></p></form></li>`);
  const failed = failures.length ? `<ul class="rows bk-fails">${failures.join("")}</ul>` : "";
  const dests = x.dests;
  const ready = x.choices.filter((c) => c.ready);
  const signin = x.signin;
  // With no destination ready there is nothing to pick: the page says so and offers the one way to get one.
  const pickForm = ready.length
    ? `<form method="post" action="/backup/setup"><div class="bk-choices" role="radiogroup">${ready.map((c, i) => `<label><input type="radio" name="destination" value="${esc(c.remote)}"${ready.length === 1 && i === 0 && !dests.length ? " checked" : ""}> ${esc(c.name)}</label>`).join("")}</div>` +
      `<div class="actions"><button type="submit">${t(page, dests.length ? "backupUse" : "backupSetUp")}</button></div></form>`
    : `<p class="note">${t(page, dests.length ? "backupNoOtherRemote" : "backupNoRemote")}</p>`;
  const yandex = (x.choices.some((c) => !c.ready) ? `<form method="post" action="/backup/yandex"><button type="submit"${ready.length ? ` class="quiet"` : ""}>${t(page, "backupYandexStart")}</button></form>` : "")
    // The link is the Board's own, which works from any machine's browser, and the address it ends on comes back here.
    + (signin?.state === "waiting" && signin.link ? `<ol class="trail bk-signin"><li data-state="running"><a href="/backup/yandex/auth">${t(page, "backupYandexOpen")}</a></li><li data-state="pending"><form method="post" action="/backup/yandex-done"><input type="hidden" name="signin" value="${esc(signin.action)}">${field("bk-address", t(page, "backupYandexPaste"), `<input id="bk-address" name="address" type="url" inputmode="url" autocomplete="off">`)}<div class="actions"><button type="submit">${t(page, "backupYandexSend")}</button></div></form></li></ol>` : "")
    + (signin?.state === "done" ? `<p class="note">${t(page, "backupYandexDone")}</p>` : "");
  const pickInner = `<p class="soft">${t(page, "backupPickAbout")}</p>${pickForm}${yandex}`;
  if (!x.active) {
    return layout(page, "navBackup", parts.join("") + (failed ? `<div class="card">${failed}</div>` : "") +
      `<div class="empty-state"><p>${t(page, "noBackups")}</p><p>${t(page, "backupNoneAbout")}</p></div>` +
      `<div class="card bk-pick"><h2>${t(page, "backupPick")}</h2>${pickInner}</div>`);
  }
  // The state first: where the copies go, then each machine's last good copy of each archive, then what failed.
  // A machine late with a copy, or with none, is named first, in words that say so; one whose two archives landed in the
  // same minute takes one line.
  const behind: string[] = [];
  const lastGood: string[] = [];
  const ok = `<span class="dot ok" aria-hidden="true"></span>`;
  for (const m of x.machines) {
    const fine = m.archives.filter((a) => !archiveState(page, x, m.name, a).bad);
    const at = fine.map((a) => time(page, a.good!));
    const together = fine.length === 2 && at[0] === at[1];
    if (together) lastGood.push(`<li>${ok}<span>${t(page, "backupBothCopies", { machine: m.name, time: at[0]! })}</span></li>`);
    for (const a of m.archives) {
      const st = archiveState(page, x, m.name, a);
      if (st.bad) behind.push(`<li>${dot("bad")}<span>${st.line}</span></li>`);
      else if (!together) lastGood.push(`<li>${ok}<span>${st.line}</span></li>`);
    }
  }
  const both = s.settings.backupDaily === "off" && s.settings.backupFull === "off" ? `<p class="note strong">${t(page, "backupBothOff")}</p>` : "";
  const state = `<div class="card bk-state"><div class="card-head"><h2>${t(page, "backupDestination", { name: x.active.name })}</h2></div>` +
    (x.switching ? `<p class="note">${esc(x.switching)}</p>` : "") + both +
    failed + (behind.length || lastGood.length ? `<ul class="rows bk-good">${behind.join("")}${lastGood.join("")}</ul>` : "") +
    `<p class="soft small">${t(page, "backupKeeps", { daily: s.settings.backupDailyKeep, full: s.settings.backupFullKeep })} ${t(page, "backupCopiesKept", { daily: x.kept.daily, full: x.kept.full })}</p>` +
    `<div class="actions"><form method="post" action="/backup/now"><button type="submit">${t(page, "backupNow")}</button></form>` +
    `<form method="post" action="/backup/recovery"><button type="submit" class="quiet">${t(page, "backupShowRecovery")}</button></form></div></div>`;
  // What each machine copies (BK04).
  const ticks = x.machines.map((m) => {
    const box = (k: "notes" | "chats" | "settings", label: LineKey) =>
      `<label><input type="checkbox" name="${esc(m.machine)}:${k}" value="on"${m.ticks[k] ? " checked" : ""}> ${t(page, label)}</label>`;
    return `<fieldset class="bk-ticks"><legend>${esc(m.name)}</legend>${box("notes", "backupTickNotes")}${box("chats", "backupTickChats")}${box("settings", "backupTickSettings")}</fieldset>`;
  });
  const ticksForm = `<form method="post" action="/backup/ticks#ticks">${ticks.join("")}<div class="actions"><button type="submit">${t(page, "backupTicksSave")}</button></div></form>`;
  // The settings of page 214; the two copies and Back up secrets are switches (BK06 BK24).
  // A refused save shows what was typed again, in its open section, so nothing typed is lost.
  const fields = BACKUP_KEYS.map((k) => settingField(page, k, settingText(x, k))).join("");
  const settingsForm = `<form method="post" action="/backup/settings#settings"><input type="hidden" name="version" value="${esc(s.version)}"><div class="fields c2">${fields}</div>` +
    `${zonesList(String(s.settings.backupZone))}<datalist id="bk-periods">${PERIODS.map((v) => `<option value="${v}"></option>`).join("")}</datalist>` +
    `<div class="actions"><button type="submit" formnovalidate>${t(page, "backupSettingsSave")}</button></div></form>`;
  // A file from any machine's daily or full copy (BK15); one on another machine is restored there.
  const list = x.copies.map((c) => {
    const picked = p.copy === c.id;
    return `<li${picked ? ` class="bk-picked"` : ""}><a href="/backup?copy=${c.id}#restore"${picked ? ` aria-current="true"` : ""}>${copyWords(page, x, c)}</a></li>`;
  });
  const restore: string[] = [];
  const k = x.picked;
  if (k?.history !== undefined) {
    const rows = k.history;
    restore.push(rows === null ? `<p class="note">${t(page, "backupHistoryUnavailable")}</p>`
      : `<h3>${t(page, "chatHistoryHeading")}</h3>` + (`<ul class="rows">${rows.map((r) => `<li><strong>${esc(r.name)}</strong> <time>${esc(time(page, new Date(r.at)))}</time><p>${esc(r.text)}</p>${r.answer === null ? "" : `<p>${esc(r.answer)}</p>`}</li>`).join("")}</ul>`));
  }
  if (k) {
    const more = [
      k.archive === "chats" && k.history === undefined ? `<a class="btn quiet" href="/backup?copy=${k.copy}&amp;history=1#restore">${t(page, "backupReadHistory")}</a>` : "",
      k.listed ? `<form method="post" action="/backup/recovery"><input type="hidden" name="copy" value="${k.copy}"><button type="submit" class="quiet">${t(page, "backupCopyRecovery")}</button></form>` : "",
    ].join("");
    if (more) restore.push(`<div class="actions">${more}</div>`);
    // Restoring replaces the file on its machine, so the press asks once, in place.
    const files = (k.files ?? []).map((f) =>
      `<li><span class="mono bk-file">${esc(f.shown)}</span>${confirm(t(page, "backupRestoreThis"), t(page, "backupConfirmRestore", { file: f.shown }),
        `<form method="post" action="/backup/restore"><input type="hidden" name="copy" value="${k.copy}"><input type="hidden" name="file" value="${esc(f.file)}"><button type="submit">${t(page, "backupRestoreThis")}</button></form>`)}</li>`);
    if (files.length) restore.push(`<ul class="rows bk-files">${files.join("")}</ul>`);
    else if (k.history === undefined) restore.push(`<p class="note">${t(page, "backupFilesNone")}</p>`);
  }
  const answers = x.asked.map((q) => `<p class="note">${q.said !== null ? esc(q.said) : t(page, "backupRestoreWaiting", { machine: q.machine })}</p>`).join("");
  const restoreInner = `<p class="soft">${t(page, "backupRestorePick")}</p>${answers}<ul class="rows bk-copies">${list.join("")}</ul>${restore.join("")}`;
  const restoreSection = section("restore", t(page, "backupRestoreHeading"), restoreInner, { open: p.copy !== undefined || x.asked.length > 0 });
  const setup = section("ticks", t(page, "backupTicks"), ticksForm) + section("settings", t(page, "backupSettingsHeading"), settingsForm, { open: !!p.draft }) +
    section("destination", t(page, "backupPick"), pickInner, { open: !!signin });
  // A picked copy is what the person is working on, so its files come right after the state.
  return layout(page, "navBackup", parts.join("") + state + restoreSection + `<h2 class="lab"><span>${t(page, "backupSetupHeading")}</span></h2>` + setup);
}

/** A setting's value as its field shows it: what was typed when a save was refused, else the saved value. */
export const settingText = (x: BackupData, k: SettingKey): string => x.pressed.draft?.[k] ?? (SETTINGS[k].text as (v: unknown) => string)(x.settings[k]);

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
        await b.later?.((sql) => ok ? workOk(sql, d.machine, "yandex", d.clock.now(), action) : workFailed(sql, s, d.machine, "yandex", { key: "backupReasonYandex" }, d.clock.now(), { action }));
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
