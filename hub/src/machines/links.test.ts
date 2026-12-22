import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homeAt, writeInHome } from "../home.ts";
import { setAccess } from "./join.ts";
import { keyOf, writeJoined } from "./joined.ts";
import { lineLike } from "../test-lines.ts";

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

function homeWithOutside() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "imprnt-links-")));
  made.push(root);
  const home = homeAt(join(root, "hub"));
  mkdirSync(home.root, { recursive: true });
  const outside = join(root, "elsewhere");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep.txt"), "keep\n");
  return { home, outside };
}

test("[IH22] what a join writes in the Hub's home is never written through a link: a linked access file, key, joined file or folder on the way is refused and the file it leads to stays", async () => {
  const { home, outside } = homeWithOutside();
  const keep = join(outside, "keep.txt");
  // The database's access file is a link: the access line is refused, and the file it leads to is unchanged.
  mkdirSync(home.data, { recursive: true });
  symlinkSync(keep, join(home.data, "pg_hba.conf"));
  const admin = (async () => []) as unknown as Parameters<typeof setAccess>[1];
  await expect(setAccess(home, admin, "hub_attic", "100.64.0.9", true)).rejects.toThrow(lineLike("causeBehindLink"));
  // The key is a link, a dangling one included: never read or made through it.
  symlinkSync(join(outside, "nothing-yet"), join(home.root, "key"));
  expect(() => keyOf(home)).toThrow(lineLike("causeBehindLink"));
  // The joined file is a link.
  symlinkSync(keep, join(home.root, "household.json"));
  expect(() => writeJoined(home, { machine: "attic", main: "100.64.0.1", board: 1337 } as Parameters<typeof writeJoined>[1])).toThrow(lineLike("causeBehindLink"));
  // A folder on the way is a link.
  symlinkSync(outside, join(home.root, "linked"));
  expect(() => writeInHome(home, join(home.root, "linked", "file.txt"), "x")).toThrow(lineLike("causeBehindLink"));
  expect(readFileSync(keep, "utf8")).toBe("keep\n");
  expect(() => readFileSync(join(outside, "nothing-yet"))).toThrow();
  expect(() => readFileSync(join(outside, "file.txt"))).toThrow();
});
