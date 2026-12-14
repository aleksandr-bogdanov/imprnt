import { board, type Entry } from "./entry.ts";

// The catalog's lines of page 206, a cut-off turn: part of the one text catalog, which spreads them into its own (X18).
// A file of their own, so no catalog file grows past the size Bun caches in a person's home.

export const CUTOFF_LINES = {
  cutCarriesOn: board("{agent} was cut off ({broke}) after only reading and talking, so it carries on by itself."),
  cutAsks: board("{agent} stopped part way: {broke}. {effects} It may have changed files or sent something, so it asks before it carries on."),
  cutAsksStopped: board("{agent} was stopped part way, on request. {effects}"),
  cutRetired: board("{machine} was retired. Archived with history: {chats}. You can open a new chat or reopen one."),
  cutRetiredGone: board("{machine} was retired as gone, so the cut-off answers there count as over. Archived with history: {chats}. You can open a new chat."),
  cutMayRun: board("{agent} stopped part way: {broke}, and it is not known whether it is still running, so nothing else of it starts. {effects} Carry on waits until it is shown over."),
  cutNoAction: board("No tool action was observed before it stopped. That does not prove it changed nothing."),
  cutAction: board("1 tool action was started before it stopped: {action}. Whether it finished is unknown, and none of it was undone."),
  cutActions: board("{n} tool actions were started before it stopped, the last of them {action}. Whether each finished is unknown, and none of it was undone."),
  cutCarriedOn: board("recorded: {agent} carries on with \"{what}\"."),
  cutLeft: board("recorded: \"{what}\" is left as it is, and {agent} takes new messages."),
  cutFresh: board("recorded: {agent} starts fresh. New messages run; \"{what}\" is not continued and nothing was undone."),
  cutCannotResume: board("{agent} cannot pick this conversation up yet: {why}. Until it can, neither a new message nor the cut-off work starts. It is tried again every {seconds} s. Or press Start fresh: {agent} drops its memory of this conversation, and the cut-off work is not continued."),
  cutWhyUnknown: board("its engine does not find the conversation it had"),
  // The cause on a cut-off turn's stopped card (CT09, PC16's "Turn stopped").
  causeCutOff: board("It was cut off: {broke}"),
  // Each machine's Send again after on the Board's Status page (CT02).
  machineSendAgain: board("Send again after"),
  machineSendAgainValue: board("{seconds} s"),
  machineSendAgainSave: board("Save"),
  buttonCarryOn: board("Carry on"),
  buttonLeaveIt: board("Leave it"),
  buttonStartFresh: board("Start fresh"),

  // What broke: the words for {broke}.
  brokeHubRestarted: board("the Hub restarted"),
  brokeHubStopped: board("the Hub or the machine stopped while it worked"),
  brokeStopped: board("it was stopped on request"),
  brokeEngine: board("the engine stopped unexpectedly"),

  // The last action, named by what it does and what it was given, never by the engine's own tool name (CT09).
  actionRead: board("a read of {target}"),
  actionReadAny: board("a read"),
  actionSearch: board("a search for {target}"),
  actionSearchAny: board("a search"),
  actionPlan: board("an update of its plan"),
  actionChange: board("a step that may change something: {target}"),
  actionChangeAny: board("a step that may change something"),

  // What the agent reads when a cut-off turn carries on: the original, inside the Hub's words (CT03 CT04 CT11).
  agentCarryOn: board("This message was cut off before it was answered ({broke}). Check the current state before you repeat anything you may already have done. The message was:\n{text}"),

  // The settings of page 206 (CT02 CT05 CT17).
  settingCarryOnInARow: board("Carry on by itself, in a row"),
  settingCarryOnInARowAbout: board("How many times in a row a cut-off turn carries on by itself before the chat asks."),
  settingLookAgainEvery: board("Look again every, in seconds"),
  settingLookAgainEveryAbout: board("How often the Hub looks again at a turn whose end is not known."),

  // The Board's Status page (CT20).
  statusCutOffHeading: board("Replies that stopped halfway"),
  statusCutOffChat: board("{chat}: a reply stopped halfway. Its person decides in the chat whether it carries on."),
  statusCutOffNone: board("No reply that stopped halfway waits for its person."),
  buttonOpen: board("Open"),
} as const satisfies Record<string, Entry>;
