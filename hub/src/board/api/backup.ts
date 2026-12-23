import { archiveState, backupHelp, backupStays, copyWords, settingText, BACKUP_KEYS, PERIODS, SWITCHES, UNITS, type BackupData } from "../../backup/board.ts";
import { parseRecovery } from "../../backup/keys.ts";
import { BACKUP_OFFERS, MEASURES, suggested } from "../settings/amounts.ts";
import { SETTINGS, valueKind } from "../../settings/settings.ts";
import { said } from "../../text/said.ts";
import type { Page } from "../html.ts";
import { unitOf } from "../units.ts";
import { link, ln, noticeOf, plain, press, when } from "./kit.ts";
import type { Form, Input } from "./types.ts";
import type { BackupArchiveRow, BackupView } from "./types-backup.ts";

// The Backup page as data (BK04 BK06 BK12 BK15 BK18 BK21 BK39 BK40 BD57): the same facts the page draws, read once by
// `backupData`, with the same presses and fields. A program applies the ticks and the settings as they change, sending
// each form whole, as the page's own Save sends it.

/** The Backup page as data. Undefined data: the store did not answer. */
export function backupView(page: Page, x: BackupData | undefined): BackupView {
  const base = { type: "backup" as const, path: "/backup", title: ln(page, "navBackup"), zoneLine: ln(page, "timesAre", { zone: page.zone }) };
  if (!x) {
    return { ...base, complete: false, failures: [], archives: [], grid: [], pick: { title: ln(page, "backupPick"), about: ln(page, "backupPickAbout") },
      settings: { id: "settings", title: ln(page, "backupSettingsHeading"), inputs: [], submit: press("save", ln(page, "backupSettingsSave"), "/backup/settings") },
      restore: { title: ln(page, "backupRestoreHeading"), about: ln(page, "backupRestorePick"), lines: [], copies: [] } };
  }
  const p = x.pressed;
  const retry = (f: BackupData["failures"][number]) => press("retry", ln(page, "backupRetry"), "/backup/retry", { machine: f.machine, work: f.work, attempt: f.attempt }, "quiet", { timeout: 35 * 60 });
  // A machine's failed daily or full copy is its archives' to retry; any other failure stands on its own (BK21).
  const copyFailure = (machine: string) => x.failures.filter((f) => f.machine === machine && (f.work === "daily" || f.work === "full"));
  const archives = x.active ? x.machines.flatMap((m) => m.archives.map((a): BackupArchiveRow => {
    const st = archiveState(page, x, m.name, a);
    return {
      id: `${m.machine}:${a.archive}`, machine: m.machine, machineName: m.name, archive: a.archive,
      lastGood: a.good?.toISOString() ?? null, kind: a.kind === "daily" || a.kind === "full" ? a.kind : null, kept: a.kept,
      state: st.bad ? "bad" : "ok", ...(st.bad ? { line: plain(st.line) } : {}),
      controls: copyFailure(m.machine).map(retry),
    };
  })) : [];
  const ready = x.choices.filter((c) => c.ready);
  const signin = x.signin;
  const pick: BackupView["pick"] = {
    title: ln(page, "backupPick"), about: ln(page, "backupPickAbout"),
    ...(ready.length ? {
      form: {
        id: "pick", title: ln(page, "backupPick"),
        inputs: [{ id: "destination", name: "destination", label: ln(page, "backupPick"), kind: "choice",
          value: ready.length === 1 && !x.dests.length ? [ready[0]!.remote] : [], choices: ready.map((c) => ({ value: c.remote, label: c.name })) }],
        submit: press("setup", ln(page, x.dests.length ? "backupUse" : "backupSetUp"), "/backup/setup", {}, "primary"),
      } satisfies Form,
    } : { empty: ln(page, x.dests.length ? "backupNoOtherRemote" : "backupNoRemote") }),
    ...(x.choices.some((c) => !c.ready) ? { yandex: press("yandex", ln(page, "backupYandexStart"), "/backup/yandex", {}, ready.length ? "quiet" : "default") } : {}),
    ...(signin?.state === "waiting" && signin.link ? {
      signin: {
        link: link("open", ln(page, "backupYandexOpen"), "/backup/yandex/auth", true),
        form: {
          id: "yandex", title: ln(page, "backupYandexPaste"),
          inputs: [{ id: "address", name: "address", label: ln(page, "backupYandexPaste"), kind: "text", value: [] }],
          submit: press("send", ln(page, "backupYandexSend"), "/backup/yandex-done", { signin: signin.action }, "primary"),
        },
      },
    } : {}),
    ...(signin?.state === "done" ? { signedIn: ln(page, "backupYandexDone") } : {}),
  };
  const ticks: Form | undefined = x.active ? {
    id: "ticks", title: ln(page, "backupTicks"), apply: true,
    inputs: x.machines.flatMap((m) => (["notes", "chats", "settings"] as const).map((k): Input => ({
      id: `${m.machine}:${k}`, name: `${m.machine}:${k}`, kind: "switch", value: m.ticks[k] ? ["on"] : [],
      label: ln(page, k === "notes" ? "backupTickNotes" : k === "chats" ? "backupTickChats" : "backupTickSettings"),
    }))),
    submit: press("save", ln(page, "backupTicksSave"), "/backup/ticks"),
  } : undefined;
  const settings: Form = {
    id: "settings", title: ln(page, "backupSettingsHeading"), apply: true, version: x.version,
    inputs: BACKUP_KEYS.map((k): Input => {
      const value = settingText(x, k);
      const unit = UNITS[k];
      const kind = valueKind(k);
      return {
        id: k, name: k, label: ln(page, SETTINGS[k].label), help: ln(page, backupHelp(k)),
        ...(SWITCHES.includes(k) ? { kind: "switch" as const, value: value === "on" ? ["on"] : [] }
          : unit ? { kind: "number" as const, value: [value], ...unitOf(page, unit), ...(BACKUP_OFFERS[k] && kind.kind === "whole" ? { measure: MEASURES[kind.bad]!, suggestions: suggested(BACKUP_OFFERS[k]) } : {}), min: 1 }
          : k === "backupTime" ? { kind: "time" as const, value: [value] }
          : { kind: "text" as const, value: [value], ...(k === "backupFullPeriod" ? { suggestions: PERIODS.map((v) => ({ value: v })) } : {}) }),
      };
    }),
    submit: press("save", ln(page, "backupSettingsSave"), "/backup/settings", { version: x.version }),
  };
  const k = x.picked;
  const picked: BackupView["restore"]["picked"] = k ? {
    copy: k.copy, machine: k.machine, archive: k.archive,
    files: k.files?.map((f) => ({ file: f.file, shown: f.shown,
      control: press("restore", ln(page, "backupRestoreThis"), "/backup/restore", { copy: k.copy, file: f.file }, "default", { confirm: ln(page, "backupConfirmRestore", { file: f.shown }) }) })) ?? null,
    ...(k.files && !k.files.length && k.history === undefined ? { empty: ln(page, "backupFilesNone") } : {}),
    ...(k.archive === "chats" && k.history === undefined ? { read: link("history", ln(page, "backupReadHistory"), `/backup?copy=${k.copy}&history=1`, false) } : {}),
    ...(k.listed ? { recovery: press("recovery", ln(page, "backupCopyRecovery"), "/backup/recovery", { copy: k.copy }, "quiet") } : {}),
    ...(k.history !== undefined ? {
      history: {
        title: ln(page, "chatHistoryHeading"),
        ...(k.history === null ? { unavailable: ln(page, "backupHistoryUnavailable") } : {}),
        rows: (k.history ?? []).map((r) => ({ name: r.name, at: when(page, new Date(r.at)), text: r.text, ...(r.answer === null ? {} : { answer: r.answer }) })),
      },
    } : {}),
  } : undefined;
  const recovery = p.recovery !== undefined ? parseRecovery(p.recovery) : null;
  return {
    ...base, complete: true,
    ...(p.notice ? { notice: noticeOf(p.notice, backupStays(p.notice)) } : {}),
    failures: x.failures.map((f) => ({ id: `${f.machine}:${f.work}`, machine: f.machine, work: f.work, line: said(f.what, page.gaps), control: retry(f) })),
    ...(x.active ? {
      destination: {
        name: x.active.name, line: ln(page, "backupDestination", { name: x.active.name }),
        ...(x.switching ? { switching: x.switching } : {}),
        ...(x.settings.backupDaily === "off" && x.settings.backupFull === "off" ? { bothOff: ln(page, "backupBothOff") } : {}),
        keeps: ln(page, "backupKeeps", { daily: x.settings.backupDailyKeep, full: x.settings.backupFullKeep }),
        kept: ln(page, "backupCopiesKept", { daily: x.kept.daily, full: x.kept.full }),
        controls: [press("now", ln(page, "backupNow"), "/backup/now"), press("recovery", ln(page, "backupShowRecovery"), "/backup/recovery", {}, "quiet")],
      },
    } : { none: { line: ln(page, "noBackups"), about: ln(page, "backupNoneAbout") } }),
    archives, pick, ...(ticks ? { ticks } : {}), grid: x.active ? x.machines.map((m) => ({ machine: m.machine, name: m.name })) : [], settings,
    restore: {
      title: ln(page, "backupRestoreHeading"), about: ln(page, "backupRestorePick"),
      lines: x.asked.map((q) => q.said ?? ln(page, "backupRestoreWaiting", { machine: q.machine })),
      copies: x.copies.map((c) => ({ id: c.id, line: plain(copyWords(page, x, c)), machine: c.machine, machineName: c.machineName, archive: c.archive, kind: c.kind === "full" ? "full" as const : "daily" as const, at: c.at.toISOString(), destination: c.destination })),
      ...(picked ? { picked } : {}),
    },
    ...(p.recovery !== undefined ? {
      recovery: { title: ln(page, "backupRecoveryHeading"), line: ln(page, "backupKeepRecovery"), text: p.recovery,
        keys: recovery ? [{ archive: "notes" as const, value: recovery.keys.notes }, { archive: "chats" as const, value: recovery.keys.chats }] : [] },
    } : {}),
  };
}
