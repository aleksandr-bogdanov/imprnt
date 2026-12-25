import type { SQL } from "bun";
import { esc, field, refused, t, toast, type Page } from "../board/html.ts";
import type { Home } from "../home.ts";
import { agentsFromFile, type Agents, type PersonSetup } from "../engines/presets.ts";
import { listed } from "../chat/posts.ts";
import { readSettings, saveAgents, underSettingsLock } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { INSTRUCTION_CHARACTERS, instructionOverflow, isOn, KIND_WORDS, INSTRUCTION_KINDS, instructionsOf, startText, type Instruction, type InstructionKind } from "./instructions.ts";

// The instruction list on the Board (PL01 PL06 PL07 PL22): each person's instructions with where each is on, a form to make
// or change one, and its switches for all their chats and for each chat. A change goes into the settings file through
// its one writer, so the main machine keeps it and every machine gets it (PL07). The list names the chats that still
// run with the old instructions: a chat's conversation keeps the start text it began with until its next fresh session.

export interface PersonChats { id: number; name: string; chats: { id: number; name: string; session: string | null; start_print: string | null }[] }

/** The household's people with their open chats, as the store lists them. */
export async function instructionPeople(sql: SQL): Promise<PersonChats[]> {
  const people = await sql`select id, name from people order by id` as { id: number; name: string }[];
  const chats = await sql`select id, person, name, session, start_print from chats where state in ('open', 'making') order by id` as { id: number; person: number; name: string; session: string | null; start_print: string | null }[];
  return people.map((p) => ({ id: Number(p.id), name: p.name, chats: chats.filter((c) => Number(c.person) === Number(p.id)).map((c) => ({ ...c, id: Number(c.id) })) }));
}

/**
 * The chats of a person whose conversation started with other instructions or skills than the chat would start with now: a
 * chat with no conversation starts with the current ones, so it is never named (PL22).
 */
export function oldChats(home: Home, a: Agents, p: PersonChats): string[] {
  return p.chats.filter((c) => c.session !== null && (c.start_print ?? "") !== startText(home, p.id, c.id, a).print).map((c) => c.name);
}

/** Where an instruction is on, as the list says it (PL06). */
function where(p: Instruction, chats: PersonChats["chats"], person: string): Line {
  // On for all their chats only with the person's own switch on, which a chat made later follows; each chat's own
  // switch counts where it has one.
  const on = chats.filter((c) => isOn(p, c.id));
  if (p.on && on.length === chats.length) return line("instructionOnAll", { name: p.name, person });
  return on.length ? line("instructionOnIn", { name: p.name, chats: listed(on.map((c) => c.name)) }) : line("instructionOff", { name: p.name });
}

/**
 * A person's instructions as their list decides them (PL06 PL22): each instruction as it applies now (none while the list is over
 * its length), where it is on, its switch for all chats and each chat's own, and the chats on old instructions.
 */
export interface InstructionsData {
  version: string; over: number; old: string[];
  instructions: { instruction: Instruction; where: Line; all: "on" | "off"; chats: { id: number; name: string; now: "on" | "off" | "default" }[]; apart: number }[];
}

export function instructionsData(home: Home, person: PersonChats): InstructionsData {
  const r = readSettings(home.settings);
  const list = instructionsOf(r.agents, person.id);
  const over = instructionOverflow(list);
  return {
    version: r.version, over, old: oldChats(home, r.agents, person),
    instructions: list.map((saved) => {
      const p = over ? { ...saved, on: false, chats: {} } : saved;
      return {
        instruction: p, where: where(p, person.chats, person.name), all: p.on ? "on" : "off",
        chats: person.chats.map((c) => { const own = p.chats?.[String(c.id)]; return { id: c.id, name: c.name, now: own === undefined ? "default" : own ? "on" : "off" }; }),
        apart: person.chats.filter((c) => p.chats?.[String(c.id)] !== undefined).length,
      };
    }),
  };
}

/** Whether an instruction press's line stays on screen: a refusal, an instruction gone, a name taken (PL06). */
export const instructionStays = (home: Home, person: number, notice: string): boolean =>
  refused(notice) || notice === line("instructionMissing") || instructionsOf(readSettings(home.settings).agents, person).some((x) => notice === line("instructionNameTaken", { name: x.name }));

/** What a new instruction's form held when its save was refused, so it shows again as typed. */
export interface InstructionDraft { person: string; name: string; kind: string; text: string }

/** One person's instructions, on their page in Settings; a press's line shows at the foot of the screen. */
export function personInstructions(page: Page, home: Home, person: PersonChats, notice?: Line, draft?: InstructionDraft): string {
  const d = instructionsData(home, person);
  const version = `<input type="hidden" name="version" value="${esc(d.version)}">`;
  if (notice) toast(page, esc(notice), instructionStays(home, person.id, notice));
  const kinds = (now?: InstructionKind) => INSTRUCTION_KINDS.map((k) => `<option value="${k}"${k === now ? " selected" : ""}>${t(page, KIND_WORDS[k])}</option>`).join("");
  // Each instruction's form has fields of its own ids, so each label names its own field.
  let forms = 0;
  // A new instruction's form says it is new, so a name already taken is refused rather than written over that instruction.
  const form = (person: number, p?: Instruction | InstructionDraft) => {
    const id = `pl-${person}-${++forms}`;
    const was = p && !("person" in p) ? p : undefined;
    // A new instruction's refused save returns the page at its open form.
    return `<form method="post" action="/instructions/save#${was ? "instructions" : `instruction-new-${person}`}">${version}<input type="hidden" name="person" value="${person}">` +
      (was ? `<input type="hidden" name="was" value="${esc(was.name)}">` : `<input type="hidden" name="fresh" value="yes">`) +
      `<div class="fields c2">${field(`${id}-name`, t(page, "instructionName"), `<input id="${id}-name" name="name" value="${esc(p?.name ?? "")}" autocomplete="off">`)}` +
      field(`${id}-kind`, t(page, "instructionKind"), `<select id="${id}-kind" name="kind">${kinds(p?.kind as InstructionKind | undefined)}</select>`) + `</div>` +
      field(`${id}-text`, t(page, "instructionText"), `<textarea id="${id}-text" name="text" rows="8">${esc(p?.text ?? "")}</textarea>`) +
      `<div class="actions"><button type="submit">${t(page, "instructionSave")}</button></div></form>`;
  };
  /**
   * A switch as one row of buttons, the chosen one pressed and not pressable again: one press sets it, with the same
   * fields and values /instructions/switch always took (PL06). For all chats it is on or off; a chat may also follow them.
   */
  const switches = (person: number, p: Instruction, chat: number | null, now: string, label: string, card: string) => {
    const like = t(page, "instructionChatDefault", { state: line(p.on ? "instructionStateOn" : "instructionStateOff") });
    const options: [string, string][] = [["on", t(page, "instructionOn")], ["off", t(page, "instructionOffButton")], ...(chat === null ? [] : [["default", like] as [string, string]])];
    // The page a press returns opens at the instruction's own card.
    return `<form method="post" action="/instructions/switch#${card}">${version}<input type="hidden" name="person" value="${person}"><input type="hidden" name="name" value="${esc(p.name)}">` +
      `<input type="hidden" name="chat" value="${chat ?? ""}"><div class="seg pl-seg" role="group" aria-label="${label}">` +
      options.map(([to, words]) => `<button type="submit" name="to" value="${to}" aria-pressed="${to === now}"${to === now ? " disabled" : ""}>${words}</button>`).join("") + `</div></form>`;
  };
  const body = [person].map((person) => {
    const { over, old } = d;
    const list = d.instructions;
    const items = list.map(({ instruction: p, where: at, all: now, chats, apart }, i) => {
      const card = `instruction-${person.id}-${i + 1}`;
      const forAll = t(page, "instructionForAll");
      const all = `<div class="pl-row"><span class="pl-k">${forAll}</span>${switches(person.id, p, null, now, forAll, card)}</div>`;
      const each = chats.map((c) => {
        const label = t(page, "instructionForChat", { chat: c.name });
        return `<li class="pl-row"><span class="pl-k">${label}</span>${switches(person.id, p, c.id, c.now, label, card)}</li>`;
      }).join("");
      // The chats' own switches stay open while any chat has a choice of its own, so a press there does not hide it.
      return `<li class="pl-card" id="${card}"><p class="pl-where"><strong>${esc(at)}</strong> <span class="soft">(${t(page, KIND_WORDS[p.kind])})</span></p>${all}` +
        (each ? `<details class="more"${apart ? " open" : ""}><summary>${apart ? t(page, "instructionPerChat", { n: apart }) : t(page, "instructionEachChat")}</summary><ul class="rows pl-chats">${each}</ul></details>` : "") +
        `<details class="more"><summary>${t(page, "instructionEdit")}</summary>${form(person.id, p)}</details></li>`;
    }).join("");
    return `<div class="pl-person">` + (over ? `<p class="note strong">${t(page, "instructionsOverWarning", { person: person.name, over, limit: INSTRUCTION_CHARACTERS })}</p>` : "") +
      (old.length ? `<p class="note">${t(page, old.length === 1 ? "instructionsOldOne" : "instructionsOld", { chats: listed(old) })}</p>` : "") +
      (list.length ? `<ul class="cards wide pl-list">${items}</ul>` : `<p class="empty">${t(page, "instructionsNone")}</p>`) +
      (() => { const mine = draft && draft.person === String(person.id) ? draft : undefined;
        return `<details class="section" id="instruction-new-${person.id}"${mine ? " open" : ""}><summary><h3>${t(page, "instructionNew")}</h3></summary><div class="in">${form(person.id, mine)}</div></details></div>`; })();
  }).join("");
  return `<p class="hint pl-about">${t(page, "instructionsAbout", { person: person.name })}</p>` + body;
}

type Form = (name: string) => string;

/** A person's instructions changed, checked as the settings file is read, so a change the file would refuse is never saved. */
function withInstructions(a: Agents, person: string, instructions: Instruction[]): Agents | { refused: Line } {
  const over = instructionOverflow(instructions);
  if (over) return { refused: line("instructionsOver", { over, limit: INSTRUCTION_CHARACTERS }) };
  const own: PersonSetup = { ...(a.people[person] ?? {}) };
  if (instructions.length) own.instructions = instructions; else delete own.instructions;
  const read = agentsFromFile({ ...a, people: { ...a.people, [person]: own } });
  return "reason" in read ? { refused: line("defaultNotSaved", { reason: read.reason }) } : read.agents;
}

/**
 * A press on the instruction list: Save makes an instruction or changes one, by the name it had (`was`); a switch sets it on or
 * off for all the person's chats, or for one chat, or gives that chat back to the person's switch (PL06). Under the
 * settings' one lock and its version, as every save of the settings (BD46 BD47). The line after a switch names the
 * chats that still run with the old instructions (PL22).
 */
export async function pressInstructions(sql: SQL, home: Home, path: string, text: Form): Promise<Line | null> {
  const person = text("person");
  if (!(await sql`select 1 from people where id = ${/^\d+$/.test(person) ? Number(person) : -1}`).length) return null;
  let named = "";
  let state: "on" | "off" | null = null;
  const saved = await underSettingsLock(sql, () => saveAgents(home.settings, text("version"), (a) => {
    const list = [...instructionsOf(a, person)];
    if (path === "/instructions/save") {
      const kind = text("kind") as InstructionKind;
      const at = list.findIndex((p) => p.name === (text("was") || text("name")));
      if (at >= 0 && !text("was") && text("fresh") === "yes") return { refused: line("instructionNameTaken", { name: text("name") }) };
      const was = at >= 0 ? list[at]! : undefined;
      const p: Instruction = { name: text("name"), kind, text: text("text"), ...(was?.on !== undefined ? { on: was.on } : {}), ...(was?.chats ? { chats: was.chats } : {}) };
      if (at >= 0) list[at] = p; else list.push(p);
      named = p.name;
      const next = withInstructions(a, person, list);
      return "refused" in next ? next : { agents: next, said: line("instructionSaved", { name: p.name }) };
    }
    const at = list.findIndex((p) => p.name === text("name"));
    if (at < 0) return { refused: line("instructionMissing") };
    const p = { ...list[at]! };
    const to = text("to");
    const chat = text("chat");
    if (chat && !/^\d+$/.test(chat)) return { refused: line("instructionMissing") };
    if (!chat) p.on = to === "on";
    else {
      const chats = { ...(p.chats ?? {}) };
      if (to === "default") delete chats[chat]; else chats[chat] = to === "on";
      if (Object.keys(chats).length) p.chats = chats; else delete p.chats;
    }
    list[at] = p;
    named = p.name;
    state = (chat ? p.chats?.[chat] ?? p.on ?? false : p.on) ? "on" : "off";
    const next = withInstructions(a, person, list);
    return "refused" in next ? next : { agents: next, said: line("settingsSaved") };
  }));
  if (!saved.ok) return saved.line;
  if (state === null) return saved.said;
  const one = (await instructionPeople(sql)).find((p) => p.id === Number(person))!;
  const old = oldChats(home, readSettings(home.settings).agents, one);
  const shown = line(state === "on" ? "instructionStateOn" : "instructionStateOff");
  return old.length ? line(old.length === 1 ? "instructionChangedOne" : "instructionChanged", { name: named, state: shown, chats: listed(old) }) : line("instructionChangedNone", { name: named, state: shown });
}
