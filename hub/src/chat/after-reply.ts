import { existsSync } from "node:fs";
import type { SQL } from "bun";
import { keepsCard, keptAfter, readSettings, saveSettings, underSettingsLock, type Detail, type WhileWorking } from "../settings/settings.ts";

/**
 * An older Hub's Keep, the card left under the reply at the detail it worked with, made the level of its own that shows
 * the same (PC12). A chat may have set one of its three choices alone, so each is read against the household's. A chat's
 * own Keep always moves, as nothing sets it any more. A chat that followed the household's Keep with other choices of its
 * own moves only while the settings file is an older Hub's: from then on it follows the household like any other.
 */
export async function upgradeAfterReply(sql: SQL, settingsFile: string): Promise<void> {
  await underSettingsLock(sql, async (tx) => {
    const read = readSettings(settingsFile);
    if (read.problem || read.copy) return;
    const s = read.settings;
    const older = keepsCard(read.text);
    const own = await tx`select id, while_working, after_answer, detail from chats
                         where after_answer = 'keep' or (${older} and after_answer is null and (while_working is not null or detail is not null))` as
      { id: number; while_working: WhileWorking | null; after_answer: "keep" | null; detail: Detail | null }[];
    for (const c of own) {
      const shown = keptAfter(c.while_working ?? s.whileWorking, c.detail ?? s.detail);
      if (c.after_answer === "keep" || shown !== s.afterAnswer) await tx`update chats set after_answer = ${shown} where id = ${c.id}`;
    }
    if (older && existsSync(settingsFile)) saveSettings(settingsFile, {}, read.version);
  });
}
