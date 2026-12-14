import { afterEach, expect, test } from "bun:test";
import { household } from "../../chat/test-lifecycle.ts";
import { doneAll } from "../../test-home.ts";
import { presetId } from "../../engines/presets.ts";
import { readSettings } from "../../settings/settings.ts";
import { testBoard } from "../test-board.ts";

afterEach(doneAll, 60_000);
const SLOW = 120_000;
const TABS = ["agents", "people", "chats", "machines", "keys", "household", "advanced"];
const NAMES = ["Agents", "People", "Chats", "Machines", "Keys and logins", "Household", "Advanced"];

test("[BD06][BD08] Settings is seven tabs, each at its own address with the index beside it, and the pages it took in send on to their tabs", async () => {
  const { h } = await household({ start: false });
  const b = await testBoard(h.t);
  for (const tab of TABS) {
    const page = await b.get(`/settings/${tab}`);
    expect(page.status).toBe(200);
    // The index names every tab, with the open one marked, so a phone's Back and a wide screen's rail both reach the rest.
    for (const name of NAMES) expect(page.html).toContain(`<span class="ri-n">${name}</span>`);
    expect(page.html).toContain(`href="/settings/${tab}" aria-current="page"`);
  }
  expect((await b.get("/settings/nowhere")).status).toBe(404);
  for (const [from, to] of [["/secrets", "/settings/keys"], ["/plugins", "/settings/people"], ["/zone", "/settings/household/shared-notes"], ["/tools", "/settings/people"]]) {
    const r = await fetch(`http://127.0.0.1:${b.port}${from}`, { redirect: "manual", headers: { "sec-fetch-site": "none" } });
    expect([from, r.status, r.headers.get("location")]).toEqual([from, 303, to]);
  }
}, SLOW);

test("[EN06][EN25][EN23] Add a setup offers a combination's models and efforts with one chosen, implies the plan's provider and names the setup when Name is left empty", async () => {
  const { h } = await household({ start: false });
  const b = await testBoard(h.t);
  const choose = await b.get("/settings/agents/new");
  for (const combo of ["claude-code-plan", "codex-plan", "codex-key", "opencode-key"]) expect(choose.html).toContain(`href="/settings/agents/new/${combo}"`);
  const form = await b.get("/settings/agents/new/claude-code-plan");
  expect(form.html).toMatch(/<option value="opus"[^>]* selected>Opus \(recommended\)<\/option>/);
  for (const model of ["fable", "sonnet", "haiku"]) expect(form.html).toContain(`<option value="${model}"`);
  // Before an engine lists its efforts, Claude Code starts on medium, never on an engine default it has none of.
  expect(form.html).toContain(`<option value="medium" selected>medium</option>`);
  expect(form.html).not.toContain(`value="default"`);
  // A plan pays itself: no key field, the provider rides along.
  expect(form.html).toContain(`<input type="hidden" name="provider" value="anthropic">`);
  expect(form.html).not.toContain(`name="key"`);
  const version = readSettings(h.t.home.settings).version;
  const added = await b.post("/presets/add", { version, "from-add": "yes", engine: "claude-code", pays: "plan", provider: "anthropic", model: "sonnet", "model-other": "", effort: "medium", description: "", room: "", images: "yes" });
  expect(added.text).toContain("Added Claude Sonnet on the Claude plan");
  const preset = readSettings(h.t.home.settings).agents.presets.find((p) => p.model === "sonnet")!;
  expect(preset).toMatchObject({ engine: "claude-code", provider: "anthropic", effort: "medium", pays: "plan", description: "Claude Sonnet on the Claude plan", images: true });
  // A model typed beside the list wins over the list.
  const other = await b.post("/presets/add", { version: readSettings(h.t.home.settings).version, "from-add": "yes", engine: "claude-code", pays: "plan", provider: "anthropic", model: "", "model-other": "claude-opus-4-1", effort: "high", description: "Pinned" });
  expect(other.text).toContain("Added Pinned");
  expect(readSettings(h.t.home.settings).agents.presets.some((p) => p.model === "claude-opus-4-1")).toBe(true);
}, SLOW);

test("[EN04][EN27] a setup's Edit changes its name and context size and keeps its ID, and Remove is not offered while it is in use", async () => {
  const { h } = await household({ start: false });
  const b = await testBoard(h.t);
  const before = readSettings(h.t.home.settings);
  const id = before.agents.household!;
  const page = await b.get("/settings/agents");
  expect(page.html).toContain(`id="setup-${id}"`);
  const row = page.html.slice(page.html.indexOf(`id="setup-${id}"`));
  expect(row.slice(0, row.indexOf("</li>"))).not.toContain(`action="/presets/remove"`);
  const edited = await b.post("/presets/edit", { version: before.version, preset: id, description: "Everyday", room: "64,000", images: "no" });
  expect(edited.text).toContain("Saved.");
  const after = readSettings(h.t.home.settings);
  expect(after.agents.household).toBe(id);
  const p = after.agents.presets.find((x) => presetId(x) === id)!;
  expect(p).toMatchObject({ description: "Everyday", room: 64000 });
  expect(p.images).toBeUndefined();
}, SLOW);

test("[EN07][LG38][PL06][BD60] People says what each person's new chats run on, and a person's page holds Runs on, their tools, their Hub plugins and Rename", async () => {
  const { h, mara } = await household({ start: false });
  const b = await testBoard(h.t);
  const list = await b.get("/settings/people");
  expect(list.text).toContain("Mara Lind");
  expect(list.text).toContain("New chats:");
  expect(list.text).toContain("Follows the household default");
  expect(list.html).toContain(`href="/settings/people/${mara.id}"`);
  const page = await b.get(`/settings/people/${mara.id}`);
  for (const part of ["Runs on", "Quiet hours", "Tools", "Hub plugins", "Rename"]) expect(page.text).toContain(part);
  expect((await b.get("/settings/people/99999")).status).toBe(404);
  // A setup set for the person shows as set for them, and Use household default takes it back from the list.
  const r = readSettings(h.t.home.settings);
  await b.post("/presets/person", { version: r.version, person: String(mara.id), preset: r.agents.household!, from: "list" });
  expect((await b.get("/settings/people")).text).toContain("Set for Mara Lind");
  await b.post("/presets/person", { version: readSettings(h.t.home.settings).version, person: String(mara.id), preset: "", from: "list" });
  expect((await b.get("/settings/people")).text).toContain("Follows the household default");
}, SLOW);
