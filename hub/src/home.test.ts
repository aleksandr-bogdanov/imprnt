import { expect, test } from "bun:test";
import { join } from "node:path";
import { lanePort } from "./home.ts";

test("a test lane names its own database port, and nothing else moves it off 5434", () => {
  expect(lanePort(undefined)).toBe(5434);
  expect(lanePort("5436")).toBe(5436);
  for (const bad of ["5432", "5434", "80", "5500", "x", ""]) expect(lanePort(bad)).toBe(5434);
});

test("the port a lane names is the port the program uses", () => {
  const r = Bun.spawnSync([process.execPath, "-e", `import { DATABASE_PORT } from ${JSON.stringify(join(import.meta.dir, "home.ts"))}; console.log(DATABASE_PORT)`], {
    env: { PATH: process.env.PATH ?? "", IMPRNT_HUB_TEST_PORT: "5437" }, stdout: "pipe", stderr: "pipe",
  });
  expect(r.stdout.toString().trim()).toBe("5437");
});
