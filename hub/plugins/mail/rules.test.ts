import { expect, test } from "bun:test";
import { nearer, pingsOf, placeOf, staysOf, toldInChat, type Judged, type Lead } from "./rules.ts";

const j = (more: Partial<Judged> = {}): Judged => ({ asks: "nothing", by: null, kind: "notice", chat: null, folder: false, sure: true, fake: false, bank: false, ...more });
const lead = (more: Partial<Lead> = {}): Lead => ({ ...j({ asks: "act", by: "2026-03-10" }), arrived: "2026-03-01", live: "act", place: "receipts", ...more });
const DAY = "2026-03-02";

test("[ML51] a mail rests where the first test that fits says, and its person's keep beats them all", () => {
  const own = { chat: 1, folder: true };
  const all: [Partial<Judged>, Lead | null, string][] = [
    [{ kind: "junk", fake: true, ...own }, null, "junk"], [{ kind: "junk", ...own }, null, "seen"], [{ kind: "advert", ...own }, null, "seen"], [{ kind: "reading", ...own }, null, "newsletters"], [{ ...own }, null, "matter"],
    [{ asks: "know", ...own }, null, "matter"], [{ asks: "know", folder: true }, null, "matter"], [{ kind: "receipt", folder: true }, null, "matter"], [{ kind: "advert", folder: true }, null, "seen"], [{ kind: "receipt", ...own }, null, "matter"], [{ kind: "receipt", chat: 1 }, null, "receipts"], [{ kind: "letter" }, null, "seen"],
    [{ asks: "know" }, lead(), "receipts"], [{}, lead(), "receipts"], [{ asks: "know", chat: 1 }, null, "seen"], [{ asks: "act", by: "now" }, null, "seen"],
  ];
  for (const [a, l, place] of all) expect([a, placeOf(j(a), l)]).toEqual([a, place as never]);
  expect([placeOf(j({ kind: "advert" }), null, true), placeOf(j({ kind: "advert", ...own }), null, true)]).toEqual(["seen", "matter"]);
});

test("[ML31] every mail stays until its person ends it, and only why differs", () => {
  const all: [Partial<Judged>, Lead | null, string][] = [
    [{}, null, "read"], [{ asks: "know" }, null, "read"], [{ kind: "advert" }, null, "read"], [{ asks: "hold", by: "2026-03-20" }, null, "read"], [{ sure: false }, null, "read"],
    [{ asks: "act", by: "now" }, null, "act"], [{ asks: "know" }, lead(), "with"],
  ];
  for (const [a, l, live] of all) expect([a, staysOf(j(a), l)]).toEqual([a, live as never]);
});

test("[ML23] a mail pings when its day is near, and at most twice", () => {
  const act = (by: string | null) => pingsOf(j({ asks: "act", by }), DAY, true);
  expect(act("now")).toEqual([DAY, "2026-03-05"]);
  expect(act("2026-03-02")).toEqual([DAY]);
  expect(act("2026-03-09")).toEqual([DAY, "2026-03-08"]);
  expect(act("2026-03-10")).toEqual(["2026-03-03", "2026-03-09"]);
  expect(act(null)).toEqual(["2026-03-09"]);
  expect([true, false].map((own) => pingsOf(j({ asks: "act", by: "now" }), DAY, own))).toEqual([[DAY, "2026-03-05"], []]);
  for (const quiet of ["nothing", "know", "hold"] as const) expect(pingsOf(j({ asks: quiet, by: "2026-03-03" }), DAY, true)).toEqual([]);
  // Told as part of another, it is silent unless it brings a nearer day.
  expect(pingsOf(j({ asks: "act", by: "2026-03-10" }), DAY, false)).toEqual([]);
  expect([nearer(j({ asks: "act", by: "2026-03-05" }), DAY, lead()), nearer(j({ asks: "act", by: "2026-03-10" }), DAY, lead()), nearer(j({ asks: "act", by: null }), DAY, lead())]).toEqual([true, false, false]);
});

test("[ML20] a matter's chat hears of all its mail, a routine notice too, but of no advert or newsletter that says nothing for its person", () => {
  expect([toldInChat(j({ asks: "know", chat: 1 })), toldInChat(j({ asks: "know" })), toldInChat(j({ chat: 1 })), toldInChat(j({ asks: "act", chat: 1 }))]).toEqual([true, false, true, true]);
  for (const kind of ["advert", "junk", "reading"] as const) expect([toldInChat(j({ kind, chat: 1 })), toldInChat(j({ kind, asks: "know", chat: 1 }))]).toEqual([false, true]);
});
