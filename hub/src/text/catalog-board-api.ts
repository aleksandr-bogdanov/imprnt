import { board } from "./entry.ts";

// The catalog's lines of the Board's API that no page already has: part of the one text catalog, which spreads them into
// its own (X18). Every other line an API answer carries is the page's own.

export const BOARD_API_LINES = {
  // A press whose body is over the Board's bound (BD03 BD64).
  apiTooLarge: board("Not sent: the press is larger than the Board takes, 1 MiB at most."),
};
