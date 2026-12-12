// The lines a harvest answers with. The model tells the person in its own words; these say what happened.

const list = (xs: string[]) => xs.join(", ");

export const HARVEST_WORDS = {
  /** What the agent says when a harvest saved nothing (HV14 HV38). */
  nothing: "Nothing worth keeping this time. You can ask me to read it again from any point, with another model.",
  /** The notes a harvest saved, the empty parts left out (HV13). */
  saved: (updated: string[], added: string[]) =>
    ["Saved.", updated.length ? `Updated: ${list(updated)}.` : "", added.length ? `New notes: ${list(added)}.` : ""].filter(Boolean).join(" "),
  /** A failed harvest, with every reason (HV22). */
  failed: (reasons: string[]) => `The harvest has failed because ${reasons.join("; ")}. Nothing was saved.`,
  reading: (point: string | null, model: string | null) =>
    `Start point: ${point ?? "none, read the conversation from its first message"}.${model ? ` Model: ${model}.` : ""}`,
  undone: (what: string, at: string) => `A person undid ${what} on ${at}, so it is left out. Save it only if they said it again after that, with that time.`,
  unclear: (old: string, said: string) => `The note says ${old}, and this conversation said ${said}. Ask the person which is current.`,
  noDelete: () => "A harvest never deletes a note. Leave the removal out: a note is deleted only when a person asks for it.",
};

/** Why a harvest failed, each one plain (HV22). */
export const FAILURE = {
  unsaved: (what: string[]) => `it could not save: ${what.join("; ")}`,
  notRedone: (what: string[]) => `a save failed and was not redone: ${what.join("; ")}`,
  sameLines: (notes: string[]) => `something changed the same lines meanwhile: ${list(notes)}`,
  changedAfterFinish: () => "its branch changed after the finish step",
  checkUnfinished: (why: string) => `Vault Check could not finish: ${why}`,
  pastLimit: (minutes: number) => `it ran past ${minutes} minutes`,
  couldNotStart: (why: string) => `it could not start: ${why}`,
  problems: (words: string[]) => `its notes had problems: ${words.join(" ")}`,
  unwritten: (why: string) => `its notes could not be written: ${why}`,
  deleted: (notes: string[]) => `it deleted notes, which only a person may ask for: ${list(notes)}`,
};

/** An error's own line, as one sentence part. */
export const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim().replace(/\.$/, "");
