import { board } from "./entry.ts";

// The catalog's lines of the Board's Status page, its providers and machines, as the redesign draws them: part of the one text catalog, which spreads
// them into its own (X18).

export const BOARD_STATUS_LINES = {
  statusUnitSeconds: board("seconds"),
  statusUnitChats: board("chats"),
  statusUnitMegabytes: board("MB"),
  statusTemperatureValue: board("{degrees} degrees C"),
  statusCostMoreNone: board("{n} more chats have no price recorded"),
  statusCostMoreNoneOne: board("1 more chat has no price recorded"),
  statusProviderMoreIdle: board("{n} more chats used no tokens"),
  statusProviderMoreIdleOne: board("1 more chat used no tokens"),
  statusRepairWorked: board("{problem}, repaired: {repair}."),
  statusHistoryTimes: board("({n} times)"),
  statusHistoryMore: board("{n} more entries"),
  statusHistoryMoreOne: board("1 more entry"),
  statusUsageMore: board("{n} more days"),
  statusUsageMoreOne: board("1 more day"),
  // What a press on Status did, said at the foot of the screen.
  statusSyncAsked: board("Every machine was asked to sync its vaults now."),
  statusSeenDone: board("Marked seen. It stays in the history below."),
  statusSeenAlready: board("That warning was already cleared."),
  statusSlotsUsed: board("{machine} now runs at most {fits} chats at once."),
  statusSendAgainSaved: board("{machine}: a message its agent never received is sent again after {seconds} seconds."),
  statusToolKeyEmpty: board("the key field is empty"),
  // Warnings: their order, their presses and their todos as Status words them.
  statusWarningsInfo: board("{n} more warnings for your information, nothing to do"),
  statusWarningsInfoOne: board("1 more warning for your information, nothing to do"),
  statusBackupRetryTodo: board("Press Retry, or wait for the next copy, which tries again by itself."),
  statusBackupRetryThere: board("Press Retry on the Backup page, or wait for the next copy, which tries again by itself."),
  statusBackupFailedOnce: board("{machine} · {action}: {line} (failed once, at {time})"),
  statusBackupFailedOnceShort: board("{machine} · {action}: {line} (failed once)"),
  statusBackupFailedShort: board("{machine} · {action}: {line} (failed {n} times)"),
  statusLoginTodo: board("Press Log in to sign in again on {machine}."),
  statusProgramTodo: board("Install {program} {minimum} or newer on {machine}, then press Check again."),
  statusRestWhileChecking: board("These wait until the check ends."),
  // Machines: what a value means beside it.
  statusNearlyFull: board("nearly full"),
  statusHot: board("hot"),
  statusOffline: board("offline"),
  statusLoadHint: board("Load above the number of processor cores means programs queue."),
  statusSendAgainHint: board("When an agent on this machine never received a message, the Hub sends it again after this long."),
  // History: what happened to a warning, as a small word before it.
  statusKindWarning: board("Warning:"),
  statusKindCleared: board("Cleared:"),
  statusKindSeen: board("Marked seen:"),
  // Cost: the period's whole, and what a plan's price means.
  statusCostTotal: board("{amount} dollars spent, {plan} dollars at API prices"),
  statusCostTotalKeys: board("{amount} dollars spent"),
  statusCostTotalPlans: board("{plan} dollars at API prices"),
  statusCostUnderCent: board("under 0.01 dollars"),
  statusCostUnderCentApi: board("under 0.01 dollars at API prices"),
  statusCostAbout: board("Chats on a plan show what the same use would cost at API prices. The plan's own price does not change with use."),
  // Providers: a card's own words.
  statusQuotaWho: board("{person}'s own login"),
  statusPlanNotice: board("{percent}% used: proactive work is paused, and people's messages still go first."),
  statusProviderOpenai: board("OpenAI"),
  statusProviderOpenrouter: board("OpenRouter"),
  statusToolNever: board("not logged in yet"),
};
