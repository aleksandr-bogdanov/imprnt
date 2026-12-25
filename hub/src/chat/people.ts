import { checkAddedPerson } from "./rights.ts";
import { linkFree } from "../home.ts";
import { SQL } from "bun";
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { machineLogin, namedVaults, nameVault, personFolder, vaultPath } from "../home.ts";
import type { InstallDeps } from "../install.ts";
import { coreCommand } from "../prerequisites.ts";
import { runProgram } from "../runner.ts";
import { connect } from "../store/postgres.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { PLATFORMS, type Platform } from "./app.ts";
import { CATEGORY, type Discord, type DiscordChannel, TEXT_CHANNEL, VIEW_CHANNEL, WRITE_BITS } from "./discord.ts";
import { PLATFORM_NAMES } from "./intake.ts";
import { discordGeneral, discordGeneralChannel, freeName, generalName, nameKey, sameName } from "./names.ts";
import { presetFor, presetId } from "../engines/presets.ts";
import { readSettings, saveSettings, underSettingsLock } from "../settings/settings.ts";
import { listed } from "./posts.ts";
import { appFor, openApps, type Apps } from "./runtime.ts";
import { joinZone } from "../zone/join.ts";
import { coreVault, namedVault } from "../sync/named.ts";
import { usedServers, serverFolders } from "./servers.ts";
import { intoRoom } from "./rooms.ts";
import { forGood, PlatformError } from "./app.ts";
import { setSecret, writeValue } from "../secrets/store.ts";
import { personName } from "./rename.ts";

// The install's household step (IH26 IH27 IH28): the bot of each chat app the household uses, the Discord folders, and
// the household's people, starting with the person who runs the install, each with their accounts, their General chat
// and their own vault, which Core's setup makes in the Hub's own people folder unless they name one they have.

/** The household step; true when it made or changed anything. A run with people already added asks nothing (IH19). */
export async function household(deps: InstallDeps): Promise<boolean> {
  if (!deps.services.starts) return false;
  const sql = connect(deps.home, machineLogin(deps.machine), undefined, 1);
  try { return await step(deps, sql); } finally { await sql.close(); }
}

async function step(deps: InstallDeps, sql: SQL): Promise<boolean> {
  const { say, ask, home } = deps;
  let changed = false;
  let bots = await sql`select platform from bots` as { platform: Platform }[];
  if (!bots.length) {
    const answer = (await ask(line("installApps")))?.trim().toLowerCase() ?? "";
    if (deps.signal?.aborted) return changed;
    const named = answer === "both" ? [...PLATFORMS] : PLATFORMS.filter((p) => answer.split(/[\s,]+/).includes(p));
    if (!named.length) { say(line("installNoApps")); return false; }
    for (const platform of named) changed = (await addBot(deps, sql, platform)) || changed;
    bots = await sql`select platform from bots` as { platform: Platform }[];
  }
  const apps = await openApps(home, sql);
  if (apps.discord) for (const server of await usedServers(sql)) {
    if (!await readyServer(apps.discord, server, say, INSTALL_WORDS, (await sql`select name from discord_servers where id = ${server}`)[0]?.name)) continue;
    changed = (await folders(deps, sql, apps.discord, server)).changed || changed;
  }
  const people = await sql`select name from people order by added_at, name` as { name: string }[];
  if (people.length) { say(line("installPeopleThere", { people: listed(people.map((p) => p.name)) })); return changed; }
  if (!Object.keys(apps).length) return changed;
  for (const q of PROGRESS) {
    const saved = await progressChoice(deps, sql, q);
    if (saved === null) return changed;
    changed = saved || changed;
  }
  // The first person is the one running the install; after each, the install asks for another until the answer is no (IH27).
  let question: Line = line("installFirstPerson");
  for (;;) {
    const answer = await ask(question);
    if (answer === null || deps.signal?.aborted) return changed;
    const accounts = await parseAccounts(sql, apps, answer, say);
    if (!accounts || !Array.isArray(accounts)) {
      if (accounts) say(accounts.refused);
      question = line(changed ? "installNextPerson" : "installFirstPerson"); continue;
    }
    const added = await addPerson(deps, sql, apps, accounts);
    if (!added) return changed;
    changed = true;
    const more = (await ask(line("installPersonAdded", added)))?.trim().toLowerCase();
    if (more !== "y" && more !== "yes") return changed;
    question = line("installNextPerson");
  }
}

/** The install's two questions about progress in chat, each with an example of every choice, and the word that picks it. */
const PROGRESS = [
  { key: "detail", about: ["installWorkingHeader", "installWorkingStep", "installWorkingDetails", "installWorkingSteps"], ask: "installWorkingAsk", words: { step: "actions", details: "full", steps: "trail" } },
  { key: "afterAnswer", about: ["installAfterHeader", "installAfterNothing", "installAfterLine", "installAfterSteps"], ask: "installAfterAsk", words: { nothing: "remove", line: "line", steps: "trail" } },
] as const satisfies { key: "detail" | "afterAnswer"; about: LineKey[]; ask: LineKey; words: Record<string, string> }[];

/** One of them, asked until its answer is a choice; Enter keeps what is set. True when it changed the setting, null when the install stops here. */
async function progressChoice(deps: InstallDeps, sql: SQL, q: (typeof PROGRESS)[number]): Promise<boolean | null> {
  const words: Record<string, string> = q.words;
  const set = readSettings(deps.home.settings).settings[q.key];
  const now = Object.keys(words).find((w) => words[w] === set) ?? set;
  deps.say(...q.about.map((key) => line(key)));
  for (;;) {
    const answer = (await deps.ask(line(q.ask, { now })))?.trim().toLowerCase();
    if (answer === undefined || deps.signal?.aborted) return null;
    if (!answer) return false;
    const value = Object.hasOwn(words, answer) ? words[answer]! : null;
    if (value === null) continue;
    const saved = await underSettingsLock(sql, () => saveSettings(deps.home.settings, { [q.key]: value }, readSettings(deps.home.settings).version));
    if (!saved.ok) { deps.say(saved.line); return false; }
    return saved.changed.length > 0;
  }
}

/** Asks for a chat app's bot token, and keeps it, in its own file only the Hub's account reads, once the platform takes it. */
async function addBot(deps: InstallDeps, sql: SQL, platform: Platform): Promise<boolean> {
  const app = line(PLATFORM_NAMES[platform]);
  // Typed with the terminal's echo off, so the token never shows on the screen (X27).
  const token = (await deps.ask(line("installToken", { app }), { secret: true }))?.trim() ?? "";
  if (deps.signal?.aborted) return false;
  const client = appFor(deps.home, platform, token);
  const me = token ? await client.me().catch(() => null) : null;
  if (deps.signal?.aborted) return false;
  if (!me) { deps.say(line("installTokenRefused", { app })); return false; }
  // Into the secret store only, listed as set by the install (SE02 SE06 SE12).
  await setSecret(sql, deps.home, deps.machine, `bots/${platform}`, () => writeValue(deps.home, `bots/${platform}`, token), "install", deps.clock.now());
  await sql`insert into bots (platform, me) values (${platform}, ${me.id}) on conflict (platform) do nothing`;
  return true;
}

/**
 * The chats folder and the Archive folder, categories named Chats and Archive; one of that name that exists is used,
 * never made twice. In archived chats only the bot can write (IH28): the Archive folder and every channel already in
 * it, since Discord does not carry a folder's change to a channel whose permissions are not synced with it (Discord's
 * permissions topic, "Permission Syncing").
 */
export async function folders(deps: Pick<PersonDeps, "say" | "words">, sql: SQL, discord: Discord, server: string): Promise<{ changed: boolean; channels: DiscordChannel[] }> {
  let changed = false;
  const me = (await discord.me())!.id;
  const channels = await discord.channels(server);
  const ids: Record<"Chats" | "Archive", string> = { Chats: "", Archive: "" };
  for (const name of ["Chats", "Archive"] as const) {
    const there = channels.find((c) => c.type === CATEGORY && c.name.toLowerCase() === name.toLowerCase());
    if (there) { ids[name] = there.id; continue; }
    ids[name] = (await discord.makeChannel({ name, type: CATEGORY }, server)).id;
    changed = true;
  }
  const now = await discord.channels(server);
  // Discord refuses an overwrite that grants a right the bot lacks itself, such as a thread right left off at the
  // invite: the install goes on, and the rights check after it names the missing right (IH15).
  let refused = false;
  try {
    for (const c of now.filter((x) => x.id === ids.Archive || x.parent_id === ids.Archive)) changed = (await onlyBotWrites(discord, server, c, me)) || changed;
  } catch (e) {
    if (!(e instanceof PlatformError) || e.status !== 403) throw e;
    refused = true;
  }
  const guild = await discord.server(server);
  await sql`insert into discord_servers (id, name, chats_folder, archive_folder) values (${server}, ${guild.name}, ${ids.Chats}, ${ids.Archive})
    on conflict (id) do update set name = excluded.name, chats_folder = excluded.chats_folder, archive_folder = excluded.archive_folder`;
  if (deps.words !== BOARD_WORDS && !refused) deps.say(line("installFolders", { chats: "Chats", archive: "Archive" }));
  return { changed, channels: now };
}

/**
 * Sets one folder or channel so only the bot writes there: everyone is denied writing, and every other role's or
 * member's overwrite that grants it loses that grant, since by Discord's order of overwrites a later grant would undo
 * the denial (Discord's permissions topic, "Permission Overwrites"). Every other permission of each overwrite stays.
 */
type Overwrite = NonNullable<DiscordChannel["permission_overwrites"]>[number];
export async function onlyBotWrites(discord: Discord, server: string, channel: DiscordChannel, me: string, changedOverwrite?: (before: Overwrite | undefined, after: Overwrite) => Promise<void>): Promise<boolean> {
  let changed = false;
  const there = channel.permission_overwrites ?? [];
  const wanted = new Map<string, { type: number; allow: bigint; deny: bigint }>();
  for (const o of there) {
    if (BigInt(o.allow) & WRITE_BITS) wanted.set(o.id, { type: o.type, allow: BigInt(o.allow) & ~WRITE_BITS, deny: BigInt(o.deny) | WRITE_BITS });
  }
  const everyone = there.find((o) => o.id === server);
  wanted.set(server, { type: 0, allow: BigInt(everyone?.allow ?? 0) & ~WRITE_BITS, deny: BigInt(everyone?.deny ?? 0) | WRITE_BITS });
  const mine = there.find((o) => o.id === me);
  wanted.set(me, { type: 1, allow: BigInt(mine?.allow ?? 0) | WRITE_BITS | VIEW_CHANNEL, deny: BigInt(mine?.deny ?? 0) & ~(WRITE_BITS | VIEW_CHANNEL) });
  for (const [id, w] of wanted) {
    const o = there.find((x) => x.id === id);
    if (o && BigInt(o.allow) === w.allow && BigInt(o.deny) === w.deny) continue;
    await discord.setOverwrite(channel.id, id, w.type, w.allow, w.deny);
    await changedOverwrite?.(o, { id, type: w.type, allow: String(w.allow), deny: String(w.deny) });
    changed = true;
  }
  return changed;
}

async function readyServer(discord: Discord, server: string, say: PersonDeps["say"], words: Words, existing?: string): Promise<boolean> {
  try { await discord.server(server); return true; } catch (e) {
    if (!(e instanceof PlatformError) || ![403, 404].includes(e.status)) throw e;
    say(line(existing ? "installDiscordRestore" : words.invite, { url: await discord.invite(server), server: existing ?? "" }));
    return false;
  }
}

/** One account; for Discord its server, and what to do with a channel named general already there (IH26 CH58). */
type Accounts = { platform: Platform; account: string; server?: string; general?: "use" | "rename" }[];

/**
 * What adding a person needs, at the install and on the Board alike, and the lines each says a refusal with. `ask` is
 * the install's terminal; the Board has none, and asks by its refusal line instead.
 */
type PersonDeps = Pick<InstallDeps, "home" | "programs" | "clock" | "machine" | "say" | "signal"> & { hub: { bun: string }; words?: Words; ask?: InstallDeps["ask"] };

interface Words { bad: LineKey; taken: LineKey; serverTaken: LineKey; repeated: LineKey; vault: LineKey; invite: LineKey; general: LineKey; generalNoAnswer: LineKey; generalThere: LineKey; folders: LineKey; foldersNoAnswer: LineKey }
const INSTALL_WORDS: Words = { bad: "installBadAccount", taken: "installTakenAccount", serverTaken: "installServerTaken", repeated: "installRepeatedAccount", vault: "installVaultFailed", invite: "installDiscordInvite", general: "installGeneralRefused", generalNoAnswer: "installGeneralNoAnswer", generalThere: "installGeneralThere", folders: "installFoldersRefused", foldersNoAnswer: "installFoldersNoAnswer" };
const BOARD_WORDS: Words = { bad: "personBadAccount", taken: "personTakenAccount", serverTaken: "personServerTaken", repeated: "personRepeatedAccount", vault: "personVaultFailed", invite: "personDiscordInvite", general: "personGeneralRefused", generalNoAnswer: "personGeneralNoAnswer", generalThere: "personGeneralThere", folders: "personFoldersRefused", foldersNoAnswer: "personFoldersNoAnswer" };

/** What Add renames a channel named general that is in the way to, when the person chooses so (IH26). */
const GENERAL_OLD = "general-old";

/**
 * Discord gave no answer, or a server error, so what it did is not known from the answer; the store's own errors stay
 * the store's (IH26 X19).
 */
const unanswered = (e: unknown): boolean => !(e instanceof SQL.SQLError) && !forGood(e);

/**
 * A server's text channels named general that no chat holds, nor a deleted chat left behind (CH25): the person says
 * whether one is their General, never the Hub (IH26 CH58).
 */
async function loneGenerals(sql: SQL, channels: DiscordChannel[]): Promise<DiscordChannel[]> {
  const held = new Set([
    ...(await sql`select place from chats where platform = 'discord' and place is not null` as { place: string }[]).map((r) => r.place),
    ...(await sql`select erased->>'channel' as place from tombstones where erased ? 'channel'` as { place: string }[]).map((r) => r.place),
  ]);
  return channels.filter((c) => c.type === TEXT_CHANNEL && sameName(c.name, discordGeneralChannel()) && !held.has(c.id));
}

/**
 * The Board's Add a person (BD49): the install's step for one person, through the same functions, so the person can
 * write to the bot as soon as it ends (IH26). What it refused with is said in the Board's own lines.
 */
export async function addOnePerson(deps: Omit<PersonDeps, "say" | "ask">, sql: SQL, answer: string, typed = "", vault = ""): Promise<{ added: Record<string, string>; warning: Line[] } | { refused: Line[]; notice?: Line; name?: string }> {
  const said: Line[] = [];
  const d: PersonDeps = { ...deps, words: BOARD_WORDS, say: (...lines: Line[]) => { said.push(...lines); }, ask: undefined };
  // The name to use, or the app's own when none is typed (IH26).
  const named = typed.trim() ? personName(typed) : null;
  if (typed.trim() && !named) return { refused: [line("personNameBad")], name: typed };
  // One Add at a time, on the caller's own connection, from before its accounts are checked until the person is in
  // the store: two presses never both pass the checks and make a vault and a channel each (BD49).
  await sql`select pg_advisory_lock(hashtext('add-person'))`;
  try {
    const apps = await openApps(deps.home, sql);
    const accounts = await parseAccounts(sql, apps, answer, d.say, BOARD_WORDS);
    if (accounts && !Array.isArray(accounts)) return { refused: [accounts.refused], notice: accounts.refused, ...(named ? { name: named } : {}) };
    if (!accounts) return { refused: said, ...(named ? { name: named } : {}) };
    // The app's name is known from here, so a form that comes back after a stop shows it (BD49).
    const name = named ?? await appName(apps, accounts);
    const added = await addPerson(d, sql, apps, accounts, name ?? accounts[0]!.account, vault.trim());
    // An added person whose vault could not join the shared notes yet is added with that said (SZ20).
    return added ? { added, warning: said } : { refused: said, ...(name ? { name } : {}) };
  } finally { await sql`select pg_advisory_unlock(hashtext('add-person'))`; }
}

/** The name the person's chat app shows for their account, or null when it shows none (IH26). */
async function appName(apps: Apps, accounts: Accounts): Promise<string | null> {
  let name: string | null = null;
  for (const a of accounts) name ??= (await apps[a.platform]!.profileName(a.account))?.trim() || null;
  return name;
}

/**
 * "discord 4242 9090" (the account, then its server, then use or rename for a channel named general already there) or
 * "telegram 99", one account only; each on a chat app the household set up, nobody's yet, and a server nobody has.
 */
async function parseAccounts(sql: SQL, apps: Apps, answer: string, say: InstallDeps["say"], words: Words = INSTALL_WORDS): Promise<Accounts | { refused: Line } | null> {
  const out: Accounts = [];
  for (const one of answer.split(",").map((a) => a.trim()).filter(Boolean)) {
    const m = one.match(/^(discord|telegram)\s+(\d+)(?:\s+(\d+))?(?:\s+(use|rename))?$/i);
    const platform = m?.[1]!.toLowerCase() as Platform | undefined;
    // A Discord account names its server, so nothing is made or changed in a server nobody chose (IH26).
    if (!m || !platform || (platform === "telegram" ? !!m[3] || !!m[4] : !m[3]) || (!apps[platform] && !out.length)) { say(line(words.bad, { answer: one })); return null; }
    // The same account twice in one answer is refused here, before anything is made for the person.
    if (out.some((a) => a.platform === platform && a.account === m[2])) { say(line(words.repeated, { answer: one })); return null; }
    out.push({ platform, account: m[2]!, ...(m[3] ? { server: m[3] } : {}), ...(m[4] ? { general: m[4].toLowerCase() as "use" | "rename" } : {}) });
  }
  if (out.length > 1) {
    const first = out[0]!;
    const [existing] = await sql`select p.name from accounts a join people p on p.id = a.person where a.platform = ${first.platform} and a.account = ${first.account}`;
    const person = existing?.name ?? await apps[first.platform]!.profileName(first.account) ?? first.account;
    return { refused: line("personSecondApp", { person, app: line(PLATFORM_NAMES[first.platform]) }) };
  }
  for (const a of out) {
    const [taken] = await sql`select p.name from accounts a join people p on p.id = a.person where a.platform = ${a.platform} and a.account = ${a.account}`;
    if (taken) { say(line(words.taken, { answer, person: taken.name })); return null; }
    // Each Discord person has their own server (IH26).
    const [owner] = a.server ? await sql`select p.name from accounts a join people p on p.id = a.person where a.platform = 'discord' and a.server = ${a.server}` : [];
    if (owner) { say(line(words.serverTaken, { person: owner.name })); return null; }
  }
  if (!out.length) { say(line(words.bad, { answer })); return null; }
  return out;
}

/**
 * Adds one person: their id first, given once by the store, which names their folder, so two people with the same name
 * never share a vault; then their vault, their account and their General chat (IH26). `folder` is a vault the Board's
 * Add a person names, used where it is.
 */
async function addPerson(deps: PersonDeps, sql: SQL, apps: Apps, accounts: Accounts, named?: string, folder = ""): Promise<Record<string, string> | null> {
  const words = deps.words ?? INSTALL_WORDS;
  // Each server's channels as its folder pass left them, where a channel named general already there is looked for (IH26).
  const lists = new Map<string, DiscordChannel[]>();
  for (const a of accounts) if (a.platform === "discord") {
    try {
      if (!await readyServer(apps.discord!, a.server!, deps.say, words)) return null;
      lists.set(a.server!, (await folders(deps, sql, apps.discord!, a.server!)).channels);
    } catch (e) {
      // Nothing is made for the person yet; the line names Discord's answer, or that it gave none, never the store
      // (IH26 X19).
      if (e instanceof SQL.SQLError) throw e;
      deps.say(forGood(e) ? line(words.folders, { said: (e as PlatformError).said }) : line(words.foldersNoAnswer));
      return null;
    }
  }
  // The install asks for the name to use, the app's own as the default, which Enter takes (IH26 IH27).
  let name = named;
  const offered = name === undefined ? (await appName(apps, accounts)) ?? accounts[0]!.account : name;
  while (name === undefined) {
    const answer = await deps.ask!(line("installPersonName", { name: offered }));
    if (answer === null || deps.signal?.aborted) return null;
    name = answer.trim() ? personName(answer) ?? undefined : offered;
    if (name === undefined) deps.say(line("installPersonNameBad"));
  }
  // A channel named general already in the server is used as the General or renamed out of the way, as the person
  // says, before anything is made for them: the General never takes another name (IH26 CH58). The Board asks by its
  // refusal line, answered with use or rename after the server.
  const lone = new Map<string, DiscordChannel[]>();
  for (const a of accounts) if (a.platform === "discord") {
    const there = await loneGenerals(sql, lists.get(a.server!) ?? []);
    lone.set(a.server!, there);
    if (!there.length || a.general) continue;
    if (!deps.ask) { deps.say(line(words.generalThere, { person: name })); return null; }
    for (;;) {
      const answer = (await deps.ask(line(words.generalThere, { person: name })))?.trim().toLowerCase();
      if (answer === undefined || deps.signal?.aborted) return null;
      if (answer === "y" || answer === "yes") { a.general = "use"; break; }
      if (answer === "n" || answer === "no") { a.general = "rename"; break; }
    }
  }
  const id = (await sql`select nextval(pg_get_serial_sequence('people', 'id'))::int as id` as { id: number }[])[0]!.id;
  if (deps.signal?.aborted) return null;
  const own = await chosenVault(deps, sql, { id, name }, folder);
  if (own === undefined || deps.signal?.aborted) return null;
  const bin = own ? coreBin(deps) : null;
  const vault: { path: string } | { path: string; reason: string } = own ? (bin ? { path: own, reason: bin.reason } : { path: own }) : await makeVault(deps, id, name, false, deps.signal);
  if (deps.signal?.aborted) return null;
  if ("reason" in vault) { deps.say(line((deps.words ?? INSTALL_WORDS).vault, { person: name, path: vault.path, reason: String(vault.reason) })); return null; }
  const generals: string[] = [];
  const rows: { platform: Platform; place: string; name: string; channel: string | null; chatsIn: string | null; cursor?: string | null }[] = [];
  try {
    for (const a of accounts) {
      if (a.platform === "discord") {
        const discord = apps.discord!;
        const there = lone.get(a.server!) ?? [];
        const { chatsAll } = await serverFolders(sql, a.server!);
        let channel: DiscordChannel | undefined;
        if (a.general === "use" && there[0]) {
          // Used where it is: its Chats is kept only when it is in one (CH02), and it is read from its newest message
          // on, so what was written there before is no task for the General.
          channel = there[0];
          rows.push({ platform: "discord", place: channel.id, name: discordGeneral(), channel: channel.name, chatsIn: chatsAll.includes(channel.parent_id ?? "") ? channel.parent_id! : null, cursor: channel.last_message_id ?? null });
          continue;
        }
        if (a.general === "rename") for (const c of there) await discord.modifyChannel(c.id, { name: GENERAL_OLD });
        // Into the newest Chats category, with no read of the channel list, which counts against Discord's per-server
        // limit (IH28); a full one's answer looks for Chats 2, and a refusal, as of one deleted by hand, for the Chats
        // category with room (CH02 CH11). No permissions of its own: the server is the person's own (IH26).
        try {
          channel = await intoRoom(sql, discord, a.server!, "chats", (folder) => discord.makeChannel({ name: discordGeneralChannel(), type: TEXT_CHANNEL, ...(folder ? { parent_id: folder } : {}) }, a.server!), undefined, chatsAll.at(-1) ?? null, true);
        } catch (e) {
          // With no answer, or a server error, the General may be made: a channel named general that was not there
          // before and no chat holds is this one, looked for before anything is said (CH61).
          if (!unanswered(e)) throw e;
          const before = new Set((lists.get(a.server!) ?? []).map((c) => c.id));
          channel = (await loneGenerals(sql, await discord.channels(a.server!).catch(() => []))).find((c) => !before.has(c.id));
          if (!channel) throw e;
        }
        // The channel's name as Discord made it, so a rename seen later is one from that name (CH52).
        // The Chats category it is put in is kept from here, so a Chats deleted before the next channel read still
        // brings it back (CH02).
        rows.push({ platform: "discord", place: channel.id, name: discordGeneral(), channel: channel.name, chatsIn: channel.parent_id ?? null });
      } else rows.push({ platform: "telegram", place: a.account, name: await freeName(sql, generalName(name)), channel: null, chatsIn: null });
    }
  } catch (e) {
    if (e instanceof SQL.SQLError) throw e;
    // Discord made no General, or did not answer, so the person is not added: the folder made for them a moment ago
    // goes too, and the line names Discord's answer, or that it gave none, never the store (IH26 X19).
    const dir = personFolder(deps.home, id);
    if (linkFree(deps.home.root, dir) === "ok") rmSync(dir, { recursive: true, force: true });
    deps.say(unanswered(e) ? line(words.generalNoAnswer, { person: name }) : line(words.general, { person: name, said: (e as PlatformError).said }));
    return null;
  }
  // Its place is kept only now that the person is made, and the person's id is new, so no sync has recorded a first
  // commit for it yet: the named vault's own is the household's (SY07).
  if (own) nameVault(deps.home, id, own);
  await sql.begin(async (tx) => {
    const at = deps.clock.now();
    // The join to the shared notes is work to do from the moment the person is there, so a restart leaves it to do (SZ20).
    await tx`insert into people (id, name, added_at, zone_join, zone_joining) values (${id}, ${name}, ${at}, ${line("zoneJoinWaiting", { person: name })}, ${at})`;
    for (const a of accounts) await tx`insert into accounts (platform, account, person, server) values (${a.platform}, ${a.account}, ${id}, ${a.server ?? null})`;
    // A General runs its person's default, and follows it when it changes (EN37).
    const chosen = presetFor(readSettings(deps.home.settings).agents, String(id));
    // A General follows the default, which keeps a General running; a person can turn its own switch off (SL02).
    for (const r of rows) {
      await tx`insert into chats (person, platform, place, server, name, name_key, general, machine, preset, preset_follows, model, engine, channel_name, added_at, kept, chats_in, cursor)
               values (${id}, ${r.platform}, ${r.place}, ${accounts.find(a => a.platform === r.platform)?.server ?? null}, ${r.name}, ${nameKey(r.name)}, true, ${deps.machine}, ${chosen ? presetId(chosen.preset) : null}, true, null, ${chosen?.preset.engine ?? null}, ${r.channel}, ${at}, null, ${r.chatsIn}, ${r.cursor ?? null})`;
      generals.push(`${r.name} (${line(PLATFORM_NAMES[r.platform])})`);
    }
  });
  if (accounts.some(a => a.platform === "discord")) await checkAddedPerson(deps.home, sql, deps.machine, deps.clock.now());
  // The new person's vault joins the household's shared notes; a join that fails is said, and stays with the person as work still to do, taken up again until it is done (SZ20).
  const joined = await joinZone({ home: deps.home, programs: deps.programs, bun: deps.hub.bun, sql, machine: deps.machine, clock: deps.clock }, { id, name }, deps.signal);
  if (deps.signal?.aborted) return null;
  if (joined) deps.say(joined);
  return {
    person: name,
    accounts: accounts.map((a) => `${line(PLATFORM_NAMES[a.platform])} ${a.account}`).join(", "),
    chat: generals.join(", "),
    path: vault.path,
  };
}

/**
 * The vault a person already has, used where it is (IH26): the Board's folder; at the install, the one Core keeps on
 * this machine, offered when no other person uses it, or another folder the person writes, asked again until one is
 * used or new is answered. Its path; null for a new vault; undefined when nothing more is added.
 */
async function chosenVault(deps: PersonDeps, sql: SQL, person: { id: number; name: string }, folder: string): Promise<string | null | undefined> {
  const d = { home: deps.home, programs: deps.programs, sql, ...(deps.signal ? { signal: deps.signal } : {}) };
  if (folder) {
    const named = await namedVault(d, person, folder);
    if ("path" in named) return named.path;
    deps.say(line("personVaultRefused", { path: folder, reason: named.reason }));
    return undefined;
  }
  const offered = coreVault(deps.programs);
  if (!deps.ask || !offered || [...namedVaults(deps.home).values()].includes(offered)) return null;
  for (;;) {
    const answer = (await deps.ask(line("installVaultHad", { person: person.name, path: offered })))?.trim();
    if (answer === undefined || deps.signal?.aborted) return undefined;
    if (answer.toLowerCase() === "new") return null;
    const named = await namedVault(d, person, answer || offered);
    if ("path" in named) return named.path;
    deps.say(line("installVaultRefused", { path: answer || offered, person: person.name, reason: named.reason }));
  }
}

/**
 * The programs Core runs with, in a folder of the home's own beside the people's: never one behind a link, which would
 * put them, and what runs them, anywhere (X42). Null once they are there, else why not.
 */
function coreBin(deps: Pick<PersonDeps, "home" | "programs">): { reason: string } | null {
  const bin = join(deps.home.people, ".bin");
  const binAt = linkFree(deps.home.root, bin);
  if (binAt === "refused") return { reason: line("causeBehindLink", { path: bin }) };
  if (binAt === "absent") mkdirSync(bin, { recursive: true, mode: 0o700 });
  for (const program of ["git", "bun", "node"]) {
    const found = Bun.which(program, { PATH: deps.programs.path });
    if (found && !existsSync(join(bin, program))) symlinkSync(realpathSync(found), join(bin, program));
  }
  return null;
}

/**
 * The person's own vault, made by Core's setup in their own folder, named by their id, then set to that person (IH26
 * SU15). Setup runs with that folder as its home and a PATH of git, Bun and Node only, so it finds no engine to connect
 * and writes nothing of anyone's account. The id is new, so the folder is too: no vault is ever taken over, and a vault
 * a person named is never made again in its place (SR08).
 */
export async function makeVault(deps: Pick<PersonDeps, "home" | "programs" | "hub" | "clock">, id: number, person: string, again = false, signal?: AbortSignal): Promise<{ path: string } | { path: string; reason: string }> {
  if (namedVaults(deps.home).has(id)) return { path: vaultPath(deps.home, id), reason: line("installNamedNotMade") };
  const dir = personFolder(deps.home, id);
  const vault = join(dir, "vault");
  const core = coreCommand(deps.programs, deps.hub.bun);
  if (!core) return { path: vault, reason: line("turnNoCore") };
  // Made again by self-repair only where the vault itself is missing: its person's folder may hold their other files,
  // and whatever is there is never replaced (SR08).
  if (existsSync(again ? vault : dir)) return { path: vault, reason: line("installFolderThere") };
  // Made again only where neither the vault nor any folder on its way is a link (X42).
  if (again && (linkFree(deps.home.root, dir) === "refused" || linkFree(deps.home.root, vault) !== "absent")) return { path: vault, reason: line("installFolderThere") };
  const bin = coreBin(deps);
  if (bin) return { path: vault, reason: bin.reason };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = { PATH: join(deps.home.people, ".bin"), HOME: dir, LANG: "C.UTF-8" };
  // Core runs in its own process group, waited for without holding up the process that asks, ended at its deadline or a
  // stop (SR01): one that did not end is a failure with no words of its own.
  const run = (args: string[]) => runProgram([...core, ...args], { env, cwd: dir, clock: deps.clock, withinMs: 120_000, ...(signal ? { signal } : {}) });
  const made = await run(["setup", "--vault", vault]);
  if (!made || made.code !== 0 || !existsSync(join(vault, ".git"))) return { path: vault, reason: ((made?.err || made?.out) ?? "").trim().split("\n").at(-1) ?? "" };
  const named = await run(["settings", "person", person, "--vault", vault]);
  if (!named || named.code !== 0) return { path: vault, reason: (named?.err ?? "").trim().split("\n").at(-1) ?? "" };
  return { path: vault };
}
