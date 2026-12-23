import { existsSync } from "node:fs";
import type { SQL } from "bun";
import { afterNow, detailNow, heldProgress, olderProgress, readSettings, saveSettings, underSettingsLock } from "../settings/settings.ts";

/**
 * An older Hub's choices of Progress in chat, made the ones that stand in their place (PC12 PC17), for the household and
 * for each chat, once: the chats' column for showing an hourglass goes with it. A chat may have set one choice alone, so
 * each is read against what the household's file held then.
 */
export async function upgradeProgress(sql: SQL, settingsFile: string): Promise<void> {
  await underSettingsLock(sql, async (tx) => {
    const read = readSettings(settingsFile);
    if (read.problem || read.copy) return;
    if ((await tx`select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'chats' and column_name = 'while_working'`).length) {
      const s = read.settings;
      const was = heldProgress(read.text);
      const own = await tx`select id, while_working, after_answer, detail from chats where while_working is not null or after_answer is not null or detail is not null` as
        { id: number; while_working: string | null; after_answer: string | null; detail: string | null }[];
      for (const c of own) {
        const working = [c.while_working ?? was.whileWorking, c.detail ?? was.detail] as const;
        const shown = detailNow(...working);
        const detail = c.detail !== null || c.while_working === "reaction" || shown !== s.detail ? shown : null;
        // A chat that followed the household's Keep kept its own card there, which the household's line may not be.
        const left = afterNow(...working, c.after_answer ?? was.afterAnswer);
        const after = c.after_answer !== null || (keeps(was.afterAnswer) && left !== s.afterAnswer) ? left : null;
        await tx`update chats set detail = ${detail}, after_answer = ${after} where id = ${c.id}`;
      }
      await tx`alter table chats drop column while_working`;
      // Every event as the engine reported it, which nothing shows any more. The column stays: a machine still on that
      // Hub writes to it until its own update.
      await tx`update cards set reported = '[]' where reported <> '[]'`;
    }
    if (olderProgress(read.text) && existsSync(settingsFile)) saveSettings(settingsFile, {}, read.version);
  });
}

/** Whether what stayed after the reply was the card itself: by its word, or by a file that names nothing. */
const keeps = (afterAnswer: unknown) => afterAnswer === undefined || afterAnswer === "keep";
