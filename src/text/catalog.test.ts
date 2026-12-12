import { expect, test } from "bun:test";
import { MAINTENANCE_WORDS } from "../maintenance/words.ts";
import { TOOLS } from "../mcp/tools.ts";
import { VAULT_BRIEF } from "../rules/brief.ts";
import { CORE_RULES } from "../rules/core-rules.ts";
import { REASONS } from "../save/reasons.ts";
import { README } from "../setup/readme.ts";
import { CATALOG, line } from "./catalog.ts";

test("[X18] the catalog and model instructions capitalize Core and Hub as product names, keeping CLI words", () => {
  for (const text of [
    ...Object.values(CATALOG.en), REASONS.sharedFolder(), MAINTENANCE_WORDS.notShorter(),
    JSON.stringify(TOOLS), VAULT_BRIEF, CORE_RULES, README,
  ]) {
    // The command a person types keeps its lowercase CLI word; only prose must say Core and Hub.
    expect(text.replace(/^  imprnt hub /gm, "  command ").replace(/\bimprnt hub install\b/g, "the install command")).not.toMatch(/\b(?:core|hub)\b/);
  }
  expect(line("usage")).toStartWith("imprnt Core:");
  expect(line("usage")).toContain("  imprnt hub                     the Hub, which has its own install");
  expect(REASONS.sharedFolder()).toBe("This note is in a shared folder, which Core does not write: the shared zone comes with the Hub.");
});

test("[RL03] the Vault Brief names imprnt Core as the keeper of the vault", () => {
  expect(VAULT_BRIEF).toContain("the person's memory, kept by imprnt Core.");
});
