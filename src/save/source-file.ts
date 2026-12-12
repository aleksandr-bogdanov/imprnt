import { readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { CoreError } from "../errors.ts";
import { line } from "../text/catalog.ts";
import type { SaveSource } from "./save.ts";

// A file named by its path, for the Save tool and the CLI alike: read with its real reason when it cannot be (X05),
// and kept as text in the raw records when it is text, so only a binary goes to `files/` (IG27 IG38).

/** A file's bytes, or a refusal that says why it cannot be read: there is none, it is a folder, or reading failed. */
export function readNamedFile(path: string): Buffer {
  let isDir: boolean;
  try { isDir = statSync(path).isDirectory(); } catch { throw new CoreError("NOT_FOUND", line("fileNotThere", { path })); }
  if (isDir) throw new CoreError("BAD_SOURCE", line("fileIsFolder", { path }));
  try { return readFileSync(path); } catch (e) {
    throw new CoreError("BAD_SOURCE", line("fileUnreadable", { path, reason: ((e as NodeJS.ErrnoException).code ?? String(e)) }));
  }
}

/** Text is bytes that decode as UTF-8 and hold no NUL byte; anything else is a binary. A byte order mark stays in the text, so the raw record keeps it (IG27). */
function asText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
}

/** A source made from a file: its text, or the binary with a transcript when one is given (a voice note). */
export function fileSource(path: string, s: Omit<SaveSource, "file" | "ext">): SaveSource {
  const bytes = readNamedFile(path);
  const text = asText(bytes);
  if (text === null) return { ...s, file: bytes, ext: extname(path) };
  if (s.text !== undefined) throw new CoreError("BAD_ARGUMENTS", line("twoTexts", { path }));
  return { ...s, text };
}
