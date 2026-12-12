import type { Line } from "./catalog.ts";

/** The one way the Hub's CLI shows a line: on its output or its error stream. It takes catalog lines only (X18). */
export function show(to: "out" | "err", ...lines: Line[]): void {
  if (!lines.length) return;
  (to === "out" ? process.stdout : process.stderr).write(lines.join("\n") + "\n");
}

/** A question at the CLI: shown without a new line, so the answer is typed after it. */
export function ask(question: Line): void {
  process.stdout.write(question + " ");
}

/** Hidden terminal input prints no newline of its own. */
export function endAnswer(): void {
  process.stdout.write("\n");
}

/** One protocol message on the output, for the Hub's MCP server: JSON, never words for a person. */
export function reply(message: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(message) + "\n");
}

/** One protocol line passed on as another server wrote it, for the gate in front of Core's server: never words for a person. */
export function relay(text: string): void {
  process.stdout.write(text + "\n");
}
