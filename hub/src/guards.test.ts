import ts from "typescript";
import { expect, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { catalogProblems, CATALOG, isGap, LINE_KEYS } from "./text/catalog.ts";
import { sources } from "./test-home.ts";

const SRC = import.meta.dir;

/** The text of a call's arguments: from the paren after `at` to its matching close, strings and nesting skipped over. */
function argsAt(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (c === "(" || c === "{" || c === "[") depth++;
    if (c === ")" || c === "}" || c === "]") depth--;
    if (depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** A template literal's own text, with every `${...}` taken out, nested braces and all. */
function withoutSlots(template: string): string {
  let out = "";
  for (let i = 0; i < template.length; i++) {
    if (template[i] === "$" && template[i + 1] === "{") {
      let depth = 0;
      for (; i < template.length; i++) {
        if (template[i] === "{") depth++;
        if (template[i] === "}" && --depth === 0) break;
      }
      continue;
    }
    out += template[i];
  }
  return out;
}

/** Resolve local aliases in the shown expression, using TypeScript's lexical bindings rather than name matching. */
function namedWords(text: string): string[] {
  const file = ts.createSourceFile("guard.ts", text, ts.ScriptTarget.Latest, true);
  const host = ts.createCompilerHost({ noLib: true, noResolve: true });
  host.getSourceFile = name => name === "guard.ts" ? file : undefined;
  const checker = ts.createProgram(["guard.ts"], { noLib: true, noResolve: true }, host).getTypeChecker();
  const assigned = new Map<ts.Symbol, ts.Expression[]>();
  const assignments = (n: ts.Node) => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) {
      const symbol = checker.getSymbolAtLocation(n.left);
      if (symbol) assigned.set(symbol, [...(assigned.get(symbol) ?? []), n.right]);
    }
    ts.forEachChild(n, assignments);
  };
  assignments(file);
  const boundWords = (symbol: ts.Symbol | undefined, seen = new Set<ts.Node>()): boolean =>
    (symbol?.declarations ?? []).some(d => ts.isVariableDeclaration(d) && !!d.initializer && words(d.initializer, seen))
    || (symbol !== undefined && (assigned.get(symbol) ?? []).some(value => words(value, seen)));
  let slotMode = false;
  const words = (e: ts.Node, seen = new Set<ts.Node>()): boolean => {
    if (seen.has(e)) return false;
    seen.add(e);
    if (ts.isStringLiteralLike(e)) return (slotMode ? /\p{L}+\s+\p{L}|^\p{Lu}\p{L}+$/u : /\p{L}+\s+\p{L}|^\p{L}+$/u).test(e.text);
    if (ts.isIdentifier(e)) {
      const symbol = checker.getSymbolAtLocation(e);
      return boundWords(symbol, seen);
    }
    if (ts.isObjectLiteralExpression(e)) return e.properties.some(p =>
      ts.isPropertyAssignment(p) ? words(p.initializer, seen) : ts.isShorthandPropertyAssignment(p) ? (() => {
        const symbol = checker.getShorthandAssignmentValueSymbol(p);
        return boundWords(symbol, seen);
      })() : ts.isSpreadAssignment(p) && words(p.expression, seen));
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return words(e.expression, seen);
    if (ts.isConditionalExpression(e)) return words(e.whenTrue, seen) || words(e.whenFalse, seen);
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.PlusToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) return words(e.left, seen) || words(e.right, seen);
    if (ts.isTemplateExpression(e)) return /\p{L}+\s+\p{L}|^\p{L}+$/u.test(e.head.text + e.templateSpans.map(s => s.literal.text).join("")) || e.templateSpans.some(s => words(s.expression, seen));
    return false;
  };
  const namedSlot = (e: ts.Expression): boolean => {
    slotMode = true;
    if (ts.isObjectLiteralExpression(e)) return e.properties.some(p =>
      ts.isPropertyAssignment(p) ? namedSlot(p.initializer) : ts.isSpreadAssignment(p) ? namedSlot(p.expression) : ts.isShorthandPropertyAssignment(p) && boundWords(checker.getShorthandAssignmentValueSymbol(p)));
    return !ts.isStringLiteralLike(e) && !ts.isTemplateExpression(e) && words(e);
  };
  const bad: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "esc") {
      slotMode = false;
      const a = n.arguments[0];
      if (a && !ts.isStringLiteralLike(a) && !ts.isTemplateExpression(a) && words(a)) bad.push(a.getText(file));
    }
    if (ts.isCallExpression(n)) {
      const name = ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : "";
      const slot = n.arguments[name === "line" ? 1 : 2];
      if (["line", "t", "write"].includes(name) && slot && namedSlot(slot)) bad.push(slot.getText(file));
    }
    if (ts.isPropertyAssignment(n) && n.name.getText(file) === "slots" && namedSlot(n.initializer)) bad.push(n.initializer.getText(file));
    if (ts.isShorthandPropertyAssignment(n) && n.name.text === "slots" && boundWords(checker.getShorthandAssignmentValueSymbol(n))) bad.push(n.getText(file));
    ts.forEachChild(n, visit);
  };
  visit(file);
  return bad;
}

/** Where the Hub's source shows words that are not a catalog line: the X18 guard over the code. */
function uncatalogued(files: { name: string; text: string }[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    // The keeper of the mail passwords writes bytes to a host and to the Hub, never to a person.
    if (f.name === "text/catalog.ts" || f.name === "mail/door.ts") continue;
    for (const name of namedWords(f.text)) out.push(`${f.name}: named words ${name}`);
    // A Line is made only by `line`: no cast makes one out of other words.
    if (/\bas Line\b/.test(f.text)) out.push(`${f.name}: a cast to Line`);
    // `esc` is for values only: words handed to it straight are shown outside the catalog.
    for (const m of f.text.matchAll(/\besc\(\s*(["'`])/g)) out.push(`${f.name}: esc of written words ${f.text.slice(m.index!, m.index! + 40)}`);
    // A slot filled with written words, anywhere in a call's slots or a stored line's, shows words outside the catalog.
    const slotArgs = [
      ...[...f.text.matchAll(/\b(?:line|t|write)\(/g)].map((m) => { const a = argsAt(f.text, m.index! + m[0].length - 1); return a.slice(a.indexOf(",") + 1); }),
      ...[...f.text.matchAll(/\bslots:\s*\{/g)].map((m) => argsAt(f.text, m.index! + m[0].length - 1)),
    ];
    for (const slots of slotArgs) {
      for (const v of slots.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)) {
        const words = v[1] ?? v[2] ?? withoutSlots(v[3]!);
        if (/\p{L}+\s+\p{L}/u.test(words) || (v[3] !== undefined && /\S/.test(words))) out.push(`${f.name}: a slot of written words ${v[0]}`);
      }
    }
    // A page's words come through `t` or `s`: no words sit between two tags of the Board's markup, beside a value or not.
    if (f.name.startsWith("board/")) {
      for (const m of f.text.matchAll(/`[^`]*`|"[^"\n]*"|'[^'\n]*'/g)) {
        for (const between of withoutSlots(m[0]).matchAll(/>([^<>`]*)</g)) if (/\p{L}/u.test(between[1]!)) out.push(`${f.name}: ${between[1]!.trim()}`);
      }
    }
  }
  return out;
}

test("[X18] every line comes from the Hub's text catalog: its lines keep its rules, nothing writes to the screen but its one way, and no page or CLI line holds a word of its own", () => {
  expect(catalogProblems()).toEqual([]);
  expect(catalogProblems({ en: { a: "found 3 file(s)", b: "{n} more…", c: "kept {count}." } }, () => false)).toEqual([
    'en.a holds the banned "(s)"', 'en.b holds the banned "…"', "en.c: {count} has no word after it that says what it counts",
  ]);
  // A number written in a line needs its label as a slot's number does; an address or a rule's name is no count.
  expect(catalogProblems({ en: { a: "There are 3.", b: "From {min} to {max}", c: "3 files at 100.64.0.1" } }, () => true)).toEqual([
    "en.a: 3 has no word after it that says what it counts", "en.b: {max} has no word after it that says what it counts",
  ]);
  const files = sources();
  const writers = files.filter((f) => /process\.(stdout|stderr)\.write|console\.\w+\(/.test(f.text)).map((f) => f.name);
  // The keeper of the mail passwords is a program alone, which imports nothing of the Hub and prints no words of its own.
  expect(writers).toEqual(["mail/door.ts", "text/out.ts"]);
  // A line shown at the CLI comes from `line` too: `show` and `ask` take nothing written in place.
  const literals = files.flatMap((f) => [...f.text.matchAll(/\bshow\(\s*"(?:out|err)",\s*["'`]|\bask\(\s*["'`]/g)].map(() => f.name));
  expect(literals).toEqual([]);
  expect(uncatalogued(files)).toEqual([]);
  // The guard bites on each way words get past the catalog.
  const bad = [
    { name: "board/pages.ts", text: 'const a = `<p>${esc("Uncatalogued sentence")}</p>`;' },
    { name: "board/pages.ts", text: "const b = `<p>Checked ${time(page, at)}</p>`;" },
    { name: "board/pages.ts", text: 'const c = t(page, "checked", { time: "a while ago" });' },
    { name: "check.ts", text: 'const d = line("badSettingsFile", { reason: `${name}: ${why}` });' },
    { name: "cli.ts", text: 'const e = "words" as Line;' },
    { name: "install.ts", text: 'log.write("info", "logInstalled", { what: stage ?? "all stages" });' },
    { name: "check.ts", text: 'const f: Said = { key: "factReason", slots: { reason: "it went away" } };' },
    { name: "board/pages.ts", text: 'const g = "<p>Uncatalogued sentence</p>";' },
  ];
  for (const example of bad) expect(uncatalogued([example]).length).toBeGreaterThan(0);
  for (const text of [
    'const note = "Uncatalogued sentence"; esc(note);',
    'let slots; const note = "Uncatalogued sentence"; slots = { reason: note }; const said = { key: "factReason", slots };',
    'const note = "Uncatalogued sentence"; t(page, "checked", { time: note });',
    'const note = "Uncatalogued sentence"; line("factReason", { reason: note });',
    'const note = "Uncatalogued sentence"; log.write("info", "factReason", { reason: note });',
    'const note = "Uncatalogued sentence"; const slots = { reason: note }; const said = { key: "factReason", slots };',
    'const note = "Uncatalogued sentence"; const slots = { reason: note }; line("factReason", slots);',
    'const note = "Ready"; const alias = note; esc(alias);',
    'let note; note = "Uncatalogued sentence"; esc(note);',
    'const note = line("checked"); { const note = "Uncatalogued sentence"; esc(note); }',
    'const note = ok ? line("checked") : "Uncatalogued sentence"; esc(note);',
  ]) expect(uncatalogued([{ name: "board/example.ts", text }])).toHaveLength(1);
  expect(uncatalogued([{ name: "board/example.ts", text: 'const note = "Unused words"; { const note = line("checked"); esc(note); }' }])).toEqual([]);
});

test("[X03] the catalog marks each gap line, and no line a person sees on the Board holds a command, a flag, a service's name, an id or a file path", () => {
  expect(catalogProblems()).toEqual([]);
  // The rule bites: a Board line naming a command, a flag, a service, an id or a path is a problem; at the CLI it is not.
  const shown = { a: "run imprnt hub check", b: "pass --home", c: "the imprnt.hub.board service", d: "rule IH20", e: "see ~/hub/settings.json" };
  expect(catalogProblems({ en: shown }, () => false).length).toBe(6);
  expect(catalogProblems({ en: shown }, () => true)).toEqual([]);
  // LG30 permits exactly its operator repair command, including on the Board; unrelated flags remain refused.
  expect(catalogProblems({ en: { toolHttpsPermission: "Run sudo tailscale set --operator={account}." } }, () => false)).toEqual([]);
  expect(catalogProblems({ en: { toolHttpsPermission: "Run sudo tailscale set --operator={account} --reset." } }, () => false)).toEqual(["en.toolHttpsPermission shows a flag"]);
  const gaps = LINE_KEYS.filter(isGap);
  expect(gaps.length).toBeGreaterThan(0);
  // Each gap line says in plain words what cannot be done from here: on the Board, or by the install at the CLI.
  for (const key of gaps) expect(CATALOG.en[key]).toMatch(/Board (cannot|has no button)|install has no step/);
});

/**
 * Where a test copies a catalog line's words instead of reading the line through `line`: a rewording of the catalog
 * would have to edit that test. A line counts from two words of its own when a literal is the line, from three when a
 * literal holds it among other text; a slot stands for any text in one row. A line that is only names, such as an
 * engine's or a Discord permission's, is the same in a test's data, so it does not count, nor does a match that is
 * mostly slots.
 */
function copiedLines(files: { name: string; text: string }[]): string[] {
  const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lines = Object.entries(CATALOG.en).flatMap(([key, words]) => {
    const parts = words.split(/\{\w+\}/);
    const own = parts.join(" ");
    const count = own.match(/\p{L}[\p{L}'’-]*/gu)?.length ?? 0;
    const length = own.replace(/\s/g, "").length;
    if (count < 2 || length < 8 || !/(^|[^\p{L}'’-])\p{Ll}/u.test(own)) return [];
    const body = parts.map(escaped).join("[^\\n]*?");
    const longest = parts.reduce((a, b) => (b.length > a.length ? b : a));
    return [{ key, longest, length, whole: new RegExp(`^${body}$`), within: count >= 3 && length >= 12 ? new RegExp(body) : null }];
  });
  const out: string[] = [];
  for (const f of files) {
    const file = ts.createSourceFile(f.name, f.text, ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node): void => {
      // A test's own title and a line already read through the catalog are not copies.
      if (ts.isCallExpression(n)) {
        const callee = n.expression.getText(file);
        if (/^(line|catalogLine)$/.test(callee)) return;
        if (/^(test|it|describe)\b/.test(callee)) n.arguments.slice(1).forEach(visit);
        else ts.forEachChild(n, visit);
        return;
      }
      const text = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text
        : ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map((s) => "\u0000" + s.literal.text).join("") : null;
      if (text !== null) {
        const copied = lines.find((l) => {
          if (!text.includes(l.longest)) return false;
          const match = (l.whole.exec(text) ?? l.within?.exec(text))?.[0];
          return match !== undefined && 2 * l.length >= match.replace(/[\s\u0000]/g, "").length;
        });
        if (copied) out.push(`${f.name} ${copied.key}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(file);
  }
  return [...new Set(out)];
}

test("[X18] a test reads a catalog line through the catalog, so a rewording edits no test", () => {
  // Left out: the presets tests, the Hub's MCP tools and the Board's chat page, until they move to the catalog too.
  const notYet = (name: string) => /^engines\/presets[^/]*\.test\.ts$|^mcp\/[^/]*\.test\.ts$|^board\/chats\.test\.ts$/.test(name);
  // Left out on purpose: this file holds the examples below; said.test.ts keeps a stored row's old words.
  const files = sources(true).filter((f) => f.name.endsWith(".test.ts") && !notYet(f.name) && !["guards.test.ts", "text/said.test.ts"].includes(f.name));
  expect(copiedLines(files)).toEqual([]);
  // The guard bites on a copied line, whole or inside other text, and lets a line read through the catalog pass.
  const copied = CATALOG.en.installNoAnswer;
  expect(copiedLines([{ name: "a.test.ts", text: `expect(said).toContain(${JSON.stringify(copied)});` }])).toEqual(["a.test.ts installNoAnswer"]);
  expect(copiedLines([{ name: "b.test.ts", text: `expect(out).toBe(\`\${x}\\n${copied}\\n\`);` }])).toEqual(["b.test.ts installNoAnswer"]);
  expect(copiedLines([{ name: "c.test.ts", text: `test(${JSON.stringify(copied)}, () => expect(said).toContain(line("installNoAnswer")));` }])).toEqual([]);
});

/** Where an import, a dynamic import or a require of a file lands, canonical; null when it names no file. */
function target(spec: string, from: string): string | null {
  let p: string;
  try { p = Bun.resolveSync(spec, dirname(from)); } catch {
    if (!spec.startsWith(".") && !spec.startsWith("/")) return null;
    p = resolve(dirname(from), spec);
  }
  if (!p.startsWith("/")) return null;
  // A file that is not there yet still lands where its folder is.
  let dir = p;
  while (!existsSync(dir) && dir !== dirname(dir)) dir = dirname(dir);
  return realpathSync(dir) + p.slice(dir.length);
}

/** Every file the Hub's source pulls in that lands in Core's `src/`, and every pull whose target is not written out. */
function intoCore(files: { name: string; text: string; path: string }[]): string[] {
  const core = realpathSync(resolve(SRC, "..", "..", "src"));
  const bad: string[] = [];
  for (const f of files) {
    for (const m of f.text.matchAll(/\b(?:from|import|require)\s*\(?\s*(["'`])([^"'`]*)\1|\b(import|require)\s*\(\s*(?!["'`])/g)) {
      if (m[3]) { bad.push(`${f.name}: ${m[3]} of a name not written out`); continue; }
      const t = target(m[2]!, f.path);
      if (t && (t === core || t.startsWith(core + sep))) bad.push(`${f.name}: ${m[2]}`);
    }
  }
  return bad;
}

test("[X20] the Hub reaches Core only through Core's CLI or MCP server: no file of the Hub imports Core's source", () => {
  // This file is left out: it holds the examples below.
  expect(intoCore(sources(true).filter((f) => f.name !== "guards.test.ts"))).toEqual([]);
  // Every way of pulling a file in is caught, relative or absolute, static, dynamic or require.
  const core = resolve(SRC, "..", "..", "src");
  const here = resolve(SRC, "x.ts");
  const bad = [
    'import { a } from "../../src/version.ts";',
    `import "${core}/version.ts";`,
    'const v = await import("../../src/version.ts");',
    `const w = require("${core}/version.ts");`,
    "const x = require(name);",
  ].map((text, i) => ({ name: `b${i}.ts`, text, path: here }));
  expect(intoCore(bad).length).toBe(5);
});
