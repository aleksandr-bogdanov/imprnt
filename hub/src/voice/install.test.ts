import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FAKE_PLATFORMS } from "../chat/runtime.ts";
import { chatHome, setting } from "../chat/test-chats.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { doneAll, onDone, testHome, testPlatform } from "../test-home.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { holds, madeUp } from "../secrets/test-secrets.ts";
import { parakeetCommands } from "./install.ts";
import { install } from "../install.ts";
import { shown } from "../install-command.ts";
import { Deepgram, deepgramApi, PARAKEET_MODEL, Parakeet, recognizerFor, voiceDir } from "./recognizer.ts";
import { makeNote, prompts } from "./test-voice.ts";

afterEach(doneAll);

const SLOW = 120_000;
const brew = testPlatform() === "darwin";

/**
 * The commands that set up Parakeet on each arm64 machine the household runs, written out from sherpa-onnx's own
 * pages: v2.0.1's release assets sherpa-onnx-v2.0.1-osx-arm64-static.tar.bz2 and
 * sherpa-onnx-v2.0.1-linux-aarch64-static.tar.bz2, and the model's download in the NeMo transducer models page.
 */
function parakeetFor(dir: string, build: "osx-arm64" | "linux-aarch64"): string[][] {
  const runtime = `${dir}/sherpa-onnx-v2.0.1-${build}-static.tar.bz2`;
  const model = `${dir}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2`;
  return [
    ["mkdir", "-p", dir],
    ["curl", "-fL", "-o", runtime, `https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.1/sherpa-onnx-v2.0.1-${build}-static.tar.bz2`],
    ["tar", "-xjf", runtime, "-C", dir],
    ["curl", "-fL", "-o", model, "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2"],
    ["tar", "-xjf", model, "-C", dir],
    ["rm", runtime, model],
  ];
}

test("[VN04] the installer offers Parakeet as voice's optional part, in a full install too: it shows the commands that set up ffmpeg, sherpa-onnx and the model for this machine, runs them only after a yes, and sets the recognizer", async () => {
  expect(parakeetCommands("/hub/voice", "darwin", "arm64")).toEqual(parakeetFor("/hub/voice", "osx-arm64"));
  expect(parakeetCommands("/hub/voice", "linux", "arm64")).toEqual(parakeetFor("/hub/voice", "linux-aarch64"));
  const t = testHome();
  const no = await t.install(["main", "parakeet", "n"], "voice");
  expect(no.said).toContain("install: run these commands now? (y/n)");
  expect(no.said).toContain("install: parakeet was not set up, and nothing was changed for it.");
  expect(t.runner.ran).toEqual([]);
  expect(readSettings(t.home.settings).settings.recognizer).toBe("none");
  // The full install, its settings and household steps answered with nothing, offers the voice part last. Its run is a
  // person's at a terminal, so on Linux ffmpeg's sudo install is offered too (install-terminal.test.ts runs sudo itself).
  const yes = await t.install(["main", "", "", "parakeet", "y"]);
  const build = brew ? "osx-arm64" : "linux-aarch64";
  const expected = [brew ? ["brew", "install", "ffmpeg"] : ["sudo", "apt-get", "install", "--yes", "ffmpeg"], ...parakeetFor(voiceDir(t.home), build)];
  if (process.arch === "arm64") expect(t.runner.ran).toEqual(expected);
  for (const c of t.runner.ran) expect(yes.said).toContain(`  ${shown(c)}`);
  expect(yes.said).toContain("install: voice notes are transcribed by parakeet now.");
  expect(readSettings(t.home.settings).settings.recognizer).toBe("parakeet");
  const ran = t.runner.ran.length;
  const again = await t.install(["main"], "voice");
  expect(again.said).toContain("install: voice notes are already transcribed by parakeet.");
  expect(t.runner.ran.length).toBe(ran);
}, SLOW);

test("[VN04] with IMPRNT_HUB_FAKES=1 Deepgram is reached only through a fake on this machine: with none named, or another address named, it has no address and a try fails with nothing sent", async () => {
  process.env.IMPRNT_HUB_FAKES = "1";
  const t = testHome();
  // Asserted before any try, so a wrong address is never sent anything.
  expect(deepgramApi(t.home)).toBeNull();
  mkdirSync(t.home.root, { recursive: true });
  writeFileSync(join(t.home.root, FAKE_PLATFORMS), JSON.stringify({ deepgram: "https://api.deepgram.com" }));
  expect(deepgramApi(t.home)).toBeNull();
  writeFileSync(join(t.home.root, FAKE_PLATFORMS), JSON.stringify({ deepgram: "http://127.0.0.1:9/" }));
  expect(deepgramApi(t.home)).toBe("http://127.0.0.1:9");
  writeFileSync(join(t.home.root, FAKE_PLATFORMS), JSON.stringify({}));
  const r = recognizerFor(t.home, t.programs, { ...readSettings(t.home.settings).settings, recognizer: "deepgram" }, t.work) as Deepgram;
  expect(r.api).toBeNull();
  expect(await r.transcribe(new Uint8Array(44), new AbortController().signal)).toEqual({ ok: false, cause: "this test names no fake Deepgram on this machine, so nothing was sent" });
});

test("[VN04] the installer sets up Deepgram with its key, kept in the Hub's keys for this account only; with no answer it sets nothing up", async () => {
  const t = testHome();
  symlinkSync(realpathSync(Bun.which("ffmpeg")!), join(t.bin, "ffmpeg"));
  const none = await t.install(["main"], "voice");
  expect(none.said).toContain("install: no recognizer was set up. Voice notes ask the person to type. Run the voice stage later to set one up.");
  const r = await t.install(["main", "deepgram", "dg-test-key-42"], "voice");
  expect(t.runner.ran).toEqual([]);
  expect(r.said).toContain("install: voice notes are transcribed by deepgram now.");
  // Yes or no about the key, so a failing test never prints it.
  expect(readFileSync(join(t.home.keys, "deepgram"), "utf8") === "dg-test-key-42\n").toBe(true);
  expect(statSync(join(t.home.keys, "deepgram")).mode & 0o777).toBe(0o600);
  expect(readSettings(t.home.settings).settings.recognizer).toBe("deepgram");
}, SLOW);

test("[IH24][VN04] a recognizer the install could not save leaves voice not set up: the install exits 2 and never says nothing changed", async () => {
  const t = testHome();
  symlinkSync(realpathSync(Bun.which("ffmpeg")!), join(t.bin, "ffmpeg"));
  const said: string[] = [];
  const answers = ["main", "deepgram"];
  const code = await install({
    ...t, platform: testPlatform(), hub: { bun: process.execPath, cli: join(import.meta.dir, "../cli.ts") }, terminal: () => false, say: (...l) => said.push(...l),
    ask: async (q) => {
      said.push(q);
      // A change saved elsewhere while the key is asked for, as the Board's: the install's save comes from before it.
      if (q.startsWith("install: paste the Deepgram key")) { expect(saveSettings(t.home.settings, { port: "8123" }, readSettings(t.home.settings).version).ok).toBe(true); return "dg-test-key-42"; }
      return answers.shift() ?? null;
    },
  }, "voice");
  expect(code).toBe(2);
  expect(said.some((l) => l.startsWith("install: Voice notes to text was not changed:"))).toBe(true);
  expect(said.join("\n")).not.toContain("nothing changed");
  expect(readSettings(t.home.settings).settings.recognizer).toBe("none");
}, SLOW);

test("[X27][VN04] the installer asks for the Deepgram key with its terminal echo off", async () => {
  const t = testHome();
  symlinkSync(realpathSync(Bun.which("ffmpeg")!), join(t.bin, "ffmpeg"));
  const secret: Record<string, boolean> = {};
  const answers = ["main", "deepgram", "dg-test-key-42"];
  const code = await install({
    ...t, platform: process.platform, hub: { bun: process.execPath, cli: join(import.meta.dir, "../cli.ts") }, say: () => {},
    ask: async (q, options) => { secret[q] = options?.secret === true; return answers.shift() ?? null; },
  }, "voice");
  expect(code).toBe(0);
  // Only the key is hidden: the other answers stay visible as they are typed.
  expect(Object.keys(secret).filter((q) => secret[q])).toEqual(["install: paste the Deepgram key; it is kept in the Hub's keys folder, readable by this account only:"]);
  expect(Object.keys(secret)).toHaveLength(3);
}, SLOW);

test("[SE12][SE14] with the database there, the installer writes the Deepgram key under that secret's lock and lists it, as a Set on the Board does", async () => {
  const t = testHome();
  symlinkSync(realpathSync(Bun.which("ffmpeg")!), join(t.bin, "ffmpeg"));
  expect((await t.install()).code).toBe(0);
  const key = madeUp("dg-");
  const file = join(t.home.keys, "deepgram");
  const [holder, sql] = [connect(t.home, machineLogin(t.machine), undefined, 1), connect(t.home, machineLogin(t.machine), undefined, 1)];
  onDone(async () => { await holder.close(); await sql.close(); });
  // A change on the Board holds the key's lock while the install runs.
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  let locked = () => {};
  const inLock = new Promise<void>((r) => { locked = r; });
  const holding = holder.begin(async (tx) => { await tx`select pg_advisory_xact_lock(hashtext('imprnt-hub-secret'), hashtext('keys/deepgram'))`; locked(); await held; });
  await inLock;
  const installing = t.install(["main", "deepgram", key], "voice");
  for (let i = 0; i < 500 && !(await sql`select 1 from pg_locks where locktype = 'advisory' and not granted`).length; i++) await Bun.sleep(20);
  // The install waits for it, with nothing written yet.
  expect(existsSync(file)).toBe(false);
  release();
  await holding;
  expect((await installing).code).toBe(0);
  expect(holds(file, key)).toBe(true);
  expect((await sql`select set_by from secrets where name = 'keys/deepgram'`).map((r: any) => r.set_by)).toEqual(["install"]);
}, SLOW);

test("[VN04] Deepgram out of the box: its pre-recorded API gets each piece as a WAV with the key and the model the settings name, and its words reach the chat", async () => {
  const h = await chatHome();
  symlinkSync(realpathSync(Bun.which("ffmpeg")!), join(h.t.bin, "ffmpeg"));
  await h.person("Mara Lind", { telegram: 501 });
  const heard: { path: string; model: string | null; auth: string | null; type: string | null; riff: string }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (req) => {
      const u = new URL(req.url);
      const body = new Uint8Array(await req.arrayBuffer());
      heard.push({ path: u.pathname, model: u.searchParams.get("model"), auth: req.headers.get("authorization"), type: req.headers.get("content-type"), riff: new TextDecoder().decode(body.subarray(0, 4)) });
      return Response.json({ results: { channels: [{ alternatives: [{ transcript: "pick up the parcel", confidence: 0.98 }] }] } });
    },
  });
  try {
    const fakes = JSON.parse(readFileSync(join(h.t.home.root, FAKE_PLATFORMS), "utf8"));
    writeFileSync(join(h.t.home.root, FAKE_PLATFORMS), JSON.stringify({ ...fakes, deepgram: `http://127.0.0.1:${server.port}` }));
    writeFileSync(join(h.t.home.keys, "deepgram"), "dg-test-key-42\n");
    setting(h, { recognizer: "deepgram", recognizerModel: "nova-2" });
    await h.start();
    h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
    await h.run(4);
    expect(heard.map((x) => ({ ...x, auth: x.auth === "Token dg-test-key-42" }))).toEqual([{ path: "/v1/listen", model: "nova-2", auth: true, type: "audio/wav", riff: "RIFF" }]);
    expect(prompts(h)[0]).toContain("[the voice note's words, recognized from speech, so they may hold mistakes] pick up the parcel");
  } finally { server.stop(true); }
}, SLOW);

test("[VN04] Parakeet on the household's machine: sherpa-onnx's program runs with an argument array on each piece, with the model the install put in the Hub's home, and its words reach the chat", async () => {
  const h = await chatHome();
  symlinkSync(realpathSync(Bun.which("ffmpeg")!), join(h.t.bin, "ffmpeg"));
  await h.person("Mara Lind", { telegram: 501 });
  const args = join(h.t.root, "parakeet-args");
  writeFileSync(join(h.t.bin, "sherpa-onnx-offline"), `#!/bin/sh\nfor a in "$@"; do echo "$a"; done > ${args}\necho 'decoding' >&2\necho '{"lang": "", "emotion": "", "event": "", "text": " water the tomatoes", "timestamps": [], "tokens": [], "words": []}'\n`);
  chmodSync(join(h.t.bin, "sherpa-onnx-offline"), 0o755);
  setting(h, { recognizer: "parakeet" });
  await h.start();
  h.telegram.say(501, 501, "", { voice: true, bytes: makeNote(2) });
  await h.run(4);
  const model = join(voiceDir(h.t.home), PARAKEET_MODEL);
  const given = readFileSync(args, "utf8").trim().split("\n");
  expect(given.slice(0, 5)).toEqual([`--encoder=${model}/encoder.int8.onnx`, `--decoder=${model}/decoder.int8.onnx`, `--joiner=${model}/joiner.int8.onnx`, `--tokens=${model}/tokens.txt`, "--model-type=nemo_transducer"]);
  expect(given[5]).toEndWith("/piece.wav");
  expect(prompts(h)[0]).toContain("[the voice note's words, recognized from speech, so they may hold mistakes] water the tomatoes");
}, SLOW);

test("[VN04][IH24] the voice part writes nothing through a link: a key file or a program folder behind one leaves voice not set up, the install exiting 2 and never saying nothing changed, and Parakeet writes no piece into a work folder that is a link", async () => {
  const t = testHome();
  symlinkSync(realpathSync(Bun.which("ffmpeg")!), join(t.bin, "ffmpeg"));
  const outside = join(t.root, "elsewhere");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "keep.txt"), "keep\n");
  mkdirSync(t.home.keys, { recursive: true });
  symlinkSync(join(outside, "keep.txt"), join(t.home.keys, "deepgram"));
  const dg = await t.install(["main", "deepgram", "dg-test-key-42"], "voice");
  expect(dg.code).toBe(2);
  expect(dg.said).toContain(`install: ${join(t.home.keys, "deepgram")} is behind a link, so voice notes were not set up.`);
  expect(dg.said.join("\n")).not.toContain("nothing changed");
  expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
  expect(readSettings(t.home.settings).settings.recognizer).toBe("none");
  mkdirSync(dirname(voiceDir(t.home)), { recursive: true });
  symlinkSync(outside, voiceDir(t.home));
  const pk = await t.install(["main", "parakeet", "y"], "voice");
  expect(pk.code).toBe(2);
  expect(pk.said).toContain(`install: ${voiceDir(t.home)} is behind a link, so voice notes were not set up.`);
  expect(pk.said.join("\n")).not.toContain("nothing changed");
  // A whole install goes on past it to its other steps and ends saying a part was not set up.
  const whole = await t.install(["main", "", "", "parakeet"]);
  expect(whole.code).toBe(2);
  expect(whole.said).toContain(`install: ${voiceDir(t.home)} is behind a link, so voice notes were not set up.`);
  expect(whole.said).toContain("install: the rest is in place, but the parts that failed above were not set up. Run the install again once they are fixed.");
  expect(whole.said.join("\n")).not.toContain("nothing changed");
  expect(t.runner.ran).toEqual([]);
  const work = join(t.root, "work-link");
  symlinkSync(outside, work);
  // A stand-in for sherpa-onnx's program that keeps a copy of the piece it was given, so a piece written there shows.
  const seen = join(t.root, "seen.wav");
  const program = join(t.root, "sherpa-stand-in");
  writeFileSync(program, `#!/bin/sh\nfor a; do last="$a"; done\ncp "$last" "${seen}"\n`, { mode: 0o755 });
  const heard = await new Parakeet(program, join(outside, "model"), work, process.env.PATH ?? "").transcribe(new Uint8Array(8), new AbortController().signal);
  expect(heard.ok).toBe(false);
  expect(existsSync(seen)).toBe(false);
  expect(readdirSync(outside).sort()).toEqual(["keep.txt"]);
}, SLOW);
