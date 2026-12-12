import type { Line } from "./catalog.ts";

/**
 * The one way core shows a line to a person: on the CLI's output, or on its error stream, which a server's person reads
 * because its output carries only the protocol. It takes catalog lines only (X18).
 */
export function show(to: "out" | "err", ...lines: Line[]): void {
  if (!lines.length) return;
  (to === "out" ? process.stdout : process.stderr).write(lines.join("\n") + "\n");
}

/** Shows a line over the one before it, for setup's checklist; `last` ends it with a new line. */
export function redraw(text: Line, last = false): void {
  process.stdout.write(`\r\u001b[2K${text}${last ? "\n" : ""}`);
}
