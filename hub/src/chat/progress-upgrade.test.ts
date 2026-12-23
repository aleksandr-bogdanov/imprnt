import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { doneAll, onDone } from "../test-home.ts";
import { upgradeProgress } from "./progress-upgrade.ts";
import { ADMIN_LOGIN } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { chatHome } from "./test-chats.ts";

afterEach(doneAll, 60_000);

test("[PC12][PC17] an older Hub's choices of Progress in chat become the ones in their place, for the household and each chat, once", async () => {
  const h = await chatHome();
  // The upgrade runs as the store's administrator, before anything serves.
  const admin = connect(h.t.home, ADMIN_LOGIN);
  onDone(async () => { await admin.close({ timeout: 0 }); });
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const file = h.t.home.settings;
  const held = () => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const now = async () => {
    await upgradeProgress(admin, file);
    const s = readSettings(file).settings;
    const [c] = await h.sql`select detail, after_answer from chats where id = ${dc!.id}`;
    return [s.detail, s.afterAnswer, c.detail, c.after_answer];
  };
  /** The household and one chat as the older Hub left them, upgraded: the household's two choices, then the chat's own. */
  const from = async (household: Record<string, unknown>, own: { while_working?: string; detail?: string; after_answer?: string } = {}) => {
    const { afterAnswer: _, whileWorking: __, detail: ___, ...rest } = held();
    writeFileSync(file, JSON.stringify({ ...rest, ...household }));
    await admin.unsafe("alter table chats add column if not exists while_working text; alter table cards add column if not exists reported jsonb not null default '[]'");
    await h.sql`update chats set while_working = ${own.while_working ?? null}, detail = ${own.detail ?? null}, after_answer = ${own.after_answer ?? null} where id = ${dc!.id}`;
    const got = await now();
    expect(held()).not.toHaveProperty("whileWorking");
    expect(held().afterAnswer).toBe(got[1]);
    expect(await now()).toEqual(got);
    return got;
  };
  // The household's: an hourglass and the time alone are the current step, every event is every step.
  expect(await from({ afterAnswer: "line", whileWorking: "reaction", detail: "trail" })).toEqual(["actions", "line", null, null]);
  expect(await from({ afterAnswer: "line", detail: "off" })).toEqual(["actions", "line", null, null]);
  expect(await from({ afterAnswer: "everything", detail: "everything" })).toEqual(["trail", "trail", null, null]);
  expect(await from({ afterAnswer: "full", detail: "full" })).toEqual(["full", "trail", null, null]);
  // What Keep left there, by its word or as that Hub's default.
  expect(await from({})).toEqual(["actions", "line", null, null]);
  expect(await from({ detail: "trail" })).toEqual(["trail", "trail", null, null]);
  expect(await from({ afterAnswer: "keep", detail: "trail", whileWorking: "reaction" })).toEqual(["actions", "line", null, null]);
  // A chat's own, each read against the household's.
  expect(await from({ afterAnswer: "remove", detail: "trail" }, { while_working: "reaction" })).toEqual(["trail", "remove", "actions", null]);
  expect(await from({ afterAnswer: "line", detail: "trail", whileWorking: "reaction" }, { while_working: "card" })).toEqual(["actions", "line", "trail", null]);
  expect(await from({ afterAnswer: "line" }, { detail: "everything", after_answer: "everything" })).toEqual(["actions", "line", "trail", "trail"]);
  expect(await from({ afterAnswer: "line", detail: "trail" }, { after_answer: "keep" })).toEqual(["trail", "line", null, "trail"]);
  expect(await from({ afterAnswer: "line", detail: "trail" }, { while_working: "card" })).toEqual(["trail", "line", null, null]);
  expect(await from({}, { detail: "trail" })).toEqual(["actions", "line", "trail", "trail"]);
  // From then on a chat follows the household for what it does not choose.
  await h.sql`update chats set detail = 'trail', after_answer = null where id = ${dc!.id}`;
  expect(saveSettings(file, { detail: "full" }, readSettings(file).version).ok).toBe(true);
  expect(await now()).toEqual(["full", "line", "trail", null]);
}, 180_000);
