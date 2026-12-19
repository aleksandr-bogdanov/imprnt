// Dev harness for screenshots, never imported by the Hub: the real Board on a fixed port of the machine itself, in a
// test home under /tmp with its own database, seeded with a made-up household (Sam and Robin) so every page has
// something in it, a few things wrong included. Run it with IMPRNT_HUB_FAKES=1 and a lane port of its own:
//   IMPRNT_HUB_FAKES=1 IMPRNT_HUB_TEST_PORT=5491 bun hub/src/board/demo-board.ts
// It serves on DEMO_PORT (4337 unless set) until it gets SIGINT or SIGTERM, then stops the Board and its database.
// Every name, id and value here is invented.
import { doneAll, testHome } from "../test-home.ts";
import { NOW, startDemo } from "./demo-seed.ts";

if (process.env.IMPRNT_HUB_FAKES !== "1" || !process.env.IMPRNT_HUB_TEST_PORT) {
  throw new Error("set IMPRNT_HUB_FAKES=1 and a lane port of its own in IMPRNT_HUB_TEST_PORT");
}

const PORT = Number(process.env.DEMO_PORT ?? 4337);

const say = (s: string) => { void Bun.write(Bun.stdout, s + "\n"); };

const t = testHome({ machine: "pi", start: NOW });
let stopping = false;
const stop = async (code: number) => {
  if (stopping) return;
  stopping = true;
  try { await doneAll(); } finally { process.exit(code); }
};
process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));

try {
  const { base } = await startDemo(t, PORT);
  say(`demo Board: ${base}`);
  say(`pid: ${process.pid}`);
  say(`test home: ${t.root}`);
} catch (e) {
  say(String((e as Error).stack ?? e));
  await stop(1);
}
