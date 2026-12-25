// Puts the made-up mails of plugins/mail/cases to a real model and compares its answers with the expected ones.
//
//   bun scripts/mail-cases.ts [--only <case>] --reader <command>
//
// The command gets each prompt on its input and answers on its output, in an empty folder. For Claude Code, with no tool:
//   bun scripts/mail-cases.ts --reader claude -p --model <model> --setting-sources "" --strict-mcp-config --tools ""
import { tryCases } from "../plugins/mail/try-cases.ts";

const cut = process.argv.indexOf("--reader");
const command = cut < 0 ? [] : process.argv.slice(cut + 1);
if (!command.length) { console.error("Give the reader's command after --reader"); process.exit(2); }
const mine = process.argv.slice(2, cut);
const only = mine.flatMap((a, i) => mine[i - 1] === "--only" ? [a] : []);
const wrong = await tryCases(async (prompt, cwd) => {
  const p = Bun.spawn(command, { cwd, stdin: Buffer.from(prompt), stdout: "pipe", stderr: "inherit" });
  const said = await new Response(p.stdout).text();
  await p.exited;
  return said;
}, only, (l) => console.log(l));
console.log(wrong ? `${wrong} wrong` : "all as expected");
process.exit(wrong ? 1 : 0);
