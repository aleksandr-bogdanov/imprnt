// Page 223's lines: the Mac app's own words, part of the one text catalog (X18). The app's build turns them into its
// Lines.swift (hub/mac/scripts/lines.ts), so the app writes no word of its own (MA10). The Board's lines reach the app
// already worded, in the API's answers.

import { board, cli, type Entry } from "./entry.ts";

export const MAC_LINES = {
  // Finding the Board and why it does not answer (MA05 MA07).
  macNoBoard: board("No Board answered on this Mac or on Tailscale. Type the Board's address, as you open it in a browser."),
  macPickBoard: board("Pick the Board to use: {machines}"),
  macNotABoard: board("{address} answers, but not as an imprnt Board."),
  macUnreachable: board("Cannot reach the Board at {address}: {reason}."),
  macOlderBoard: board("The Board at {address} is older than this app. Update the Hub with **Update all machines** on the Board."),
  macAsOf: board("As of {time}"),
  macLooking: board("Looking for the Board on this Mac and on Tailscale."),
  macFindBoard: board("Find the Board"),
  macUseAddress: board("Use"),
  macBoardAddress: board("Board address"),

  // The menu bar item and its menu (MA08), and the window's name (MA09). The menu's Settings item is the system's own.
  macAppName: board("imprnt Hub"),
  macHubControl: board("Hub Control"),
  macFine: board("Nothing needs you. Checked {time}"),
  macNeedsYouOne: board("1 thing needs you"),
  macNeedsYou: board("{n} things need you"),
  macCannotReach: board("Cannot reach the Board"),
  macShowInHubControl: board("Show in Hub Control"),
  macOpenHubControl: board("Open Hub Control"),
  macOpenInBrowser: board("Open in Browser"),
  macQuit: board("Quit imprnt Hub"),

  // The window (MA11 MA12 MA14 MA24 MA26 MA27 MA28).
  macOpensInBrowser: board("Opens in the browser"),
  macNotSaved: board("Not saved yet"),
  macTimesAre: board("Times are {zone}"),
  macPressNoAnswer: board("No answer from the Board. The press may have been done: Refresh to see."),
  macRefresh: board("Refresh"),
  macGoBack: board("Back"),
  macCopy: board("Copy"),
  macCancel: board("Cancel"),
  macDetails: board("Details"),
  macOlder: board("Older"),
  macNewest: board("Newest"),
  macBoardPages: board("Board"),

  // Notifications (MA16 MA19).
  macNotificationsOff: board("Notifications are off for this app. Turn them on in System Settings to hear about warnings."),
  macCutOffNotified: board("{chat}: a turn was cut off and waits for {person}'s answer."),
  macGoneTenMinutes: board("The Board has not answered for 10 minutes."),
  macBoardBack: board("The Board answers again."),
  macNotifications: board("Notifications"),
  macNotifyWarnings: board("Notify warnings"),
  macNotifyQuestions: board("Notify questions"),
  macNotifyReach: board("Notify Board reachability"),

  // This Mac (MA20 MA21).
  macThisMac: board("This Mac"),
  macLogs: board("Logs"),
  macMainMachine: board("This Mac is the main machine."),
  macAddedMachine: board("This Mac is an added machine."),
  macNoHub: board("The Hub is not installed on this Mac."),
  macStartHub: board("Start the Hub here"),
  macStopHub: board("Stop the Hub here"),
  macRestart: board("Restart"),
  macProgramRunning: board("{program}: running"),
  macProgramStopped: board("{program}: stopped"),
  macHelperNeedsAdmin: board("Not done: the Hub's helper on this Mac needs an administrator. Run the Hub's install on this Mac again."),
  macPartDatabase: board("Database"),
  macPartBoard: board("Board"),
  macPartChats: board("Chats"),
  macPartRepair: board("Self-repair"),
  macPause: board("Pause"),
  macFollow: board("Follow"),
  macFind: board("Find"),
  macOpenInConsole: board("Open in Console"),
  macNoLogLines: board("This log has no lines yet."),
  macPrograms: board("Hub programs"),
  macStopAsk: board("Stop the Hub here? Its programs on this Mac stay stopped until you start them again."),
  macNotRunning: board("Not done: {program} is not running. Start the Hub here first."),
  macServicesFailed: board("The Hub on this Mac did not answer: {reason}"),
  macServicesSilent: board("The Hub on this Mac did not answer within three minutes."),
  macOtherBoard: board("Not sent: this notification came from the Board at {address}, and the app now uses another Board."),

  // The CLI's answer the app reads (MA20): a part that is not one of this machine's.
  macNotAPart: cli("services: {part} is not a part of this machine. Use one of: {parts}."),
} as const satisfies Record<string, Entry>;
