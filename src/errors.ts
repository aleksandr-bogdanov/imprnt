// Every refusal core gives carries a stable code a program can branch on, and a plain-English line that says what to do.
export type ErrorCode =
  | "NO_HOME"
  | "NO_VAULT"
  | "SECOND_VAULT"
  | "INSIDE_VAULT"
  | "OUTSIDE_VAULT"
  | "NAME_TAKEN"
  | "VAULT_BUSY"
  | "VAULT_PERMISSIONS"
  | "VAULT_UNREADABLE"
  | "GIT_FAILED"
  | "BAD_SETTINGS"
  | "BAD_SOURCE"
  | "UNKNOWN_COMMIT"
  | "FIRST_COMMIT"
  | "UNDO_CONFLICT"
  | "UNDO_RECORDS_STAY"
  | "ALREADY_UNDONE"
  | "JOIN_COMMIT"
  | "CHECK_FAILED"
  | "BAD_NOTE"
  | "NO_WORD"
  | "BAD_SEARCH"
  | "NOT_FOUND"
  | "NO_HARVEST"
  | "NO_MAINTENANCE"
  | "MAINTENANCE_RUNNING"
  | "BAD_ARGUMENTS"
  | "UNKNOWN_ENGINE"
  | "ENGINE_FILE"
  | "ENGINE_FAILED"
  | "ENTRY_GONE"
  | "UNKNOWN_SETTING"
  | "UNDO_CHANGED"
  | "MOVE_REFUSED"
  | "SPLIT_REFUSED"
  | "ZONE_CHANGED"
  | "PAIR_MISSING"
  | "NOTE_CHANGED";

export class CoreError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.name = "CoreError";
  }
}

/** Undo of a shared note refused because someone changed it since: who, and which note (SZ17). */
export class ChangedSince extends CoreError {
  constructor(readonly person: string, readonly note: string) {
    super("UNDO_CHANGED", `${person} changed ${note} since. Nothing was undone.`);
  }
}

/**
 * Why a move was refused, so a program can say the true reason (SZ14 SZ30 SZ34 SZ37): no zone; a split asked other than
 * as a share; the note is there already; the place is the zone's own or taken; a record that needs the person's yes,
 * or an excerpt, or whose excerpt is not word for word; own notes that cannot be read; links or records the move would
 * break; no person to stamp a told fact with, or a told line the shared half does not hold.
 */
export type MoveWhy = "no-zone" | "split-not-shared" | "there" | "reserved" | "taken" | "needs-yes" | "needs-excerpt" | "excerpt" | "unreadable" | "links" | "told-no-person" | "told-missing";

export class MoveRefused extends CoreError {
  constructor(readonly why: MoveWhy, message: string) {
    super("MOVE_REFUSED", message);
  }
}
