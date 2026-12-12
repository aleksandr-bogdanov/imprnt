import type { SQL } from "bun";
import { line } from "../text/catalog.ts";
import { forGood, PlatformError } from "./app.ts";
import { CATEGORY, categoryFull, type Discord, type DiscordChannel } from "./discord.ts";
import { serverFolders } from "./servers.ts";

// The categories the Hub puts a server's channels in (CH02 CH11 IH28): Chats for open chats and Generals, Archive for
// archived chats. Discord holds 50 channels in a category, so a full one gets a successor, Chats 2 or Archive 2 and on.

export type Room = "chats" | "archive";

/** A category the bot may not view: it may have room, so no other is made beside it (CH15). */
export class RoomHidden extends PlatformError {
  constructor(readonly room: Room) { super(403, line(room === "chats" ? "reasonChatsHidden" : "reasonArchiveHidden")); }
}

const NAMES: Record<Room, string> = { chats: "Chats", archive: "Archive" };

/**
 * A category of the kind with room, by Discord's count of 50 channels, or null on a server that has no Chats category
 * recorded. A full one gets a successor; a deleted Chats or Archive is made again as the install makes it, a category
 * of that name already there reused. Every identity is kept, so moves and reopens from any of them still work.
 * `protect` sets a new category up as the install does.
 */
export async function room(sql: SQL, discord: Discord, server: string, kind: Room, full: string[], protect?: (category: DiscordChannel) => Promise<unknown>): Promise<string | null> {
  const f = await serverFolders(sql, server);
  const ids = kind === "chats" ? f.chatsAll : f.archives;
  const first = kind === "chats" ? f.chats : f.archive;
  if (kind === "chats" && !first) return null;
  const channels = await discord.channels(server);
  // The list leaves out what the bot cannot view; only Discord's Unknown Channel says a category was deleted. A deleted
  // successor is dropped from the server's list, so no later put guesses it or names the ones after it wrongly.
  const missing = new Map<string, DiscordChannel | "hidden" | "deleted">();
  for (const id of ids) if (!channels.some(c => c.id === id)) missing.set(id, await discord.channel(id));
  const gone = ids.filter(id => id !== first && missing.get(id) === "deleted");
  for (const id of gone) {
    if (kind === "chats") await sql`update discord_servers set chats_overflow = array_remove(chats_overflow, ${id}) where id = ${server}`;
    else await sql`update discord_servers set archive_overflow = array_remove(archive_overflow, ${id}) where id = ${server}`;
  }
  let hidden = false;
  let deleted = !first;
  for (const id of ids) {
    const there = missing.get(id);
    if (there === "hidden") hidden = true;
    else if (there === "deleted") deleted ||= id === first;
    if (typeof there === "string") continue;
    if (!full.includes(id) && channels.filter(c => c.parent_id === id).length < 50) return id;
  }
  if (hidden) throw new RoomHidden(kind);
  let category: DiscordChannel;
  if (deleted) {
    const name = NAMES[kind];
    category = channels.find(c => c.type === CATEGORY && c.name.toLowerCase() === name.toLowerCase() && !full.includes(c.id)) ?? await discord.makeChannel({ name, type: CATEGORY }, server);
    if (kind === "chats") await sql`update discord_servers set chats_folder = ${category.id} where id = ${server}`;
    else await sql`update discord_servers set archive_folder = ${category.id} where id = ${server}`;
  } else {
    let number = ids.length - gone.length + 1;
    while (channels.some(c => c.type === CATEGORY && c.name === `${NAMES[kind]} ${number}`)) number++;
    category = await discord.makeChannel({ name: `${NAMES[kind]} ${number}`, type: CATEGORY }, server);
    if (kind === "chats") await sql`update discord_servers set chats_overflow = array_append(chats_overflow, ${category.id}) where id = ${server}`;
    else await sql`update discord_servers set archive_overflow = array_append(archive_overflow, ${category.id}) where id = ${server}`;
  }
  await protect?.(category);
  return category.id;
}

/**
 * A channel put into a category of the kind with room. Discord counts the channels the bot cannot view too, so one it
 * answers is full gets a successor like any full one (CH11 CH02). `first` is a room already found for this put;
 * `guess` is one taken from the store without asking Discord, which a refusal for good sends through `room()`, since
 * it may be a category deleted or hidden by hand since (CH02).
 */
export async function intoRoom<T>(sql: SQL, discord: Discord, server: string, kind: Room, put: (room: string | null) => Promise<T>, protect?: (category: DiscordChannel) => Promise<unknown>, first?: string | null, guess = false): Promise<T> {
  const full: string[] = [];
  let at = first === undefined ? await room(sql, discord, server, kind, full, protect) : first;
  for (;;) {
    try { return await put(at); } catch (e) {
      if (guess && forGood(e) && !categoryFull(e)) {
        guess = false;
        const found = await room(sql, discord, server, kind, full, protect);
        if (found === at) throw e;
        at = found;
        continue;
      }
      if (!at || !categoryFull(e) || full.includes(at)) throw e;
      full.push(at);
    }
    guess = false;
    at = await room(sql, discord, server, kind, full, protect);
  }
}
