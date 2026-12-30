// The note types of page 101's table (IG20): the folder each is put in and the fields each needs. A note carries the
// fields every note may have, its type's own, and the fields a note shape the vault declares asks of it (IG48 RL28).

export interface NoteType {
  /** The folder inside `wiki/` the type is put in; a `note` goes to its area or its project's folder instead. */
  folder: string | null;
  /** The fields the type needs (IG04). */
  needs: string[];
  /** The fields the type may have besides those and the common ones, or null when another page names them. */
  may: string[] | null;
}

export const TYPES: Record<string, NoteType> = {
  person: { folder: "people", needs: ["role"], may: [] },
  org: { folder: "orgs", needs: ["kind"], may: [] },
  thing: { folder: "things", needs: ["kind", "owner", "status"], may: [] },
  project: { folder: "projects", needs: ["status", "owner", "updated"], may: [] },
  // A note names its project in `project`, which puts it in that project's folder (IG20).
  note: { folder: null, needs: [], may: ["project"] },
  mistake: { folder: "mistakes", needs: ["project"], may: [] },
  event: { folder: "events", needs: ["date", "participants"], may: [] },
  // A card's fields are the Documents page's: its file, whose it is, who issued it, its dates. Code sets `file`, and
  // `bundle`, `parts` and `replaced_by` when the document is a bundle or was replaced. Only Documents writes a new card,
  // in a folder it gives (DC02 DC12 DC13 DC20 IG29 IG49).
  document: { folder: null, needs: ["file", "owner", "issuer", "issued"], may: ["valid_until", "bundle", "parts", "replaced_by"] },
};

/** The role setup writes on a vault's own person note, which tells another member's card in the zone from an outsider's (SU15 SZ27). */
export const OWN_PERSON_ROLE = "the vault's own person";

/** The fields of a card that code records and only Documents changes (DC02 DC12 DC13 DC20). */
export const CARD_FIELDS = ["file", "bundle", "parts", "replaced_by"];

/** The fields every note has or may have (IG19). */
export const COMMON_FIELDS = ["type", "summary", "tags", "aliases", "updated", "source"];

/** The fields that name another note, so each holds a link, never a plain name (IG26 IG48). */
export const LINK_FIELDS = ["owner", "participants", "project", "parts", "replaced_by"];
