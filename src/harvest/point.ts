import { history } from "../git/git.ts";

// The trailers of a harvest's merge commit: which conversation it read, and up to when. Only a harvest that merged
// writes them, so a failed one leaves the next harvest the same start point (HV07 HV22).
const CONVERSATION = "Harvest-Conversation";
const UNTIL = "Harvest-Until";

export const harvestTrailers = (conversation: string | null, until: string) =>
  conversation ? `${CONVERSATION}: ${conversation}\n${UNTIL}: ${until}` : "";

/** Where the last harvest of a conversation that merged ended, or null when none did (HV07). */
export function lastUntil(vault: string, conversation: string): string | null {
  for (const { body } of history(vault)) {
    const lines = body.split("\n");
    if (!lines.includes(`${CONVERSATION}: ${conversation}`)) continue;
    return lines.find((l) => l.startsWith(`${UNTIL}: `))?.slice(UNTIL.length + 2).trim() ?? null;
  }
  return null;
}
