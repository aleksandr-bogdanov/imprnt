import type { SQL } from "bun";
import { dirname } from "node:path";
import type { ChatApp, Platform } from "../chat/app.ts";
import { blocked, send, storeAnswer, type ChatRow, type SendDeps } from "../chat/posts.ts";
import { homeAt, machineLogin } from "../home.ts";
import { thisMachine } from "../machines/joined.ts";
import { readSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { line, type Line } from "../text/catalog.ts";
import type { HubTool, McpContext } from "../mcp/server.ts";
import { showable, shownValue } from "./board.ts";
import { entries, namedBy, secretName } from "./list.ts";
import { readValue } from "./store.ts";

// A value asked for in a chat (SE13 SE08): the agent's one tool names a secret of the list, and the Hub posts, from its
// own code, "{secret}:" with a Show button and no refusal or warning; a press by any of the household's people edits
// that line to show the value. The model never gets the value, and no tool sets, lists or removes a secret. The line
// shown stays in the chat's stored history and backup (SE13 SE17), the explicit exception to SE04.

export const SECRET_TOOL: HubTool = {
  name: "hub_secret",
  description: line("mcpSecretAbout"),
  inputSchema: { type: "object", properties: { show: { type: "string", description: line("mcpSecretShow") } }, required: ["show"], additionalProperties: false },
};

const text = (t: Line, isError = false) => ({ content: [{ type: "text", text: t }], isError });

/** The tool: a Show button for one listed secret in the chat this server serves, and words that hold no value. */
export async function secretTool(ctx: McpContext | undefined, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!ctx || ctx.chat === null) return text(line("mcpSecretNoChat"), true);
  const words = typeof args.show === "string" ? args.show : "";
  const sql = connect(ctx.home, machineLogin(thisMachine(ctx.home)), undefined, 1);
  try {
    const main = (await sql`select machine from machines where kind = 'main' limit 1` as { machine: string }[])[0]?.machine ?? thisMachine(ctx.home);
    const found = namedBy(await entries(sql, ctx.home, readSettings(ctx.home.settings), main), words);
    if (!found || !showable(found.name)) return text(line("mcpSecretUnknown", { secret: words }), true);
    await sql`insert into secret_shows (chat, name, asked_at) values (${ctx.chat}, ${found.name}, ${(ctx.clock ?? { now: () => new Date() }).now()})`;
    return text(line("mcpSecretPosted", { secret: found.what }));
  } finally { await sql.close().catch(() => {}); }
}

/**
 * A press on Show: any of the household's people may press it, on the line in its own chat, and that line shows the
 * value at its next edit (SE13). The pressed line's id is kept first, if its post's own answer was lost, so the value
 * goes only into that line, which intake knows, and never into a new one (SE04).
 */
export async function pressShow(sql: SQL, id: number, person: number, press: { place: string; message: string }): Promise<void> {
  await sql`update secret_shows s set state = 'shown', by_person = ${person}, platform_id = coalesce(s.platform_id, ${press.message})
            from chats c where s.id = ${id} and s.state = 'asked' and c.id = s.chat and c.place = ${press.place}`;
}

export interface ShowDeps extends SendDeps { sql: SQL; apps: Partial<Record<Platform, ChatApp>> }

/** The chats with a Show line to post or to edit. */
export async function chatsWithShows(sql: SQL): Promise<number[]> {
  return (await sql`select distinct chat from secret_shows where shown is distinct from state order by chat` as { chat: number }[]).map((r) => Number(r.chat));
}

interface ShowRow { id: number; chat: number; name: string; state: "asked" | "shown"; platform_id: string | null; shown: string | null; tries: number; next_try_at: Date | null }

/**
 * Posts each new Show line of a chat, and edits each one pressed so it shows the value, read from the main machine's
 * store at that moment and kept in the chat's history before the edit (SE13 SE17).
 */
export async function keepShows(deps: ShowDeps, chatId: number): Promise<void> {
  const { sql, clock } = deps;
  const chat = (await sql`select * from chats where id = ${chatId}` as ChatRow[])[0];
  const app = chat && deps.apps[chat.platform];
  if (!chat || !app || !chat.place || chat.gone_at || (await blocked(sql, chat.platform, chat.place))) return;
  const place = chat.place;
  const home = homeAt(dirname(deps.settingsFile));
  for (const r of await sql`select * from secret_shows where chat = ${chatId} and shown is distinct from state order by id` as ShowRow[]) {
    if (r.next_try_at && new Date(r.next_try_at) > clock.now()) continue;
    // A value is shown only by editing its own line, never in a post of its own.
    if (r.state === "shown" && !r.platform_id) continue;
    const secret = secretName(r.name);
    const raw = r.state === "shown" ? readValue(home, r.name) : null;
    const value = raw === null ? null : shownValue(r.name, raw);
    let words = r.state === "asked" ? line("secretAsked", { secret })
      : value === null ? line("secretCannotShow", { secret }) : line("secretShown", { secret, value });
    if (r.state === "shown") words = await sql.begin(async (tx) => {
      const current = (await tx`select post from secret_shows where id = ${r.id} for update`)[0];
      if (current.post !== null) return (await tx`select text from posts where id = ${current.post}`)[0].text;
      // This row is an edit owned by keepShows, never a new message for the ordinary post queue.
      const post = await storeAnswer(tx as unknown as SQL, chat, null, words, Number.MAX_SAFE_INTEGER, clock.now(), "secretShown");
      await tx`update posts set platform_id = ${r.platform_id} where id = ${post}`;
      await tx`update secret_shows set post = ${post} where id = ${r.id}`;
      return words;
    });
    const opts = { buttons: r.state === "asked" ? [{ id: `secret:${r.id}`, label: line("buttonShow"), kind: "plain" as const }] : [] };
    await send(deps, chat, Number(r.tries), () => (r.platform_id ? app.edit(place, r.platform_id, words, opts) : app.post(place, words, opts)), async (s) => {
      if (s.ok) await sql.begin(async (tx) => {
        await tx`update secret_shows set platform_id = ${s.id}, shown = ${r.state}, tries = 0, next_try_at = null where id = ${r.id}`;
        await tx`update posts set delivered_at = ${s.at} where id = (select post from secret_shows where id = ${r.id})`;
      });
      else await sql`update secret_shows set tries = ${s.tries}, next_try_at = ${s.next} where id = ${r.id}`;
    }, !r.platform_id);
  }
}
