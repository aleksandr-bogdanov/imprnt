import { board, cli } from "./entry.ts";

// The catalog's lines of the shared zone (page 221): part of the one text catalog, which spreads them into its own
// (X18). A person's own notes are "in your notes", never "only you": everyone in the household could read them (SZ05).

export const ZONE_LINES = {
  mcpHarvestNotHere: board("A harvest can only ask to share a private note needed by a shared note."),
  // Page 221's table, word for word.
  zoneSaved: board("Saved: {notes}"),
  zoneNowShared: board("{note} is now shared, with {records}. {people} see it."),
  zoneBackLine: board("{note} is in {person}'s notes again."),
  zoneRemoved: board("{note} is no longer shared. Links to it in other people's notes become plain words at their next Vault Maintenance run."),
  zoneHarvestMove: board("{note} links {name}, which is in your notes."),
  zoneShareToo: board("Share {name} too"),

  // The Share and move-back questions, and what a move that cannot run says.
  zoneShareAsk: board("Share {note}? It moves into the shared notes, with its raw records and files."),
  zoneBackAsk: board("Move {note} back into your notes?"),
  zoneNoRecords: board("no raw records"),
  zoneRecords: board("{n} raw records and files"),
  zoneReasonRefused: board("it links notes in your own notes, or what it was made from also feeds them. Share those too, or name them in plain words."),
  // A split Core refused, by what is wrong with its halves (SZ30); the values are the note's own numbers and IDs.
  zoneReasonSplitLost: board("its halves leave out {values}, which the note holds."),
  zoneReasonSplitFewer: board("its halves hold {counts} times the note's body does."),
  zoneSplitCount: board("{value} {halves} of the {note}"),
  zoneSplitMore: board("{n} more"),
  zoneReasonSplitAdded: board("its halves add {values}, which the note does not hold."),
  zoneReasonSplitDivided: board("each table and each block mark must land whole in one of its halves."),
  zoneReasonSplitUnlinked: board("its own half does not link its shared half."),
  // A move Core refused for another reason, each its own, never the links line (SZ14 SZ30 SZ34 SZ37).
  zoneReasonNoZone: board("your notes are not joined to the shared notes."),
  zoneReasonSplitNotShared: board("a note is split only as it is shared."),
  zoneReasonThere: board("it is there already."),
  zoneReasonReserved: board("that place is kept for the shared notes' own files."),
  zoneReasonTaken: board("another note already has that name there."),
  zoneReasonNeedsYes: board("what it was made from moves only after your yes."),
  zoneReasonNeedsExcerpt: board("what it was made from also feeds your own notes, and the part the shared note needs was not given."),
  zoneReasonExcerpt: board("the part it gives of what it was made from is not word for word in it."),
  zoneReasonUnreadable: board("some of your own notes cannot be read, and one of them may use what it was made from."),
  zoneReasonToldNoPerson: board("your notes name no person, so who told its facts cannot be written."),
  zoneReasonToldMissing: board("a fact it marks as told is not a line of its shared half."),
  zoneReasonStampTyped: board("a line of its shared half says who said it and when, which no note held on that line."),
  zoneReasonGone: board("it is no longer there."),
  zoneReasonChanged: board("it changed since you were asked."),
  zoneReasonFailed: board("the move did not run."),
  zoneReasonRetired: board("it was asked on {machine}, which is retired."),
  buttonShare: board("Share"),
  buttonMoveBack: board("Move back"),
  zoneMoveFailed: board("{note} was not moved: {reason}"),
  zoneJob: board("Moving a shared note"),
  zoneJoinJob: board("Getting the shared notes"),
  zoneRulesJob: board("Changing the rules for shared notes"),

  // The zone's rules on the Board (SZ07 SZ15): changed only there, with a yes, and a line to every person.
  zoneRulesHeading: board("Rules for shared notes"),
  zoneRulesLink: board("The rules for shared notes"),
  zoneRulesAbout: board("What goes into the household's shared notes and what stays in a person's own notes. Every chat decides a new note by these rules."),
  zoneRulesText: board("Rule text"),
  zoneRulesLanguage: board("Language of the rules"),
  zoneRulesPreview: board("Change the rules for shared notes to this? Every person's next save uses them."),
  zoneRulesSave: board("Preview"),
  zoneRulesYes: board("Yes, change them"),
  zoneRulesSaved: board("The rules for shared notes are changed."),
  zoneRulesPending: board("The rules for shared notes are being changed: not every copy took them yet. They are tried again, and everyone is told once every copy has them."),
  zoneRulesSame: board("The rules for shared notes are as they were. Nothing changed."),
  zoneRulesStale: board("The rules for shared notes changed since this preview. Nothing changed: here they are as they are now."),
  zoneRulesEmpty: board("The rule text and the language need words."),
  zoneRulesChanged: board("The rules for what is shared changed on the Board: {change}. Every chat uses them from its next save."),
  zoneRulesChangeText: board("the rule text"),
  zoneRulesChangeLanguage: board("the language is now {language}"),
  zoneRulesNone: board("Shared notes are not set up on this install, so there are no rules to change here yet."),

  // Joining the zone, at the install and with Add a person (SZ20).
  installZoneJoined: cli("install: {person}'s vault has the shared notes."),
  installZoneFailed: cli("install: {person}'s vault could not get the shared notes: {reason}"),
  // Held on the person from the moment they are added until their vault has the shared notes (SZ20).
  zoneJoinWaiting: board("{person}'s vault is getting the shared notes."),
  settingZoneFolder: board("Zone folder"),
  settingZoneFolderAbout: board("The folder the shared notes have in every person's vault."),
  badZoneFolder: board("Give a folder inside the vault's notes, such as wiki/household."),
} as const;
