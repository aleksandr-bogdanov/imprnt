import { operatorFix, type HttpsFailure } from "../tailscale.ts";
import { line } from "../text/catalog.ts";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { linkFree, writeInHome, type Home } from "../home.ts";

// The main Board publishes its listening HTTPS address for the separate chat process (LG30).
const file = (home: Home) => join(home.root, "tool-return.json");
export type ReturnAddress = { origin: string } | HttpsFailure;
export function returnAddress(home: Home): ReturnAddress {
  if (linkFree(home.root, file(home), "file") !== "ok") return { why: "unavailable" };
  try {
    const value = JSON.parse(readFileSync(file(home), "utf8")) as Partial<{ origin: string; why: string; account: string }>;
    if (value.why === "permission" && typeof value.account === "string") return { why: "permission", account: value.account };
    if (value.why === "disabled") return { why: "disabled" };
    if (typeof value.origin === "string") {
      const url = new URL(value.origin);
      if (url.protocol === "https:" && url.hostname.endsWith(".ts.net") && url.origin === value.origin) return { origin: value.origin };
    }
  } catch { /* No usable return address is published. */ }
  return { why: "unavailable" };
}
export function publishReturn(home: Home, address: ReturnAddress): void {
  writeInHome(home, file(home), JSON.stringify(address), { mode: 0o600 });
}
export function clearReturn(home: Home, origin: string | null): void {
  const current = returnAddress(home);
  if (origin && "origin" in current && current.origin === origin && linkFree(home.root, file(home), "file") === "ok") rmSync(file(home));
}

export const returnProblem = (failure: HttpsFailure) => failure.why === "permission" ? operatorFix(failure.account) : line(failure.why === "disabled" ? "toolHttpsDisabled" : "toolHttpsUnavailable");
