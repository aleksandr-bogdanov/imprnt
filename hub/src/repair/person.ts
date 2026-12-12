import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import { readHealth } from "../machine.ts";
import { providerName } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import { settleWarnings, type Finding, type MachineHealth } from "../store/store.ts";
import { machineShown } from "../sync/copies.ts";
import { answersHeld } from "../sync/serve.ts";
import type { Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";

// What only a person can fix (SR16): the warning says what to do there, on the Board or at that machine, and the Hub
// deletes nothing. An engine login a refusal showed is gone gets Log in; one its seam classified as refused by a locked
// keychain says to unlock that Mac; a program whose install needed the admin password, as the Board's Install found,
// names it until the program is there; a full disk names its free space and the Disk space needed setting, and what of
// it the fetch answers in the sync folder hold, which the Hub removes itself.

const NO_TODO = { key: "repairNoTodo" } as const;

/** `health` measures this machine; the system's own unless a test hands a reading. */
export async function personProblems(d: { home: Home; sql: SQL; clock: Clock; machine: string; health?: () => MachineHealth; programs?: Machine }): Promise<void> {
  const found: Finding[] = [];
  const machine = await machineShown(d.sql, d.machine);
  const agents = readSettings(d.home.settings).agents;
  const refused = await d.sql`select provider, login, locked from logins where machine = ${d.machine} and (state = 'broken' or locked) order by provider, login` as { provider: string; login: string; locked: boolean }[];
  for (const r of refused) {
    const keychain = r.locked;
    found.push({
      kind: "needs-person", subject: keychain ? "keychain" : `login:${r.provider}:${r.login}`, todo: NO_TODO, facts: [],
      what: keychain ? { key: "repairKeychain", slots: { machine } } : { key: "repairEngineLogin", slots: { engine: String(providerName(agents, r.provider)), machine } },
    });
  }
  const h = await (d.health ?? (() => readHealth(d.home.root)))();
  // The disk's free space already has the fetch answers' bytes taken out, so the limit is the setting alone; a warning
  // names what the answers hold, which the Board removes itself once they are older than Longest run (BD03).
  const { diskNeeded: limit, longestRun } = readSettings(d.home.settings).settings;
  if (h.diskTotalGb > 0 && h.diskFreeGb < limit) {
    const bytes = answersHeld(d.home);
    const held = bytes > 0 ? Math.max(0.1, Math.round((bytes / 1024 ** 3) * 10) / 10) : 0;
    found.push({ kind: "needs-person", subject: "disk", todo: NO_TODO, facts: [], what: held > 0
      ? { key: "repairDiskFullSending", slots: { machine, free: h.diskFreeGb, limit, held, minutes: longestRun } }
      : { key: "repairDiskFull", slots: { machine, free: h.diskFreeGb, limit } } });
  }
  await settleWarnings(d.sql, d.machine, ["needs-person"], found, d.clock.now());
  // An install that needed the admin password stays said until its program is there (SR16 X06).
  const admin = await d.sql`select key from warnings where machine = ${d.machine} and kind = 'needs-admin'` as { key: string }[];
  for (const w of admin) {
    const program = w.key.slice(w.key.indexOf("needs-admin:") + "needs-admin:".length);
    if (d.programs && Bun.which(program, { PATH: d.programs.path }) !== null) await settleWarnings(d.sql, d.machine, ["needs-admin"], [], d.clock.now(), program);
  }
}
