// The hand-reviewed unit of every core rule: the build unit whose tests cover it. `tools/rule-index.ts` merges this into
// `specs/rules.json`; edit units and manual reasons here, never in the JSON, which is generated.
//
// A rule goes to the earliest unit in which everything its test needs exists. Rules about wording an agent reads are tested
// against the shipped text in the unit that ships it: the Vault Brief and core's part of the rules (unit 2), the harvest's
// steps (unit 6), the tool descriptions and the text catalog (unit 8). Rules of page 000 that name the hub, the Board or a
// chat line are "hub". X21 is covered by the privacy guard under guards/, which tools/coverage.ts runs with src/.
// Rules stated only under "With the hub" need no entry: the index makes them "hub" by itself, until a Hub unit's brief
// names them. A Hub page's rules take the unit HUB_PAGES gives their page or section, unless UNITS names the ID.

/** The Hub's build units, in build order (the orchestrator's plan); 216 and 220 are "later". */
export const HUB_UNITS = ["H1", "H2", "H3", "H4", "H5", "H5b", "H5c", "H6", "H7", "H8", "H8b", "H9", "H9b", "H10", "H11", "H11b", "H11c", "H12", "H13", "H14", "H15", "H16", "H17", "H18"] as const;
export type HubUnit = (typeof HUB_UNITS)[number];

export interface UnitMapping {
  unit: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | HubUnit | "hub" | "later";
  test?: "auto" | "manual";
  reason?: string;
}

const u = (unit: UnitMapping["unit"]): UnitMapping => ({ unit });
const manual = (unit: UnitMapping["unit"], reason: string): UnitMapping => ({ unit, test: "manual", reason });

export const UNITS: Record<string, UnitMapping> = {
  // 000 Everywhere
  X01: u(1), X02: u(1), X03: u("H1"), X04: u(1), X05: u(8), X06: u("H1"), X07: u(8), X08: u("H13"), X09: u(1),
  X10: u(4), X11: u(4), X12: u(8), X13: u("H2"), X14: u("H3"), X15: u("H3"), X16: u("H1"), X17: u(4), X18: u(8),
  X19: u("H1"), X20: u("H1"),
  X21: u(1),
  X22: u(8), X24: u("H4"), X25: u("H12"), X26: u("H3"), X27: u("H1"),
  X28: manual(1, "a rule about how the spec pages are written; no code behaves by it"),
  X29: u("H1"), X30: u("H1"), X31: u(1), X32: u("H14"), X33: u(8), X34: manual("H3", "needs the throwaway Discord server and Telegram bot; the orchestrator runs it at the end of each unit that shows on them"), X35: u("H3"), X36: u("H11c"),
  X37: u(1), X38: u(2), X39: u(4), X40: u("H3"), X41: u(1), X42: u("H12"), X43: u("H8b"),

  // 218 and 223: what the Mac app's first version leaves for later.
  BD66: u("later"), MA09: u("later"), MA15: u("later"), MA22: u("later"), MA23: u("later"), MA25: u("later"),

  // 224: sending a mail, its last build step.
  ML35: u("later"), ML36: u("later"), ML37: u("later"), ML38: u("later"), ML39: u("later"),

  // 100 Set up a vault
  SU01: u(8), SU02: u(8), SU03: u(1), SU04: u(1), SU05: u(8), SU07: u(1), SU08: u(1), SU09: u(8), SU10: u(1), SU11: u(1),
  SU13: u(1), SU15: u(1), SU16: u(8), SU17: u(8), SU19: u(8), SU20: u(8), SU21: u(8), SU24: u(1), SU25: u(8),
  SU26: u(1),

  // 101 Save a note
  IG01: u(8), IG02: u(4), IG03: u(4), IG04: u(4), IG05: u(4), IG06: u(4), IG07: u(4), IG08: u(2), IG09: u(4), IG10: u(4),
  IG11: u(2), IG15: u(4), IG16: u(2), IG17: u(2), IG18: u(2), IG19: u(2), IG20: u(4),
  IG23: u(4), IG24: u(2), IG25: u(7), IG26: u(4), IG27: u(1), IG28: u(4), IG29: u(5), IG30: u(1), IG31: u(4), IG32: u(3),
  IG34: u(1), IG35: u(7), IG36: u(4), IG37: u(4), IG38: u(8), IG39: u(4), IG40: u(4), IG41: u(4), IG42: u("later"),
  IG43: u(4), IG45: u(4), IG46: u(4), IG48: u(4), IG49: u(5), IG50: u(3),

  // 102 Find a note
  RC01: u(8), RC02: u(8), RC03: u(3), RC05: u(3), RC06: u(3), RC07: u(3), RC08: u(3), RC09: u(3), RC10: u(3), RC11: u(3),
  RC12: u(3), RC13: u(3), RC14: u(3), RC15: u(3), RC16: u(3), RC17: u(3), RC18: u(3), RC19: u(3), RC20: u(3), RC21: u(8),
  RC24: u(3), RC25: u(3),

  // 103 Vault Check
  VC01: u(8), VC02: u(2), VC03: u(2), VC04: u(8), VC05: u(2), VC07: u(8), VC09: u(6), VC10: u(2), VC11: u(2), VC12: u(2),
  VC15: u(2), VC16: u(2), VC17: u(2), VC18: u(2), VC19: u(2), VC20: u(2), VC21: u(2), VC23: u(8), VC24: u(2), VC26: u(7),
  VC31: u(2), VC32: u(2), VC33: u(2), VC35: u(2), VC36: u(2), VC37: u(2), VC39: u(2), VC40: u(2),
  VC42: u(2), VC43: u(2), VC44: u(2),

  // 104 Harvest
  HV07: u(6), HV08: u(6),
  HV09: manual(6, "about the engine that runs the harvester: core gives the session no tool limits to test"),
  HV10: u(6), HV11: u(6), HV12: u(6), HV13: u(6), HV14: u(6), HV17: u(6), HV19: u(6), HV20: u(6), HV21: u(6), HV22: u(6),
  HV33: u(6), HV34: u(6), HV35: u(6), HV37: u(6), HV38: u(6),

  // 106 Documents
  DC01: u(5), DC02: u(5), DC03: u(5), DC07: u(5), DC08: u(5), DC09: u(5), DC10: u(5), DC11: u(5), DC12: u(5), DC13: u(5),
  DC14: u(5), DC16: u(5), DC19: u(5), DC20: u(5), DC21: u(5), DC22: u(7), DC24: u(5), DC26: u(1), DC27: u(1), DC28: u(1),

  // 107 Rules the agent reads
  RL01: u(2), RL02: u(8), RL03: u(2), RL05: u(2), RL07: u(6), RL08: u(6), RL09: u(2), RL10: u(2), RL11: u(2),
  RL12: u(2), RL13: u(2), RL14: u(2), RL15: u(2), RL16: u(2), RL17: u(2), RL18: u(2), RL19: u(2),
  RL25: manual(2, "a statement that rules alone protect nothing; each protection is tested under its own rule ID"),
  RL26: u(7),
  RL27: u(4), RL28: u(2),
  RL29: u(2),
  RL30: u(4),

  // 109 Vault Maintenance
  VU01: u(7), VU02: u(8), VU03: u(7), VU04: u(7), VU05: u(7),
  VU06: manual(7, "about when an agent starts a run and asks the person first; core starts one only when its function is called and has nothing that runs by itself, which no test can observe"),
  VU09: u(7), VU10: u(7), VU12: u(7),
  VU13: u(7), VU17: u(7), VU19: u(7), VU21: u(7), VU22: u(7), VU23: u(7), VU24: u(7),
  VU26: u(7), VU27: u(7), VU29: u(7), VU30: u(7), VU35: u(7), VU36: u("later"), VU37: u(7), VU39: u(7),
  VU41: u(7), VU43: u(7), VU49: u(7), VU50: u(7),

  // 200 Install the Hub: single rules that need a later unit than their section (the people and their vaults need a chat app)
  IH16: u("H2"), IH15: u("H3"), IH26: u("H3"), IH27: u("H3"), IH28: u("H3"),
  // A copy of every vault on a machine comes with added machines and the sync
  IH06: u("H11"),
  // 201 A message: rules shown on the status card, which page 202 and H4 own
  MS07: u("H4"), MS13: u("H4"), MS14: u("H4"), MS15: u("H4"), MS16: u("H4"), MS17: u("H4"), MS24: u("H4"), MS32: u("H4"),
  // 201 A message: a turn held by a refused login or a used-up plan needs logins and plan windows
  MS25: u("H8"), LG38: u("H8b"), LG41: u("H8b"),
  // 207 Engines and presets: rules that need chats, posting or plans
  EN09: u("H5"), EN12: u("H5"), EN15: u("H5"), EN17: u("H5"), EN22: u("H5"), EN16: u("H3"), EN20: u("H3"), EN28: u("H3"), EN32: u("H8"), EN33: u("H5b"),
  // A worker started from a report is one hop of the agent-message chain, which H9b builds.
  WK29: u("H9b"),
  // 213 Vault sync: how long the files reference keeps an older version becomes a Board setting, not built yet
  SY27: u("later"),
  // 218 The Board: a chat called by its name needs chats
  BD32: u("H5"),
  // 219 Secrets: a principle the page marks as such
  SE11: manual("H15", "a principle: what the Hub hands out is not a lock, and nothing hides a machine's files from the household's agents, so no code behaves by it"),
};

/** The unit of each Hub page's rules: the page's, or its section's where one page spans units. */
export const HUB_PAGES: Record<string, { unit: UnitMapping["unit"]; sections?: Record<string, UnitMapping["unit"]> }> = {
  "200-install-hub.md": { unit: "H1", sections: {
    "How do I add or retire a machine?": "H11",
    "How do I update the Hub, and what does an update keep?": "H11",
  } },
  "201-message.md": { unit: "H3" },
  "202-progress.md": { unit: "H4" },
  "203-voice-photos.md": { unit: "H7" },
  "204-chats.md": { unit: "H5" },
  // Slots are their own unit after chats and after kept-running agents (H5b): they count the agents H5b keeps running.
  "205-slots.md": { unit: "H5c", sections: { "Which chats stay running?": "H5b" } },
  "206-cut-off-turn.md": { unit: "H6" },
  "207-engines-and-presets.md": { unit: "H2" },
  // Tool logins are their own unit after plan logins: the Hub keeps each person's sign-in to a tool and hands it only to
  // that person's turns, which is a second subsystem beside reading plans and logging machines in.
  "208-logins-and-usage.md": { unit: "H8", sections: {
    "How does a chat sign in to a tool?": "H8b",
    "What if a tool login breaks?": "H8b",
  } },
  "209-workers.md": { unit: "H9" },
  "210-councils.md": { unit: "H10" },
  "211-agent-messages.md": { unit: "H9b" },
  "212-approve.md": { unit: "H4" },
  // Machines (H11), the vault sync between them (H11b) and the shared zone (H11c) are three units: together they are over 70 rules.
  "213-vault-sync.md": { unit: "H11b" },
  "214-backup.md": { unit: "H12" },
  "215-self-repair.md": { unit: "H13" },
  "216-watchers.md": { unit: "later" },
  "217-grafana.md": { unit: "H13" },
  "218-the-board.md": { unit: "H1", sections: {
    "What do Chats and a chat's page show?": "H5",
    "What works without the chat's agent?": "H5",
    "What does Settings show?": "H11",
    // The API is built with the Mac app that reads through it.
    "What does the API give a program?": "H16",
  } },
  "219-secrets.md": { unit: "H15" },
  "220-move-a-chat.md": { unit: "later" },
  "221-shared-zone.md": { unit: "H11c" },
  "222-instructions.md": { unit: "H14" },
  "223-mac-app.md": { unit: "H16" },
  "224-mail.md": { unit: "H17" },
  "225-plugins.md": { unit: "H18" },
  "226-reminders.md": { unit: "H18" },
};
