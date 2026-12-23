// The words of the designs under trial in the Mac app's temporary Design Options menu (MA10 X18): the menu's own and the
// sidebar's names in each structure. They go with the menu.

import { board, type Entry } from "./entry.ts";

export const MAC_DESIGN_LINES = {
  macDesignPresetRecommended: board("Recommended"),
  macDesignPresetToday: board("Today"),
  macDesignAsToday: board("Today"),

  macDesignSidebar: board("Sidebar and names"),
  macDesignChatSetup: board("Chat setup beside the chats"),
  macDesignChatsGroup: board("Everything about chats in one group"),
  macDesignInPlace: board("Each rule on the page of its thing"),
  macDesignOnePage: board("One page, and plainer names for the others"),

  // The pages' and groups' names in the structures under trial.
  macBackgroundTasks: board("Background tasks"),
  macSignInsAndKeys: board("Sign-ins and keys"),
  macAiPresets: board("AI presets"),
  macHubPrograms: board("Hub programs"),
  macThisApp: board("This app"),
  macGroupChatSetup: board("Chat setup"),
  macChatDefaults: board("Chat defaults"),
  macHouseholdRules: board("Household rules"),
  macCharts: board("Charts"),
  macHubProgramsRunning: board("Hub programs: running"),
  macStopProgramsAsk: board("Stop Hub on this Mac? Hub programs on this Mac will stay stopped until you start them again."),
} as const satisfies Record<string, Entry>;
