import { CoreError } from "../errors.ts";
import type { Schema } from "./tools.ts";

// A tool's arguments held to the schema `tools/list` gives, so a model's mistake is refused with what was expected,
// never guessed at (X05 X09). Only the parts of JSON Schema the 8 tools use.

const typeOf = (v: unknown) => (Array.isArray(v) ? "array" : v === null ? "null" : Number.isInteger(v) ? "integer" : typeof v);

/** The arguments as given when they fit the schema; else a refusal that names the argument and what it takes. */
export function checkedArgs(schema: Schema, value: unknown, at = "the arguments"): Record<string, unknown> {
  check(schema, value ?? {}, at);
  return (value ?? {}) as Record<string, unknown>;
}

function check(s: Schema, v: unknown, at: string): void {
  const bad = (what: string) => { throw new CoreError("BAD_ARGUMENTS", `${at}: ${what}.`); };
  const t = typeOf(v);
  if (s.type && !(t === s.type || (s.type === "number" && t === "integer"))) bad(`must be ${s.type === "integer" ? "a whole number" : `of type ${s.type}`}, not ${t}`);
  if (s.enum && !s.enum.includes(v as string)) bad(`must be one of ${s.enum.join(", ")}`);
  if (typeof v === "number") {
    if (s.minimum !== undefined && v < s.minimum) bad(`must be ${s.minimum} or more`);
    if (s.maximum !== undefined && v > s.maximum) bad(`must be ${s.maximum} or less`);
    if (s.exclusiveMinimum !== undefined && !(v > s.exclusiveMinimum)) bad(`must be more than ${s.exclusiveMinimum}`);
    if (s.exclusiveMaximum !== undefined && !(v < s.exclusiveMaximum)) bad(`must be less than ${s.exclusiveMaximum}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) bad(`must hold at least ${s.minItems} items`);
    if (s.items) v.forEach((item, i) => check(s.items!, item, `${at} item ${i + 1}`));
  }
  if (t === "object" && s.properties) {
    const o = v as Record<string, unknown>;
    for (const k of s.required ?? []) if (o[k] === undefined) bad(`needs ${k}`);
    for (const [k, item] of Object.entries(o)) {
      const sub = Object.hasOwn(s.properties, k) ? s.properties[k] : undefined;
      if (!sub) {
        if (s.additionalProperties === false) bad(`there is no ${k}, ${Object.keys(s.properties).length ? `only ${Object.keys(s.properties).join(", ")}` : "and nothing else either"}`);
        continue;
      }
      if (item !== undefined) check(sub, item, k);
    }
  }
}
