import { board, type Entry } from "./entry.ts";

// The catalog's lines of page 205's slots: part of the one text catalog, which spreads them into its own (X18). A slot
// that holds a number written before a colon, a bracket or a button's end is named for what it is, not `n` or `count`,
// as `{percent}%` is elsewhere: the words page 205 gives are kept as they are.

export const SLOT_LINES = {
  // Page 201's wait reason for a message that finds every slot taken (MS15 SL19).
  waitMachineFull: board("the machine that runs this chat is already answering as many chats as it can ({slots}): {holders}. Your message is kept."),
  slotsOtherPrograms: board("other programs on it"),
  // General, once, when the kept-running chats take every slot (SL21).
  lineSlotsKeptFull: board("A machine is short of memory, so some chats are waiting for room."),
  typeSlotsKeptFull: board("Chats waiting for room"),
  // The Board's chat state (SL20 SL26).
  stateWaitingMemory: board("Waiting for memory"),
  stateOverMemoryKept: board("Stopped · Exceeded its own memory limit; starting again."),
  stateOverMemoryPerMessage: board("Stopped after exceeding its own memory limit; starts with the next message."),
  // The settings file the machine cards save into, when a link stands in its place (SL10).
  settingsFileLink: board("the settings file is a link, so the Hub neither reads it nor saves over it"),
  // Each machine's card on Settings (SL10 SL11 SL12 SL15 SL26 SL28).
  slotsHeading: board("Working chats"),
  settingMachines: board("Machines"),
  settingMaxWorking: board("Chats at once"),
  settingMaxWorkingAbout: board("How many agents one machine runs at the same time. At least 1 per kept-running chat plus the spare chats, and at least the fewest chats."),
  settingSpareSlots: board("Spare chats"),
  settingSpareSlotsAbout: board("Working chats a machine keeps free beyond its kept-running chats."),
  settingFewestSlots: board("Fewest chats"),
  settingFewestSlotsAbout: board("The fewest working chats a machine runs."),
  settingMargin: board("Margin"),
  settingMarginAbout: board("Memory the recommended number leaves free, in megabytes."),
  settingOwnLimit: board("Own memory limit"),
  settingOwnLimitAbout: board("A chat that uses more memory than this, in megabytes, is stopped. Empty: no chat is stopped for its own size."),
  settingOverMemoryChats: board("Over-memory chats"),
  settingOverMemoryChatsAbout: board("Stop a chat that is over its memory limit: on or off. Off, the Hub leaves it running and warns instead."),
  badSlots: board("it takes a whole number of slots, from {min} to {max} slots"),
  badMegabytes: board("it takes a whole number of megabytes, from {min} to {max} megabytes"),
  badOwnLimit: board("it takes a whole number of megabytes, from {min} to {max} megabytes, or nothing for no limit"),
  slotsRecommended: board("Recommended {fits}: about {size} MB per chat on {engine}, {free} left after everything else at its highest, measured over {days} days"),
  slotsRecommendedFirst: board("Recommended {fits} (first estimate, from {days} days)"),
  slotsHolds: board("Answers held back for lack of memory this week: {held} times"),
  slotsAbove: board("Above the recommended {fits}"),
  buttonUseSlots: board("Use {fits}"),
  buttonSaveAnyway: board("Save anyway"),
  slotsGigabytes: board("{amount} GB"),
  // The Hub's check and the Board, a number below the minimum (SL11): one line, its what and its to-do.
  slotsBelowWhat: board("{machine} is set to {set} working chat, below the minimum of {least}, so it runs at least {least};"),
  slotsBelowTodo: board("set Chats at once on the machine, under Settings, Machines"),
  // Status, a number above the recommended one (SL12).
  slotsAboveWhat: board("{machine} is set to {set} chats; {fits} fit by this week's measurements"),
  slotsAboveTodo: board("Use sets it to that number."),
  // Status, the kept-running chats alone use more than the machine has left (SL24).
  slotsKeptWhat: board("{machine}: its kept-running chats use {used} MB, more than the {room} MB left after everything else at its highest."),
  slotsKeptTodo: board("Switch a chat to Per message on its Board page."),
  // Status, a chat over its own memory limit while Over-memory chats is off (SL26 X08).
  overMemoryWhat: board("{chat} on {machine} uses {used} MB, over its own memory limit of {limit} MB, and keeps running: Over-memory chats is off."),
  overMemoryTodo: board("Switch Over-memory chats on under Settings, Household, or raise the machine's own memory limit."),
} as const satisfies Record<string, Entry>;
