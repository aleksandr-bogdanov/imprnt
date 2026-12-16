import { board, type Entry } from "./entry.ts";

// The catalog's lines of page 205's kept-running chats and EN33: part of the one text catalog, which spreads them into
// its own (X18), in a file of their own so no catalog file grows past the size Bun caches in a person's home.

export const SESSION_LINES = {
  settingKeptRunning: board("Between messages"),
  settingKeptRunningAbout: board("Whether a chat's agent stays running between messages, for every chat without its own choice: kept or per-message. Each person's General is kept running."),
  // A chat's Board page: its switch, and what each choice does (SL01 SL06).
  chatKeptLabel: board("Agent"),
  chatKeptRunning: board("Keep running: its agent stays running between messages, with a slot of its own on its machine, and answers a few seconds sooner. Holds memory there all the time"),
  chatPerMessage: board("Start per message: its agent starts for each message and ends after the answer, holding no memory in between"),
  chatKeptDefault: board("(the household default)"),
  buttonKeepRunning: board("Keep running"),
  buttonPerMessage: board("Start per message"),
  buttonHouseholdDefault: board("Use the household default"),
  chatKeptSaved: board("{chat} now runs {how}."),
  chatKeptHow: board("kept running"),
  chatPerMessageHow: board("per message"),
  // The Board's chat state (SL01 SL18).
  pressureUnreadable: board("Memory pressure on {machine} could not be read. The Hub will try again; an old reading does not hold new answers."),
  stateStarting: board("Starting"),
  stateOutOfTouch: board("Not responding"),
  stateSwitching: board("Switching"),
  stateNotRunning: board("Not running"),
  stateRunning: board("Running"),
  stateAnswering: board("Answering"),
  stateNotRunningPaused: board("Not running: paused"),
  // EN33: a session that keeps ending, on the Board after its third end in a row.
  sessionEndsWhat: board("The kept-running agent of {chat} on {machine} ended by itself {count} times in a row. It is started again each time, waiting longer in between."),
  // A session's life as a job of its chat (CH17), named as an archive waiting for it names it.
  jobSession: board("the agent kept running"),
  // Why a kept-running chat's agent did not start for a message.
  sessionWaits: board("its agent kept ending, so it waits a little before it starts again"),
  sessionNotAdmitted: board("this chat takes no work now"),
  sessionFolderRefused: board("its working folder is behind a link, so its agent does not start"),
  sessionFileRefused: board("a link was left in its working folder where the Hub writes its own file, so its agent does not start"),
  sessionHomeRefused: board("its engine's login folder is behind a link, so its agent does not start"),
  sessionConfigRefused: board("its engine's login folder holds a settings file the Hub did not write, which a kept-running agent would read, so it does not start: remove that file"),
  sessionEndsTodo: board("Look at the engine's sign-in and preset for {chat} on its Board page, or switch it to Start per message."),
} as const satisfies Record<string, Entry>;
