import { board } from "./entry.ts";

// The catalog's lines of the vault sync (page 213): part of the one text catalog, which spreads them into its own
// (X18). No line holds a git word, since a person reads them on the Board and in chats (X03).

export const SYNC_LINES = {
  // A copy as people call it.
  syncVaultName: board("{person}'s vault"),
  syncZoneName: board("the shared notes"),

  // The warning of a failed copy, which names the vault and the machine (SY08), and its reason from one fixed list (X05).
  syncFailedWhat: board("{vault} failed to sync on {machine}."),
  syncFailedTodo: board("Reason: {reason} The sync tries again by itself, and this warning goes once a sync works."),
  syncReasonFetch: board("the main machine's copy could not be reached."),
  syncReasonSend: board("the changes could not be sent to the main machine."),
  syncReasonSave: board("the notes agents wrote could not be saved."),
  syncReasonMainBusy: board("the main machine's copy holds changes it has not saved yet. It saves them, and this machine sends again."),
  syncReasonKeptSending: board("other machines kept sending changes meanwhile. The next sync sends again."),
  syncReasonOther: board("the folder at this vault's place holds other notes than this vault's, and is left alone."),
  syncReasonProgram: board("the vault's own settings hold one the sync does not work with, so it is left alone."),
  syncReasonInTheWay: board("a file this machine keeps out of the vault is where the other machine's change goes, and is left alone."),
  syncReasonUnfinished: board("a change to this copy was left half done. Ask an agent on this machine to finish it."),
  syncReasonNotVault: board("the folder at this vault's place is not a vault."),
  syncReasonLine: board("this copy is not on the vault's main line of changes."),
  syncReasonTime: board("the sync ran out of time on this copy and was stopped. The next sync carries on."),
  syncReasonFiles: board("the vault's files could not be synced."),
  syncReasonFailed: board("the sync failed."),

  // Files the files sync leaves where they are while the others sync, each named once for as long as it stays (SY21 SY08).
  syncFilesWhat: board("Some of {vault}'s files on {machine} are not synced. The other files are."),
  syncFilesTodo: board("Each one below says why. The sync tries again by itself, and this warning goes once they sync."),
  syncFileFact: board("{file}: {why}"),
  syncFileName: board("a name the sync does not carry: it has a control character, a backslash, a colon or a trailing dot or space, is a name Windows reserves such as CON, is too long, is a folder named .git, or differs only in case from another name in its folder. Rename it, or move what it holds into another folder, to sync it."),
  syncFileLink: board("a link or a special file, which is never synced."),
  syncFileUnreadable: board("it could not be read on this machine."),
  syncFileUnwritable: board("it could not be written on this machine. The sync tries again each round."),
  syncFileMissing: board("no machine the sync can reach holds it any more. The machine that saved it sends it again when it syncs."),
  syncFileDamaged: board("an earlier version of a file stored on this machine was damaged, so it was set aside. The main machine never held it."),

  // Two versions of a note the agent could not merge (SY12 SY13).
  syncTwoVersions: board("{vault}: two versions of {notes}"),
  // Beside a note this machine changed and the other machine deleted, as the other machine's version (SY12 SY13).
  syncDeletedThere: board("The other machine deleted this note while this machine changed it. To keep the note, delete this file. To delete the note, delete this file and the note."),
  syncTwoVersionsTodo: board("Ask an agent on {machine} to merge the two versions of {notes} in {vault}. The next sync sends it."),

  // The line to the person's General after Notice after (SY15).
  lineSyncFailing: board("syncing {vault} on {machine} has failed for {minutes} minutes: {reason} New notes stay on that machine until it works."),
  typeSyncFailing: board("A vault that is not syncing"),

  // A clash an agent merged, with Undo (SY24).
  syncMerged: board("Merged two versions of {note}, changed on {machine} and {other}."),
  buttonUndo: board("Undo"),
  jobMerge: board("merging two versions of a note"),
  syncMergePrompt: board([
    "Two machines changed the same lines of the note {note}. Merge the two versions into one note that keeps everything of both.",
    "Keep every number with its sign, every name, every ID and every table row of both versions. Where they disagree, keep both and say which is newer when you can tell.",
    "Answer in one of two shapes, with nothing before it:",
    "MERGED on a line of its own, then the merged note's full text, nothing after it;",
    "or CANNOT MERGE on a line of its own, when the two versions cannot be merged into one note that keeps everything of both.",
    "",
    "The version on this machine:",
    "{ours}",
    "",
    "The version from the other machine:",
    "{theirs}",
  ].join("\n")),

  // Vault sync off (SY19), the Board's Sync now (SY23) and the Sync tool (SY23).
  syncOffWhat: board("Vaults are not synced on {machine}."),
  syncOffTodo: board("The Keeping vaults in sync setting is off. Switch it on in Settings to sync them."),
  syncNow: board("Sync now"),
  mcpSyncAbout: board("Syncs every vault and the shared notes on this machine now, and says what was sent and taken."),
  syncToolDone: board("The sync ran: {sent} changes sent, {taken} changes taken."),
  syncToolFailed: board("The sync ran: {sent} changes sent, {taken} changes taken. Not synced: {failed}"),
  syncToolOff: board("The Vault sync setting is off, so nothing was synced."),
  syncToolBroke: board("The sync stopped with an error before it finished. It tries again by itself."),

  // An answer that used shared notes while their sync is stopped here (SY20).
  lineSharedStale: board("The shared notes on {machine} last synced {time}, so they may be out of date."),
  syncNever: board("never"),
  typeSharedStale: board("Shared notes that may be out of date"),

  // The check, when git-annex is not on the machine (SY21).
  annexMissingWhat: board("The program that syncs the vaults' files is not on {machine}, so their files do not sync there."),
  annexMissingTodo: board("Run the install again on that machine: it offers to install that program."),

  // Settings (page 213's table).
  settingSyncInterval: board("Sync interval"),
  settingSyncIntervalAbout: board("How many minutes pass between the syncs each machine runs by itself."),
  settingNoticeAfter: board("Sync failure notice"),
  settingNoticeAfterAbout: board("How many minutes a copy fails to sync before the person's General hears of it."),
  settingLongestRun: board("Longest sync per copy"),
  settingLongestRunAbout: board("How many minutes one sync may work on one copy before it stops and the next one carries on."),
  settingSendTries: board("Sync send tries"),
  settingSendTriesAbout: board("How many times a sync takes another machine's change and sends again."),
  settingVaultSync: board("Keeping vaults in sync"),
  settingVaultSyncAbout: board("Whether the Hub keeps the vaults the same on every machine: on or off."),
} as const;
