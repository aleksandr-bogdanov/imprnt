import { board, type Entry } from "./entry.ts";

// The catalog's lines of page 205's kept-running chats and EN33: part of the one text catalog, which spreads them into
// its own (X18), in a file of their own so no catalog file grows past the size Bun caches in a person's home.

export const SESSION_LINES = {
  settingKeptRunningGeneral: board("General chats"),
  settingKeptRunningGeneralAbout: board("Whether each person's General stays active between messages, unless the chat sets its own."),
  settingKeptRunning: board("Other chats"),
  settingKeptRunningAbout: board("Whether every other chat stays active between messages, unless the chat sets its own."),
  // A chat's Board page: its switch, and what each choice does (SL01 SL06).
  chatKeptLabel: board("Agent activity"),
  chatKeptRunning: board("Stay active: keeps the agent ready between replies for faster responses, using memory continuously"),
  chatPerMessage: board("Stop after each reply: starts the agent for each message and frees memory afterwards"),
  buttonKeepRunning: board("Stay active"),
  buttonPerMessage: board("Stop after each reply"),
  buttonHouseholdDefault: board("Use household default"),
  chatGroupHousehold: board("Household default"),
  chatGroupOwn: board("This chat"),
  chatKeptSaved: board("{chat} now {how}."),
  chatKeptHow: board("stays active"),
  chatPerMessageHow: board("stops after each reply"),
  // The Board's chat state (SL01 SL18).
  pressureUnreadable: board("Could not read memory usage on {machine}. The Hub will try again; new replies are not affected."),
  stateStarting: board("Starting"),
  stateOutOfTouch: board("Not responding"),
  stateSwitching: board("Switching"),
  stateNotRunning: board("Stopped"),
  stateRunning: board("Active"),
  stateAnswering: board("Replying"),
  stateNotRunningPaused: board("Paused"),
  // EN33: a session that keeps ending, on the Board after its third end in a row.
  sessionEndsWhat: board("The active agent for {chat} on {machine} stopped unexpectedly {count} times in a row. It restarts automatically with a longer delay each time."),
  // A session's life as a job of its chat (CH17), named as an archive waiting for it names it.
  jobSession: board("the agent kept running"),
  // Why a kept-running chat's agent did not start for a message.
  sessionWaits: board("its agent kept stopping, so it is waiting briefly before restarting"),
  sessionNotAdmitted: board("this chat is not accepting messages right now"),
  sessionFolderRefused: board("its working folder is a link, so the agent will not start"),
  sessionFileRefused: board("a link is blocking a Hub file in its working folder, so the agent will not start"),
  sessionHomeRefused: board("its engine account folder is a link, so the agent will not start"),
  sessionConfigRefused: board("its engine account folder contains an unexpected settings file; remove that file so the agent can start"),
  sessionEndsTodo: board("Check the engine account and preset for {chat}, or change it to Stop after each reply."),
} as const satisfies Record<string, Entry>;
