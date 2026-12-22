import { board } from "./entry.ts";

// The catalog's lines of the Board's Chats list and a chat's page, as the redesign draws them: part of the one text catalog, which spreads
// them into its own (X18).

export const BOARD_CHATS_LINES = {
  // The Chats list: a table per state, its columns, and the small line under what a chat runs on.
  chatsColChat: board("Chat"),
  chatsColPerson: board("Person"),
  chatsColState: board("Status"),
  chatsColRunsOn: board("Machine"),
  chatsColLast: board("Last message"),
  chatsGroupNeeds: board("Needs attention"),
  chatsGroupWorking: board("Replying now"),
  chatsGroupOpen: board("Active"),
  chatsGroupPaused: board("Paused"),
  chatsGroupChanging: board("Updating"),
  chatsNoMessages: board("no messages yet"),
  // Search messages (BD71): the words in every chat's history, each match opening its chat at it.
  searchTitle: board("Search messages"),
  searchField: board("Search terms"),
  searchButton: board("Search"),
  searchNone: board("No messages match {query}."),
  searchMore: board("Showing the {n} newest matches. Add more words to narrow your search."),
  // A chat's page: the Hub's own lines in its history, and what a mention it cannot name reads as.
  chatViewPermissions: board("Agent permissions, {n} rules"),
  chatViewHub: board("the Hub"),
  chatViewOtherChannel: board("#another channel"),
  chatViewSomeone: board("@someone"),
  chatViewTookSeconds: board("{n} s"),
  chatViewTookMinutes: board("{n} min"),
  chatViewSettingsHeading: board("Progress in chat"),
  chatViewCompactionPick: board("Choose or enter a value"),
  chatPausedNotice: board("{chat} is paused. New messages will wait until you resume it."),
  chatResumedNotice: board("{chat} is active again."),
  // The list: what needs a person besides a gone channel, and what a row says when it has nothing to show.
  stateCutOff: board("Stopped early"),
  chatsLastNone: board("none yet"),
  chatsRunsOnModel: board("model {model}"),
  chatsRunsOnEffort: board("effort {effort}"),
  chatsRunsOnMachine: board("on {machine}"),
  // A chat's page: the index under its name, and its history folded past the newest messages.
  chatTocSetup: board("Preset"),
  chatTocHistory: board("History"),
  chatHistoryMore: board("{n} earlier messages"),
  chatNewest: board("Jump to latest"),
  chatReadAgain: board("Reload"),
  // What needs a person on a chat's page.
  chatCutOffLead: board("Stopped early."),
  chatCutOff: board("The reply to the {time} message stopped early. {person} was asked in the chat whether to continue."),
  chatCutOffNoMessage: board("A reply in this chat stopped early. {person} was asked in the chat whether to continue."),
  chatCutOffMark: board("Stopped before finishing"),
  // A message's attachments (BD73): a file that is no picture, by its kind and its size as Finder words a size.
  attachKindImage: board("Picture"),
  attachKindVoice: board("Voice note"),
  attachKindFile: board("File"),
  attachLine: board("{kind} · {size}"),
  attachBytes: board("{n} bytes"),
  attachKilobytes: board("{n} KB"),
  attachMegabytes: board("{n} MB"),
  attachGigabytes: board("{n} GB"),
  chatOutOfTouch: board("{machine} has not checked in since {time}. Messages will wait until it reconnects."),
  chatOutOfTouchNever: board("{machine} has not checked in yet. Messages will wait until it connects."),
  chatOutOfTouchSee: board("View on Status"),
  // The same things named and valued, as a program lists them beside their presses (BD69).
  chatOutOfTouchValue: board("offline since {time}"),
  chatOutOfTouchNeverValue: board("never connected"),
  chatArchivedNote: board("Archived. Reopen this chat to receive replies."),
  chatsSwitchingTo: board("Switching to {setup}"),
  chatChangePending: board("Pending for next reply: {parts}."),
  // Its preset's facts.
  chatEngineLabel: board("Engine"),
  chatEffortEngine: board("engine default"),
  // The Agent card: the switch, and what the presses do.
  chatKeptHeading: board("Agent activity"),
  chatPressesAbout: board("Pause holds new messages until you resume. Compact summarises the chat history to save memory."),
  chatRestartAbout: board("Restart stops the engine immediately and cancels any reply in progress."),
  // While it works and after the answer, each choice in plain words.
  chatWhileWorkingAbout: board("Choose whether to show a live progress display or just a message reaction while working."),
  chatAfterAnswerAbout: board("Choose whether the progress display stays in full, collapses to one line, or disappears after replying."),
  chatDetailAbout: board("Choose how much step-by-step detail appears in the progress display."),
  // Its own compaction.
  chatCompactionAbout: board("When the Hub shortens this chat's memory on its own. Leave empty to use the household default ({value}). Type off to never shorten, share and a percentage of context used, size and a token limit, or quiet and idle minutes."),
  chatCompactionNever: board("Never"),
  chatCompactionShare: board("At 80 percent of context"),
  chatCompactionQuiet: board("After 1 hour idle"),
  chatCompactionSaved: board("Saved memory compaction for {chat}."),
  // Slowest answers: the day once, then the times.
  chatSlowTimesDay: board("{day}: received {received}, queued {acked}, started {started}, finished {answered}, sent {delivered}"),
  // What a program asks before a press, and the short tooltip it shows for each of a chat's choices (BD62).
  chatRestartConfirm: board("Restart now? Any reply in progress will stop."),
  chatEngineSwitchConfirm: board("Switch engine? Current history will be saved with a handover note."),
  chatPresetTip: board("Takes effect on the next reply"),
  chatKeptTip: board("Stay active replies faster by keeping the agent in memory"),
  chatCompactionTip: board("off, share N, size N or quiet N"),
  chatHarvestNightlyTip: board("Saves to the vault daily at {time}, before compacting, and on request"),
  chatHarvestCompactTip: board("Saves to the vault before compacting, when switching engines, and on request"),
  chatHarvestNeverTip: board("Never saves to the vault automatically, only on request"),
  chatHarvestLimitTip: board("Time limit for this chat, or leave empty for the {minutes} min household default"),
  chatWhileWorkingTip: board("Show a live progress display or only a message reaction"),
  chatAfterAnswerTip: board("What happens to the status card after replying"),
  chatDetailTip: board("How much detail the status card shows"),
  // A tool of its person's that is not signed in, and where to sign in.
  toolRowNotSignedIn: board("Signed out"),
};
