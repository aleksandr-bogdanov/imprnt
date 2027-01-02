// The one door between the Hub and its plugins (PG01): everything a plugin may import, as `imprnt-hub/plugin`. Its own
// parts come first, then the pieces of the Hub that a plugin with more to do is built from.

export type * from "./plugins/plugin.ts";
export { addressOf, buttons, holdsOutside, marked, rewrite, saidOnce, say, sendFile, stillWaiting, storeFile, takeAway, tellAgent, type AskButton } from "./plugins/talk.ts";
export { toolAccess } from "./plugins/access.ts";
export { askModel, modelFor, type NoAnswer } from "./plugins/model.ts";
export { dataFolder, dropSecret, keepSecret, readSecret, settingsOf } from "./plugins/store.ts";

export { dayIn } from "./backup/copy.ts";
export { ln, press } from "./board/api/parts.ts";
export type { Form, Input, Item } from "./board/api/types.ts";
export { esc, t, time, type Page } from "./board/html.ts";
export { bunScript } from "./bun-run.ts";
export { HUB_LINES, LIMITS, type ChatApp, type Platform } from "./chat/app.ts";
export { turnIn } from "./chat/asker.ts";
export { STEPS } from "./chat/lifecycle.ts";
export { freeName, householdName, nameKey } from "./chat/names.ts";
export { entryChat, inQuiet, listed, toGeneral, type ChatRow } from "./chat/posts.ts";
export { ask, correct, QUESTION_LIFE_MS, QuestionRefused, registerKind, type Choice, type KindDeps, type QuestionRow, type Subject } from "./chat/questions.ts";
export { personServer } from "./chat/servers.ts";
export { splitAnswer } from "./chat/split.ts";
export { shownTime } from "./chat/turns.ts";
export { systemClock, type Clock } from "./clock.ts";
export { timeOn } from "./daily.ts";
export type { TurnDeps } from "./engines/driver.ts";
export { findPreset, presetFor, presetId, presetName } from "./engines/presets.ts";
export { machineLogin, type Home } from "./home.ts";
export type { Log } from "./log.ts";
export { when, type Admitted } from "./logins/state.ts";
export { thisMachine } from "./machines/joined.ts";
export type { HubTool, McpContext } from "./mcp/server.ts";
export { readSettings } from "./settings/settings.ts";
export { connect } from "./store/postgres.ts";
export { settleWarnings, warningKey, type Finding, type Said } from "./store/store.ts";
export { line, type Line, type LineKey } from "./text/catalog.ts";
export { board, type Entry } from "./text/entry.ts";
export { said } from "./text/said.ts";
export { namedFile } from "./voice/send.ts";
