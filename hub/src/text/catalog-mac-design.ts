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
  macDesignOnePage: board("One page, new name and place"),

  macDesignMarking: board("Advanced settings"),
  macDesignQuiet: board("Names in grey"),
  macDesignCaption: board("A small heading before them"),
  macDesignSymbol: board("A small symbol after the name"),
  macDesignFoot: board("Gathered at the foot of the page"),
  macDesignFold: board("Folded away in each section"),

  macDesignExplaining: board("Explanations"),
  macDesignIntros: board("A sentence or two under each heading"),
  macDesignLines: board("Under each heading and the unclear settings"),
  macDesignHelpButton: board("A help button on each section"),

  macDesignList: board("Settings shown"),
  macDesignEverything: board("Everything (today)"),
  macDesignLean: board("Lean: only what a person needs to decide"),

  // The pages' and groups' names in the structures under trial.
  macBackgroundTasks: board("Background tasks"),
  macSignInsAndKeys: board("Sign-ins and keys"),
  macAiPresets: board("AI presets"),
  macHubPrograms: board("Hub programs"),
  macThisApp: board("This app"),
  macGroupChatSetup: board("Chat setup"),
  macGroupHousehold: board("Household"),
  macChatDefaults: board("Chat defaults"),
  macHouseholdRules: board("Household rules"),
  macHouseholdDefaults: board("Household defaults"),
  macCharts: board("Charts"),
  macHubProgramsRunning: board("Hub programs: running"),
  macStopProgramsAsk: board("Stop Hub on this Mac? Hub programs on this Mac will stay stopped until you start them again."),
  macChatsCanSetOwn: board("A chat can set its own on its page."),
  macSameForEveryChat: board("The same for every chat."),
  macAdvanced: board("Advanced"),
} as const satisfies Record<string, Entry>;
