import { board } from "./entry.ts";

// The catalog's lines of the vault sync (page 213): part of the one text catalog, which spreads them into its own
// (X18). No line holds a git word, since a person reads them on the Board and in chats (X03).

export const SYNC_LINES = {
  // A copy as people call it.
  syncVaultName: board("{person}'s vault"),
  syncZoneName: board("the shared notes"),

  // The warning of a failed copy, which names the vault and the machine (SY08), and its reason from one fixed list (X05).
  syncFailedWhat: board("{vault} failed to sync on {machine}."),
  syncFailedTodo: board("Reason: {reason} Syncing retries automatically, and this warning clears once it succeeds."),
  syncReasonFetch: board("the main machine could not be reached."),
  syncReasonSend: board("the changes could not be sent to the main machine."),
  syncReasonSave: board("the notes agents wrote could not be saved."),
  syncReasonMainBusy: board("the main machine's copy holds changes it has not saved yet. It saves them, and this machine sends again."),
  syncReasonKeptSending: board("other machines kept sending changes meanwhile. The next sync sends again."),
  syncReasonOther: board("the folder for this vault contains other notes, so it was left alone."),
  syncReasonProgram: board("the vault has a setting that sync does not support, so it was left alone."),
  syncReasonInTheWay: board("a file this machine keeps out of the vault is where the other machine's change goes, and is left alone."),
  syncReasonUnfinished: board("a change to this copy was left half done. Ask an agent on this machine to finish it."),
  syncReasonNotVault: board("the folder for this vault is not a vault."),
  syncReasonLine: board("this copy is not on the vault's main history."),
  syncReasonTime: board("the sync ran out of time and stopped. It will continue on the next run."),
  syncReasonFiles: board("the vault's files could not be synced."),
  syncReasonFailed: board("the sync failed."),

  // Files the files sync leaves where they are while the others sync, each named once for as long as it stays (SY21 SY08).
  syncFilesWhat: board("Some files in {vault} on {machine} have not synced."),
  syncFilesTodo: board("See below for details. Syncing retries automatically, and this warning clears once they sync."),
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
  syncOffWhat: board("Vaults are not syncing on {machine}."),
  syncOffTodo: board("Keep notes in sync is turned off. Turn it on in Settings to sync them."),
  syncNow: board("Sync now"),
  mcpSyncAbout: board("Syncs every vault and the shared notes on this machine now, and says what was sent and taken."),
  syncToolDone: board("The sync ran: {sent} changes sent, {taken} changes taken."),
  syncToolFailed: board("The sync ran: {sent} changes sent, {taken} changes taken. Not synced: {failed}"),
  syncToolOff: board("The Keep notes in sync setting is off, so nothing was synced."),
  syncToolBroke: board("The sync stopped with an error before it finished. It tries again by itself."),

  // An answer that used shared notes while their sync is stopped here (SY20).
  lineSharedStale: board("The shared notes on {machine} last synced {time}, so they may be out of date."),
  syncNever: board("never"),
  typeSharedStale: board("Shared notes that may be out of date"),

  // The check, when git-annex is not on the machine (SY21).
  annexMissingWhat: board("The file sync tool is not installed on {machine}, so vault files cannot sync there."),
  annexMissingTodo: board("Run the installer again on that machine to install it."),

  // Settings (page 213's table).
  settingSyncInterval: board("Extra sync every"),
  settingSyncIntervalAbout: board("How many minutes between automatic syncs on each machine."),
  settingNoticeAfter: board("Report failed sync after"),
  settingNoticeAfterAbout: board("How many minutes a vault can fail to sync before notifying the person's General chat."),
  settingLongestRun: board("Longest single sync"),
  settingLongestRunAbout: board("How many minutes a sync can run on one vault before pausing until the next run."),
  settingSendTries: board("Sync attempts in a row"),
  settingSendTriesAbout: board("How many times a sync incorporates changes from another machine and tries sending again."),
  settingVaultSync: board("Keep notes in sync"),
  settingVaultSyncAbout: board("Keep vaults in sync across all machines: on or off."),
} as const;
