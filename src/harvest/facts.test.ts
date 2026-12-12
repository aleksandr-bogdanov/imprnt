import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MARA, plain, refused, saved } from "../save/test-vault.ts";
import { openNote } from "../search/open.ts";
import { undo } from "../undo/undo.ts";
import { useHarvest, type Started } from "./test-harvest.ts";
import { gitOut } from "../test-scratch.ts";

const k = useHarvest();
const fact = (id: string, replaces: string, line: string, said: string, current?: "new" | "old") =>
  ({ id, facts: [{ replaces, line, said, by: "Mara Lind", ...(current ? { current } : {}) }] });
const hourAgo = () => new Date(Date.now() - 3_600_000).toISOString();
const soon = () => new Date(Date.now() + 60_000).toISOString();
const plumber = () => k.t.saveHeld({ notes: [{ text: plain("Plumber", `The plumber of ${MARA}.\n\n- Plumber: not booked (said 2026-11-01 by Mara Lind)`), area: "life" }] });
const whole = (h: Started, id: string, text: string) => ({ id, text, read: openNote(h.tree, id).fingerprint });
/** A wrong booking saved and undone by the person. */
const undoneBooking = (said: string) => {
  const wrong = saved(k.t.saveAs({ notes: [fact("life/plumber", "Plumber: not booked", "Plumber: 14 November", said)] }));
  undo(k.t.vault, wrong.commit!);
};

test("[HV37] a morning fact harvested after an afternoon save is kept as replaced, and the note says the later one", () => {
  plumber();
  saved(k.t.saveAs({ notes: [fact("life/plumber", "Plumber: not booked", "Plumber: Thursday", "2026-11-12 15:00")] }));
  const h = k.begin();
  expect(saved(k.put(h, { notes: [fact("life/plumber", "Plumber: Thursday", "Plumber: Friday", "2026-11-12 09:00")] })).facts.map((f) => f.is)).toEqual(["older"]);
  k.ok(k.done(h));
  const body = k.t.read("wiki/life/plumber.md");
  expect(body).toMatch(/^- Plumber: Thursday \(said 2026-11-12 15:00 by Mara Lind\) \^\w+$/m);
  expect(body).toMatch(/^- ~~Plumber: Friday \(said 2026-11-12 09:00 by Mara Lind\)~~ \(replaced by \[\[#\^\w+\]\]\)$/m);
});

test("[HV37] a fact whose order cannot be told fails nothing and the answer asks which is current, until the answer is saved", () => {
  plumber();
  saved(k.t.saveAs({ notes: [fact("life/plumber", "Plumber: not booked", "Plumber: Thursday", "2026-11-12 15:00")] }));
  const h = k.begin();
  const a = k.put(h, { notes: [fact("life/plumber", "Plumber: Thursday", "Plumber: Friday", "2026-11-12")] });
  expect([a.status, a.status === "unclear" ? a.unclear.length : 0]).toEqual(["unclear", 1]);
  const f = k.ok(k.done(h));
  expect(f.unclear.length).toBe(1);
  expect(f.unclear[0]).toContain("Plumber: Thursday (said 2026-11-12 15:00 by Mara Lind)");
  expect(f.unclear[0]).toContain("this conversation said Plumber: Friday. Ask the person which is current.");
  expect(k.t.read("wiki/life/plumber.md")).not.toContain("Friday");
  const h2 = k.begin();
  k.put(h2, { notes: [fact("life/plumber", "Plumber: Thursday", "Plumber: Friday", "2026-11-12")] });
  saved(k.put(h2, { notes: [fact("life/plumber", "Plumber: Thursday", "Plumber: Friday", "2026-11-12", "new")] }));
  const f2 = k.ok(k.done(h2));
  expect(f2.unclear).toEqual([]);
  expect(f2.text).not.toContain("which is current");
});

test("[HV38] a fact already in the note, current or replaced, read again changes nothing", () => {
  plumber();
  saved(k.t.saveAs({ notes: [fact("life/plumber", "Plumber: not booked", "Plumber: Thursday", "2026-11-12 15:00")] }));
  saved(k.t.saveAs({ notes: [fact("life/plumber", "Plumber: Thursday", "Plumber: Friday", "2026-11-12 09:00")] }));
  const before = k.t.read("wiki/life/plumber.md");
  const h = k.begin();
  const a = saved(k.put(h, { notes: [fact("life/plumber", "Plumber: Thursday", "Plumber: Friday", "2026-11-12 09:00")] }));
  expect(a.notes[0]!.change).toBe("unchanged");
  saved(k.put(h, { notes: [fact("life/plumber", "Plumber: not booked", "Plumber: Thursday", "2026-11-12 15:00")] }));
  k.ok(k.done(h));
  expect(k.t.read("wiki/life/plumber.md")).toBe(before);
});

test.each([[false, false], [true, false], [false, true], [true, true]])("[HV38][IG45] quoted one-column table facts replay unchanged (outer %s, older %s)", (outer, older) => {
  k.t.saveHeld({ notes: [{ text: plain("Bookings", `Bookings of ${MARA}.\n\n> | Time |\n> | --- |\n> | 17:30 (said 2026-11-10 by Mara Lind) |`), area: "life" }] });
  const h = k.begin();
  const time = older ? "16:30" : "18:30", said = older ? "2026-11-01" : "2026-11-12";
  const update = { notes: [fact("life/bookings", "17:30", outer ? `| ${time} |` : time, said)] };
  const first = saved(k.put(h, update));
  expect(first.facts[0]!.is).toBe(older ? "older" : "current");
  const path = join(h.tree, "wiki/life/bookings.md");
  const before = readFileSync(path, "utf8");
  if (older) expect(before).toMatch(/> \|\s*~~16:30 \(said 2026-11-01 by Mara Lind\)~~/);
  else {
    expect(before).toContain("~~17:30 (said 2026-11-10 by Mara Lind)~~");
    expect(before).toContain("18:30 (said 2026-11-12 by Mara Lind)");
  }
  const head = gitOut(h.tree, "rev-parse", "HEAD");
  const replay = saved(k.put(h, update));
  expect(replay.facts[0]).toMatchObject({ is: first.facts[0]!.is, ...(older ? {} : { held: true }) });
  expect(replay.notes[0]!.change).toBe("unchanged");
  expect(replay.commit).toBeNull();
  expect(gitOut(h.tree, "rev-parse", "HEAD")).toBe(head);
  expect(readFileSync(path, "utf8")).toBe(before);
  k.ok(k.done(h));
  expect(k.t.read("wiki/life/bookings.md")).toBe(before);
});

test.each([undefined, "old"] as const)("[HV40] a fact a person undid is absent from the harvest result, current choice %s; said again it is saved", (current) => {
  plumber();
  const said = hourAgo();
  undoneBooking(said);
  const h = k.begin();
  expect(refused(k.put(h, { notes: [fact("life/plumber", "Plumber: not booked", "Plumber: 14 November", said, current)] })).reasons.map((x) => x.rule)).toEqual(["HV40"]);
  // Leaving it out is no failure of the harvest.
  expect(k.ok(k.done(h)).notes).toEqual([]);
  expect(k.t.read("wiki/life/plumber.md")).not.toContain("14 November");
  const again = soon();
  const h2 = k.begin();
  saved(k.put(h2, { notes: [fact("life/plumber", "Plumber: not booked", "Plumber: 14 November", again)] }));
  k.ok(k.done(h2));
  expect(k.t.read("wiki/life/plumber.md")).toContain(`Plumber: 14 November (said ${again} by Mara Lind)`);
});

test("[HV40] an Undo made outside the harvest after it started counts too", () => {
  plumber();
  const h = k.begin();
  const said = hourAgo();
  undoneBooking(said);
  refused(k.put(h, { notes: [fact("life/plumber", "Plumber: not booked", "Plumber: 14 November", said)] }));
  k.ok(k.done(h));
  expect(k.t.read("wiki/life/plumber.md")).not.toContain("14 November");
});

test("[HV40] a new text that adds back a fact line, prose a person undid, is left out, and the rest of the note stays as it is", () => {
  plumber();
  const said = hourAgo();
  undoneBooking(said);
  const prose = saved(k.t.saveAs({ notes: [k.t.upd("life/plumber", `${k.t.read("wiki/life/plumber.md")}\nThe plumber comes with a helper.\n`)] }));
  undo(k.t.vault, prose.commit!);
  const h = k.begin();
  const now = k.t.read("wiki/life/plumber.md");
  const r = refused(k.put(h, { notes: [whole(h, "life/plumber", `${now}- Plumber: 14 November (said ${said} by Mara Lind)\n`)] }));
  expect(r.reasons.map((x) => x.rule)).toEqual(["HV40"]);
  refused(k.put(h, { said, notes: [whole(h, "life/plumber", `${now}The plumber   comes with a helper.\n`)] }));
  saved(k.put(h, { said: soon(), notes: [whole(h, "life/plumber", `${now}The plumber comes with a helper.\n`)] }));
  k.ok(k.done(h));
  expect(k.t.read("wiki/life/plumber.md")).toContain("helper");
  expect(k.t.read("wiki/life/plumber.md")).not.toContain("14 November");
});

test("[HV40] a table row a person undid is never saved again by a harvest", () => {
  const table = "| Who | When |\n|---|---|\n| Plumber | not booked (said 2026-11-01 by Mara Lind) |";
  k.t.saveHeld({ notes: [{ text: plain("Bookings", `Bookings of ${MARA}.\n\n${table}`), area: "life" }] });
  const said = hourAgo();
  const wrong = saved(k.t.saveAs({ notes: [fact("life/bookings", "| Plumber | not booked |", "| Plumber | 14 November |", said)] }));
  undo(k.t.vault, wrong.commit!);
  const h = k.begin();
  expect(refused(k.put(h, { notes: [fact("life/bookings", "| Plumber | not booked |", "| Plumber | 14 November |", said)] })).reasons.map((x) => x.rule)).toEqual(["HV40"]);
  k.ok(k.done(h));
  expect(k.t.read("wiki/life/bookings.md")).not.toContain("14 November");
});

test("[HV40] a note a person undid is not made again from what was said before the Undo, and is from what was said after", () => {
  const wrong = saved(k.t.saveAs({ notes: [{ text: plain("Dentist booking", `${MARA} sees the dentist on 3 December.`), area: "health" }] }));
  undo(k.t.vault, wrong.commit!);
  const h = k.begin();
  expect(refused(k.put(h, { said: hourAgo(), notes: [{ text: plain("Dentist booking", `${MARA} sees the dentist on 3 December.`), area: "health" }] })).reasons.map((x) => x.rule)).toEqual(["HV40"]);
  expect(existsSync(join(h.tree, "wiki/health/dentist-booking.md"))).toBe(false);
  k.ok(k.done(h));
  const h2 = k.begin();
  saved(k.put(h2, { said: soon(), notes: [{ text: plain("Dentist booking", `${MARA} sees the dentist on 3 December.`), area: "health" }] }));
  expect(k.ok(k.done(h2)).notes.map((n) => n.id)).toEqual(["health/dentist-booking"]);
});

test("[HV19][HV34][HV40] only what a harvest leaves out is left out: the rest of the same save is saved", () => {
  plumber();
  saved(k.t.saveAs({ notes: [{ text: plain("Boiler", `The boiler of ${MARA}.`), area: "life" }] }));
  const said = hourAgo();
  undoneBooking(said);
  const h = k.begin();
  const a = k.put(h, { notes: [{ id: "life/boiler", remove: true, yes: true }, fact("life/plumber", "Plumber: not booked", "Plumber: 14 November", said), { text: plain("Car", `The car of ${MARA}.`), area: "life" }] });
  expect(a.leftOut.map((x) => x.rule)).toEqual(["HV34", "HV40"]);
  expect(saved(a).notes.map((n) => n.id)).toEqual(["life/car"]);
  expect(k.ok(k.done(h)).notes.map((n) => n.id)).toEqual(["life/car"]);
  expect(k.t.has("wiki/life/boiler.md")).toBe(true);
});

test.each([false, true])("[HV40] finish checks a fact undone after the branch save, restated: %s", (restated) => {
  plumber();
  const h = k.begin({ from: "2026-11-01" });
  const change = fact("life/plumber", "Plumber: not booked", "Plumber: Thursday", "2026-11-12 09:00");
  const live = saved(k.t.saveAs({ notes: [change], message: "Live booking" }));
  saved(k.put(h, { notes: [restated ? fact("life/plumber", "Plumber: not booked", "Plumber: Thursday", "2099-01-01") : change], message: "Harvest booking" }));
  undo(k.t.vault, live.commit!, new Date("2026-11-12T10:00:00Z"));
  const result = k.done(h);
  if (restated) {
    k.ok(result);
    expect(k.t.read("wiki/life/plumber.md")).toContain("Plumber: Thursday (said 2099-01-01");
  } else {
    expect(k.bad(result).reasons.join(" ")).toContain("A person undid");
    expect(k.t.read("wiki/life/plumber.md")).not.toContain("Thursday");
  }
  expect(k.branches()).toBe("");
});
