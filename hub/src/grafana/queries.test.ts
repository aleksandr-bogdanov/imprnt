import { expect, test } from "bun:test";
import { expanded, type Variable } from "./queries.ts";

const from = new Date("2026-01-01T00:00:00Z"), to = new Date("2026-01-02T00:00:00Z");

test("[GF21] Grafana 11.3 variable-format fixtures preserve numeric, scalar, multi and All selections", () => {
  const vars: Variable[] = [
    { name: "n", type: "query", multi: true, options: [{ value: 7 }, { value: 11 }] },
    { name: "s", type: "textbox" },
    { name: "all", type: "custom", includeAll: true, allValue: "NULL" },
    { name: "labels", type: "custom", multi: true, includeAll: true, options: [{ value: "a", text: "Alpha" }, { value: "b", text: "Beta" }] },
  ];
  const selection = { n: [7, 11], s: "O'Brien", all: "$__all", labels: ["a", "b"] };
  // Expected strings are fixtures of the pinned contract, never produced by the checker under test.
  for (const [template, expected] of [
    ["$n / ${n:csv} / ${n:raw}", "7,11 / 7,11 / 7,11"],
    ["${n:sqlstring}", "'7','11'"],
    ["$s", "O''Brien"],
    ["${s:sqlstring}", "'O''Brien'"],
    ["${s:singlequote}", "'O\\'Brien'"],
    ["${labels:doublequote}", '"a","b"'],
    ["${n:json}", "[7,11]"],
    ["${labels:text}", "Alpha + Beta"],
    ["${labels:pipe}", "a|b"],
    ["${labels:regex}", "(a|b)"],
    ["${labels:glob}", "{a,b}"],
    ["${labels:percentencode}", "%7Ba%2Cb%7D"],
    ["${labels:queryparam}", "var-labels=a&var-labels=b"],
    ["${labels:distributed}", "a,labels=b"],
    ["${labels:lucene}", '("a" OR "b")'],
    ["${all:sqlstring}", "NULL"],
    ["[[n:csv]]", "7,11"],
  ]) expect([template, expanded(template!, vars, selection, from, to)]).toEqual([template, expected]);
  expect(expanded("$labels", vars, { labels: "$__all" }, from, to)).toBe("'a','b'");
  expect(expanded("$unknown", vars, selection, from, to)).toBeNull();
});

test("[GF21] Grafana 11.3 PostgreSQL macro fixtures expand interval before grouping and support epoch and nanosecond ranges", () => {
  for (const [q, expected] of [
    ["$__time(at)", 'at AS "time"'],
    ["$__timeEpoch(at)", 'extract(epoch from at) AS "time"'],
    ["$__timeGroup(at, $__interval)", "floor(extract(epoch from at)/60)*60"],
    ["$__timeGroupAlias(at, '5m', 0)", 'floor(extract(epoch from at)/300)*300 AS "time"'],
    ["$__unixEpochGroup(epoch, '1h', NULL)", "floor(epoch/3600)*3600"],
    ["$__unixEpochGroupAlias(epoch, '1d', previous)", 'floor(epoch/86400)*86400 AS "time"'],
    ["$__timeFilter(at)", "at BETWEEN '2026-01-01T00:00:00Z' AND '2026-01-02T00:00:00Z'"],
    ["$__timeFrom(), $__timeTo()", "'2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z'"],
    ["$__unixEpochFrom(), $__unixEpochTo()", "1767225600, 1767312000"],
    ["$__unixEpochNanoFrom(), $__unixEpochNanoTo()", "1767225600000000000, 1767312000000000000"],
    ["$__unixEpochNanoFilter(at)", "at >= 1767225600000000000 AND at <= 1767312000000000000"],
  ]) expect([q, expanded(q!, [], "all", from, to)]).toEqual([q, expected]);
});
