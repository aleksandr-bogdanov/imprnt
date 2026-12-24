import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { doneAll, onDone, testHome } from "../test-home.ts";
import { without } from "./door.ts";
import { DOOR_SETUP, doorOf, enterBy, forget, keep } from "./keys.ts";
import { FakeImap } from "./test-imap.ts";

afterEach(doneAll);

const record = (port: number, more = {}) => ({ host: "127.0.0.1", port, secure: false, name: "me@example.org", password: 'pa"ss-word', ...more });
/** A host that greets, then answers the sign-in with these words. */
async function host(answer: (said: string) => string): Promise<number> {
  const s = createServer((c) => { c.on("error", () => {}); c.write("* OK hello\r\n"); c.on("data", (d) => c.write(answer(d.toString()))); });
  onDone(async () => { s.close(); });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return (s.address() as { port: number }).port;
}

test("[ML03] the keeper signs in and hands on the connection; a refused password, a busy host and one that is not there are told apart", async () => {
  const { home } = testHome();
  const f = await FakeImap.start("icloud");
  onDone(async () => f.stop());
  const good = await keep(home, record(f.at.port, { name: f.name, password: f.password }));
  const imap = await enterBy(home, good);
  expect((await imap.folders()).length).toBeGreaterThan(3);
  await imap.close();
  await expect(enterBy(home, await keep(home, record(f.at.port, { name: f.name })))).rejects.toMatchObject({ trouble: "refused" });
  f.faults.push({ when: /^LOGIN/, how: "NO [UNAVAILABLE] try later" });
  await expect(enterBy(home, good)).rejects.toMatchObject({ trouble: "away" });
  f.stop();
  await expect(enterBy(home, good)).rejects.toMatchObject({ trouble: "away" });
  await forget(home, good);
  await expect(enterBy(home, good)).rejects.toMatchObject({ trouble: "refused" });
});

test("[ML03] a host that says the sign-in back shows no password, in any form and wherever it says it", async () => {
  const { home } = testHome();
  const password = 'pa"ss-word', plain = Buffer.from(`\0me@example.org\0${password}`).toString("base64");
  for (const echo of [(s: string) => `${s.slice(0, -2)}\r\ndoor NO bad: ${s}`, () => `* BAD ${plain}\r\ndoor NO ${plain} ${encodeURIComponent(password)} ${Buffer.from(password).toString("base64")}\r\n`]) {
    const key = await keep(home, record(await host(echo)));
    const e = await enterBy(home, key).then(() => null, (e: Error) => e);
    expect(e).not.toBeNull();
    for (const form of [password, 'pa\\"ss-word', plain, encodeURIComponent(password)]) expect(`${e!.message}${e!.stack}`).not.toContain(form);
  }
  // Also when the sign-in works: nothing from before it is handed on.
  const key = await keep(home, record(await host((s) => s.startsWith("door ") ? `* OK got ${s}door OK in\r\n` : `${s.split(" ")[0]} OK bye\r\n`)));
  await enterBy(home, key).then((i) => i.close(), (e: Error) => expect(e.message).not.toContain("ss-word"));
  expect(without("x1y2", "me", "x1y2 and x1y2")).toBe("*** and ***");
});

test("[ML03] a password is tied to the host it was typed for, and a record with a line break is refused", async () => {
  const { home } = testHome();
  const key = await keep(home, record(1));
  expect(JSON.parse(readFileSync(join(home.root, "fake-door", key), "utf8"))).toMatchObject({ host: "127.0.0.1", port: 1 });
  await expect(keep(home, record(1, { password: "a\r\nb" }))).rejects.toMatchObject({ trouble: "refused" });
});

test("[ML03] the keeper's set-up is a sound script, and each home and machine kind has its own places", async () => {
  const { home } = testHome();
  mkdirSync(home.root, { recursive: true });
  const file = join(home.root, "setup.sh");
  writeFileSync(file, DOOR_SETUP);
  expect(Bun.spawnSync(["/bin/sh", "-n", file]).exitCode).toBe(0);
  expect(doorOf(home, "darwin").account).toBe("_imprntmail");
  expect(doorOf(home, "linux").folder).toStartWith("/var/lib/imprnt-mail-");
});
