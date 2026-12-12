import type { SQL } from "bun";

/** The server a Discord person named when they were added: their General and their new chats are made there (IH26 CH02). */
export async function personServer(sql: SQL, person: number): Promise<string | null> {
  const [row] = await sql`select server from accounts where person = ${person} and platform = 'discord'`;
  return row?.server ?? null;
}

/** Every server the household's Discord people and chats are in. */
export async function usedServers(sql: SQL): Promise<string[]> {
  const rows = await sql`select server from accounts where platform = 'discord' union select server from chats where platform = 'discord'` as { server: string | null }[];
  return [...new Set(rows.map((r) => r.server).filter((id): id is string => !!id))];
}

/** A server's folders: Chats and its successors (`chatsAll`, Chats first), and Archive and its successors (`archives`). */
export async function serverFolders(sql: SQL, server: string | null): Promise<{ chats: string | null; chatsAll: string[]; archive: string | null; archives: string[]; me: string }> {
  const [b] = await sql`select me from bots where platform = 'discord'`;
  const [s] = await sql`select chats_folder, chats_overflow, archive_folder, archive_overflow from discord_servers where id = ${server}`;
  return {
    chats: s?.chats_folder ?? null, chatsAll: [s?.chats_folder, ...(s?.chats_overflow ?? [])].filter(Boolean),
    archive: s?.archive_folder ?? null, archives: [s?.archive_folder, ...(s?.archive_overflow ?? [])].filter(Boolean), me: b?.me ?? "",
  };
}
