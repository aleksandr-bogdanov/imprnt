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
  statusHistoryRepeated: board("{line} ({n} times)"),
  statusHistoryMore: board("{n} more entries"),
  statusHistoryMoreOne: board("1 more entry"),
  statusUsageMore: board("{n} more days"),
  statusUsageMoreOne: board("1 more day"),
};
