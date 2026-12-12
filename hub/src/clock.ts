// The clock seam: every time the Hub reads and every timer it sets go through one Clock, so a test pins time and moves
// it by hand instead of waiting.

export interface Clock {
  now(): Date;
  /** Calls `fn` every `ms` milliseconds until the returned stop is called. */
  every(ms: number, fn: () => void): () => void;
}

export const systemClock: Clock = {
  now: () => new Date(),
  every: (ms, fn) => {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
};

/** A clock a test moves by hand: `advance` runs every timer that falls due, in order, at its due time. */
export class PinnedClock implements Clock {
  private at: number;
  private timers = new Set<{ every: number; next: number; fn: () => void }>();
  constructor(start: Date | string) { this.at = new Date(start).getTime(); }
  now(): Date { return new Date(this.at); }
  every(ms: number, fn: () => void): () => void {
    const timer = { every: ms, next: this.at + ms, fn };
    this.timers.add(timer);
    return () => this.timers.delete(timer);
  }
  advance(ms: number): void {
    const end = this.at + ms;
    for (;;) {
      let due: { every: number; next: number; fn: () => void } | undefined;
      for (const t of this.timers) if (t.next <= end && (!due || t.next < due.next)) due = t;
      if (!due) break;
      this.at = due.next;
      due.next += due.every;
      due.fn();
    }
    this.at = end;
  }
}
