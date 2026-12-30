import { filesNamedIn } from "./references.ts";
import { expect, test } from "bun:test";

test("[VC39] a raw record's Windows or JSON-escaped file path still names its original", () => {
  const root = "C:\\Users\\mara\\memory";
  const file = "files/2026/11/scan-ab12cd.pdf";
  const text = `Original at ${root}\\${file.replaceAll("/", "\\")}.`;
  expect(filesNamedIn(text, [root])).toEqual([file]);
  expect(filesNamedIn(JSON.stringify({ path: file }).replaceAll("/", "\\/"), [])).toEqual([file]);
});
