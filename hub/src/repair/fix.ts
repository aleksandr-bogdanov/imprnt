import type { SQL } from "bun";
import { machineLogin, vaultPath } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { rmSync } from "node:fs";
import { asJob } from "../chat/jobs.ts";
import { entryChat, storeLine, type ChatRow } from "../chat/posts.ts";
import { ask, claim, QuestionRefused, registerKind, type QuestionRow } from "../chat/questions.ts";
import type { Clock } from "../clock.ts";
import { runTurn, type TurnDeps, type TurnResult } from "../engines/driver.ts";
import { DRIVERS } from "../engines/engines.ts";
import { findPreset } from "../engines/presets.ts";
import { gated } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import type { Said } from "../store/store.ts";
import { line, type Line } from "../text/catalog.ts";
import { said } from "../text/said.ts";
import { openRecord, recordLeft, registerOwner } from "../chat/cutoff.ts";
import { checkBefore, endWrites } from "../zone/turn-line.ts";
import { afterTurnSync, headsOf } from "../sync/requests.ts";

// "Fix with an agent" (SR20 SR21): a warning code cannot repair for certain, such as a failed merge, a broken vault
// file or a dashboard whose charts fail, offers it on the Board. The press claims the warning, one fix at a time. The
// household's own engine makes a plan in a turn with every tool off, the warning and its facts handed to it in its
// prompt, so it changes nothing; the plan is a question with Yes, and only the yes approves the fix, which then runs as
// a turn of its own with Core's tools on the owner's notes, or on the asker's for the shared zone and the Hub's parts,
// its receipts kept (X10 SZ17). A problem in one person's own notes goes to that person's General, and only their yes
// counts (X36); one in the shared zone or the Hub's own parts goes to everyone's, and the first yes runs it once. A full
// machine leaves the press or the yes waiting for a slot; nothing spends it.

/** The warnings that offer Fix with an agent: a failed merge of a vault copy (SY12), a broken vault file (SR20), a dashboard that fails (GF21). */
export const FIX_KINDS = new Set(["sync-failed", "vault-broken", "grafana-query"]);

/** Whose own notes a warning is about: a vault copy's person; null for the zone and the Hub's own parts (X36). */
const ownerOf = (key: string): number | null => {
  const m = key.match(/\/(?:sync-failed|vault-broken):vault:(\d+)(?::|$)/);
  return m ? Number(m[1]) : null;
};

/**
 * A press on the Board: the warning claimed for one fix, to be planned on the warning’s machine, in place of a plan that
 * still waits for its yes: it was made from what the warning said then. "busy" while an agent plans or repairs; false
 * for a warning that offers none.
 */
export async function pressFix(sql: SQL, key: string, at: Date): Promise<"planning" | "busy" | false> {
  const w = (await sql`select kind, what from warnings where key = ${key}` as { kind: string; what: Said }[])[0];
  if (!w || !FIX_KINDS.has(w.kind)) return false;
  return await sql.begin(async (tx) => {
    const old = await tx`update fixes set state = 'replaced', done_at = ${at} where warning = ${key} and state = 'asked' returning id` as { id: number }[];
    for (const f of old) await tx`update questions set state = 'expired', decided_at = ${at} where kind = 'fix-agent' and state = 'open' and (subject->>'fix')::bigint = ${f.id}`;
    // One claim, in the store's one statement: a press while a fix of it is planned, approved or running changes nothing.
    return (await tx`insert into fixes (warning, problem, owner, pressed_at) values (${key}, ${w.what}, ${ownerOf(key)}, ${at}) on conflict do nothing returning id`).length ? "planning" : "busy";
  });
}

export interface FixDeps { sql: SQL; clock: Clock; machine: string; turn: TurnDeps; signal?: AbortSignal }

/**
 * One turn of the household's own setup, on no person's login (X43), as a job of the chat it is asked in: its answer;
 * "full" when this machine has no slot for it now, so it waits; null when it did not run to its end. Read only, it has
 * no tool. An approved fix (`fix`) is a turn as a chat's is (X32 SR21): its record opened with Vault Check's before,
 * which the tools' gate reads its asker from (X43), Core's tools on `person`'s vault, a sync asked once it committed,
 * and its writes ended with their one line and Undo in the chat.
 */
async function agentTurn(d: FixDeps, chat: number, person: number, prompt: string, fix: number | null): Promise<string | "full" | null> {
  const a = readSettings(d.turn.home.settings).agents;
  const preset = a.household ? findPreset(a, a.household) : undefined;
  if (!preset || !a.household) return null;
  const setup = { id: a.household, base: preset, preset, model: preset.model };
  const stop = new AbortController();
  const end = () => stop.abort();
  d.signal?.addEventListener("abort", end, { once: true });
  let full = false;
  let ran: { done: TurnResult | undefined } | null;
  try {
    // Through the gate every engine run passes, as a job of the chat it is for, which a retire or a held plan stops (LG15 CH17).
    ran = await gated({ sql: d.sql, clock: d.clock, machine: d.machine, home: d.turn.home }, setup, "fix", async (pass) => {
      const r = await asJob(d.sql, { chat, kind: "fix", label: line("jobFix"), machine: d.machine, at: d.clock.now(), engine: preset.engine, login: null }, stop,
        async (_c, job) => {
          if (!(await pass())) return undefined;
          const input = { preset, model: setup.model, prompt, person: String(person), vault: vaultPath(d.turn.home, person), signal: stop.signal, job };
          let folder: string | null = null;
          if (fix === null) {
            try { return await runTurn(d.turn, { ...input, readOnly: true }, DRIVERS[preset.engine], undefined, (f) => { folder = f; }); }
            finally { if (folder) rmSync(folder, { recursive: true, force: true }); }
          }
          const writes = { ...d.turn, bun: d.turn.hub.bun, machine: d.machine };
          const record = await openRecord(d.sql, { owner: "fix", message: null, chat, job, machine: d.machine, at: d.clock.now(), preset, presetId: setup.id, model: setup.model, checked: await checkBefore(writes, person, stop.signal) });
          await d.sql`update fixes set record = ${record} where id = ${fix}`;
          let taken = true;
          try {
            const before = await headsOf(d.turn.home, d.turn.programs, person);
            const result = await runTurn(d.turn, { ...input, chat, asker: person, record }, DRIVERS[preset.engine], undefined, (f) => { folder = f; });
            await afterTurnSync({ sql: d.sql, machine: d.machine, programs: d.turn.programs, home: d.turn.home }, person, before);
            await d.sql`update turn_records set ended = coalesce(ended, ${result.ended}), decided = 'fix' where id = ${record} and decided is null`;
            return result;
          } finally {
            // Its writes end within its job, their line told in the chat; writes not ended keep the record and folder for
            // its recovery (X32).
            if (folder) taken = await endWrites(writes, { person, chat, folder, record, ...(d.signal ? { signal: d.signal } : {}) });
            recordLeft(record);
            if (folder && taken) rmSync(folder, { recursive: true, force: true });
          }
        }, () => d.clock.now());
      if (r && "full" in r) full = true;
      return r?.done;
    }, (t) => t);
  } catch { return null; } finally { d.signal?.removeEventListener("abort", end); }
  if (full) return "full";
  const r = ran?.done;
  return r && r.ended === "answered" && r.text.trim() ? r.text.trim() : null;
}

/** What the agent is handed: the warning's line and each fact in its fold, the observations it plans from. */
async function observations(sql: SQL, f: { warning: string; problem: Said }): Promise<string> {
  const w = (await sql`select facts from warnings where key = ${f.warning}` as { facts: Said[] }[])[0];
  return [said(f.problem), ...(w?.facts ?? []).map((x) => said(x))].filter(Boolean).join(" ");
}

/**
 * The fixes pressed: each gets its plan from a turn with no tool, then its question with Yes; the fixes approved run.
 * Background work of the chats' repairs, which a full machine leaves waiting and a stop ends.
 */
export async function planFixes(d: FixDeps): Promise<void> {
  const sql = connect(d.turn.home, machineLogin(d.machine), undefined, 1);
  const key = `fixes:${d.machine}`;
  try {
    if (!(await sql`select pg_try_advisory_lock(hashtext(${key})) as held`)[0].held) return;
    // No worker holds these pre-turn claims any more. Spend no second approval: a new
    // press can propose a new plan, while recorded turns keep their cutoff recovery.
    await sql`update fixes set state = 'failed', done_at = ${d.clock.now()}
              where split_part(warning, '/', 1) = ${d.machine} and state = 'fixing' and record is null`;
    await localFixes(d);
  } finally {
    await sql.close();
  }
}

async function localFixes(d: FixDeps): Promise<void> {
  const open = await d.sql`select * from fixes where split_part(warning, '/', 1) = ${d.machine} and state in ('planning', 'approved') order by id` as { id: number; warning: string; problem: Said; owner: number | null; state: string; plan: string | null; approver: number | null; chat: number | null }[];
  for (const f of open) {
    if (d.signal?.aborted) return;
    if (f.state === "approved") { await runApproved(d, f); continue; }
    // The offer's line punctuates the problem itself, as it does the plan.
    const problem = said(f.problem).replace(/[.\s]+$/, "");
    const people = f.owner !== null ? [f.owner] : (await d.sql`select id from people order by id` as { id: number }[]).map((p) => Number(p.id));
    const first = await entryChat(d.sql, people[0]!);
    if (!first) continue;
    const made = await agentTurn(d, Number(first.id), people[0]!, line("repairFixPrompt", { problem: await observations(d.sql, f) }), null);
    // A full machine: the press waits for a slot, tried again at the next pass.
    if (made === "full") continue;
    // No plan came back: the press is spent and its chat told, and a new press asks again; nothing tries by itself every minute.
    const none = () => d.sql.begin(async (tx) => {
      if (!(await tx`update fixes set state = 'no-plan', done_at = ${d.clock.now()} where id = ${f.id} and state = 'planning' returning id`).length) return;
      await storeLine(tx, undefined, first, "repairFixNoPlan", { problem }, d.clock.now());
    });
    if (made === null) { await none(); continue; }
    const plan = made;
    await d.sql.begin(async (tx) => {
      if (!(await tx`update fixes set plan = ${plan}, state = 'asked' where id = ${f.id} and state = 'planning' returning id`).length) return;
      for (const person of people) {
        const chat = await entryChat(tx, person);
        if (!chat) continue;
        const shows = line("repairFixPlan", { problem, plan });
        await ask({ sql: tx, settingsFile: d.turn.home.settings, clock: d.clock }, { chat: Number(chat.id), person, kind: "fix-agent", proposal: { fix: f.id, shows } }, d.clock.now());
      }
    }).catch(async (e) => {
      // A plan too long for its chat could never be asked.
      if (!(e instanceof QuestionRefused)) throw e;
      await none();
    });
  }
}

/** An approved fix, run once in a turn of its own; a full machine leaves it approved, to run at a later pass. */
async function runApproved(d: FixDeps, f: { id: number; problem: Said; plan: string | null; owner: number | null; approver: number | null; chat: number | null }): Promise<void> {
  if (!(await d.sql`update fixes set state = 'fixing' where id = ${f.id} and state = 'approved' returning id`).length) return;
  const person = f.owner ?? Number(f.approver);
  const prompt: Line = line("repairFixRun", { problem: said(f.problem), plan: (f.plan ?? "").replace(/[.\s]+$/, "") });
  const done = await agentTurn(d, Number(f.chat), person, prompt, f.id);
  if (done === "full") { await d.sql`update fixes set state = 'approved' where id = ${f.id} and state = 'fixing'`; return; }
  await d.sql.begin(async (tx) => {
    const at = d.clock.now();
    if (!(await tx`update fixes set state = ${done === null ? "failed" : "done"}, done_at = ${at} where id = ${f.id} and state = 'fixing' returning id`).length) return;
    const [chat] = await tx`select * from chats where id = ${f.chat}` as ChatRow[];
    if (!chat) return;
    if (done === null) await storeLine(tx, undefined, chat, "repairFixFailed", {}, at);
    else await storeLine(tx, undefined, chat, "repairFixDone", { report: done }, at);
  });
}

registerKind("fix-agent", {
  // Asked only by the Hub, for a plan an agent made after a press: an agent's own Ask could otherwise approve a fix.
  ownTool: true,
  build(_deps, p) {
    return { shows: String(p.shows), subject: { what: String(p.shows), fix: Number(p.fix) }, snapshot: "", buttons: [{ label: line("buttonYes"), role: "approve" }] };
  },
  /**
   * Yes: the fix is approved once, however many people were asked, by the first yes, in the transaction that decides
   * the question, and runs at the next pass on the owner's vault for a problem in their own notes (X36). Every other
   * question of the same fix is done with it.
   */
  async run(deps, row: QuestionRow) {
    const id = Number((row.subject as { fix?: number } | null)?.fix ?? 0);
    await deps.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`fix:${id}`}))`;
      if (!(await claim(tx, row.id, "fix-agent", deps.clock.now()))) return;
      if (!(await tx`update fixes set state = 'approved', approver = ${Number(row.person)}, chat = ${Number(row.chat)} where id = ${id} and state = 'asked' returning id`).length) return;
      await tx`update questions set state = 'stale' where kind = 'fix-agent' and state = 'open' and (subject->>'fix')::bigint = ${id}`;
    });
  },
});

/**
 * A fix's turn a restart cut off (CT17): once its engine is shown gone, it is over and failed, and a new press asks
 * again; its writes end as any turn's do. It asks no cut-off question.
 */
const fixOver = async (d: { sql: SQL; clock: Clock }, record: number) => {
  await d.sql.begin(async (tx) => {
    await tx`update fixes set state = 'failed', done_at = ${d.clock.now()} where record = ${record} and state = 'fixing'`;
    await tx`update turn_records set decided = 'fix' where id = ${record} and decided is null`;
  });
};
registerOwner("fix", {
  async decide(d, rec, mayRun) { if (!mayRun) await fixOver(d, rec.id); },
  async choose() { /* A fix asks no cut-off question. */ },
  async retire(d, rec) { await fixOver(d, rec.id); },
  async question() { return { shows: "", what: "" }; },
});
