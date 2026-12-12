import { serviceBun } from "../service-bun.ts";
import { line } from "../text/catalog.ts";
import type { SQL } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Platform } from "../chat/app.ts";
import type { Clock } from "../clock.ts";
import type { TurnDeps } from "../engines/driver.ts";
import type { Runner } from "../runner.ts";
import { linkFree, type Home } from "../home.ts";
import { joinedTo } from "../machines/joined.ts";
import type { Machine } from "../prerequisites.ts";
import { causeOf, HUB_LABEL, labelOf, PARTS, type Part, type Services } from "../services.ts";
import { readSettings } from "../settings/settings.ts";
import { cloneCopy, copiesOf, keyPairs, machineShown, REMOTE, there, zoneReference } from "../sync/copies.ts";
import { cloneInto, unfinished } from "../sync/git.ts";
import type { Finding, Said } from "../store/store.ts";
import { makeVault } from "../chat/people.ts";
import { joinZone } from "../zone/join.ts";
import { CORE_MS } from "../zone/core.ts";
import type { Repair, Tried } from "./repair.ts";

// What each machine's Hub looks at to find the problems it repairs by itself (page 215), each as a Repair the engine
// tries. Looking writes nothing: an observer returns the repairs it found and the warnings it found, and the engine
// executes and settles them through X08's gate. Each observer names the kinds it looks at, so a problem of that kind
// it no longer finds is gone (X06).

export interface ObserveDeps {
  home: Home;
  sql: SQL;
  clock: Clock;
  machine: string;
  services: Services;
  programs: Machine;
  /** When the process that hosts these observers started: a connection is judged silent from then at the earliest (SR34). */
  since: Date;
  /** The chats' own reconnect of one platform's adapter, where the chats host the observer (SR34). */
  reconnect?: (platform: Platform) => void;
  /** The card loop's own pass over one chat's cards, which removes a ⏳ left after the answer (SR07). */
  keepCards?: (chat: number) => Promise<void>;
  /** The engine driver's deps, for the merge agent of a diverged copy (SR35 SY24). */
  turn?: TurnDeps;
  /** What runs git-annex for a copy's files (SY21). */
  runner?: Runner;
  /** Ends the slow work of a pass, at a shutdown or a stop asked of its job. */
  signal?: AbortSignal;
  /** The process that holds the jobs this work admits, the merge agent's among them: the supervisor's (SR03). */
  holder?: string;
}

/**
 * What an observer found: the repairs to try, and the warnings of the kinds it `warns` of, which `warns` here narrows
 * or widens for this look; `record` keeps what this look was for once its warnings are settled.
 */
export interface Looked { repairs: Repair[]; findings: Finding[]; warns?: string[]; record?: () => Promise<void> }

export interface Observer { kinds: string[]; warns?: string[]; look(d: ObserveDeps): Promise<Repair[] | Looked> }

const PART_NAMES: Record<Part, Said["key"]> = { database: "repairPartDatabase", board: "repairPartBoard", chats: "repairPartChats", repair: "repairPartRepair" };

/** The parts this machine runs: the main machine's database, Board, chats and supervisor; an added machine's chats and supervisor (IH10). */
export const wantedParts = (home: Home): Part[] => (joinedTo(home) ? ["chats", "repair"] : [...PARTS]);

/** The last line a part wrote to its log, which its service writes its errors to: what SR13's warning quotes. */
function lastError(home: Home, part: string): string | null {
  const file = join(home.logs, `${part}.log`);
  if (linkFree(home.root, file, "file") !== "ok") return null;
  const lines = readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.at(-1) ?? null;
}

/** A part stopped, as one repair: started, and failed with its last error when it stops right after its start (SR04 SR13). */
export function startPart(d: Pick<ObserveDeps, "home" | "services">, part: Part, machine: string, boot = false): Repair {
  const partName: Said = { key: PART_NAMES[part] };
  return {
    kind: "part-stopped", part, permission: "ownPrograms", partName,
    problem: { key: boot ? "problemBoot" : "problemStopped", slots: { part: partName, machine } },
    repair: { key: boot ? "repairRegister" : "repairStart", slots: { part: partName } },
    async run(): Promise<Tried> {
      // The manager's own cause when it refused the start (SR11).
      try { await d.services.start(part); } catch (e) { return { ok: false, cause: causeOf(e, { key: "repairCauseCreate" }) }; }
      if (await d.services.running(part) && (!d.services.registered || await d.services.registered(part))) return { ok: true };
      return { ok: false, cause: { key: "repairCauseStoppedAgain" }, lastError: lastError(d.home, part) };
    },
  };
}

/**
 * Parts in the wrong state (SR04 SR32). A part this machine runs that is stopped is started. A part's own service
 * definition this machine does not run, such as an added machine's Board left from before it joined, is left over from
 * an older setup and removed. Any other program with the Hub's name that runs is a stray: stopped, its file kept, and
 * never removed later, since nothing of the setup is its.
 */
export const partsObserver: Observer = {
  kinds: ["part-stopped", "program-stray", "program-left"],
  async look(d) {
    if (!d.services.starts) return [];
    const machine = await machineShown(d.sql, d.machine);
    const out: Repair[] = [];
    const wanted = wantedParts(d.home);
    for (const part of wanted) {
      if (!(await d.services.running(part))) out.push(startPart(d, part, machine));
      else if (d.services.registered && !(await d.services.registered(part))) out.push(startPart(d, part, machine, true));
    }
    const ours = new Set<string>(PARTS.map(labelOf));
    const wantedLabels = new Set(wanted.map(labelOf));
    for (const p of await d.services.programs()) {
      if (!HUB_LABEL.test(p.label) || wantedLabels.has(p.label)) continue;
      // Named by its own part of the label: a service's whole name is never shown (X03).
      const partName: Said = { key: "repairPartProgram", slots: { name: p.label.slice(p.label.lastIndexOf(".") + 1) } };
      if (ours.has(p.label) && p.file !== null) {
        out.push({
          kind: "program-left", part: p.label, permission: "ownPrograms", partName,
          problem: { key: "problemLeftOver", slots: { part: partName, machine } },
          repair: { key: "repairRemove", slots: { part: partName } },
          async run(): Promise<Tried> {
            try { await d.services.removeProgram(p.label); return { ok: true }; } catch (e) { return { ok: false, cause: causeOf(e, { key: "repairCauseRemove" }) }; }
          },
        });
      } else if (!ours.has(p.label) && p.running) {
        out.push({
          kind: "program-stray", part: p.label, permission: "ownPrograms", partName,
          problem: { key: "problemStray", slots: { part: partName, machine } },
          repair: { key: "repairStopKeep", slots: { part: partName } },
          async run(): Promise<Tried> {
            try { await d.services.stopProgram(p.label); return { ok: true }; } catch (e) { return { ok: false, cause: causeOf(e, { key: "repairCauseRemove" }) }; }
          },
        });
      }
    }
    return out;
  },
};

/**
 * A chat connection with no sign of life from its platform for the connection wait (SR34): the time of its last read
 * that came back, Telegram's one read or Discord's newest, on the machine that reads them. Its adapter is reconnected
 * then, not at the next check run, and nothing else: the turns running in the same process go on. The try is proven
 * only by a read newer than it, so the problem stays found, and its tries count, until a read comes (SR30 SR11).
 */
export const connectionObserver: Observer = {
  kinds: ["connection"],
  async look(d) {
    if (joinedTo(d.home) || !d.reconnect) return [];
    const s = readSettings(d.home.settings).settings;
    const now = d.clock.now().getTime();
    const machine = await machineShown(d.sql, d.machine);
    const bots = await d.sql`select b.platform, greatest(b.read_at, (select max(c.read_at) from chats c where c.platform = b.platform)) as at,
                               (select max(t) from repairs r, unnest(r.tries) t where r.machine = ${d.machine} and r.kind = 'connection' and r.part = b.platform) as tried
                             from bots b order by b.platform` as { platform: Platform; at: Date | null; tried: Date | null }[];
    const out: Repair[] = [];
    for (const b of bots) {
      const read = b.at ? new Date(b.at).getTime() : 0;
      // A read since the last try is the proof it worked; with none, it is still the same silence.
      if (b.tried && read > new Date(b.tried).getTime()) continue;
      const last = Math.max(read, d.since.getTime());
      if (!b.tried && now - last < s.connectionWait * 60_000) continue;
      const silent = Math.floor((now - last) / 60_000);
      const platform = line(b.platform === "discord" ? "platformDiscord" : "platformTelegram");
      out.push({
        kind: "connection", part: b.platform, permission: "ownPrograms", partName: { key: "repairPartChats" },
        problem: { key: "problemConnection", slots: { platform, machine } },
        repair: { key: "repairRestartConnection", slots: { platform } },
        worked: (time) => ({ key: "repairConnection", slots: { time, platform, machine, minutes: silent } }),
        async run(): Promise<Tried> {
          d.reconnect!(b.platform);
          return { ok: "pending", cause: { key: "repairCauseStillSilent" } };
        },
      });
    }
    return out;
  },
};

/**
 * Two clocks for a chat (SR05), from the turn's real tool lifecycle on its card: each tool command the engine runs has
 * its own start, and the oldest still running is judged against the command limit, so one ending never ages another;
 * with none running, its last sign of life, a text, a tool's start or its end, against the stall time. A turn waiting
 * for a person's press on a question it asked is never timed out: the question waits with no time limit (AP21 AP05).
 * A message that waits behind a running turn has no card started and is never looked at. A turn found stuck is
 * stopped as a press of Stop stops it, so its machine ends the engine and the message is never sent again (CT03 PC30).
 */
export const stallObserver: Observer = {
  kinds: ["stuck"],
  async look(d) {
    const s = readSettings(d.home.settings).settings;
    const now = d.clock.now().getTime();
    const open = await d.sql`select k.message, k.started_at, k.last_step_at, c.name,
                               (select min(v::timestamptz) from jsonb_each_text(k.commands) as r(id, v)) as oldest
                             from cards k join messages m on m.id = k.message join chats c on c.id = k.chat
                             where c.machine = ${d.machine} and k.started_at is not null and not k.stop_asked
                               and m.outcome is null and m.answered_at is null
                               and not exists (select 1 from questions q where q.chat = k.chat and q.state = 'open' and q.asked_at >= k.started_at)
                               and exists (select 1 from jobs j where j.chat = k.chat and j.kind = 'turn' and j.stopped_at is null) order by k.message` as
      { message: number; started_at: Date; last_step_at: Date | null; name: string; oldest: Date | null }[];
    const out: Repair[] = [];
    for (const t of open) {
      const command = t.oldest !== null;
      const since = new Date(t.oldest ?? t.last_step_at ?? t.started_at).getTime();
      const limit = (command ? s.commandLimit : s.stallTime) * 60_000;
      if (now - since < limit) continue;
      const minutes = Math.floor((now - since) / 60_000);
      out.push({
        kind: "stuck", part: String(t.message), permission: "stuckWork", partName: { key: "repairPartChats" },
        problem: { key: command ? "problemCommandLong" : "problemModelSilent", slots: { chat: t.name, minutes } },
        repair: { key: "repairRestartChat", slots: { chat: t.name } },
        async run() {
          // Stopped as a Stop stops it, with its own cause on the card: the message is never sent again (CT03).
          await d.sql`update cards set stop_asked = true, stop_cause = 'brokeStall' where message = ${t.message} and started_at is not null`;
          return { ok: true };
        },
      });
    }
    return out;
  },
};

/**
 * A ⏳ still on a chat a minute after its message's answer landed or its turn ended (SR07): the card loop's own pass
 * takes it off, the one way the Hub removes it, under the same Its own messages permission.
 */
export const hourglassObserver: Observer = {
  kinds: ["hourglass"],
  async look(d) {
    if (joinedTo(d.home) || !d.keepCards) return [];
    const before = new Date(d.clock.now().getTime() - 60_000);
    const left = await d.sql`select k.message, k.chat, c.name from cards k join messages m on m.id = k.message join chats c on c.id = k.chat
                             where k.hourglass is not null and ((m.delivered_at is not null and m.delivered_at < ${before})
                               or (m.outcome is not null and coalesce(m.answered_at, m.started_at, m.received_at) < ${before})) order by k.message` as
      { message: number; chat: number; name: string }[];
    return left.map((g): Repair => ({
      kind: "hourglass", part: String(g.message), permission: "ownMessages", partName: { key: "repairPartChats" },
      problem: { key: "problemHourglass", slots: { chat: g.name } },
      repair: { key: "repairRemoveHourglass" },
      async run() {
        await d.keepCards!(Number(g.chat));
        const still = (await d.sql`select 1 from cards where message = ${g.message} and hourglass is not null`).length > 0;
        return still ? { ok: false, cause: { key: "repairCauseRemove" } } : { ok: true };
      },
    }));
  },
};

/**
 * A vault copy, zone copy or zone reference missing on this machine (SR08): its install step makes it and only creates,
 * so a copy that is there, however wrong it looks, is never replaced. The main machine's own vault, which no other
 * copy is made from, is made again by Core's setup as the household step makes it; another machine's copy is cloned
 * from its reference; the zone's reference is made from a copy of the zone, as the first join makes it.
 */
export const copiesObserver: Observer = {
  kinds: ["copy-missing"],
  async look(d) {
    const machine = await machineShown(d.sql, d.machine);
    const out: Repair[] = [];
    const copies = await copiesOf(d.home, d.sql);
    for (const c of copies) {
      if (c.unread || there(c.path)) continue;
      const name = await copyWords(d.sql, c.kind, c.person);
      out.push({
        kind: "copy-missing", part: c.id, permission: "installSteps", partName: name,
        problem: { key: "problemVaultMissing", slots: { vault: name, machine } },
        repair: { key: "repairCreateVault", slots: { vault: name } },
        async run() {
          // Made only where nothing is: a copy put there meanwhile is left as it is.
          if (there(c.path)) return { ok: true };
          if (c.remote === null) {
            const person = (await d.sql`select name from people where id = ${c.person}` as { id: number; name: string }[])[0]?.name ?? "";
            const made = await makeVault({ home: d.home, programs: d.programs, hub: { bun: serviceBun(d.programs.path) }, clock: d.clock }, c.person, person, true, d.signal);
            if ("reason" in made) return { ok: false, cause: { key: "repairCauseCreate" } };
            // Joined again to the household's shared notes, as a new person's vault is, where there are any (SZ20).
            if (!there(zoneReference(d.home))) return { ok: true };
            const joined = await joinZone({ home: d.home, programs: d.programs, bun: serviceBun(d.programs.path), sql: d.sql, machine: d.machine, clock: d.clock }, { id: c.person, name: person }, d.signal);
            return joined === null ? { ok: true } : { ok: false, cause: { key: "repairCauseCreate" } };
          }
          const failed = await cloneCopy(d.home, d.programs, c, keyPairs(d.home), d.signal ?? AbortSignal.timeout(30 * 60_000));
          return failed ? { ok: false, cause: { key: "repairCauseCreate" } } : { ok: true };
        },
      });
    }
    // The zone's reference, on the main machine, made from the first copy of the zone there is: tried before any vault
    // of the same pass, so a vault made again in it joins the zone it finds there.
    const zone = copies.find((c) => c.kind === "zone" && there(c.path));
    if (!joinedTo(d.home) && zone && !there(zoneReference(d.home))) {
      const name: Said = { key: "repairZoneReference" };
      out.unshift({
        kind: "copy-missing", part: "zone", permission: "installSteps", partName: name,
        problem: { key: "problemVaultMissing", slots: { vault: name, machine } },
        repair: { key: "repairCreateVault", slots: { vault: name } },
        async run(): Promise<Tried> {
          // Made from the zone as it is, a bare clone of the copy, the clone's own name of it forgotten: nothing of the
          // zone is written, its rules and what it ignores among them (SR08).
          if (there(zoneReference(d.home))) return { ok: true };
          const made = await cloneInto({ home: d.home, programs: d.programs, from: zone.path, into: zoneReference(d.home), args: ["--bare", "--no-hardlinks", "--origin", REMOTE], forget: REMOTE, ...(d.signal ? { signal: d.signal } : {}) });
          return made.code === 0 ? { ok: true } : { ok: false, cause: { key: "repairCauseCreate" } };
        },
      });
    }
    // A vault on the main machine that is there but holds no copy of the zone, as one made again whose join did not
    // finish leaves it: its copy of the zone is missing, and its join, which does each step once, is tried on its own.
    // One a join is running for now, as Add a person's own, is left to it.
    if (!joinedTo(d.home) && there(zoneReference(d.home))) {
      const since = new Date(d.clock.now().getTime() - CORE_MS);
      const people = await d.sql`select id, name from people where zone_joining is null or zone_joining < ${since} order by id` as { id: number; name: string }[];
      for (const p of people) {
        const v = copies.find((c) => c.kind === "vault" && c.person === Number(p.id));
        if (!v || v.unread || !there(join(v.path, ".git")) || copies.some((c) => c.kind === "zone" && c.person === v.person)) continue;
        const name = await copyWords(d.sql, "zone", v.person);
        out.push({
          kind: "copy-missing", part: `zone:${v.person}`, permission: "installSteps", partName: name,
          problem: { key: "problemVaultMissing", slots: { vault: name, machine } },
          repair: { key: "repairCreateVault", slots: { vault: name } },
          async run(): Promise<Tried> {
            const joined = await joinZone({ home: d.home, programs: d.programs, bun: serviceBun(d.programs.path), sql: d.sql, machine: d.machine, clock: d.clock }, { id: v.person, name: p.name }, d.signal);
            return joined === null ? { ok: true } : { ok: false, cause: { key: "repairCauseCreate" } };
          },
        });
      }
    }
    return out;
  },
};

/** A copy as people call it: a person's vault, or their copy of the shared notes. */
export async function copyWords(sql: SQL, kind: "vault" | "zone", person: number): Promise<Said> {
  const name = (await sql`select name from people where id = ${person}` as { name: string }[])[0]?.name ?? "";
  return { key: kind === "vault" ? "repairVaultOf" : "repairZoneOf", slots: { person: name } };
}

/** Whether a copy holds an unfinished git operation, which leaves it broken for the sync (SY04). */
export const brokenCopy = (path: string) => existsSync(join(path, ".git")) && unfinished(path);

/**
 * Work the Hub would do again by itself, held back by a permission that is off (X08): a voice note or file whose
 * download failed, a backup that failed, a status card left as it was. Each is one problem only while its permission
 * is off, so the engine warns of it instead, and the warning goes once the work is done or the permission is on; the
 * loops that do the work ask the same permission themselves.
 */
export const deferredObserver: Observer = {
  kinds: ["deferred-voice", "deferred-backup", "deferred-status"],
  async look(d) {
    const s = readSettings(d.home.settings).settings;
    const machine = await machineShown(d.sql, d.machine);
    const out: Repair[] = [];
    const held = (kind: string, part: string, permission: Repair["permission"], problem: Said, repair: Said): Repair =>
      ({ kind, part, permission, partName: { key: "repairPartChats" }, problem, repair, run: async () => ({ ok: true }) });
    if (s.voiceNotes === "off" && !joinedTo(d.home)) {
      const n = (await d.sql`select count(*)::int as n from files where saved_at is null and not too_big and tries > 0` as { n: number }[])[0]!.n;
      if (n) out.push(held("deferred-voice", "files", "voiceNotes", { key: "problemDeferredFiles", slots: { n, machine } }, { key: "repairFetchAgain" }));
    }
    if (s.backups === "off") {
      const n = (await d.sql`select count(*)::int as n from backup_work where machine = ${d.machine} and due and tries > 0` as { n: number }[])[0]!.n;
      if (n) out.push(held("deferred-backup", "backup", "backups", { key: "problemDeferredBackup", slots: { machine } }, { key: "repairBackupAgain" }));
    }
    if (s.ownMessages === "off" && !joinedTo(d.home)) {
      const n = (await d.sql`select count(*)::int as n from cards where held and not settled` as { n: number }[])[0]!.n;
      if (n) out.push(held("deferred-status", "cards", "ownMessages", { key: "problemDeferredStatus", slots: { n } }, { key: "repairUpdateStatus" }));
    }
    return out;
  },
};
