import type { SQL } from "bun";
import { voicePaths } from "../voice/media.ts";
import { eraseChat } from "./lifecycle.ts";
import { sessionsOf } from "./sessions.ts";
import type { ChatRow } from "./posts.ts";

/**
 * A deleted chat's rows erased and its identity kept (CH26), with what went besides the rows, every engine session its
 * delete erased and its voice notes, so a restored copy older than the delete loses them again (BK17). A Discord
 * channel Discord refused to delete is kept with it too, so no channel read binds it as a new chat (CH25 CH09).
 */
export async function eraseAndRecord(sql: SQL, chat: ChatRow, at: Date, left: string | null = null): Promise<void> {
  const voices = await voicePaths(sql, chat.id);
  await sql.begin(async (tx) => {
    const sessions: { engine: string; session: string }[] = await sessionsOf(tx as unknown as SQL, chat.id);
    if (chat.session) sessions.push({ engine: chat.engine ?? "claude-code", session: chat.session });
    await eraseChat(tx, chat.id);
    await tx`insert into tombstones (chat, at, erased) values (${chat.id}, ${at}, ${{ sessions, paths: voices, ...(left ? { channel: left } : {}) }}) on conflict do nothing`;
  });
}
