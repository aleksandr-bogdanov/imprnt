import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { upgradeAfterReply } from "./after-reply.ts";
import { chatHome } from "./test-chats.ts";

test("[PC12] an older Hub's Keep becomes the level that shows the same, for the household and each chat, once; a file with the choice is left alone", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const file = h.t.home.settings;
  const write = (changes: Record<string, unknown>) => {
    const { afterAnswer: _, whileWorking: __, detail: ___, ...rest } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...rest, ...changes }));
  };
  const chat = async (own: { while_working?: string; after_answer?: string; detail?: string }) => {
    await h.sql`update chats set while_working = ${own.while_working ?? null}, after_answer = ${own.after_answer ?? null}, detail = ${own.detail ?? null} where id = ${dc!.id}`;
    await upgradeAfterReply(h.sql, file);
    return [readSettings(file).settings.afterAnswer, (await h.sql`select after_answer from chats where id = ${dc!.id}`)[0].after_answer];
  };
  // The household's: by the detail the card worked with, and one line after an hourglass; Keep was also the default.
  write({}); expect(await chat({})).toEqual(["line", null]);
  write({ detail: "trail" }); expect(await chat({})).toEqual(["trail", null]);
  write({ afterAnswer: "keep", detail: "full" }); expect(await chat({})).toEqual(["full", null]);
  write({ detail: "trail", whileWorking: "reaction" }); expect(await chat({})).toEqual(["line", null]);
  write({ afterAnswer: "remove", detail: "trail" }); expect(await chat({ detail: "full" })).toEqual(["remove", null]);
  // A chat's, with one choice of its own read against the household's other two.
  write({}); expect(await chat({ detail: "everything" })).toEqual(["line", "everything"]);
  write({ detail: "trail" }); expect(await chat({ while_working: "reaction" })).toEqual(["trail", "line"]);
  write({ detail: "trail" }); expect(await chat({ after_answer: "remove" })).toEqual(["trail", "remove"]);
  write({ afterAnswer: "line", detail: "trail" }); expect(await chat({ after_answer: "keep" })).toEqual(["line", "trail"]);
  // Once: a chat that picks Every step while it works afterwards follows the household after the reply.
  write({}); await chat({});
  expect(await chat({ detail: "trail" })).toEqual(["line", null]);
  expect(saveSettings(file, { detail: "trail" }, readSettings(file).version).ok).toBe(true);
  expect(await chat({ detail: "full" })).toEqual(["line", null]);
}, 180_000);
