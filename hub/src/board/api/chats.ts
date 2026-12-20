import { engineName, setupOf } from "../../chat/setup.ts";
import { findPreset, presetName, type Agents } from "../../engines/presets.ts";
import { when as heldUntil } from "../../logins/state.ts";
import type { Page } from "../html.ts";
import { GROUPS, groupOf, heldFor, platformOf, statusLine, chatStatuses, type ChatListRow, type Held } from "../chats.ts";
import { ln, press, when } from "./kit.ts";
import type { ChatRow, ChatsView, Item } from "./types.ts";

// Chats as data (BD26 BD31 BD32 BD33 BD69 BD70 CH53 AM17): every chat with its state and what it runs on, in the page's
// groups, the archived ones apart with Reopen, and every chat once more as values a program groups and sorts itself.

/** What a chat runs on: the setup's name, then only what differs from it (BD29). */
function runsOn(page: Page, a: Agents, c: ChatListRow): Pick<ChatRow, "runsOn" | "runsOnMore" | "switching" | "engine" | "model" | "preset" | "effort" | "machine"> {
  const to = c.switching ? findPreset(a, c.switching) : undefined;
  const switching = to ? { switching: ln(page, "chatsSwitchingTo", { setup: presetName(to) }) } : {};
  const machine = c.machine_name ?? c.machine;
  const s = setupOf(a, c);
  if (!s) return { runsOn: ln(page, "chatRunsOnNothing"), runsOnMore: [], ...switching, engine: "", model: "", preset: "", machine };
  const model = c.ran_on ?? s.model;
  const effort = s.preset.effort !== s.base.effort ? (s.preset.effort === "default" ? ln(page, "chatEffortEngine") : s.preset.effort) : undefined;
  return {
    runsOn: presetName(s.base),
    runsOnMore: [
      ...(model !== s.base.model ? [ln(page, "chatsRunsOnModel", { model })] : []),
      ...(effort !== undefined ? [ln(page, "chatsRunsOnEffort", { effort })] : []),
      ...(c.machine_kind === "added" ? [ln(page, "chatsRunsOnMachine", { machine })] : []),
    ],
    ...switching,
    engine: engineName(s.preset.engine), model, preset: presetName(s.base), ...(effort !== undefined ? { effort } : {}), machine,
  };
}

/** A chat as a row: its state in the list's words, and the Board's presses for it: Stop while a turn runs, Reopen, and Reconnect where only the Board can (BD59 CH53). */
export function chatRow(page: Page, a: Agents, c: ChatListRow & { reconnect?: boolean }, held: Held[] = [], zone = page.zone): ChatRow {
  const holds = heldFor(held);
  const s = statusLine(c, holds, zone);
  const last = c.last_message_at ? when(page, new Date(c.last_message_at)) : null;
  const began = (at: Date | null | undefined) => at ? { since: new Date(at).toISOString() } : {};
  const since = (kind: string) => kind === "answering" ? began(c.answering_since) : kind === "switching" ? began(c.switching_since) : {};
  const heldLines = held.filter((m) => m.chatId === Number(c.id)).map((m) => m.until === null
    ? ln(page, "boardMessageHeldUnknown", { from: m.from, chat: m.chat, plan: m.plan })
    : ln(page, "boardMessageHeld", { from: m.from, chat: m.chat, plan: m.plan, time: heldUntil(m.until, zone) }));
  return {
    id: `chat:${c.id}`, chat: Number(c.id), name: c.name, person: c.person_name, platform: platformOf(c), ...(c.server_name ? { server: c.server_name } : {}),
    state: { line: s.line, state: s.state }, ...runsOn(page, a, c),
    last, lastLine: last ? last.line : ln(page, "chatsLastNone"),
    controls: [
      // A running turn's Stop, the chat page's same press (BD59).
      ...(c.answering_since ? [press("stop", ln(page, "chatStop"), `/chats/${c.id}/stop`)] : []),
      ...(c.state === "archived" ? [press("reopen", ln(page, "buttonReopen"), `/chats/${c.id}/reopen`)] : []),
      ...(c.reconnect ? [press("reconnect", ln(page, "buttonReconnect"), `/chats/${c.id}/reconnect`)] : []),
    ],
    personId: Number(c.person), channel: c.platform === "discord" ? "discord" : "telegram", archived: c.state === "archived",
    ...(s.status ? { status: { kind: s.status.kind, line: s.line, state: s.state, ...(s.status.kind === "held" ? { lines: heldLines } : {}), ...since(s.status.kind) } } : {}),
    cost: { amount: c.cost?.sum ?? null, plan: !!c.cost?.plan },
  };
}

export function chatsView(page: Page, chats: (ChatListRow & { reconnect: boolean })[], a: Agents, held: Held[], zone: string, people: { id: number; name: string }[]): ChatsView {
  const base = {
    type: "chats" as const, path: "/chats", title: ln(page, "navChats"), zoneLine: ln(page, "timesAre", { zone: page.zone }), complete: true,
    columns: { chat: ln(page, "chatsColChat"), person: ln(page, "chatsColPerson"), state: ln(page, "chatsColState"), runsOn: ln(page, "chatsColRunsOn"), last: ln(page, "chatsColLast") },
    people,
  };
  if (!chats.length) return { ...base, empty: ln(page, "noChats"), held: [], gone: [], groups: [], rows: [] };
  const heldItems: Item[] = held.map((m, i) => ({
    id: `held:${i}`, title: m.until === null ? ln(page, "boardMessageHeldUnknown", { from: m.from, chat: m.chat, plan: m.plan }) : ln(page, "boardMessageHeld", { from: m.from, chat: m.chat, plan: m.plan, time: heldUntil(m.until, zone) }),
    controls: [],
  }));
  const gone: Item[] = chats.filter((c) => c.reconnect).map((c) => ({
    id: `gone:${c.id}`, title: ln(page, "boardChannelGoneLead"), lines: [ln(page, "boardChannelGone", { chat: c.name })],
    controls: [press("reconnect", ln(page, "buttonReconnect"), `/chats/${c.id}/reconnect`)],
  }));
  const rows = new Map(chats.map((c) => [c, chatRow(page, a, c, held, zone)]));
  const row = (c: ChatListRow & { reconnect: boolean }) => rows.get(c)!;
  const live = chats.filter((c) => c.state !== "archived");
  const groups = GROUPS.map(([g, key]) => ({ id: g, title: ln(page, key), rows: live.filter((c) => groupOf(c) === g).map(row) })).filter((g) => g.rows.length);
  const archived = chats.filter((c) => c.state === "archived");
  return {
    ...base,
    // A list with a chat busy reads itself again, so its state word follows it.
    ...(chats.some((c) => chatStatuses(c).some((s) => s.state === "on")) ? { refresh: 20 } : {}),
    held: heldItems, gone, groups,
    ...(archived.length ? { archived: { title: ln(page, "chatsArchived"), rows: archived.map(row) } } : {}),
    rows: [...rows.values()],
  };
}
