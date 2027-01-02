import type { SQL, TransactionSQL } from "bun";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { lineParts, type ChatRow } from "../chat/posts.ts";
import { LIMITS } from "../chat/app.ts";
import { ask, registerKind, type Choice, type QuestionRow } from "../chat/questions.ts";
import type { Clock } from "../clock.ts";
import type { Home } from "../home.ts";
import type { Log } from "../log.ts";
import { line } from "../text/catalog.ts";
import { saveBytes } from "../voice/media.ts";
import { partsOf } from "../voice/send.ts";
import type { PluginDeps, RepliedTo } from "./plugin.ts";
import { pluginsOn } from "./registry.ts";

// How a plugin and a chat talk (PG05 PG10): it posts, it asks with buttons, it speaks to the chat's agent as the person,
// and it adds what the agent needs to a person's own message.

/** Text from outside, a mail's or a website's, as an agent is given it: each line carries the mark of another's text, so none of it can pass for the Hub's or the person's. */
export const marked = (text: string): string => text.split(/\r\n|[\n\r\u0085\u2028\u2029]/).map((l) => `${line("agentTextMark")} ${l}`).join("\n");

/** Posts a plugin's words in a chat, in parts that each fit. Gives the posts' numbers. */
export async function say(d: Pick<PluginDeps, "sql" | "clock" | "id">, chat: ChatRow, text: string): Promise<number[]> {
  const now = d.clock.now(), ids: number[] = [];
  for (const p of lineParts(text, LIMITS[chat.platform].text, (t) => t)) {
    const [row] = await d.sql`insert into posts (chat, kind, plugin, text, file, stored_at, next_try_at) values (${chat.id}, 'pluginPost', ${d.id}, ${p.text}, ${p.file ?? null}, ${now}, ${now}) returning id` as { id: number }[];
    ids.push(Number(row!.id));
  }
  return ids;
}

/** Sends a file with a line above it: a picture as one, a video or anything else as an attachment. One over the platform's limit goes as the parts of an archive, so a large video is better sent as a small copy. Gives the first post's number. */
export async function sendFile(d: Pick<PluginDeps, "sql" | "clock" | "id">, chat: ChatRow, path: string, text = ""): Promise<number> {
  const bytes = new Uint8Array(readFileSync(path));
  return await d.sql.begin(async (tx) => (await storeFile({ ...d, sql: tx }, chat, { name: basename(path), bytes }, text)).post);
}

/** Stores a file with the posts it goes out in, in the caller's transaction. Gives the first post, and where the file is stored as it is, null for one over the platform's limit, which goes in an archive. */
export async function storeFile(d: Pick<PluginDeps, "sql" | "clock" | "id">, chat: Pick<ChatRow, "id" | "platform">, file: { name: string; bytes: Uint8Array }, text = ""): Promise<{ post: number; whole: number | null }> {
  const now = d.clock.now();
  let post = 0, whole: number | null = null;
  for (const [i, p] of partsOf(chat.platform, file.name, file.bytes, now).entries()) {
    const [up] = await d.sql`insert into uploads (chat, name, photo, bytes, caption, stored_at) values (${chat.id}, ${p.name}, ${p.photo}, ${p.bytes}, ${p.caption}, ${now}) returning id` as { id: number }[];
    const [row] = await d.sql`insert into posts (chat, kind, plugin, text, upload, stored_at, next_try_at) values (${chat.id}, 'pluginPost', ${d.id}, ${[i === 0 ? text : "", p.caption].filter(Boolean).join("\n")}, ${up!.id}, ${now}, ${now}) returning id` as { id: number }[];
    if (p.bytes === file.bytes) whole = Number(up!.id);
    post ||= Number(row!.id);
  }
  return { post, whole };
}

/** The address of a post of `say` or `sendFile`, to link to it from a later one; null before it is there, and on Telegram, whose private chats have none. */
export async function addressOf(d: Pick<PluginDeps, "sql">, chat: ChatRow, post: number): Promise<string | null> {
  const [p] = await d.sql`select platform_id from posts where id = ${post} and chat = ${chat.id} and delivered_at is not null` as { platform_id: string | null }[];
  return chat.platform === "discord" && chat.server && p?.platform_id ? `https://discord.com/channels/${chat.server}/${chat.place}/${p.platform_id}` : null;
}

/** Changes the words of a message made by `buttons`, in place, such as how far work has come. False once a press or the plugin closed it. */
export async function rewrite(d: Pick<PluginDeps, "sql">, message: number, text: string): Promise<boolean> {
  return (await d.sql`update questions set shows = ${text}, version = version + 1 where id = ${message} and state = 'open' returning id`).length > 0;
}

/** Takes a message made by `buttons` out of its chat, such as how far work had come once its result is there. */
export async function takeAway(d: Pick<PluginDeps, "sql" | "clock">, message: number): Promise<void> {
  await d.sql`update questions set state = 'chosen', decided_at = ${d.clock.now()}, done_at = ${d.clock.now()}, version = version + 1, subject = subject || '{"away": true}' where id = ${message} and state = 'open'`;
}

export interface AskButton { label: string; /** A box to write in opens first, and what was written comes to `pressed`. */ box?: true; pressed(d: PluginDeps, q: QuestionRow, said?: string): Promise<string | null> }
/**
 * Declares a message with buttons, or with none, whose words `rewrite` can change, `<plugin>-<name>`, once, as the plugin's file is read; the function it gives posts one.
 * A press runs its button's work: the words it gives replace the message and take the buttons away, null leaves it as it is.
 */
export function buttons(plugin: string, name: string, all: AskButton[]): (d: PluginDeps, chat: ChatRow, text: string, about?: Record<string, unknown>) => Promise<number> {
  const kind = `${plugin}-${name}`;
  registerKind(kind, {
    ownTool: true, tells: true, settled: (q) => (q.subject?.became as ReturnType<typeof line> | undefined) ?? null,
    async look(deps, q, index, said) {
      const b = all[index];
      if (!deps.main || !b) return;
      const d = { ...deps.main, id: plugin };
      // Held while its work runs, so two quick presses do it once.
      if (!(await deps.sql`update questions set subject = subject || '{"busy": true}' where id = ${q.id} and state = 'open' and not (subject ? 'busy') returning id`).length) return;
      let became: string | null = null;
      try { became = await b.pressed(d, q, said); } catch (e) {
        const [chat] = await deps.sql`select * from chats where id = ${q.chat}` as ChatRow[];
        await say(d, chat!, line("pluginPressFailed", { button: b.label, reason: String((e as Error)?.message ?? e) }));
      }
      if (became === null) await deps.sql`update questions set subject = subject - 'busy' where id = ${q.id}`;
      else await deps.sql`update questions set state = 'chosen', answer = ${b.label}, by_person = person, decided_at = ${d.clock.now()}, done_at = ${d.clock.now()}, version = version + 1,
                            subject = subject || ${JSON.stringify({ became })}::text::jsonb where id = ${q.id} and state = 'open'`;
    },
  });
  const drawn: Choice[] = all.map((b) => ({ label: b.label, role: "look", ...(b.box ? { box: true as const } : {}) }));
  return async (d, chat, text, about = {}) => {
    // With what it is about in one step, so nobody can press it before that is there.
    const post = async (tx: SQL): Promise<number> => {
      const id = await ask({ sql: tx, settingsFile: d.home.settings, clock: d.clock }, { chat: chat.id, person: Number(chat.person), kind, shows: text, buttons: drawn }, d.clock.now());
      await tx`update questions set subject = ${{ what: name, ...about }} where id = ${id}`;
      return id;
    };
    // In the plugin's own transaction when it has one, so the message and what it notes beside it are there together or not at all.
    return "savepoint" in d.sql ? await (d.sql as TransactionSQL).savepoint(post) : await d.sql.begin(post);
  };
}

/**
 * Puts a message in a chat as its person's own, so its agent answers it, with files. A file that is `whole` is text the
 * agent gets in the message itself, so nothing of it is left to skim. `key` starts the message's name, for the plugin
 * to know it again. Given `into`, a message of the plugin's that still waits, it goes with that one, whose words `text` replaces.
 */
export async function tellAgent(d: { home: Home; clock: Clock }, tx: SQL, chat: ChatRow, m: { key: string; text: string; files?: { ref: string; name: string; bytes: Uint8Array; whole?: boolean }[]; replyTo?: string | null; person?: number; into?: number | null }): Promise<number> {
  const now = d.clock.now();
  const [msg] = m.into ? await tx`update messages set text = ${m.text} where id = ${m.into} returning id` as { id: number }[] : await tx`insert into messages (chat, platform_id, person, kind, text, sent_at, reply_to, received_at) values (${chat.id}, ${m.key + crypto.randomUUID()}, ${m.person ?? chat.person}, 'person', ${m.text}, ${now}, ${m.replyTo ?? null}, ${now}) returning id` as { id: number }[];
  for (const f of m.files ?? []) {
    const path = saveBytes(d.home, { kind: "file", name: f.name, chat: Number(chat.id), person: Number(chat.person), received_at: now }, f.bytes);
    await tx`insert into files (message, ref, kind, name, size, path, saved_at, came_at, whole) values (${msg!.id}, ${f.ref}, 'file', ${f.name}, ${f.bytes.length}, ${path}, ${now}, ${now}, ${f.whole ?? false})`;
  }
  await tx`update chats set last_message_at = ${now} where id = ${chat.id}`;
  return Number(msg!.id);
}

/**
 * A message this plugin put in a chat that nothing has taken up yet, or null. Asked in the transaction that adds to it,
 * it is held against its turn, so what is added is read with it (VN22).
 */
export async function stillWaiting(tx: SQL, chat: number, key: string): Promise<number | null> {
  const [m] = await tx`select id from messages where chat = ${chat} and starts_with(platform_id, ${key}) and not taken and held is null and outcome is null and answer is null order by id desc limit 1 for update` as { id: number }[];
  return m ? Number(m.id) : null;
}

/** The fewest characters worth a pointer in place of the words. */
const REPEATS = 300;
/**
 * Texts of one message, each with what an earlier one of them already says word for word left out, such as the mails a
 * reply quotes under it. Only a passage that stands whole further up in this same message goes, and a line says which
 * file it is in; marks of a quotation and spacing do not count as words. The files themselves stay whole.
 */
export function saidOnce(files: { name: string; text: string }[]): string[] {
  // Every line kept so far, bare, with where it stands; an empty one parts what does not stand together.
  const kept: { bare: string; name: string }[] = [], at = new Map<string, number[]>();
  const bare = (l: string) => l.replace(/^[\s|>]+/, "").replace(/\s+/g, " ").trim();
  return files.map(({ name, text }) => {
    const lines = text.split("\n"), out: string[] = [];
    for (let i = 0; i < lines.length;) {
      const here = bare(lines[i]!);
      let best = { chars: 0, end: i, name: "" };
      for (const start of here ? at.get(here) ?? [] : []) {
        let j = i, k = start, chars = 0, end = i;
        for (; j < lines.length; j++) {
          const b = bare(lines[j]!);
          if (!b) continue;
          if (kept[k]?.bare !== b) break;
          chars += b.length; end = j + 1; k++;
        }
        if (chars > best.chars) best = { chars, end, name: kept[start]!.name };
      }
      if (best.chars >= REPEATS) {
        out.push(line("agentSaidAbove", { n: best.end - i, name: best.name }));
        kept.push({ bare: "", name });
        i = best.end;
        continue;
      }
      if (here) { at.set(here, [...(at.get(here) ?? []), kept.length]); kept.push({ bare: here, name }); }
      out.push(lines[i]!);
      i++;
    }
    kept.push({ bare: "", name });
    return out.join("\n");
  });
}

/** The most characters of a whole file that a message holds. */
const MOST_WHOLE = 120_000;
/** The text of a whole file, for its message; of one longer than a message holds, how it begins and where the rest is. */
export function wholeText(name: string, path: string): string[] {
  const text = readFileSync(path, "utf8"), end = text.length <= MOST_WHOLE ? text.length : text.lastIndexOf("\n", MOST_WHOLE);
  return [text.slice(0, end), ...(end < text.length ? [line("agentFileMore", { name, from: text.slice(0, end).split("\n").length + 1 })] : [])];
}

/** The most characters a plugin adds to a message. */
const MOST_BROUGHT = 20_000;
/** What the plugins switched on add to a person's message in a chat (PG10). One that breaks adds nothing, takes nothing as told, and holds up no message. */
export async function broughtTo(d: { sql: SQL; clock: Clock; zone: string; settingsFile: string; log: Log }, chat: ChatRow, message: { id: number; person: number | null }, replied: RepliedTo | null, signal: AbortSignal) {
  const all = { lines: [] as string[], taken: [] as ((sql: SQL) => Promise<void>)[], answers: false };
  for (const p of pluginsOn(d.settingsFile)) {
    const got = await p.bring?.({ sql: d.sql, clock: d.clock, zone: d.zone, most: MOST_BROUGHT }, chat, message, replied, signal).catch((e) => {
      if (signal.aborted) throw e;
      d.log.write("error", "logPluginFailed", { plugin: p.name, reason: String((e as Error)?.message ?? e) });
      return null;
    });
    if (!got) continue;
    all.lines.push(...got.lines);
    if (got.taken) all.taken.push(got.taken);
    all.answers ||= got.answers === true;
  }
  return all;
}

/** Notes that a chat's session holds words from outside, so what it asks for may be their idea and no yes of its person's counts for it (ML41). */
export const holdsOutside = async (sql: SQL, chat: number): Promise<void> => { await sql`update chats set holds_outside = true where id = ${chat}`; };
