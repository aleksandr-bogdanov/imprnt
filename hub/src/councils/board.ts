import { unitSpan } from "../board/units.ts";
import type { SQL } from "bun";
import { esc, t, type Page } from "../board/html.ts";
import { agentsFromFile, findPreset, modelFor, presetName, presetNamedBy, type Agents, type Changed, type PersonSetup, type Preset, type SeatSetting } from "../engines/presets.ts";
import { line, type LineKey } from "../text/catalog.ts";
import { DEFAULT_SEATS, LIVE, seatState, STAGES, type CouncilRow } from "./councils.ts";
import { helperSetup } from "../chat/setup.ts";
import type { WorkerRow } from "../workers/workers.ts";

// The Board's part of page 210: each person's Default council, Named councils and Default seats on the Settings page
// (CO07 CO09 CO11), and on the Workers page each council with its seats inside it, its Stop, and Finish from saved
// answers for one stuck closing (CO36 CO38 CO39). A seat never shows as a worker of its own, and has no button.

/** A seat as the Board writes it: setup (model) | machine | angle, the parts left out when not set. */
const seatText = (a: Agents, x: SeatSetting) => {
  const p = findPreset(a, x.setup);
  const setup = `${p ? presetName(p) : x.setup}${x.model ? ` (${x.model})` : ""}`;
  return [setup, x.machine ?? "", x.angle ?? ""].join(" | ").replace(/( \| )+$/, "").replace(/\|  \|/g, "| |");
};

/** A setup as typed, by its ID, name or model. */
function setupNamed(a: Agents, words: string): { id: string; preset: Preset } | { refused: string } {
  const p = findPreset(a, words);
  return p ? { id: words, preset: p } : presetNamedBy(a, words);
}

/**
 * A seat as typed: a setup by its name or model, a model it offers in brackets after it, then optionally a machine and
 * an angle, which keeps every character after the second bar. What the Board writes reads back as it was, its model
 * included: no silent fallback to the setup's own model (CO07 X09).
 */
function seatOf(a: Agents, text: string): SeatSetting | { refused: string } {
  const parts = text.split("|");
  const typed = parts[0]!.trim();
  const machine = (parts[1] ?? "").trim();
  const angle = parts.slice(2).join("|").trim();
  const bracket = typed.match(/^(.*\S)\s*\(([^()]+)\)$/);
  const inBracket = bracket ? setupNamed(a, bracket[1]!) : null;
  const model = bracket?.[2]!.trim();
  const withModel = inBracket && !("refused" in inBracket) && model && modelFor(inBracket.preset, model) ? inBracket : null;
  const named = withModel ?? setupNamed(a, typed);
  if ("refused" in named) return { refused: named.refused };
  const x: SeatSetting = { setup: named.id };
  if (withModel) x.model = model;
  if (machine) x.machine = machine;
  if (angle) x.angle = angle;
  return x;
}

/** One person's councils from the Board's form: each line of the default council a seat, each line of the named ones a council. */
export function setCouncils(a: Agents, person: string, typed: { council: string; councils: string; seats: string }): Changed {
  const own: PersonSetup = { ...(a.people[person] ?? {}) };
  const bad = (text: string, reason: string): Changed => ({ refused: line("defaultNotSaved", { reason: line("badCouncilLine", { line: text, reason }) }) });
  const lines = (v: string) => v.split("\n").map((l) => l.trim()).filter(Boolean);
  const council: SeatSetting[] = [];
  for (const l of lines(typed.council)) {
    const x = seatOf(a, l);
    if ("refused" in x) return bad(l, x.refused);
    council.push(x);
  }
  const councils: Record<string, SeatSetting[]> = {};
  for (const l of lines(typed.councils)) {
    const cut = l.indexOf(":");
    const name = cut > 0 ? l.slice(0, cut).trim() : "";
    if (!name) return bad(l, line("badCouncilSeat", { seat: l }));
    const seats: SeatSetting[] = [];
    for (const part of l.slice(cut + 1).split(";").map((p) => p.trim()).filter(Boolean)) {
      const x = seatOf(a, part);
      if ("refused" in x) return bad(l, x.refused);
      seats.push(x);
    }
    councils[name] = seats;
  }
  if (council.length) own.council = council; else delete own.council;
  if (Object.keys(councils).length) own.councils = councils; else delete own.councils;
  const n = typed.seats.trim();
  if (n) own.seats = /^\d+$/.test(n) ? Number(n) : (n as unknown as number); else delete own.seats;
  const read = agentsFromFile({ ...a, people: { ...a.people, [person]: own } });
  return "reason" in read ? { refused: line("defaultNotSaved", { reason: read.reason }) } : { agents: read.agents, said: line("councilsSaved") };
}

/** A person's councils form on the Settings page (CO07 CO09), with the setups and machines a seat may name listed under it. */
/** A person's councils as their form holds them (CO07): the default council's seats, the named councils, the seats asked for, and the names a seat may use. */
export function councilsFields(page: Page, a: Agents, person: string, machines: string[] = []): { council: string; councils: string; seats: string; names?: string } {
  const s = Object.hasOwn(a.people, person) ? a.people[person]! : {};
  return {
    council: (s.council ?? []).map((x) => seatText(a, x)).join("\n"),
    councils: Object.entries(s.councils ?? {}).map(([name, seats]) => `${name}: ${seats.map((x) => seatText(a, x)).join("; ")}`).join("\n"),
    seats: String(s.seats ?? ""),
    ...(a.presets.length ? { names: t(page, "councilsNamesHint", { setups: a.presets.map(presetName).join(", "), machines: machines.join(", ") || line("notRecorded") }) } : {}),
  };
}

export function councilsForm(page: Page, a: Agents, person: string, hidden: string, machines: string[] = []): string {
  const s = Object.hasOwn(a.people, person) ? a.people[person]! : {};
  const { council, councils, names: hint } = councilsFields(page, a, person, machines);
  const names = hint ? `<p class="hint">${hint}</p>` : "";
  const id = esc(person);
  return `<form method="post" action="/presets/councils">${hidden}<input type="hidden" name="person" value="${esc(person)}">` +
    `<div class="field"><label for="council-${id}">${t(page, "personCouncil")}</label><textarea name="council" id="council-${id}" rows="4" autocapitalize="off" spellcheck="false">${esc(council)}</textarea><p class="hint">${t(page, "personCouncilAbout")}</p></div>` +
    `<div class="field"><label for="councils-${id}">${t(page, "personCouncils")}</label><textarea name="councils" id="councils-${id}" rows="4" autocapitalize="off" spellcheck="false">${esc(councils)}</textarea><p class="hint">${t(page, "personCouncilsAbout")}</p></div>` +
    names +
    `<div class="field"><label for="seats-${id}">${t(page, "personSeats")}</label><div class="with-unit"><input id="seats-${id}" type="number" inputmode="numeric" min="1" max="100" step="1" placeholder="${t(page, "councilSeatsPlaceholder", { n: DEFAULT_SEATS })}" name="seats" value="${esc(s.seats ?? "")}">${unitSpan(page, "unitSeats", s.seats ?? "")}</div><p class="hint">${t(page, "personSeatsAbout")}</p></div>` +
    `<div class="actions"><button type="submit" formaction="/presets/councils#councils" formnovalidate>${t(page, "settingsSave")}</button></div></form>`;
}

export interface CouncilItem extends CouncilRow { chat_name: string; seats: (WorkerRow & { answered: boolean })[] }

/** The councils the Workers page shows: the live ones and the newest ended, each with its seats (CO36). */
export async function councilsData(sql: SQL): Promise<CouncilItem[]> {
  const rows = await sql`select k.*, c.name as chat_name from councils k join chats c on c.id = k.chat
                         where k.state in ${sql(LIVE)} or k.id in (select id from councils order by id desc limit 20) order by k.id desc` as (CouncilRow & { chat_name: string })[];
  const out: CouncilItem[] = [];
  for (const k of rows) {
    const seats = await sql`select w.*, exists (select 1 from council_answers a where a.seat = w.id and a.round = ${k.round} and a.revision = ${k.revision}) as answered
                            from workers w where w.council = ${k.id} order by w.seat, w.id` as (WorkerRow & { answered: boolean })[];
    out.push({ ...k, seats });
  }
  return out;
}

/** A seat as the Workers page names it: by its number in its council and its setup, never the name the Hub made for it. */
const seatLabel = (a: Agents, w: WorkerRow) => {
  const p = helperSetup(a, { person: 0, preset: w.preset, model: w.model });
  return line("councilSeatNumbered", { position: Number(w.seat), setup: p ? presetName(p.base) : line("workerSetupGone") });
};

const button = (page: Page, action: string, key: LineKey) => `<form method="post" action="${action}"><button type="submit" class="quiet">${t(page, key)}</button></form>`;

/** A seat on the trail of its council: answered is done, a working seat runs, one with no answer failed, the rest wait. */
const seatStep = (w: WorkerRow & { answered: boolean }): string =>
  w.answered ? "done" : w.left_out ? "pending" : w.state === "working" ? "running" : w.state === "failed" ? "failed" : w.state === "done" ? "done" : "pending";

/**
 * The councils on the Workers page: each a card with its seats inside it as a run's trail, the seats with no button of
 * their own; Stop for a live one, one press, which needs no agent (CO38 BD53); Finish from saved answers for one stuck
 * closing (CO39). The live councils come first. `shimmer` hands out the page's one moving label.
 */
export function councilsSection(page: Page, list: CouncilItem[], a: Agents, shimmer?: () => string): string {
  if (!list.length) return "";
  const ordered = [...list.filter((k) => LIVE.includes(k.state)), ...list.filter((k) => !LIVE.includes(k.state))];
  const items = ordered.map((k) => {
    const live = LIVE.includes(k.state);
    const seats = k.seats.map((w) => {
      const step = seatStep(w);
      const moving = step === "running" && live && shimmer ? shimmer() : "";
      const words = t(page, "councilSeatRow", { seat: seatLabel(a, w), state: line(seatState(w, w.answered)) });
      return `<li data-state="${step}">${moving ? `<span class="working">${words}</span>` : words}</li>`;
    }).join("");
    const buttons = (live ? button(page, `/councils/${k.id}/stop`, "chatStop") : "") + (k.state === "stuck" ? button(page, `/councils/${k.id}/finish`, "buttonFinish") : "");
    const mark = live ? `<span class="dot on" aria-hidden="true"></span>` : `<span class="dot${k.state === "done" ? " ok" : ""}" aria-hidden="true"></span>`;
    return `<li class="council" data-state="${esc(k.state)}"><p class="wk-title">${mark}${t(page, "councilItem", { label: k.label, chat: k.chat_name, state: line(STAGES[k.state]) })}</p>` +
      (seats ? `<ol class="trail">${seats}</ol>` : "") + (buttons ? `<div class="actions">${buttons}</div>` : "") + `</li>`;
  }).join("");
  return `<section class="wk-councils"><h2 class="lab"><span>${t(page, "councilsHeading")}</span></h2><ul class="cards wide wk-list">${items}</ul></section>`;
}
