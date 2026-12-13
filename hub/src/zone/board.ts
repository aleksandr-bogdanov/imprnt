import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import type { Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { entryChat, storeLine } from "../chat/posts.ts";
import { esc, field, layout, t, toast, type Page } from "../board/html.ts";
import { line, type Line } from "../text/catalog.ts";
import { join } from "node:path";
import { referenceOf, sharedFolder, vaultPath } from "../sync/copies.ts";
import { openRepo } from "../sync/git.ts";
import { currentRules, people, rulesVersion, writeRules } from "./rules.ts";
import { zoneJob } from "./core.ts";

// The zone's rules on the Board (SZ07 SZ15): the rule text and the language, changed only here, after a preview and a
// yes, and every person told in their General. A chat never changes them.

export interface RulesForm { text: string; language: string; yes: boolean; version?: string }

export type RulesOutcome = { shown: "preview" | "saved" | "same" | "empty" | "none" | "failed" | "changed" | "pending"; text: string; language: string; version?: string };

type RulesDeps = { home: Home; sql: SQL; programs: Machine; machine: string; clock: Clock };

/**
 * A press on the Board's form: the preview first, then on Yes the rules in every copy and a line to every person. One
 * change at a time, held in the store, and a yes on a preview of rules that changed since runs nothing (SZ07 AP19). A
 * yes is kept in the store before the first copy is written, so a copy that was busy, or a restart, carries it on.
 */
export async function changeRules(d: RulesDeps, form: RulesForm): Promise<RulesOutcome> {
  const text = form.text.replace(/\r\n/g, "\n").trim();
  const language = form.language.trim();
  // A change said yes to before is carried on first, so this one is judged against the rules every copy holds.
  if (!(await settleRules(d))) return { shown: "pending", text, language };
  const asked = await d.sql.begin(async (tx): Promise<RulesOutcome | null> => {
    await tx`select pg_advisory_xact_lock(hashtext('zone-rules'))`;
    const now = await currentRules(d.home, tx);
    if (!now) return { shown: "none", text, language };
    const version = rulesVersion(now);
    if (!text || !language || language.includes("\n")) return { shown: "empty", text, language, version };
    if (text === now.text.trim() && language === now.language) return { shown: "same", text, language, version };
    if (!form.yes) return { shown: "preview", text, language, version };
    if (form.version !== version) return { shown: "changed", text: now.text, language: now.language, version };
    // Every copy is one the Hub goes into before any is written (SZ17 H11b).
    for (const p of await people(tx)) {
      const folder = sharedFolder(d.home, vaultPath(d.home, p.id));
      if (folder && "refused" in await openRepo({ home: d.home, programs: d.programs, dir: join(vaultPath(d.home, p.id), folder), remote: referenceOf(d.home, "zone", p.id) })) return { shown: "failed", text, language, version };
    }
    const change = [text !== now.text.trim() ? line("zoneRulesChangeText") : null, language !== now.language ? line("zoneRulesChangeLanguage", { language }) : null].filter(Boolean).join(", ");
    if (!(await tx`insert into zone_rules_pending (text, language, change) values (${text}, ${language}, ${change}) on conflict do nothing returning one`).length) return { shown: "changed", text: now.text, language: now.language, version };
    return null;
  });
  if (asked) return asked;
  return (await settleRules(d)) ? { shown: "saved", text, language, version: rulesVersion({ text, language }) } : { shown: "pending", text, language };
}

/**
 * Carries a change of the rules said yes to into every copy, and once every copy has it tells every person in their
 * General, once: the change is taken from the store in the transaction that stores the lines. False while a copy has
 * not taken it; true when nothing is left to do (SZ07).
 */
export async function settleRules(d: RulesDeps, signal?: AbortSignal): Promise<boolean> {
  return await d.sql.begin(async (tx) => {
    // Under the hold a join names the household's people under, so neither writes over the other.
    await tx`select pg_advisory_xact_lock(hashtext('zone-rules'))`;
    const p = (await tx`select text, language, change from zone_rules_pending` as { text: string; language: string; change: string }[])[0];
    if (!p) return true;
    const all = await people(tx);
    if (!(await writeRules(d.home, tx, d.programs, d.machine, { people: all.map((x) => x.name), text: p.text, language: p.language }, [], signal))) return false;
    await tx`delete from zone_rules_pending`;
    for (const x of all) {
      const chat = await entryChat(tx, x.id);
      if (chat) await storeLine(tx, undefined, chat, "zoneRulesChanged", { change: p.change }, d.clock.now());
    }
    return true;
  });
}

/**
 * A change of the rules said yes to and not in every copy yet, carried on in the background as a job of the first
 * member's General, with the job's deadline and stop; nothing runs when none waits (SZ07 CH17).
 */
export async function rulesLeft(d: RulesDeps): Promise<void> {
  if (!(await d.sql`select 1 from zone_rules_pending`).length) return;
  const first = (await people(d.sql))[0];
  const chat = first ? await entryChat(d.sql, first.id) : null;
  if (chat) await zoneJob(d, Number(chat.id), line("zoneRulesJob"), (signal) => settleRules(d, signal));
}

/** The Board's page of the zone's rules: the form, and a preview with Yes after the first press. */
export function rulesPage(page: Page, r: { text: string; language: string } | null, o?: RulesOutcome): string {
  page.here = "/settings";
  page.crumb = `<a href="/settings">${t(page, "navSettings")}</a>`;
  if (!r && !o) return layout(page, "zoneRulesHeading", `<div class="empty-state"><p>${t(page, "zoneRulesNone")}</p><p>${t(page, "zoneRulesLater")}</p></div>`);
  const v = o ?? { text: r!.text, language: r!.language };
  const notice: Record<RulesOutcome["shown"], Line | null> = {
    preview: line("zoneRulesPreview"), saved: line("zoneRulesSaved"), pending: line("zoneRulesPending"), same: line("zoneRulesSame"), empty: line("zoneRulesEmpty"), none: line("zoneRulesNone"), failed: line("syncReasonFailed"),
    changed: line("zoneRulesStale"),
  };
  const said = o ? notice[o.shown] : null;
  // A change made confirms itself at the foot of the screen; anything that asks or explains stays beside the button.
  if (o?.shown === "saved" && said) toast(page, esc(said));
  const note = said && o?.shown !== "saved" ? `<p class="note${o?.shown === "preview" || o?.shown === "changed" ? " strong" : ""}">${esc(said)}</p>` : "";
  const yes = o?.shown === "preview" ? `<input type="hidden" name="yes" value="yes"><input type="hidden" name="version" value="${esc(o.version ?? "")}"><button type="submit">${t(page, "zoneRulesYes")}</button>` : `<button type="submit">${t(page, "zoneRulesSave")}</button>`;
  return layout(page, "zoneRulesHeading", [
    `<p class="soft">${t(page, "zoneRulesAbout")}</p>`,
    `<div class="card zr-card"><form method="post" action="/zone">`,
    field("zr-text", t(page, "zoneRulesText"), `<textarea id="zr-text" name="text" rows="18">${esc(v.text)}</textarea>`),
    field("zr-language", t(page, "zoneRulesLanguage"), `<input id="zr-language" name="language" value="${esc(v.language)}" class="short" autocomplete="off">`),
    note, `<div class="actions">${yes}</div>`, `</form></div>`,
  ].join("\n"));
}
