import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { linkFree, personFolder, type Home } from "../home.ts";
import { readSettings } from "../settings/settings.ts";
import type { Agents } from "../engines/presets.ts";
import { pluginsOn } from "../plugins/registry.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";

// instructions (page 222): a named text of one kind a person keeps on the Board, in the settings file the main machine
// keeps and every machine gets a copy of (PL01 PL07). A switch is the person's, for all their chats, or one chat's,
// and the chat's wins (PL06). Nothing is on until a person switches it on (PL08). The start text of a chat's fresh
// session holds every instruction switched on for it, and one line for each of the person's skills (PL09 PL25); an instruction
// holds only behaviour and is never a tool (PL14 PL20).

export const INSTRUCTION_KINDS = ["persona", "instructions", "voice"] as const;
export type InstructionKind = (typeof INSTRUCTION_KINDS)[number];

/** How each kind is named to a person and to the model. */
export const KIND_WORDS: Record<InstructionKind, LineKey> = { persona: "instructionKindPersona", instructions: "instructionKindInstructions", voice: "instructionKindVoice" };

/** One instruction: its name, its kind, its text, the person's switch for all their chats, and each chat's own switch by its id. */
export interface Instruction { name: string; kind: InstructionKind; text: string; on?: boolean; chats?: Record<string, boolean> }

/**
 * An imprnt command named in an instruction's text, which names Core's MCP tools only (PL14 X33): the program with any flag
 * or any of its commands, or written as a command is, in code or after a shell's prompt, with whatever follows. The
 * product's name in a sentence is none.
 */
const COMMANDS = [
  /\bimprnt(?:-hub)?[ \t]+(?:-[\w-]*|(?:setup|mcp|save|search|check|settings|undo|changes|move|hub|instruction|help)\b)/i,
  /`[^`\n]*\bimprnt(?:-hub)?\b[^`\n]*`/i,
  /^[ \t]*(?:```|~~~)[^\n]*\n(?:(?!^[ \t]*(?:```|~~~)).*\n)*?.*\bimprnt(?:-hub)?\b.*/im,
  /(?:^|[ \t])\$[ \t]*imprnt(?:-hub)?\b.*/im,
];

/** The aggregate budget includes disabled instructions, so a switch cannot create an oversized prompt. */
export const INSTRUCTION_CHARACTERS = 80_000;
export function instructionOverflow(instructions: Instruction[]): number {
  let count = 0;
  for (const p of instructions) for (const _ of p.text) count++;
  return Math.max(0, count - INSTRUCTION_CHARACTERS);
}

/** What is wrong with one person's instructions as the settings hold them, or null. */
export function instructionsProblem(raw: unknown): Line | null {
  if (!Array.isArray(raw)) return line("instructionsBad");
  const names = new Set<string>();
  for (const p of raw as Record<string, unknown>[]) {
    if (typeof p !== "object" || p === null || Array.isArray(p) || Object.keys(p).some((k) => !["name", "kind", "text", "on", "chats"].includes(k))) return line("instructionsBad");
    if (typeof p.name !== "string" || !p.name.trim() || p.name.includes("\n") || p.name.length > 60 || typeof p.text !== "string" || !p.text.trim()) return line("instructionsBad");
    if (!(INSTRUCTION_KINDS as readonly unknown[]).includes(p.kind)) return line("instructionsBad");
    if (p.on !== undefined && typeof p.on !== "boolean") return line("instructionsBad");
    if (p.chats !== undefined && (typeof p.chats !== "object" || p.chats === null || Array.isArray(p.chats) || Object.entries(p.chats).some(([k, v]) => !/^\d+$/.test(k) || typeof v !== "boolean"))) return line("instructionsBad");
    if (names.has(p.name.trim().toLowerCase())) return line("instructionsTwice", { name: p.name.trim() });
    names.add(p.name.trim().toLowerCase());
    const named = COMMANDS.map((c) => c.exec(String(p.text))?.[0]).find((m) => m !== undefined);
    // The command as it would be typed: without the code marks or the prompt around it, its last line in a code block.
    const command = named?.replace(/^[\s$`~]+|[\s`]+$/g, "").split("\n").at(-1)!.trim();
    if (command !== undefined) return line("instructionNamesCommand", { name: p.name.trim(), command });
  }
  return null;
}

/** Whether an instruction is on for one chat: the chat's own switch, else the person's (PL06). Off unless switched on (PL08). */
export const isOn = (p: Instruction, chat: number | string): boolean => p.chats?.[String(chat)] ?? p.on ?? false;

/** A person's instructions, as the settings hold them. */
export const instructionsOf = (a: Agents, person: number | string): Instruction[] =>
  Object.hasOwn(a.people, String(person)) ? a.people[String(person)]!.instructions ?? [] : [];

/** One of the person's skills: its name and what it is for from its `SKILL.md` front matter, and where that file is (PL25). */
export interface Skill { name: string; about: string; path: string }

/** A person's skills folder, one per person in the Hub's home, which every machine holds a copy of (PL25). */
export const skillsFolder = (home: Home, person: number | string) => join(personFolder(home, Number(person)), "skills");

/** One line of text: what a front matter value says, its quotes taken off and its whitespace made single. */
const oneLine = (v: string) => v.trim().replace(/^(["'])(.*)\1$/, "$2").replace(/\s+/g, " ").trim();

/**
 * The person's skills, each a folder holding a `SKILL.md` whose front matter names it and says what it is for, read
 * only where the Hub keeps them, with no link on the way; a folder with no such file is no skill.
 */
export function skillsOf(home: Home, person: number | string): Skill[] {
  const dir = skillsFolder(home, person);
  if (linkFree(home.root, dir) !== "ok") return [];
  return skillsIn(dir, (file) => linkFree(home.root, file, "file") === "ok");
}

/** The skills of a folder, of the files `reads` allows. */
function skillsIn(dir: string, reads: (file: string) => boolean): Skill[] {
  const out: Skill[] = [];
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name, "SKILL.md");
    if (!reads(file)) continue;
    const text = readFileSync(file, "utf8");
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
    // A value may go on over indented lines, as YAML folds it, a block's `>` or `|` mark included.
    const field = (k: string) => {
      const lines = front.split(/\r?\n/);
      const at = lines.findIndex((l) => l.startsWith(`${k}:`));
      if (at < 0) return "";
      let v = lines[at]!.slice(k.length + 1);
      // Blank lines inside the value belong to it: it ends at the next line that is not indented.
      for (let i = at + 1; i < lines.length && (/^\s+\S/.test(lines[i]!) || (!lines[i]!.trim() && lines.slice(i).some((l) => l.trim())
        && /^\s+\S/.test(lines.slice(i).find((l) => l.trim())!))); i++) v += ` ${lines[i]}`;
      return oneLine(v.trim().replace(/^[>|][-+]?\s*/, ""));
    };
    out.push({ name: field("name") || name, about: field("description"), path: file });
  }
  return out;
}

/**
 * The part of a fresh session's start text that is the person's own: every instruction switched on for this chat under
 * a heading that says Core's rules win where they clash (PL09 PL24), then one line per skill (PL25). Its fingerprint is
 * of what the chat follows, the instructions' texts and the skills' names and uses, never of where a skill's file is on one
 * machine, so a chat that started on another machine is not told apart (PL22).
 */
export function startText(home: Home, person: number | string, chat: number | string, a: Agents = readSettings(home.settings).agents): { lines: string[]; print: string } {
  const instructions = instructionsOf(a, person);
  const on = instructionOverflow(instructions) ? [] : instructions.filter((p) => isOn(p, chat));
  // Those of the plugins switched on are every person's (PG10).
  const skills = [...skillsOf(home, person), ...pluginsOn(home.settings).flatMap((p) => { const dir = join(p.folder, "skills"); return existsSync(dir) ? skillsIn(dir, existsSync) : []; })];
  const lines: string[] = [];
  if (on.length) {
    lines.push(line("agentInstructionsHeading"));
    for (const p of on) lines.push(line("agentInstruction", { kind: line(KIND_WORDS[p.kind]), name: p.name }), p.text.trim());
  }
  if (skills.length) {
    lines.push(line("agentSkillsHeading"));
    for (const s of skills) lines.push(line("agentSkill", { name: s.name, about: s.about || line("agentSkillNoAbout"), path: s.path }));
  }
  return { lines, print: printOf(on, skills) };
}

/** The fingerprint of what a chat starts with, "" when it starts with no instruction and no skill. */
function printOf(on: Instruction[], skills: Skill[]): string {
  if (!on.length && !skills.length) return "";
  const what = JSON.stringify({ instructions: on.map((p) => [p.name, p.kind, p.text.trim()]), skills: skills.map((s) => [s.name, s.about]) });
  return createHash("sha256").update(what).digest("hex").slice(0, 16);
}
