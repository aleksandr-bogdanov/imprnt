import type { SQL } from "bun";
import type { Dashboard } from "./api.ts";

interface Panel { targets?: { rawSql?: string }[]; panels?: Panel[] }
type Value = string | number;
interface Option { value: Value; text?: string }
export interface Variable {
  name: string; type?: string; query?: unknown; multi?: boolean; includeAll?: boolean; allValue?: string | null;
  current?: { value?: Value | Value[]; text?: string | string[] }; options?: Option[];
}
type Selection = Record<string, Value | Value[]>;
const variables = (dash: Dashboard) => (dash.templating as { list?: Variable[] } | undefined)?.list ?? [];
const variableQuery = (v: Variable): string | null => {
  const q = typeof v.query === "object" && v.query !== null ? (v.query as { query?: unknown }).query : v.query;
  return typeof q === "string" && q.trim() ? q : null;
};
const isQuery = (v: Variable) => v.type === undefined || v.type === "query";
const panels = (ps: Panel[]): string[] => ps.flatMap((p) => [...(p.targets ?? []).flatMap((t) => t.rawSql ? [t.rawSql] : []), ...panels(p.panels ?? [])]);

/** The annotation queries a dashboard marks its charts with, such as setup changes and warnings (GF24). */
const annotations = (dash: Dashboard): string[] => ((dash.annotations as { list?: { target?: { rawSql?: string } }[] } | undefined)?.list ?? []).flatMap((a) => a.target?.rawSql ? [a.target.rawSql] : []);

/** Every panel's queries, collapsed rows included, its annotations' queries, and SQL query variables (not custom/constant text). */
export function rawQueries(dash: Dashboard): string[] {
  return [...panels((dash.panels as Panel[] | undefined) ?? []), ...annotations(dash), ...variables(dash).filter(isQuery).flatMap((v) => variableQuery(v) ?? [])];
}

const quoted = (v: Value) => `'${String(v).replace(/'/g, "''")}'`;
const regexEscape = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Grafana 11.3.0: packages/grafana-sql/src/datasource/SqlDatasource.ts (interpolateVariable),
 * public/app/features/templating/template_srv.ts and formatVariableValue.ts. Default SQL interpolation quotes
 * strings only for multi/All variables, preserves numbers, and explicit formats override that default.
 * Custom All values bypass formatting. These are SQL templates, so raw/text intentionally do not quote.
 */
function formatted(value: Value | Value[], v: Variable, format?: string): string {
  const values = Array.isArray(value) ? value : [value];
  const strings = values.map(String);
  switch (format) {
    case undefined: return values.map((x) => typeof x === "number" ? String(x) : v.multi || v.includeAll || Array.isArray(value) ? quoted(x) : x.replace(/'/g, "''")).join(",");
    case "raw": case "csv": return strings.join(",");
    case "sqlstring": return values.map(quoted).join(",");
    case "singlequote": return strings.map((s) => `'${s.replace(/'/g, "\\'")}'`).join(",");
    case "doublequote": return strings.map((s) => `"${s.replace(/"/g, '\\"')}"`).join(",");
    case "json": return JSON.stringify(value);
    case "pipe": return strings.join("|");
    case "regex": return strings.length > 1 ? `(${strings.map(regexEscape).join("|")})` : regexEscape(strings[0] ?? "");
    case "text": return strings.map((s) => v.options?.find((o) => String(o.value) === s)?.text ?? s).join(" + ");
    case "percentencode": return encodeURIComponent(Array.isArray(value) ? `{${strings.join(",")}}` : String(value));
    case "queryparam": return strings.map((s) => `var-${v.name}=${encodeURIComponent(s)}`).join("&");
    case "distributed": return strings.join(`,${v.name}=`);
    case "lucene": {
      const escaped = strings.map((s) => s.replace(/([+\-!(){}\[\]^"~*?:\\/]|&&|\|\|)/g, "\\$1"));
      return escaped.length > 1 ? `(${escaped.map((s) => `"${s}"`).join(" OR ")})` : escaped[0] ?? "";
    }
    default: return strings.length > 1 ? `{${strings.join(",")}}` : strings[0] ?? ""; // glob, Grafana's unknown-format fallback
  }
}

/** The pinned PostgreSQL macros: Grafana v11.3.0/pkg/tsdb/grafana-postgresql-datasource/macros.go. */
function macros(q: string, from: Date, to: Date): string {
  const iso = (t: Date) => t.toISOString().replace(/\.\d{3}Z$/, "Z");
  const epoch = (t: Date) => Math.floor(t.getTime() / 1000);
  const nano = (t: Date) => String(BigInt(t.getTime()) * 1_000_000n);
  // TemplateSrv replaces interval variables before the backend evaluates timeGroup (GF21).
  const out = q.replace(/\$__interval_ms\b/g, "60000").replace(/\$__interval\b/g, "1m")
    .replace(/\$__from\b/g, String(from.getTime())).replace(/\$__to\b/g, String(to.getTime()));
  return out.replace(/\$__(\w+)\(([^()]*)\)/g, (original, name: string, args: string) => {
    const [column = "", interval = ""] = args.split(",").map((s) => s.trim());
    switch (name) {
      case "time": return `${column} AS "time"`;
      case "timeEpoch": return `extract(epoch from ${column}) AS "time"`;
      case "timeFilter": return `${column} BETWEEN '${iso(from)}' AND '${iso(to)}'`;
      case "timeFrom": return `'${iso(from)}'`;
      case "timeTo": return `'${iso(to)}'`;
      case "unixEpochFilter": return `${column} >= ${epoch(from)} AND ${column} <= ${epoch(to)}`;
      case "unixEpochFrom": return String(epoch(from));
      case "unixEpochTo": return String(epoch(to));
      case "unixEpochNanoFilter": return `${column} >= ${nano(from)} AND ${column} <= ${nano(to)}`;
      case "unixEpochNanoFrom": return nano(from);
      case "unixEpochNanoTo": return nano(to);
      case "timeGroup": case "timeGroupAlias": case "unixEpochGroup": case "unixEpochGroupAlias": {
        const duration = interval.replace(/^'|'$/g, "");
        const units: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400, w: 604800, M: 2592000, y: 31536000 };
        const match = duration.match(/^(\d+(?:\.\d+)?)(ms|[smhdwMy])$/);
        if (!match) return original;
        const seconds = Number(match[1]) * units[match[2]!]!;
        if (!seconds) return original;
        const expr = name.startsWith("time") ? `extract(epoch from ${column})` : column;
        // Fill is Grafana's result processing; it does not change the SQL bucket expression.
        return `floor(${expr}/${seconds})*${seconds}${name.endsWith("Alias") ? ' AS "time"' : ""}`;
      }
      default: return original;
    }
  });
}

/** Interpolate real selections first, then the backend macros; unresolved references fail the check. */
export function expanded(q: string, vars: Variable[], pick: "all" | string | Selection, from: Date, to: Date): string | null {
  let out = q;
  for (const v of vars) {
    const all = pick === "all" || typeof pick !== "string" && (pick[v.name] === "$__all" || Array.isArray(pick[v.name]) && (pick[v.name] as Value[]).includes("$__all"));
    const value = typeof pick === "string" ? pick : pick[v.name];
    if (value === undefined) continue;
    const name = regexEscape(v.name);
    out = out.replace(new RegExp(`\\$\\{${name}(?::([^}]+))?\\}|\\[\\[${name}(?::([^\\]]+))?\\]\\]|\\$${name}\\b`, "g"), (_m, a: string | undefined, b: string | undefined) => {
      const format = a ?? b;
      if (all && v.includeAll && v.allValue && format !== "text") return v.allValue;
      const chosen = all && v.includeAll ? (v.options ?? []).filter((o) => o.value !== "$__all").map((o) => o.value) : value;
      return formatted(chosen, v, format);
    });
  }
  out = macros(out, from, to);
  return /\$\w|\$\{|\[\[\w/.test(out) ? null : out;
}

/** Read only, with the same statement deadline for variables and panels; roll back even SELECTs with side effects. */
async function read(reader: SQL, query: string | null): Promise<Record<string, unknown>[]> {
  if (query === null) throw new Error("unresolved Grafana variable or macro");
  let rows: Record<string, unknown>[] = [];
  try {
    await reader.begin(async (tx) => {
      await tx.unsafe("set transaction read only");
      await tx.unsafe("set local statement_timeout = '30s'");
      rows = await tx.unsafe(query) as Record<string, unknown>[];
      throw new Rollback();
    });
  } catch (e) { if (!(e instanceof Rollback)) throw e; }
  return rows;
}
class Rollback extends Error {}

/** Query variables use their actual results; other types use their saved selection or declared options. */
export async function failingQueries(reader: SQL, dash: Dashboard, now: Date): Promise<number> {
  const vars = structuredClone(variables(dash));
  const from = new Date(now.getTime() - 30 * 86_400_000);
  const selected: Selection = {};
  let failed = 0;
  for (const v of vars) {
    const q = variableQuery(v);
    if (isQuery(v) && q) {
      try {
        const rows = await read(reader, expanded(q, vars, selected, from, now));
        v.options = rows.flatMap((row) => {
          const values = "__value" in row ? [row.__value] : "__text" in row ? [row.__text] : Object.values(row);
          return values.filter((x): x is Value => typeof x === "string" || typeof x === "number").map((value) => ({ value, text: String(row.__text ?? value) }));
        });
      } catch { failed++; }
    } else if (v.type === "custom" || v.type === "interval") {
      v.options = (q ?? "").split(/(?<!\\),/).map((part) => {
        const pair = part.trim().replace(/\\,/g, ",").split(/\s+:\s+/);
        return { value: pair[1] ?? pair[0]!, text: pair[0]! };
      });
    }
    const current = v.current?.value;
    const actual = (v.options ?? []).filter((o) => o.value !== "$__all");
    selected[v.name] = current !== undefined && current !== "$__all" && !(Array.isArray(current) && current.includes("$__all")) ? current
      : actual.length ? (v.multi ? [actual[0]!.value] : actual[0]!.value)
      : v.type === "constant" || v.type === "textbox" ? q ?? "" : "";
  }
  const all: Selection = { ...selected };
  for (const v of vars) if (v.includeAll) all[v.name] = "$__all";
  for (const q of [...panels((dash.panels as Panel[] | undefined) ?? []), ...annotations(dash)]) {
    for (const pick of [selected, all]) {
      try { await read(reader, expanded(q, vars, pick, from, now)); }
      catch { failed++; break; }
    }
  }
  return failed;
}
