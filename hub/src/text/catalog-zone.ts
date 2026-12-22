import { board, cli } from "./entry.ts";

// The catalog's lines of the shared zone (page 221): part of the one text catalog, which spreads them into its own
// (X18). A person's own notes are "in your notes", never "only you": everyone in the household could read them (SZ05).

export const ZONE_LINES = {
  mcpHarvestNotHere: board("A harvest can only ask to share a private note needed by a shared note."),
  // Page 221's table, word for word.
  zoneSaved: board("Saved: {notes}"),
  zoneNowShared: board("{note} is now shared, with {records}. {people} see it."),
  zoneBackLine: board("{note} is in {person}'s notes again."),
  zoneRemoved: board("{note} is no longer shared. Links to it in your own notes now lead nowhere, and Vault Check lists them."),
  zoneHarvestMove: board("{note} links {name}, which is in your notes."),
  zoneShareToo: board("Share {name} too"),

  // The Share and move-back questions, and what a move that cannot run says.
  zoneShareAsk: board("Share {note}? It moves into the shared notes, with its raw records and files."),
  zoneBackAsk: board("Move {note} back into your notes?"),
  zoneNoRecords: board("no raw records"),
  zoneRecords: board("{n} raw records and files"),
  zoneReasonRefused: board("it links notes in your own notes, or what it was made from also feeds them. Share those too, or name them in plain words."),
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
  zoneReasonGone: board("it is no longer there."),
  zoneReasonChanged: board("it changed since you were asked."),
  zoneReasonFailed: board("the move could not be completed."),
  zoneReasonRetired: board("it was asked on {machine}, which is retired."),
  buttonShare: board("Share"),
  buttonMoveBack: board("Move back"),
  zoneMoveFailed: board("{note} was not moved: {reason}"),
  zoneJob: board("Moving a shared note"),
  zoneJoinJob: board("Getting the shared notes"),
  zoneRulesJob: board("Updating shared notes rules"),

  // The zone's rules on the Board (SZ07 SZ15): changed only there, with a yes, and a line to every person.
  zoneRulesHeading: board("Shared notes rules"),
  zoneRulesAbout: board("Sets what belongs in household shared notes versus personal notes. All chats follow these rules when saving notes."),
  zoneRulesText: board("Rules"),
  zoneRulesLanguage: board("Language"),
  zoneRulesPreview: board("Update the shared notes rules? Everyone's next saved note will use them."),
  zoneRulesSave: board("Preview changes"),
  zoneRulesYes: board("Save rules"),
  zoneRulesSaved: board("Rules updated"),
  zoneRulesPending: board("Updating rules across everyone's vaults. The Hub will notify everyone once complete"),
  zoneRulesSame: board("No changes to save"),
  zoneRulesStale: board("Someone else updated the rules while you were previewing. Showing the latest version"),
  zoneRulesEmpty: board("Enter both the rules and the language"),
  zoneRulesChanged: board("Shared notes rules were updated on the Board: {change}. All chats will use them when saving new notes."),
  zoneRulesChangeText: board("the rules text"),
  zoneRulesChangeLanguage: board("the language is now {language}"),
  zoneRulesNone: board("Shared notes are not set up yet"),

  // Joining the zone, at the install and with Add a person (SZ20).
  installZoneJoined: cli("install: {person}'s vault has the shared notes."),
  installZoneFailed: cli("install: {person}'s vault could not get the shared notes: {reason}"),
  // Held on the person from the moment they are added until their vault has the shared notes (SZ20).
  zoneJoinWaiting: board("{person}'s vault is getting the shared notes."),
  settingZoneFolder: board("Shared notes folder"),
  settingZoneFolderAbout: board("Folder name used for shared notes inside each person's vault"),
  badZoneFolder: board("Enter a folder name inside the vault's notes."),
} as const;
