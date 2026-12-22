import { board } from "./entry.ts";

// The catalog's lines of the Board's Chats list and a chat's page, as the redesign draws them: part of the one text catalog, which spreads
// them into its own (X18).

export const BOARD_CHATS_LINES = {
  // The Chats list: a table per state, its columns, and the small line under what a chat runs on.
  chatsColChat: board("Chat"),
  chatsColPerson: board("Person"),
  chatsColState: board("State"),
  chatsColRunsOn: board("Runs on"),
  chatsColLast: board("Last message"),
  chatsGroupNeeds: board("Needs a person"),
  chatsGroupWorking: board("Answering now"),
  chatsGroupOpen: board("Open"),
  chatsGroupPaused: board("Paused"),
  chatsGroupChanging: board("Changing now"),
  chatsNoMessages: board("no messages yet"),
  // Search messages (BD71): the words in every chat's history, each match opening its chat at it.
  searchTitle: board("Search messages"),
  searchField: board("Words to find"),
  searchButton: board("Search"),
  searchNone: board("No message holds {query}."),
  searchMore: board("The newest {n} matches; more words find older ones."),
  // A chat's page: the Hub's own lines in its history, and what a mention it cannot name reads as.
  chatViewPermissions: board("Permissions its engine starts with, {n} rules"),
  chatViewHub: board("the Hub"),
  chatViewOtherChannel: board("#another channel"),
  chatViewSomeone: board("@someone"),
  chatViewTookSeconds: board("{n} s"),
  chatViewTookMinutes: board("{n} min"),
  chatViewSettingsHeading: board("Status in the chat"),
  chatViewCompactionPick: board("Pick or type a value"),
  chatPausedNotice: board("{chat} is paused. New messages wait until it is resumed."),
  chatResumedNotice: board("{chat} is running again."),
  // The list: what needs a person besides a gone channel, and what a row says when it has nothing to show.
  stateCutOff: board("Cut off"),
  chatsLastNone: board("none yet"),
  chatsRunsOnModel: board("model {model}"),
  chatsRunsOnEffort: board("thinks {effort}"),
  chatsRunsOnMachine: board("on {machine}"),
  // A chat's page: the index under its name, and its history folded past the newest messages.
  chatTocSetup: board("Preset"),
  chatTocHistory: board("History"),
  chatHistoryMore: board("{n} earlier messages"),
  chatNewest: board("Back to the newest"),
  chatReadAgain: board("Read again"),
  // What needs a person on a chat's page.
  chatCutOffLead: board("Cut off."),
  chatCutOff: board("The answer to the message of {time} stopped before it finished. {person} was asked in the chat whether to carry on; nothing happens until they answer there."),
  chatCutOffNoMessage: board("A turn of this chat stopped before it finished. {person} was asked in the chat whether to carry on; nothing happens until they answer there."),
  chatCutOffMark: board("Cut off before it was answered"),
  // A message's attachments (BD73): a file that is no picture, by its kind and its size as Finder words a size.
  attachKindImage: board("Picture"),
  attachKindVoice: board("Voice note"),
  attachKindFile: board("File"),
  attachLine: board("{kind} · {size}"),
  attachBytes: board("{n} bytes"),
  attachKilobytes: board("{n} KB"),
  attachMegabytes: board("{n} MB"),
  attachGigabytes: board("{n} GB"),
  chatOutOfTouch: board("Its machine, {machine}, has not reported since {time}. Messages wait until it is back."),
  chatOutOfTouchNever: board("Its machine, {machine}, has not reported yet. Messages wait until it is back."),
  chatOutOfTouchSee: board("See it on Status"),
  // The same things named and valued, as a program lists them beside their presses (BD69).
  chatOutOfTouchValue: board("not reported since {time}"),
  chatOutOfTouchNeverValue: board("not reported yet"),
  chatArchivedNote: board("Archived: it answers nothing until it is reopened."),
  chatsSwitchingTo: board("Moving to {setup}"),
  chatChangePending: board("Asked: {parts}, from its next reply."),
  // Its preset's facts.
  chatEngineLabel: board("Engine"),
  chatEffortEngine: board("the engine's own"),
  // The Agent card: the switch, and what the presses do.
  chatKeptHeading: board("Between messages"),
  chatPressesAbout: board("Pause holds new messages until Resume. Compact shortens the chat's memory now, keeping a summary."),
  chatRestartAbout: board("Restart ends its engine now; work in progress stops and does not carry on by itself."),
  // While it works and after the answer, each choice in plain words.
  chatWhileWorkingAbout: board("What the chat shows while it works: a status card that updates, or only a reaction on your message."),
  chatAfterAnswerAbout: board("What happens to the status card once the answer is in: it stays whole, shrinks to one line, or goes."),
  chatDetailAbout: board("How much of each step the status card shows, from nothing to everything."),
  // Its own compaction.
  chatCompactionAbout: board("When the Hub shortens this chat's memory by itself. Empty uses the household's choice ({value}). off never does; share 80 when 80 percent of the context size is used; size 200000 at that many tokens; quiet 60 after an hour without messages."),
  chatCompactionNever: board("Never"),
  chatCompactionShare: board("At 80 percent of the context"),
  chatCompactionQuiet: board("After an hour idle"),
  chatCompactionSaved: board("Compaction for {chat} saved."),
  // Slowest answers: the day once, then the times.
  chatSlowTimesDay: board("{day}: came {received}, picked up {acked}, started work {started}, answered {answered}, sent {delivered}"),
  // What a program asks before a press, and the short tooltip it shows for each of a chat's choices (BD62).
  chatRestartConfirm: board("Restart now? The answer in progress stops and does not carry on."),
  chatEngineSwitchConfirm: board("Switch engine? The talk is saved and a handover written first."),
  chatPresetTip: board("Applies from the next reply"),
  chatKeptTip: board("Keep running answers sooner and holds memory all the time"),
  chatCompactionTip: board("off, share N, size N or quiet N"),
  chatHarvestNightlyTip: board("Saved every day at {time}, before a compact and on request"),
  chatHarvestCompactTip: board("Saved before a compact, after an engine change and on request"),
  chatHarvestNeverTip: board("Never saved to the vault, also on request"),
  chatHarvestLimitTip: board("Longer limit for this chat; empty uses the household's {minutes} min"),
  chatWhileWorkingTip: board("Status card that updates, or only a reaction on the message"),
  chatAfterAnswerTip: board("What the status card becomes once the answer is in"),
  chatDetailTip: board("How much of each step the status card shows"),
  // A tool of its person's that is not signed in, and where to sign in.
  toolRowNotSignedIn: board("Not signed in"),
};
