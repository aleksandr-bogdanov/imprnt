import ts from "typescript";
import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const specs = join(import.meta.dir, "../specs");
const read = (prefix: string) => readFileSync(join(specs, readdirSync(specs).find(n => n.startsWith(prefix + "-"))!), "utf8");

test("[X19] Hub status blocks describe this implementation without obsolete commit claims", () => {
  for (const prefix of ["000", ...Array.from({ length: 23 }, (_, i) => String(200 + i))]) {
    expect(read(prefix)).not.toContain("checked against commit");
  }
  // These are implemented workflows, not future work; their old blocks said otherwise.
  for (const [prefix, id] of [["200", "IH23"], ["201", "MS32"], ["204", "CH60"], ["205", "SL27"], ["207", "EN32"], ["208", "LG41"], ["209", "WK12"], ["210", "CO42"], ["212", "AP01"], ["215", "SR34"], ["219", "SE02"]]) {
    const block = read(prefix!).match(/^> \[!warning\] Not true yet\n(?:>.*\n)*/m)?.[0] ?? "";
    for (const line of block.split("\n").filter(l => l.includes(`\`${id}\``))) expect(line).not.toContain("not built");
  }
  expect(read("216")).toContain("`WA01` to `WA42` are not built");
  expect(read("220")).toContain("`MV01` to `MV40` are not built");
  expect(read("217")).toContain("Old chat history is opt-in");
  expect(read("217")).not.toContain("no chat history moves out of the database yet");
});

function marked(text: string, mark: string): string[] {
  return text.split("\n").flatMap(line => {
    const ids = (words: string) => [...words.matchAll(/(?<!\[)`([A-Z]+\d+)`/g)].map(m => m[1]!);
    // Table status marks apply to the row's rules, its bare IDs: a linked ID in a cell's words is a reference to another
    // page's rule, such as "the flow's own expired line, such as CH60's". The Approve button's emoji is not a status.
    if (line.startsWith("|") && line.replaceAll("**✅ Approve**", "").includes(mark)) return ids(line);
    // A mark is followed by its rules, each written as an ID or as a link to the page that defines it.
    return [...line.matchAll(new RegExp(`${mark} +((?:(?:\\x60[A-Z]+\\d+\\x60|\\[\\x60[A-Z]+\\d+\\x60\\]\\([^)\\s]*\\)) *)+)`, "g"))]
      .flatMap(m => [...m[1]!.matchAll(/`([A-Z]+\d+)`/g)].map(id => id[1]!));
  });
}
function testsIn(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(e => e.isDirectory() ? testsIn(join(folder, e.name)) : e.name.endsWith(".test.ts") ? [readFileSync(join(folder, e.name), "utf8")] : []);
}
function testIds(text: string): string[] {
  const file = ts.createSourceFile("tests.ts", text, ts.ScriptTarget.Latest, true);
  const ids: string[] = [];
  const test = (e: ts.Expression): boolean => ts.isIdentifier(e) && ["test", "it", "releaseTest"].includes(e.text)
    || ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && ["each", "skipIf"].includes(e.expression.name.text) && !(e.expression.name.text === "skipIf" && e.arguments[0]?.kind === ts.SyntaxKind.TrueKeyword) && test(e.expression.expression);
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && test(n.expression) && n.arguments.length >= 2) {
      const title = n.arguments[0]!;
      const words = ts.isStringLiteralLike(title) ? title.text : ts.isTemplateExpression(title) ? title.head.text : "";
      ids.push(...[...words.matchAll(/\[([A-Z]+\d+)\]/g)].map(m => m[1]!));
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return ids;
}
const covered = new Set(["src", "hub/src", "hub/plugins", "guards"].flatMap(folder => testsIn(join(import.meta.dir, "..", folder))).flatMap(testIds));
const unsupported = (text: string) => marked(text, "✅").filter(id => !covered.has(id));

test("[X19] every implemented rule has a tagged test and every deferred rule stays not built", () => {
  const missing = readdirSync(specs).filter(n => n.endsWith(".md")).flatMap(name => unsupported(readFileSync(join(specs, name), "utf8")).map(id => `${name}: ${id}`));
  expect(missing).toEqual([]);
  for (const prefix of ["216", "220"]) {
    expect(marked(read(prefix), "✅")).toEqual([]);
    expect(marked(read(prefix), "⚠️")).toEqual([]);
    expect(marked(read(prefix), "🔲").length).toBeGreaterThan(0);
    for (const row of read(prefix).split("\n").filter(line => line.startsWith("|"))) expect(row.replaceAll("**✅ Approve**", "")).not.toMatch(/✅|⚠️/);
  }
  expect(unsupported("A deferred watcher. ✅ `WA02`")).toEqual(["WA02"]);
  expect(marked("Complete ✅ `X19` `X21`", "✅")).toEqual(["X19", "X21"]);
  expect(marked("Complete ✅ [`IH22`](200-install-hub.md) `X21`, see [`X19`](000-everywhere.md)", "✅")).toEqual(["IH22", "X21"]);
  expect(unsupported("A deferred watcher. ✅ [`WA02`](216-watchers.md)")).toEqual(["WA02"]);
  expect(unsupported("| A watcher ✅ | Its action | `WA02` |")).toEqual(["WA02"]);
  expect(testIds('const example = "[WA02]"; test.skip("[WA03] later", () => {}); test("[X19] real", () => {});')).toEqual(["X19"]);
});

test("[X19] incomplete Hub rules state a defect or a verification gap on their own page", () => {
  for (const prefix of ["000", ...Array.from({ length: 23 }, (_, i) => String(200 + i))]) {
    const text = read(prefix);
    const block = text.match(/^> \[!warning\] Not true yet\n(?:>.*\n)*/m)?.[0] ?? "";
    if (["216", "220"].includes(prefix)) continue; // Each block names the whole deferred range.
    for (const id of [...marked(text, "⚠️"), ...marked(text, "🔲")]) expect(block).toContain(`\`${id}\``);
  }
  expect(read("203")).toContain("✅ `VN21`");
});

type Pages = [name: string, text: string][];
function marksOf(pages: Pages): Map<string, Set<string>> {
  const all = new Map<string, Set<string>>();
  for (const [, text] of pages) for (const mark of ["✅", "⚠️", "🔲"]) for (const id of marked(text, mark)) all.set(id, (all.get(id) ?? new Set()).add(mark));
  return all;
}
/** Rules marked not built wherever they are marked. */
function notBuilt(pages: Pages): Set<string> {
  return new Set([...marksOf(pages)].filter(([id, m]) => m.size === 1 && m.has("🔲")).map(([id]) => id));
}
/** Each done line that cites a rule not built: the done rule would claim what the code does not do. */
function resting(pages: Pages): string[] {
  const unbuilt = notBuilt(pages);
  return pages.flatMap(([name, text]) => text.split("\n").flatMap(line => {
    const own = new Set(marked(line, "✅"));
    if (!own.size) return [];
    const cited = [...new Set([...line.matchAll(/`([A-Z]+\d+)`/g)].map(m => m[1]!))].filter(id => !own.has(id) && unbuilt.has(id));
    return cited.map(id => `${name}: ${[...own].join(" ")} cites ${id}`);
  }));
}
const pages = (): Pages => readdirSync(specs).filter(n => n.endsWith(".md")).map(n => [n, readFileSync(join(specs, n), "utf8")]);

test("[X19] a done rule never rests on a rule not built, and a rule not built has no tagged test", () => {
  expect(resting(pages())).toEqual([]);
  expect([...notBuilt(pages())].filter(id => covered.has(id))).toEqual([]);
  const example: Pages = [["a.md", "- Shown on a chart, as [`WA02`](b.md) says. ✅ `GF19`\n- Seen. ✅ `X01`"], ["b.md", "- A watcher. 🔲 `WA02`\n- A digest. 🔲 `WA03`\n- Half. ✅ `WA04`\n- Other half. 🔲 `WA04`"]];
  expect(resting(example)).toEqual(["a.md: GF19 cites WA02"]);
  expect([...notBuilt(example)]).toEqual(["WA02", "WA03"]);
  expect(resting([["a.md", "- Cites a split rule, [`WA04`](b.md). ✅ `GF19`"], ...example.slice(1)])).toEqual([]);
});
