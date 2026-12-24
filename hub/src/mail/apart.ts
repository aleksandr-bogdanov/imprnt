import { decodeBytes, decodePart, htmlText, plainText } from "./parse.ts";
import { pdfText } from "./pdf.ts";

// What strangers sent is unpacked and read here and nowhere else (ML17): in a process of its own, which ends with that
// one text or at its time limit. So no mail, however it is built, holds up the process that runs the chats.

export type Apart = { encoding: string } & ({ kind: "text"; type: string; charset: string } | { kind: "pdf"; most: number });
export interface Words { text: string; cut: boolean }

/** The words of one text part or PDF; null when it holds none, or took longer than `ms`. */
export async function wordsOf(what: Apart, raw: Buffer, ms: number): Promise<Words | null> {
  // Nothing of the Hub's own is handed on: no variable, no folder that sets one.
  const p = Bun.spawn([process.execPath, import.meta.path], { cwd: import.meta.dir, env: {}, stdin: Buffer.concat([Buffer.from(`${JSON.stringify(what)}\n`), raw]), stdout: "pipe", stderr: "ignore", timeout: Math.max(1, Math.round(ms)), killSignal: "SIGKILL" });
  const said = await new Response(p.stdout).text();
  return (await p.exited) === 0 ? JSON.parse(said) as Words | null : null;
}

function read(what: Apart, raw: Buffer): Words | null {
  const bytes = decodePart(raw, what.encoding);
  if (what.kind === "text") { const words = decodeBytes(bytes, what.charset || "utf-8"); return { text: plainText(what.type === "text/html" ? htmlText(words) : words), cut: false }; }
  const found = pdfText(bytes, what.most);
  return found && { ...found, text: plainText(found.text) };
}

if (import.meta.main) {
  const all = Buffer.from(await new Response(Bun.stdin.stream()).arrayBuffer());
  const end = all.indexOf("\n");
  await Bun.write(Bun.stdout, JSON.stringify(read(JSON.parse(all.subarray(0, end).toString()) as Apart, all.subarray(end + 1))));
}
