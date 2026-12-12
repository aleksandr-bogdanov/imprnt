// Test-only: voice notes for tests, made by the real ffmpeg (which is no engine): a tone with silent stretches, encoded
// as a voice note is, Ogg Opus; and a chat home with ffmpeg on its machine and the fake recognizer.
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SQL } from "bun";
import { chatHome, setting, type ChatHome } from "../chat/test-chats.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { onDone } from "../test-home.ts";
import { FakeRecognizer } from "./test-recognizer.ts";

const FFMPEG = Bun.which("ffmpeg");

/** A voice note of `seconds`, a 440 Hz tone silent in each `quiet` stretch. */
export function makeNote(seconds: number, quiet: [number, number][] = []): Uint8Array {
  if (!FFMPEG) throw new Error("these tests need ffmpeg on the machine that runs them");
  const dir = mkdtempSync("/tmp/imprnt-note-");
  try {
    const silent = quiet.map(([a, b]) => `between(t,${a},${b})`).join("+") || "0";
    const out = join(dir, "note.ogg");
    // Its environment built from nothing, its home and working folder the temp folder: nothing of the person's own
    // environment (FFREPORT among it) makes it write anywhere else.
    const r = Bun.spawnSync([FFMPEG, "-nostdin", "-v", "error", "-f", "lavfi", "-i", `aevalsrc=exprs='if(${silent},0,0.5*sin(2*PI*440*t))':d=${seconds}:s=48000`, "-ac", "1", "-c:a", "libopus", "-b:a", "24k", out],
      { env: { PATH: dirname(FFMPEG), HOME: dir, LANG: "C" }, cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return new Uint8Array(readFileSync(out));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** A chat home whose machine has ffmpeg, with the fake recognizer as the household's, and the given settings. */
export async function voiceHome(settings: Record<string, unknown> = {}, opts: { recognizer?: boolean } = {}): Promise<{ h: ChatHome; rec: FakeRecognizer; start: () => Promise<void> }> {
  const h = await chatHome();
  symlinkSync(realpathSync(FFMPEG!), join(h.t.bin, "ffmpeg"));
  const rec = new FakeRecognizer();
  setting(h, { recognizer: opts.recognizer === false ? "none" : "parakeet", ...settings });
  return { h, rec, start: async () => { await h.start(opts.recognizer === false ? {} : { recognizer: (s) => (s.recognizer === "none" ? null : rec) }); } };
}

/** What the engine read on each of its starts, oldest first. */
export const prompts = (h: ChatHome) => h.t.engines.calls().map((c) => c.stdin);

/** A picture of this size made by ffmpeg, in the format its name ends with (jpg, png or gif). */
export function makeImage(width: number, height: number, ext: "jpg" | "png" | "gif"): Uint8Array {
  if (!FFMPEG) throw new Error("these tests need ffmpeg on the machine that runs them");
  const dir = mkdtempSync("/tmp/imprnt-image-");
  try {
    const out = join(dir, `image.${ext}`);
    const r = Bun.spawnSync([FFMPEG, "-nostdin", "-v", "error", "-f", "lavfi", "-i", `color=c=green:s=${width}x${height}`, "-frames:v", "1", out],
      { env: { PATH: dirname(FFMPEG), HOME: dir, LANG: "C" }, cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return new Uint8Array(readFileSync(out));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/**
 * Rows locked by another transaction of the Hub's store, as `hold` leaves them, until `release` commits it: what a write
 * of another process does while a step of the Hub reads; `waiting()` resolves once a statement waits behind it.
 */
export async function holdRows(h: ChatHome, hold: (q: SQL) => Promise<unknown>): Promise<{ release(): Promise<void>; waiting(): Promise<void> }> {
  const holder = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  const look = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  let free!: () => void;
  const held = new Promise<void>((r) => { free = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const tx = holder.begin(async (q) => { await hold(q); locked(); await held; });
  // Whatever the test did, the transaction ends before its clients close, so nothing waits behind it at teardown.
  onDone(async () => { free(); await tx.catch(() => {}); await holder.close(); await look.close(); });
  await isLocked;
  return {
    async release() { free(); await tx; },
    async waiting() {
      for (let i = 0; i < 1000; i++) {
        if ((await look`select count(*)::int as n from pg_locks where not granted`)[0].n > 0) return;
        await Bun.sleep(10);
      }
      throw new Error("nothing waited behind the held rows");
    },
  };
}
