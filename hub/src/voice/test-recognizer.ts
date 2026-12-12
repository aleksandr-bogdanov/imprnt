// Test-only: the fake recognizer (the recognizer seam). Per piece it answers words, fails with a cause, hangs until
// the Hub gives up on it, or hears nothing; it records every piece it was handed.
import type { Heard, Recognizer } from "./recognizer.ts";

export type Mode = { words: string } | { fail: string } | "hang" | "nothing";

export class FakeRecognizer implements Recognizer {
  /** Every piece it was handed, as the WAV bytes. */
  pieces: Uint8Array[] = [];
  /** What it does with the next pieces, in order; once used up, `then` for every later piece. */
  plan: Mode[] = [];
  then: Mode = { words: "words" };
  /** While set, every try waits for it before it answers, as a slow recognizer does. */
  gate: Promise<void> | null = null;
  /** How many tries hang now. */
  hanging = 0;
  /** How many hanging tries were stopped. */
  stopped = 0;
  /** While set, a stopped try cleans up until it settles, as a program does while it exits. */
  cleanup: Promise<void> | null = null;
  async transcribe(piece: Uint8Array, signal: AbortSignal): Promise<Heard> {
    // Asked to stop before it starts, it never starts, as the real ones do.
    if (signal.aborted) return { ok: false, cause: "aborted" };
    this.pieces.push(piece);
    if (this.gate) {
      const opened = await Promise.race([this.gate.then(() => true), new Promise<boolean>((resolve) => signal.addEventListener("abort", () => resolve(false), { once: true }))]);
      if (!opened) return { ok: false, cause: "aborted" };
    }
    const mode = this.plan.length ? this.plan.shift()! : this.then;
    if (mode === "hang") {
      this.hanging++;
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      this.stopped++;
      if (this.cleanup) await this.cleanup;
      this.hanging--;
      return { ok: false, cause: "aborted" };
    }
    if (mode === "nothing") return { ok: true, words: "" };
    if ("fail" in mode) return { ok: false, cause: mode.fail };
    return { ok: true, words: mode.words };
  }
}
