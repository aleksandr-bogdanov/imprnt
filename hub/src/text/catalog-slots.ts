import { board, type Entry } from "./entry.ts";

// The catalog's lines of page 205's slots: part of the one text catalog, which spreads them into its own (X18). A slot
// that holds a number written before a colon, a bracket or a button's end is named for what it is, not `n` or `count`,
// as `{percent}%` is elsewhere: the words page 205 gives are kept as they are.

export const SLOT_LINES = {
  // Page 201's wait reason for a message that finds every slot taken (MS15 SL19).
  waitMachineFull: board("the machine that runs this chat is already answering as many chats as it can ({slots}): {holders}. Your message is kept."),
  // And for one that waits for the Hub's restart (MS15 IH29).
  waitUpdating: board("the Hub is updating. Your message is kept and I answer right after"),
  slotsOtherPrograms: board("other programs on it"),
  // General, once, when the kept-running chats take every slot (SL21).
  lineSlotsKeptFull: board("A machine is short of memory, so some chats are waiting for memory."),
  typeSlotsKeptFull: board("Chats waiting for memory"),
  // The Board's chat state (SL20 SL26).
  stateWaitingMemory: board("Waiting for memory"),
  stateWaitingUpdate: board("Waiting for the Hub's update"),
  stateOverMemoryKept: board("Restarting: memory limit reached"),
  stateOverMemoryPerMessage: board("Stopped: memory limit reached"),
  // The settings file the machine cards save into, when a link stands in its place (SL10).
  settingsFileLink: board("the settings file is a link, so the Hub will not read or overwrite it"),
  // Each machine's card on Settings (SL10 SL11 SL12 SL15 SL26 SL28).
  settingMachines: board("Machines"),
  settingMaxWorking: board("Concurrent chats"),
  settingMaxWorkingAbout: board("Must be at least 1 chat per active chat plus spare slots, and never below the minimum"),
  settingSpareSlots: board("Spare slots"),
  settingSpareSlotsAbout: board("Slots kept free beyond active chats"),
  settingFewestSlots: board("Minimum concurrent chats"),
  settingMargin: board("Reserved free memory"),
  settingMarginAbout: board("Used to calculate the recommended limit"),
  settingOwnLimit: board("Memory limit per chat"),
  settingOwnLimitAbout: board("Stops any chat using more memory than this. Leave empty for no limit"),
  settingOverMemoryChats: board("Stop chats over their limit"),
  settingOverMemoryChatsAbout: board("Stop a chat when it exceeds its memory limit: on or off. When off, the Hub leaves it running and shows a warning."),
  badSlots: board("must be a whole number from {min} chats to {max} chats"),
  badMegabytes: board("must be a whole number from {min} MB to {max} MB"),
  badOwnLimit: board("must be a whole number from {min} MB to {max} MB, or empty for no limit"),
  slotsRecommended: board("Recommended: {fits}. Uses about {size} MB per chat on {engine} with {free} free at peak over {days} days"),
  slotsRecommendedFirst: board("Recommended: {fits}, an early estimate from {days} days"),
  slotsHolds: board("Paused for memory this week: {held} times"),
  slotsAbove: board("Above the recommended {fits}"),
  buttonUseSlots: board("Use {fits}"),
  buttonSaveAnyway: board("Save anyway"),
  slotsGigabytes: board("{amount} GB"),
  // The Hub's check and the Board, a number below the minimum (SL11): one line, its what and its to-do.
  slotsBelowWhat: board("{machine} is set to {set} concurrent chats, below the minimum of {least}, so it will allow at least {least};"),
  slotsBelowTodo: board("update Concurrent chats in Settings > Machines"),
  // Status, a number above the recommended one (SL12).
  slotsAboveWhat: board("{machine} is set to {set} chats, above the {fits} recommended from this week's usage"),
  slotsAboveTodo: board("Click Use to apply the recommended limit."),
  // Status, the kept-running chats alone use more than the machine has left (SL24).
  slotsKeptWhat: board("Active chats on {machine} use {used} MB, exceeding the {room} MB available at peak usage."),
  slotsKeptTodo: board("Change a chat to Load when needed on its page."),
  // Status, a chat over its own memory limit while Over-memory chats is off (SL26 X08).
  overMemoryWhat: board("{chat} on {machine} is using {used} MB (limit {limit} MB) and is still running because Stop chats over their limit is off."),
  overMemoryTodo: board("Turn on Stop chats over their limit in Settings > Household settings, or raise the machine's memory limit per chat."),
} as const satisfies Record<string, Entry>;
