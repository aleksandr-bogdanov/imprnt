import { Discord } from "./discord.ts";
import { usedServers, serverFolders } from "./servers.ts";
import type { SQL } from "bun";
import { joinedTo } from "../machines/joined.ts";
import type { Home } from "../home.ts";
import { checkLockKey, settleWarnings, type Finding } from "../store/store.ts";
import { line, type LineKey } from "../text/catalog.ts";
import type { WarningLine } from "../text/warning-names.ts";
import type { Platform, Right } from "./app.ts";
import { PLATFORM_NAMES } from "./intake.ts";
import { listed } from "./posts.ts";
import { openApps } from "./runtime.ts";

// The bot's rights (IH15): after the install and at every check, every right the bot needs is tested on each platform.
// Optional Discord features warn independently; their permissions cannot stop ordinary messages (CH09 PC10).

const FEATURES: Partial<Record<Right, WarningLine>> = {
  audit: "rightsAuditWhat", reactions: "rightsReactionsWhat", files: "rightsFilesWhat",
  channels: "rightsChannelsWhat",
  threadsPublic: "rightsThreadsWhat", threadsPrivate: "rightsThreadsWhat", threadsSend: "rightsThreadsWhat",
};

/**
 * A right missing in one chat's channel or one folder touches only the chats there (IH15): Manage Roles and Manage
 * Channels there are warnings, and only rights missing on the server stop every chat on it.
 */
const LOCAL_FEATURES: Partial<Record<Right, WarningLine>> = { ...FEATURES, roles: "rightsRolesWhat" };
/**
 * A folder holds no chat to stop: whatever it lacks is a warning for what really fails there (IH15). Hidden, the bot
 * cannot make or move channels in it; without Manage Roles it cannot change the folder's own settings, while each
 * chat's channel keeps its own.
 */
const FOLDER_FEATURES: Partial<Record<Right, WarningLine>> = { view: "rightsFolderHiddenWhat", channels: "rightsChannelsWhat", roles: "rightsFolderRolesWhat" };

export const RIGHT_NAMES: Record<Right, LineKey> = {
  content: "rightContent", view: "rightView", send: "rightSend", documents: "rightDocuments", history: "rightHistory", files: "rightFiles", reactions: "rightReactions", channels: "rightChannels", roles: "rightRoles", audit: "rightAudit",
  threadsPublic: "rightThreadsPublic", threadsPrivate: "rightThreadsPrivate", threadsSend: "rightThreadsSend", readAll: "rightReadAll",
};

/** The check's findings about the bot's rights, and the warnings it keeps for a platform it could not ask. */
export async function botRights(home: Home, sql: SQL): Promise<{ findings: Finding[]; keep: string[]; passed: boolean }> {
  const out: { findings: Finding[]; keep: string[]; passed: boolean } = { findings: [], keep: [], passed: true };
  const apps = await openApps(home, sql);
  const bots = await sql`select platform from bots` as { platform: Platform }[];
  // Only the main machine hosts bots (IH10); there, a missing token means the rights cannot be checked.
  out.passed = joinedTo(home) !== null || bots.every(bot => apps[bot.platform] !== undefined);
  for (const bot of bots) if (!apps[bot.platform]) {
    const kept = await sql`select key from warnings where kind in ('bot-rights', 'bot-feature-rights') and key like ${`%:${bot.platform}:%`}`;
    out.keep.push(...kept.map((k: { key: string }) => k.key));
  }
  for (const [platform, app] of Object.entries(apps) as [Platform, NonNullable<(typeof apps)[Platform]>][]) {
    if (app instanceof Discord) {
      try {
        if (await app.missingContent()) {
          out.passed = false;
          out.findings.push({ kind: "bot-rights", subject: "discord:content", what: { key: "rightsWhat", slots: { rights: line("rightContent"), place: line("platformDiscord") } }, todo: { key: "rightsTodo", slots: { platform: line("platformDiscord"), place: line("platformDiscord") } }, facts: [] });
        }
      } catch {
        out.passed = false;
        const kept = await sql`select key from warnings where kind = 'bot-rights' and key like '%:discord:content'`;
        out.keep.push(...kept.map((k: { key: string }) => k.key));
      }
    }
    const servers: (string | null)[] = platform === "discord" ? await usedServers(sql) : [null];
    for (const server of servers) {
      const chats = await sql`select place, name from chats where platform = ${platform} and (${server}::text is null or server = ${server}) and place is not null and gone_at is null` as { place: string; name: string }[];
      // Discord's Chats and Archive folders, where the Hub makes and moves channels and sets who writes (IH28). One the
      // bot cannot view is named by its place among them, since Discord does not give its name.
      const sf = server ? await serverFolders(sql, server) : null;
      const folderNames = (ids: string[], name: string) => ids.map((place, i) => ({ place, name: i ? `${name} ${i + 1}` : name }));
      const folders = [...folderNames(sf?.chatsAll ?? [], "Chats"), ...folderNames(sf?.archives ?? [], "Archive")];
      const named = [...chats, ...folders];
      const scope = server ? `${platform}:${server}` : platform;
      try {
        let serverName: string | null = null;
        if (app instanceof Discord && server) {
          const joined = (await app.guilds()).find(g => g.id === server);
          serverName = joined?.name ??
            (await sql`select name from discord_servers where id = ${server}`)[0]?.name ?? line("platformDiscord");
          if (!joined) {
            out.passed = false;
            out.findings.push({ kind: "bot-rights", subject: `${scope}:membership`, what: { key: "rightsNotJoined", slots: { place: serverName! } }, todo: { key: "rightsInvite", slots: { url: await app.invite(server) } }, facts: [] });
            continue;
          }
          await sql`insert into discord_servers (id, name) values (${server}, ${serverName}) on conflict (id) do update set name = excluded.name`;
        }
        const missing = app instanceof Discord ? await app.missingRights(chats.map(c => c.place), folders.map(f => f.place), server ?? undefined, sf?.archives ?? []) : await app.missingRights(chats.map(c => c.place));
        // A required right missing on the server stops every chat there: its one warning names every right the server
        // lacks, and no warning of a feature there says that chats still work (X19 X35).
        const stopped = missing.some(m => m.server && m.rights.some(r => !FEATURES[r]));
        for (const m of missing) {
          if (m.unknown) {
            out.passed = false;
            const kept = await sql`select key from warnings where kind in ('bot-rights', 'bot-feature-rights') and (key like ${`%:${scope}:${m.place}`} or key like ${`%:${scope}:${m.place}:%`})` as { key: string }[];
            out.keep.push(...kept.map((k) => k.key));
            continue;
          }
          const local = m.name ?? named.find((c) => c.place === m.place)?.name;
          const place = serverName ? (local ? `${serverName} · ${local}` : serverName) : local ?? m.place;
          const folder = folders.some(f => f.place === m.place);
          const features: Partial<Record<Right, WarningLine>> = m.archive ? Object.fromEntries(m.rights.map(r => [r, "rightsThreadsWhat"]))
            : platform !== "discord" ? {} : m.server ? (stopped ? {} : FEATURES)
            : folder ? FOLDER_FEATURES : LOCAL_FEATURES;
          // One warning per feature: the rights one feature needs are one cause (X35), keyed by that feature's first
          // right, so the warning stays the same whichever of them is missing.
          const keys = [...new Set(m.rights.map((r) => features[r]))].filter((feature) => !stopped || !feature);
          for (const feature of keys) {
            const missing = m.rights.filter((r) => features[r] === feature);
            if (!feature) out.passed = false;
            const rights = listed(missing.map((r) => line(RIGHT_NAMES[r])));
            const first = m.archive ? "archive" : (Object.keys(features) as Right[]).find((r) => features[r] === feature);
            out.findings.push({
              kind: feature ? "bot-feature-rights" : "bot-rights", subject: `${scope}:${m.server ? "server" : m.place}${feature ? `:${first}` : ""}`,
              what: { key: feature ?? "rightsWhat", slots: { rights, place } },
              todo: { key: "rightsTodo", slots: { platform: { key: PLATFORM_NAMES[platform] }, place } }, facts: [],
            });
          }
        }
      } catch {
        out.passed = false;
        // A platform the check could not ask keeps what was known: the check did not see the cause go (X06).
        const kept = await sql`select key from warnings where kind in ('bot-rights', 'bot-feature-rights') and key like ${`%:${scope}:%`}` as { key: string }[];
        out.keep.push(...kept.map((k) => k.key));
      }
    }
  }
  return out;
}


/** An added Discord person is usable immediately; reconcile the rights observed now, keeping warnings for anything the check could not ask. */
export async function checkAddedPerson(home: Home, sql: SQL, machine: string, at: Date): Promise<void> {
  await sql.begin(async tx => {
    // The lock belongs to this transaction, including when a chat runtime supplies a pooled connection.
    await tx`select pg_advisory_xact_lock(hashtext(${checkLockKey(machine)}))`;
    const result = await botRights(home, tx);
    await settleWarnings(tx, machine, ["bot-rights", "bot-feature-rights"], result.findings, at, undefined, result.keep);
  });
}
