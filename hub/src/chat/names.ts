import type { SQL } from "bun";
import { line } from "../text/catalog.ts";

// Chat names (CH54 to CH59). Names are unique in the household, and two names are the same when they differ only in
// what Discord makes of a channel name: case, dashes for spaces, and emoji. One function says when two names are the
// same, one finds the next free name, and the store's unique index on the compared form holds every chat to it.

/** Emoji and what joins or varies them: Discord keeps them in a channel name, and a name compares without them. */
const EMOJI = /[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{E0020}-\u{E007F}‍︎️⃣]/gu;

/** A name as names are compared: lower case, no emoji, every run of spaces or dashes one dash (CH54). */
export function nameKey(name: string): string {
  return name.replace(EMOJI, "").toLowerCase().replace(/[\s-]+/g, "-").replace(/^-+|-+$/g, "");
}

/** A chat's agent named by its number in its own form, #7, which no chat's name may read as, so a message's target is never both (AM02). */
export const AGENT_ID = /^#(\d{1,15})$/;

/** Whether two chat names are the same name (CH54). */
export const sameName = (a: string, b: string): boolean => nameKey(a) === nameKey(b);

/**
 * Whether a name is taken by a chat the Hub holds, other than `except` (CH57: archived and gone chats keep theirs). For
 * a Discord General, the other Discord Generals called General do not take that name: they are each in their own
 * server (CH58).
 */
export async function taken(sql: SQL, name: string, except: number | null = null, general = false): Promise<boolean> {
  const key = nameKey(name);
  const shared = general && key === nameKey(discordGeneral());
  return (await sql`select 1 from chats where name_key = ${key} and id is distinct from ${except}
                    and not (${shared} and general and platform = 'discord')`).length > 0;
}

/**
 * The name itself when it is free, else the next free one with a number: Recipes, Recipes 2, Recipes 3 (CH55 CH56
 * CH59). `reserved` are names the same operation already gave out and has not stored yet.
 */
export async function freeName(sql: SQL, wanted: string, except: number | null = null, reserved: string[] = []): Promise<string> {
  const base = wanted.trim();
  const free = async (name: string) => !reserved.some((r) => sameName(r, name)) && !(await taken(sql, name, except));
  if (await free(base)) return base;
  for (let n = 2; ; n++) {
    const next = `${base} ${n}`;
    if (await free(next)) return next;
  }
}

/** A Telegram person's General, named for them, so two Telegram Generals never look the same (CH58). */
export const generalName = (person: string): string => line("chatGeneralOf", { person });

/** A Discord person's General, the same for everyone, since each has their own server (CH58 IH26). */
export const discordGeneral = (): string => line("chatGeneral");

/**
 * A chat's name where the whole household's chats are listed together: a Discord General with its person, since every
 * one is called General (CH58 GF07).
 */
export function householdName(chat: { name: string; general: boolean; platform: string }, person: string): string {
  return chat.general && chat.platform === "discord" && sameName(chat.name, discordGeneral()) ? line("chatGeneralBy", { person }) : chat.name;
}

/** The channel a Discord General is: what Discord makes of its name. */
export const discordGeneralChannel = (): string => nameKey(discordGeneral());


/**
 * Re-key older stores before serving names; existing collisions use the usual next free number (CH54 CH59). The
 * Generals keep their names: the store's unique names leave them out (CH58).
 */
export async function upgradeNames(sql: SQL): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`lock table chats in share row exclusive mode`;
    const rows = await tx`select id, name, name_key, general from chats order by id` as { id: number; name: string; name_key: string; general: boolean }[];
    if (rows.every((r) => r.name_key === nameKey(r.name))) return;
    const reserved = new Set(rows.map((r) => nameKey(r.name)));
    const used = new Set<string>();
    const changes = rows.map((r) => {
      let name = r.name;
      if (r.general) return { ...r, renamed: false, key: nameKey(name) };
      if (used.has(nameKey(name))) {
        let n = 2;
        while (reserved.has(nameKey(`${r.name} ${n}`))) n++;
        name = `${r.name} ${n}`;
        reserved.add(nameKey(name));
      }
      used.add(nameKey(name));
      return { ...r, renamed: name !== r.name, name, key: nameKey(name) };
    }).filter((r) => r.renamed || r.key !== r.name_key);
    // Move the changed keys aside inside this transaction, so an obsolete key cannot obstruct its new owner.
    const temporary = `upgrade-${crypto.randomUUID()}-`;
    for (const r of changes) await tx`update chats set name_key = ${temporary + r.id} where id = ${r.id}`;
    for (const r of changes) await tx`update chats set channel_name = case when name = ${r.name} then channel_name else null end, name = ${r.name}, name_key = ${r.key} where id = ${r.id}`;
  });
}
