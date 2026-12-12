/** A wiki link's inner text: both `|` and the table spelling `\|` separate its alias. */
export function readLink(inner: string): { path: string; alias?: string; escaped: boolean } {
  const bar = inner.indexOf("|");
  const escaped = bar > 0 && inner[bar - 1] === "\\";
  return bar < 0 ? { path: inner, escaped: false }
    : { path: inner.slice(0, bar - (escaped ? 1 : 0)), alias: inner.slice(bar + 1), escaped };
}

/** The one spelling for generated links; table aliases must not introduce a cell delimiter. */
export function wikiLink(path: string, alias?: string, table = false): string {
  const inner = path + (alias === undefined ? "" : `|${alias}`);
  return `[[${table ? inner.replace(/\\?\|/g, "\\|") : inner}]]`;
}
