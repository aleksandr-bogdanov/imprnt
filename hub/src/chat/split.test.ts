import { expect, test } from "bun:test";
import { splitAnswer, splitForDiscord } from "./split.ts";

const words = (n: number, w = "word") => Array.from({ length: n }, (_, i) => `${w}${i}`).join(" ");
const texts = (text: string, limit: number) => splitAnswer(text, limit).map((p) => p.text);

test("[MS18] a long answer goes in parts of at most 2000 characters on Discord and 4096 on Telegram, and no part cuts a line, a word or a link", () => {
  const link = "https://example.org/a/very/long/path/that/must/stay/whole?with=query&and=more";
  const lines = Array.from({ length: 120 }, (_, i) => `Line ${i}: ${words(6)} ${link}`);
  const text = lines.join("\n");
  for (const limit of [2000, 4096]) {
    const parts = texts(text, limit);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(limit);
    // Every line arrives whole, in order, and nothing is lost or added.
    expect(parts.join("\n")).toBe(text);
    for (const p of parts) for (const l of p.split("\n")) expect(lines).toContain(l);
  }
  // A line longer than a post ends between its words; only a link longer than a post goes as a file, whole, in its place.
  const huge = `https://example.org/${"x".repeat(2100)}`;
  const long = `${words(300)} ${huge} ${words(10, "more")}`;
  const parts = splitAnswer(`Before it.\n${long}\nAfter it.`, 2000);
  expect(parts.filter((p) => p.file)).toEqual([{ text: huge, file: "answer.txt" }]);
  for (const p of parts) if (!p.file) expect(p.text.length).toBeLessThanOrEqual(2000);
  expect(parts.flatMap((p) => p.text.split(/\s+/))).toEqual(`Before it.\n${long}\nAfter it.`.split(/\s+/));
  const at = parts.findIndex((p) => p.file);
  expect(parts[at - 1]!.text.endsWith("word299")).toBe(true);
  expect(parts[at + 1]!.text).toBe(`${words(10, "more")}\nAfter it.`);
  // A link whose words hold spaces is one word: no part ends inside it.
  const masked = `[the long guide to ${words(20, "step")}](https://example.org/guide)`;
  const before = Array(190).fill("aaaa").join(" ");
  expect(before.length).toBe(949);
  const around = splitAnswer(`${before} ${masked} ${words(150)}`, 1000);
  expect(around.filter((p) => p.text.includes(masked)).length).toBe(1);
  expect(around.every((p) => !p.file)).toBe(true);
  // A link with a title in quotes is one word too, its title included.
  const titled = `[guide](https://example.org/guide "A useful title")`;
  const plenty = `${Array(392).fill("word").join(" ")} ${titled} after`;
  const withTitle = splitAnswer(plenty, 2000);
  expect(withTitle.filter((p) => p.text.includes(titled)).length).toBe(1);
  expect(withTitle.every((p) => !p.file)).toBe(true);
  // A short answer stays one part.
  expect(splitAnswer("The budget is 400 euro.", 2000)).toEqual([{ text: "The budget is 400 euro." }]);
});

test("[MS28] a quote is never cut: one that fits starts a new post at the limit, one too long fills posts of its own, each piece a whole quote; the same for a code block", () => {
  const quote = Array.from({ length: 20 }, (_, i) => `> quoted line ${i} ${words(5)}`).join("\n");
  const before = Array.from({ length: 30 }, (_, i) => `Intro ${i} ${words(6)}`).join("\n");
  const parts = texts(`${before}\n${quote}\nAfter the quote.`, 2000);
  // The quote that fits in one post is in one post, whole.
  expect(parts.filter((p) => p.includes(quote)).length).toBe(1);
  for (const p of parts) expect(p.length).toBeLessThanOrEqual(2000);
  // A quote longer than any post: each piece is lines that all start with the quote mark, and together they are the quote.
  const big = Array.from({ length: 80 }, (_, i) => `> long quote line ${i} ${words(6)}`).join("\n");
  const pieces = texts(`Here it is:\n${big}\nThat was it.`, 2000);
  const quoted = pieces.filter((p) => p.startsWith(">"));
  expect(quoted.length).toBeGreaterThan(1);
  for (const q of quoted) {
    expect(q.length).toBeLessThanOrEqual(2000);
    for (const l of q.split("\n")) expect(l.startsWith(">")).toBe(true);
  }
  expect(quoted.join("\n")).toBe(big);
  expect(pieces[0]).toBe("Here it is:");
  expect(pieces.at(-1)).toBe("That was it.");
  // A code block too long for a post: each piece opens and closes its fence with the language, so each copies whole,
  // and no line of code is cut.
  const lines = Array.from({ length: 150 }, (_, i) => `const value${i} = compute(${i}, "${words(3)}");`);
  const code = ["```ts", ...lines, "```"].join("\n");
  const blocks = texts(code, 2000);
  expect(blocks.length).toBeGreaterThan(1);
  for (const b of blocks) {
    expect(b.length).toBeLessThanOrEqual(2000);
    expect(b.startsWith("```ts\n")).toBe(true);
    expect(b.endsWith("\n```")).toBe(true);
    for (const l of b.slice(6, -4).split("\n")) expect(lines).toContain(l);
  }
  expect(blocks.map((b) => b.slice(6, -4)).join("\n")).toBe(lines.join("\n"));
  // A code block with a line longer than a post goes as a file of its code, unchanged, named for its language.
  const wide = `const data = "${"z".repeat(2100)}";`;
  expect(splitAnswer(["```js", "let a = 1;", wide, "```"].join("\n"), 2000)).toEqual([{ text: `let a = 1;\n${wide}`, file: "code.js" }]);
});

test("[MS28] one block parser, by CommonMark's fences: a four-backtick block holding a three-backtick example stays whole, and each piece of a long one opens and closes with four", () => {
  const block = ["````md", "Write it so:", "```js", "let a = 1;", "```", "````"].join("\n");
  expect(texts(`Example:\n${block}\nDone.`, 2000)).toEqual([`Example:\n${block}\nDone.`]);
  const lines = Array.from({ length: 120 }, (_, i) => (i % 10 === 0 ? "```" : `line ${i} ${words(4)}`));
  const pieces = texts(["````md", ...lines, "````"].join("\n"), 1000);
  expect(pieces.length).toBeGreaterThan(1);
  for (const p of pieces) {
    expect(p.startsWith("````md\n")).toBe(true);
    expect(p.endsWith("\n````")).toBe(true);
  }
  expect(pieces.map((p) => p.slice(7, -5)).join("\n")).toBe(lines.join("\n"));
  // A fence never closed runs to the end, and nothing is added to it.
  expect(texts("```sh\nls -la", 2000)).toEqual(["```sh\nls -la"]);
});

test("[MS18] a long quote line ends between its words, each piece still a quote", () => {
  const line = `> ${words(400)}`;
  const parts = texts(line, 2000);
  expect(parts.length).toBe(2);
  for (const p of parts) { expect(p.startsWith("> ")).toBe(true); expect(p.length).toBeLessThanOrEqual(2000); }
  expect(parts.map((p) => p.slice(2)).join(" ")).toBe(words(400));
});

test("[MS18] no answer makes the split go on without end: a fence or a quote mark as long as the limit ends as a file", () => {
  const fence = "```" + "x".repeat(60);
  const parts = splitAnswer([fence, "line one", "line two", "```"].join("\n"), 50);
  expect(parts).toEqual([{ text: "line one\nline two", file: `code.${"x".repeat(60)}` }]);
  const quote = `> ${"y".repeat(60)}`;
  expect(splitAnswer(quote, 50)).toEqual([{ text: quote, file: "answer.txt" }]);
});

test("[MS28] on Discord a quote with empty lines stays one quote, also cut across posts, and a code block stays as written", () => {
  const code = "```\n>\n---\n```";
  expect(splitForDiscord(`Draft:\n\n> Hello,\n>\n>the room is free.\n>\n\n${code}`, 2000)).toEqual([{ text: `Draft:\n\n> Hello,\n> \n> the room is free.\n> \n\n${code}` }]);
  const quote = Array.from({ length: 12 }, (_, i) => `> ${words(9, `p${i}w`)}`).join("\n>\n");
  // Every limit, so that some cuts fall on an empty quote line and some posts are full to the last character.
  for (let limit = 100; limit < 400; limit++) {
    const parts = splitForDiscord(quote, limit).map((p) => p.text);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(limit);
      expect(p.split("\n").every((l) => l.startsWith("> "))).toBe(true);
      expect(p.trimEnd().endsWith(">")).toBe(false);
    }
  }
});

test("[MS18] on Discord a horizontal rule is left out, and a heading's underline and a table stay", () => {
  const kept = "Title\n---\n\n| a | b |\n| --- | --- |\n| 1 | 2 |";
  expect(splitForDiscord(`Before.\n\n---\n\n${kept}`, 2000)).toEqual([{ text: `Before.\n\n${kept}` }]);
  expect(splitForDiscord("> one\n---\n> two", 2000)).toEqual([{ text: "> one\n\n> two" }]);
});
