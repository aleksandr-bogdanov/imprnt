import { setupOf } from "../../chat/setup.ts";
import { findPreset, presetName, type Agents } from "../../engines/presets.ts";
import { when as heldUntil } from "../../logins/state.ts";
import type { Page } from "../html.ts";
import { GROUPS, STATES, groupOf, platformOf, type ChatListRow, type Held } from "../chats.ts";
import { ln, press, when } from "./kit.ts";
import type { ChatRow, ChatsView, Item, State } from "./types.ts";

// Chats as data (BD26 BD31 BD32 BD33 CH53 AM17): every chat with its state and what it runs on, in the page's groups,
// the archived ones apart with Reopen, from the rows the page draws.

/** A chat's state word and its kind, as the list's dot shows it. */
function rowState(c: ChatListRow): { key: Parameters<typeof ln>[1]; state: State } {
  const g = groupOf(c);
  if (g === "needs") return { key: c.gone_at ? "stateGone" : c.cut_off ? "stateCutOff" : "stateOutOfTouch", state: "bad" };
  if (g === "working") return { key: "stateAnswering", state: "on" };
  if (g === "paused") return { key: "statePaused", state: "idle" };
  if (g === "changing" && c.switching && c.state === "open") return { key: "stateSwitching", state: "on" };
  return { key: STATES[c.state] ?? "stateOpen", state: "idle" };
}

/** What a chat runs on: the setup's name, then only what differs from it (BD29). */
function runsOn(page: Page, a: Agents, c: ChatListRow): Pick<ChatRow, "runsOn" | "runsOnMore" | "switching"> {
  const to = c.switching ? findPreset(a, c.switching) : undefined;
  const switching = to ? { switching: ln(page, "chatsSwitchingTo", { setup: presetName(to) }) } : {};
  const s = setupOf(a, c);
  if (!s) return { runsOn: ln(page, "chatRunsOnNothing"), runsOnMore: [], ...switching };
  const model = c.ran_on ?? s.model;
  return {
    runsOn: presetName(s.base),
    runsOnMore: [
      ...(model !== s.base.model ? [ln(page, "chatsRunsOnModel", { model })] : []),
      ...(s.preset.effort !== s.base.effort ? [ln(page, "chatsRunsOnEffort", { effort: s.preset.effort === "default" ? ln(page, "chatEffortEngine") : s.preset.effort })] : []),
      ...(c.machine_kind === "added" ? [ln(page, "chatsRunsOnMachine", { machine: c.machine_name ?? c.machine })] : []),
    ],
    ...switching,
  };
}

export function chatRow(page: Page, a: Agents, c: ChatListRow): ChatRow {
  const s = rowState(c);
  const last = c.last_message_at ? when(page, new Date(c.last_message_at)) : null;
  return {
    id: `chat:${c.id}`, chat: Number(c.id), name: c.name, person: c.person_name, platform: platformOf(c), ...(c.server_name ? { server: c.server_name } : {}),
    state: { line: ln(page, s.key), state: s.state }, ...runsOn(page, a, c),
    last, lastLine: last ? last.line : ln(page, "chatsLastNone"),
    controls: c.state === "archived" ? [press("reopen", ln(page, "buttonReopen"), `/chats/${c.id}/reopen`)] : [],
  };
}

export function chatsView(page: Page, chats: (ChatListRow & { reconnect: boolean })[], a: Agents, held: Held[], zone: string): ChatsView {
  const base = {
    type: "chats" as const, path: "/chats", title: ln(page, "navChats"), zoneLine: ln(page, "timesAre", { zone: page.zone }), complete: true,
    columns: { chat: ln(page, "chatsColChat"), person: ln(page, "chatsColPerson"), state: ln(page, "chatsColState"), runsOn: ln(page, "chatsColRunsOn"), last: ln(page, "chatsColLast") },
  };
  if (!chats.length) return { ...base, empty: ln(page, "noChats"), held: [], gone: [], groups: [] };
  const heldItems: Item[] = held.map((m, i) => ({
    id: `held:${i}`, title: m.until === null ? ln(page, "boardMessageHeldUnknown", { from: m.from, chat: m.chat, plan: m.plan }) : ln(page, "boardMessageHeld", { from: m.from, chat: m.chat, plan: m.plan, time: heldUntil(m.until, zone) }),
    controls: [],
  }));
  const gone: Item[] = chats.filter((c) => c.reconnect).map((c) => ({
    id: `chat:${c.id}`, title: ln(page, "boardChannelGoneLead"), lines: [ln(page, "boardChannelGone", { chat: c.name })],
    controls: [press("reconnect", ln(page, "buttonReconnect"), `/chats/${c.id}/reconnect`)],
  }));
  const live = chats.filter((c) => c.state !== "archived");
  const groups = GROUPS.map(([g, key]) => ({ id: g, title: ln(page, key), rows: live.filter((c) => groupOf(c) === g).map((c) => chatRow(page, a, c)) })).filter((g) => g.rows.length);
  const archived = chats.filter((c) => c.state === "archived");
  return {
    ...base,
    // A list with a chat answering or switching reads itself again, so its state word follows it.
    ...(live.some((c) => groupOf(c) === "working" || c.switching) ? { refresh: 20 } : {}),
    held: heldItems, gone, groups,
    ...(archived.length ? { archived: { title: ln(page, "chatsArchived"), rows: archived.map((c) => chatRow(page, a, c)) } } : {}),
  };
}

