import { afterEach, expect, test } from "bun:test";
import { VAULT_BRIEF } from "../rules/brief.ts";
import { CORE_RULES } from "../rules/core-rules.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRules } from "../rules/rules.ts";
import { testVault, withZone, ZONE_RULES_TEXT, type TestVault } from "../save/test-vault.ts";
import { rulesFor, TOOLS, toolsFor } from "./tools.ts";

// What the tool descriptions must tell a model, asserted in the exact text `tools/list` ships.
const said = (name: string) => TOOLS.find((t) => t.name === name)!.description;

test("[IG01] the Save tool's description says it is the only way a note gets in, and it, core's rules and the Brief say a fact is saved only when save answers status saved", () => {
  expect(said("save")).toContain("This is the only way a note gets in: never write the vault's files any other way.");
  for (const text of [said("save"), CORE_RULES, VAULT_BRIEF]) expect(text).toContain("A fact is saved only when save answers status saved.");
});

test("[RC21] the Search tool's description says to search once more, with other names and in the vault's other languages, when nothing is found or the hits do not answer", () => {
  const d = said("search");
  expect(d).toContain("When nothing is found, or the hits do not answer the question, search once more before you say the vault has nothing");
  expect(d).toContain("with the subject's other names, such as a short name, a synonym or a tag");
  expect(d).toContain("with the subject's words in the vault's other languages");
});

test("[DC13][DC09] the Documents tool's description says core builds no bundle, and to make one with your own tools and add it naming its documents", () => {
  const d = said("documents");
  expect(d).toContain("Core builds no bundle: when the person asks for one, make the file with your own tools and add it, naming in madeFrom the cards of the documents in it, in their order.");
  expect((TOOLS.find((t) => t.name === "documents")!.inputSchema as any).properties.action.enum).toEqual(["add", "find", "open", "sent", "remove"]);
});

test("[DC27] the Documents tool's description carries the rule for evergreen or archive, and add takes the model's word per part", () => {
  const d = said("documents");
  expect(d).toContain("Say for each document whether it is evergreen: a current paper the person may have to show someone. It proves who they are or what they own, such as an ID, a licence, a birth certificate, a diploma or a car's title, or it is a contract, a policy or an official decision that is valid today.");
  expect(d).toContain("Everything else is archive, also when someone might ask for it one day: bills, receipts, guarantees, letters, statements, test results, papers of a company that is over, and any document that was replaced.");
  expect(d).toContain("When unsure, it is archive.");
  const part = (TOOLS.find((t) => t.name === "documents")!.inputSchema as any).properties.parts.items.properties;
  expect(part.evergreen.type).toBe("boolean");
  expect(part.evergreen.description).toContain("false or left out keeps it in the archive");
});

test("[VU02][VU49] the Maintenance tool's description says when to run it, that a run is a small batch, and to pass the person's explicit yes or no", () => {
  expect(TOOLS.map((t) => t.name)).toContain("maintenance");
  expect(said("maintenance")).toContain("Show each proposal to the person, with what it changes, and pass their explicit yes or no; never answer for them.");
  // A run left open past its time limit fails, and none of its fixes merges (VU30), so the model is told to end it.
  expect(said("maintenance")).toContain("call end before it");
  expect(said("maintenance")).toContain("Run it only when the person asks to tidy the vault, never to change one note");
  expect(said("maintenance")).toContain("a small batch of questions");
  // A client may cut a description at 4,096 characters.
  expect(said("maintenance").length).toBeLessThan(2000);
});

let t: TestVault | undefined;
afterEach(() => { t?.s.done(); t = undefined; });

test("[RL02][IG04] tools/list gives a save description that ends with what save checks, from the vault's settings, short enough for a client to keep whole", () => {
  t = testVault();
  const settings = join(t.vault, ".imprnt/settings.json");
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(t.read(".imprnt/settings.json")), longestSummary: 120, areaFolders: ["garden", "kitchen"] }));
  const d = toolsFor(t.vault).find((x) => x.name === "save")!.description;
  expect(d).toStartWith(said("save"));
  expect(d).toContain("# What save checks");
  expect(d).toContain("summary is one line of at most 120 characters");
  expect(d).toContain("one of garden, kitchen");
  expect(d).toContain("The file name comes from the title and is at most 250 bytes.");
  expect(d).not.toContain("# The Vault Rules");
  // Clients cut a tool description past 4,096 characters.
  expect(d.length).toBeLessThanOrEqual(4096);
  // The other tools' descriptions are the same in every vault.
  expect(toolsFor(t.vault).filter((x) => x.name !== "save")).toEqual(TOOLS.filter((x) => x.name !== "save"));
});

test("[SZ08][RL05] the rules tool gives the Vault Rules, and with the household's shared notes their rules too", () => {
  t = testVault();
  expect(rulesFor(t.vault)).toBe(readRules(t.vault));
  withZone(t);
  expect(rulesFor(t.vault)).toBe(`${readRules(t.vault)}\n\n# The shared notes' rules\n\n${ZONE_RULES_TEXT}`);
  expect(toolsFor(t.vault).find((x) => x.name === "save")!.description.length).toBeLessThanOrEqual(4096);
});
