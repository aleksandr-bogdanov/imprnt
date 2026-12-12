import { afterEach, expect, test } from "bun:test";
import { runCheck } from "../check.ts";
import { doneAll } from "../test-home.ts";
import { intake, fetchFile, dueFiles } from "./intake.ts";
import { openApps } from "./runtime.ts";
import { chatHome } from "./test-chats.ts";

afterEach(doneAll, 60_000);

test("[MS26][VN01] available Telegram paid photos and videos enter the stored attachment pipeline", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  const m = h.telegram.say(501, 501, "Holiday pictures", { photo: true, document: "clip.mp4" });
  m.paid_media = { star_count: 10, paid_media: [{ type: "photo", photo: m.photo }, { type: "video", video: m.document }, { type: "preview", width: 100, height: 100 }] };
  delete m.photo; delete m.document;
  const apps = await openApps(h.t.home, h.sql);
  const deps = { ...h.t, sql: h.sql, apps };
  await intake(deps, "telegram", await apps.telegram!.read(null, null), null);
  const files = await h.sql`select * from files order by id`;
  expect(files.map((f: any) => [f.ref, f.kind])).toEqual([[`photo-${m.message_id}`, "photo"], [`doc-${m.message_id}`, "file"]]);
  for (const f of await dueFiles(deps)) await fetchFile(deps, f);
  expect((await h.sql`select saved_at from files`).every((f: any) => f.saved_at !== null)).toBe(true);
}, 120_000);

test("[IH15][X06] an unavailable Telegram group preserves only its own rights warning", async () => {
  const h = await chatHome();
  const mara = await h.person("Mara Lind", { telegram: 501 });
  const groups = await Promise.all(["First", "Unavailable", "Last"].map((name) => h.chat(mara.id, "telegram", name)));
  for (const c of groups) h.telegram.members.set(c.place, "member");
  const check = () => runCheck({ ...h.t });
  await check();
  const warnings = async () => (await h.sql`select key from warnings where kind = 'bot-rights' and key like '%telegram:%' order by key`).map((r: any) => String(r.key));
  expect((await warnings()).length).toBe(3);
  h.telegram.failPlaces.add(groups[1]!.place);
  h.telegram.members.set(groups[0]!.place, "administrator");
  h.telegram.members.set(groups[2]!.place, "administrator");
  await check();
  expect(await warnings()).toEqual([`${h.t.machine}/bot-rights:telegram:${groups[1]!.place}`]);
  h.telegram.members.set(groups[2]!.place, "left");
  await check();
  expect((await warnings()).length).toBe(2);
  expect((await warnings()).some((key: string) => key.endsWith(groups[2]!.place))).toBe(true);
}, 120_000);
