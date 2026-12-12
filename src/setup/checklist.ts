import { line, type Line } from "../text/catalog.ts";
import { redraw } from "../text/out.ts";
import { ENGINES, installedEngines, type Engine, type EngineEnv } from "./engines.ts";

// Setup's one question, asked only when a person is at the keyboard and named no engine: a checklist of the six
// engines, the installed ones ticked. Space ticks or unticks, the arrows move, Enter connects the ticked ones (SU25).

interface Checklist { rows: { engine: Engine; ticked: boolean }[]; at: number }

const checklistOf = (all: Engine[], installed: Engine[]): Checklist =>
  ({ rows: all.map((engine) => ({ engine, ticked: installed.includes(engine) })), at: 0 });

/** The checklist after one key: the next state, "done" on Enter, or "quit" on Ctrl-C. */
function step(c: Checklist, key: string): Checklist | "done" | "quit" {
  if (key === "\r" || key === "\n") return "done";
  if (key === "\u0003") return "quit";
  if (key === " ") return { ...c, rows: c.rows.map((r, i) => (i === c.at ? { ...r, ticked: !r.ticked } : r)) };
  const move = key === "\u001b[A" || key === "\u001b[D" || key === "k" ? -1 : key === "\u001b[B" || key === "\u001b[C" || key === "j" ? 1 : 0;
  return move ? { ...c, at: (c.at + move + c.rows.length) % c.rows.length } : c;
}

/** The checklist as its one line. */
function render(c: Checklist): Line {
  const rows = c.rows.map((r, i) => line("checklistRow", { cursor: i === c.at ? ">" : " ", tick: r.ticked ? "x" : " ", engine: r.engine.name }).trimStart());
  return line("checklist", { checklist: rows.join(", ") });
}

/** The keys in what the keyboard sent at once: an arrow is one key, every other character is one. */
const keysOf = (chunk: string) => chunk.match(/\u001b\[[A-D]|[\s\S]/g) ?? [];

/** What the keyboard sends: a terminal in raw mode, or any stream of keys. */
export type Keys = NodeJS.ReadableStream & { setRawMode?: (on: boolean) => unknown };

/** Asks the person at the keyboard; resolves with the ticked engines, or null when they stopped it. */
export function ask(all: Engine[], installed: Engine[], input: Keys, draw: (l: Line, last?: boolean) => void = redraw): Promise<Engine[] | null> {
  let c = checklistOf(all, installed);
  input.setRawMode?.(true);
  input.resume();
  draw(render(c));
  return new Promise((resolve) => {
    const onKeys = (data: Buffer | string) => {
      for (const key of keysOf(data.toString())) {
        const next = step(c, key);
        if (next === "done" || next === "quit") {
          input.removeListener("data", onKeys);
          input.setRawMode?.(false);
          input.pause();
          draw(render(c), true);
          resolve(next === "done" ? c.rows.filter((r) => r.ticked).map((r) => r.engine) : null);
          return;
        }
        c = next;
      }
      draw(render(c));
    };
    input.on("data", onKeys);
  });
}

/**
 * The engines setup connects: the ones named; else, with a person at the keyboard, the ones they tick; else every one
 * installed. "none" when no engine is installed, null when the person stopped the checklist (SU25).
 */
export async function enginesToConnect(named: Engine[], env: EngineEnv, keyboard?: Keys, draw?: (l: Line, last?: boolean) => void): Promise<Engine[] | "none" | null> {
  if (named.length) return named;
  const found = installedEngines(env);
  if (!found.length) return "none";
  return keyboard ? ask(ENGINES, found, keyboard, draw) : found;
}
