import { expect, test } from "bun:test";
import { nearer, pingsOf, placeOf, staysOf, toldInChat, type Judged, type Lead } from "./rules.ts";

const j = (more: Partial<Judged> = {}): Judged => ({ asks: "nothing", by: null, kind: "notice", chat: null, folder: false, key: false, alarm: false, root: false, sure: true, fake: false, bank: false, ...more });
const lead = (more: Partial<Lead> = {}): Lead => ({ ...j({ asks: "act", by: "2026-03-10" }), arrived: "2026-03-01", live: "act", place: "receipts", ...more });
const DAY = "2026-03-02";

test("[ML51] a mail rests where the first test that fits says, and its person's keep beats them all", () => {
  const own = { chat: 1, folder: true };
  const all: [Partial<Judged>, Lead | null, string][] = [
    [{ kind: "junk", fake: true, ...own }, null, "junk"], [{ kind: "junk", ...own }, null, "rubbish"], [{ kind: "advert", ...own }, null, "rubbish"], [{ kind: "reading", ...own }, null, "newsletters"], [{ ...own }, null, "rubbish"],
    [{ asks: "know", ...own }, null, "matter"], [{ asks: "know", folder: true }, null, "matter"], [{ kind: "receipt", folder: true }, null, "matter"], [{ kind: "advert", folder: true }, null, "rubbish"], [{ kind: "receipt", ...own }, null, "matter"], [{ kind: "receipt", chat: 1 }, null, "receipts"], [{ kind: "letter" }, null, "archive"],
    [{ asks: "know" }, lead(), "receipts"], [{}, lead(), "receipts"], [{ asks: "know", chat: 1 }, null, "archive"], [{ asks: "act", by: "now" }, null, "rubbish"],
  ];
  for (const [a, l, place] of all) expect([a, placeOf(j(a), l)]).toEqual([a, place as never]);
  expect([placeOf(j({ kind: "advert" }), null, true), placeOf(j({ kind: "advert", ...own }), null, true)]).toEqual(["archive", "matter"]);
});

test("[ML31] a mail stays exactly as long as it is open", () => {
  expect(staysOf(j(), DAY, null)).toBeNull();
  expect(staysOf(j({ asks: "know" }), DAY, null)).toBeNull();
  expect(staysOf(j({ asks: "act", by: "2026-03-20" }), DAY, null)).toEqual({ live: "act", until: "2026-03-27" });
  expect(staysOf(j({ asks: "act", by: "now" }), DAY, null)).toEqual({ live: "act", until: "2026-04-01" });
  expect(staysOf(j({ asks: "hold", by: "2026-03-20" }), DAY, null)).toEqual({ live: "hold", until: "2026-03-20" });
  expect(staysOf(j({ asks: "hold" }), DAY, null)).toEqual({ live: "hold", until: "2026-03-09" });
  expect(staysOf(j({ asks: "hold", key: true }), DAY, null)).toEqual({ live: "hold", until: "2026-03-03" });
  expect([staysOf(j({ asks: "know", root: true }), DAY, null), pingsOf(j({ asks: "know", root: true }), DAY, true)]).toEqual([{ live: "hold", until: "2026-03-09" }, [DAY]]);
  expect(staysOf(j({ sure: false }), DAY, null)).toEqual({ live: "unsure", until: "2026-03-09" });
  expect(staysOf(j({ asks: "know" }), DAY, lead())).toEqual({ live: "with", until: null });
  expect(staysOf(j({ alarm: true, asks: "act", by: "now" }), DAY, null)?.live).toBe("alarm");
});

test("[ML23] a mail pings when its day is near, and at most twice", () => {
  const act = (by: string | null, more: Partial<Judged> = {}) => pingsOf(j({ asks: "act", by, ...more }), DAY, true);
  expect(act("now")).toEqual([DAY, "2026-03-05"]);
  expect(act("2026-03-02")).toEqual([DAY]);
  expect(act("2026-03-09")).toEqual([DAY, "2026-03-08"]);
  expect(act("2026-03-10")).toEqual(["2026-03-03", "2026-03-09"]);
  expect(act(null)).toEqual(["2026-03-09"]);
  expect(act("2026-05-01", { root: true })).toEqual([DAY, "2026-04-24"]);
  expect([true, false].map((own) => pingsOf(j({ alarm: true, asks: "act", by: "now" }), DAY, own))).toEqual([[DAY, "2026-03-03"], []]);
  for (const quiet of ["nothing", "know", "hold"] as const) expect(pingsOf(j({ asks: quiet, by: "2026-03-03" }), DAY, true)).toEqual([]);
  // Told as part of another, it is silent unless it brings a nearer day.
  expect(pingsOf(j({ asks: "act", by: "2026-03-10" }), DAY, false)).toEqual([]);
  expect([nearer(j({ asks: "act", by: "2026-03-05" }), DAY, lead()), nearer(j({ asks: "act", by: "2026-03-10" }), DAY, lead()), nearer(j({ asks: "act", by: null }), DAY, lead())]).toEqual([true, false, false]);
});

test("[ML20] a matter's chat hears what matters, and never a bare key or a sign-in", () => {
  expect([toldInChat(j({ asks: "know", chat: 1 })), toldInChat(j({ asks: "know" })), toldInChat(j({ chat: 1 })), toldInChat(j({ asks: "hold", key: true, chat: 1 })), toldInChat(j({ asks: "act", alarm: true, chat: 1 }))]).toEqual([true, false, false, false, false]);
});
