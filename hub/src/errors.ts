import type { Line } from "./text/catalog.ts";

// Every refusal the Hub gives carries a stable code a program can branch on, and a catalog line that says what to do.
export type HubErrorCode =
  | "BAD_ARGUMENTS"
  | "NO_HOME"
  | "MAIL_DOOR"
  | "POSTGRES_MISSING"
  | "SERVICE_HELPER_MISSING"
  | "SERVICE_REFUSED"
  | "SERVICE_FAILED"
  | "POSTGRES_FAILED"
  | "TAILSCALE_DOWN"
  | "LISTENS_WIDE"
  | "DATABASE_UNINSPECTED"
  | "NOT_BUILT"
  | "NOT_MAIN"
  | "BEHIND_LINK"
  | "RETIRE_UNFINISHED"
  | "NOT_A_SECRET";

export class HubError extends Error {
  constructor(readonly code: HubErrorCode, readonly line: Line) {
    super(line);
    this.name = "HubError";
  }
}
