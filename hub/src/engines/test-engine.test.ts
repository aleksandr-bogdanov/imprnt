import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openCodePluginEntry } from "./test-engine.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const fixture = () => {
  const root = mkdtempSync("/tmp/day-b3-plugin-");
  roots.push(root);
  const plugin = join(root, "plugin");
  mkdirSync(plugin);
  writeFileSync(join(plugin, "index.js"), "export default {};");
  return { root, plugin };
};

test("[EN11][EN13] fake OpenCode resolves server before index with Bun's extensions and package entries", () => {
  const onlyIndex = fixture().plugin;
  expect(openCodePluginEntry(onlyIndex)).toBe(realpathSync(join(onlyIndex, "index.js")));
  for (const entry of ["server.js", "server.ts", "server/entry.js"]) {
    const { plugin } = fixture();
    if (entry.includes("/")) {
      mkdirSync(join(plugin, "server"));
      writeFileSync(join(plugin, "server/package.json"), '{"main":"entry.js"}');
    }
    writeFileSync(join(plugin, entry), "export default {};");
    expect(openCodePluginEntry(plugin)).toBe(realpathSync(join(plugin, entry)));
  }
});

test("[EN11][EN13] fake OpenCode drops configured files and escaping server entries without falling back to index", () => {
  const { root, plugin } = fixture();
  expect(openCodePluginEntry(join(plugin, "index.js"))).toBeUndefined();
  const outside = join(root, "outside.js");
  writeFileSync(outside, "export default {};");
  symlinkSync(outside, join(plugin, "server.js"));
  expect(openCodePluginEntry(plugin)).toBeUndefined();
  const inside = fixture().plugin;
  symlinkSync("index.js", join(inside, "server.js"));
  expect(openCodePluginEntry(inside)).toBe(realpathSync(join(inside, "index.js")));
});
