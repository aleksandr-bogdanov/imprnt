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
  chatsGroupChanging: board("Being made, archived or deleted"),
  chatsRunsOnDetail: board("model {model}, effort {effort}, on {machine}"),
  chatsNoMessages: board("no messages yet"),
  // A chat's page: its mode as a fact, the Hub's own lines in its history, and what a mention it cannot name reads as.
  chatViewMode: board("Mode"),
  chatViewModeKept: board("Kept running"),
  chatViewModePerMessage: board("Per message"),
  chatViewModeDefault: board("{mode}, the household default"),
  chatViewPermissions: board("Permissions its engine starts with, {n} rules"),
  chatViewHub: board("the Hub"),
  chatViewOtherChannel: board("#another channel"),
  chatViewSomeone: board("@someone"),
  chatViewTookSeconds: board("{n} seconds"),
  chatViewTookMinutes: board("{n} minutes"),
  chatViewSettingsHeading: board("Status in the chat"),
  chatViewCompactionPick: board("Pick or type a value"),
  chatPausedNotice: board("{chat} is paused. New messages wait until it is resumed."),
  chatResumedNotice: board("{chat} is running again."),
};
