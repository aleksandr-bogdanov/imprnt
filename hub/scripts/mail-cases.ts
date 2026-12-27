// Puts the made-up mails of plugins/mail/cases to a real model and compares its answers with the expected ones.
//
//   bun scripts/mail-cases.ts [--only <case>] [--sorting <text>] [--summaries <text>] --reader <command>
//
// The person's 2 instructions are the standard ones, or those given here, also empty ones.
// The command gets each prompt on its input and answers on its output, in an empty folder. For Claude Code, with no tool:
//   bun scripts/mail-cases.ts --reader claude -p --model <model> --setting-sources "" --strict-mcp-config --tools ""
import { standard } from "../plugins/mail/goes-by.ts";
import { tryCases } from "../plugins/mail/try-cases.ts";
import { loadPlugins } from "../src/plugins/registry.ts";

// The prompt is made of the plugin's own lines.
await loadPlugins(null);

const cut = process.argv.indexOf("--reader");
const command = cut < 0 ? [] : process.argv.slice(cut + 1);
if (!command.length) { console.error("Give the reader's command after --reader"); process.exit(2); }
const mine = process.argv.slice(2, cut);
/** A person's instruction in the place of the standard one. */
const own = (name: "sorting" | "summaries"): string => mine[mine.indexOf(`--${name}`) + 1 || -1] ?? standard(name);
const only = mine.flatMap((a, i) => mine[i - 1] === "--only" ? [a] : []);
const wrong = await tryCases(async (prompt, cwd) => {
  const p = Bun.spawn(command, { cwd, stdin: Buffer.from(prompt), stdout: "pipe", stderr: "inherit" });
  const said = await new Response(p.stdout).text();
  await p.exited;
  return said;
}, only, (l) => console.log(l), { sorting: own("sorting"), summaries: own("summaries") });
console.log(wrong ? `${wrong} wrong` : "all as expected");
process.exit(wrong ? 1 : 0);
