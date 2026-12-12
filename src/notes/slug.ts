import { portableName } from "./portable.ts";

/**
 * A file name from a title: lowercase words joined by hyphens, accents dropped, letters of every alphabet kept, so a
 * name in any script gives a name and never an empty one.
 */
export function slug(text: string): string {
  return portableName(wordKey(text));
}

/** A name comparison keeps the title's words, without filesystem prefixes. */
export function wordKey(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}
