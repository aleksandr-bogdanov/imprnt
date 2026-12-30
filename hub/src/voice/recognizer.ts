import { spawnProcess } from "../engines/processes.ts";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FAKE_PLATFORMS } from "../chat/runtime.ts";
import { linkFree, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import type { Settings } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";
import { readValue } from "../secrets/store.ts";

// The recognizer seam (VN03 VN04): one recognizer for the whole household, chosen by the Recognizer setting, turns one
// piece of a voice note (a WAV file, mono 16 kHz) into its words, or says why it could not. Parakeet runs on the
// household's own machines; Deepgram is a cloud service paid with a key kept in the Hub's keys folder.

export type Heard = { ok: true; words: string } | { ok: false; cause: string };

export interface Recognizer {
  /** The words of one piece; a failure with its cause. Aborting `signal` ends the try: the recognizer is not answering. */
  transcribe(piece: Uint8Array, signal: AbortSignal): Promise<Heard>;
}

/** Deepgram's model when the setting names none: its current general model (Deepgram's docs: models overview). */
export const DEEPGRAM_MODEL = "nova-3";
/**
 * Deepgram's models for recorded audio, which is what the Hub sends (Deepgram's docs: Models & Languages Overview,
 * developers.deepgram.com/docs/models-languages-overview). Flux is left out: it takes live audio alone.
 */
export const DEEPGRAM_MODELS: readonly string[] = [
  DEEPGRAM_MODEL, "nova-3-medical", "nova-3-pharma", "nova-2", "nova-2-meeting", "nova-2-phonecall", "nova-2-voicemail", "nova-2-finance", "nova-2-conversationalai", "nova-2-video",
  "nova-2-medical", "nova-2-drivethru", "nova-2-automotive", "nova-2-atc", "whisper-tiny", "whisper-base", "whisper-small", "whisper-medium", "whisper-large",
];
/** Parakeet's model when the setting names none: NVIDIA's multilingual Parakeet TDT 0.6B v3, as sherpa-onnx packs it. */
export const PARAKEET_MODEL = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8";
/** sherpa-onnx's program that transcribes a whole file at once (sherpa-onnx docs: offline transducer models). */
export const PARAKEET_PROGRAM = "sherpa-onnx-offline";

/** Where the install puts the local recognizer: its program and its model, inside the Hub's home. */
export const voiceDir = (home: Home) => join(home.root, "voice");

const DEEPGRAM_API = "https://api.deepgram.com";

/**
 * Deepgram's address. With IMPRNT_HUB_FAKES=1 only the fake the home's fake-platforms file names, on this machine, and
 * none (null) when it names no such fake: a test never reaches the real service, and no setting can send the key
 * anywhere else.
 */
export function deepgramApi(home: Home): string | null {
  if (process.env.IMPRNT_HUB_FAKES !== "1") return DEEPGRAM_API;
  const file = join(home.root, FAKE_PLATFORMS);
  let named: unknown;
  try { named = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { deepgram?: unknown }).deepgram : undefined; } catch { named = undefined; }
  return typeof named === "string" && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(named) ? named.replace(/\/+$/, "") : null;
}

/**
 * Deepgram's pre-recorded API: POST /v1/listen with the audio as the body and its type in Content-Type, the key as
 * `Authorization: Token <key>`, the model as the `model` query parameter; without a language it hears English alone, so
 * nova-3 is asked for its mixed languages (Deepgram's docs: Multilingual Codeswitching); the words are at
 * results.channels[0].alternatives[0].transcript (Deepgram's API reference: Transcribe pre-recorded audio).
 */
export class Deepgram implements Recognizer {
  constructor(readonly api: string | null, private readonly key: string, private readonly model: string) {}
  async transcribe(piece: Uint8Array, signal: AbortSignal): Promise<Heard> {
    if (this.api === null) return { ok: false, cause: line("causeNoFakeDeepgram") };
    if (!this.key) return { ok: false, cause: line("causeNoKey") };
    let r: Response;
    try {
      r = await fetch(`${this.api}/v1/listen?model=${encodeURIComponent(this.model)}&smart_format=true${this.model === DEEPGRAM_MODEL ? "&language=multi" : ""}`, {
        method: "POST", headers: { Authorization: `Token ${this.key}`, "Content-Type": "audio/wav" }, body: piece, signal,
      });
    } catch (e) { return { ok: false, cause: String((e as Error).message ?? e).replaceAll(this.key, "[key]") }; }
    const text = await r.text().catch(() => "");
    if (!r.ok) return { ok: false, cause: `${r.status} ${text.slice(0, 200)}`.trim().replaceAll(this.key, "[key]") };
    try {
      const words = JSON.parse(text)?.results?.channels?.[0]?.alternatives?.[0]?.transcript;
      return typeof words === "string" ? { ok: true, words } : { ok: false, cause: line("causeNoTranscript") };
    } catch { return { ok: false, cause: line("causeNoTranscript") }; }
  }
}

/**
 * Parakeet through sherpa-onnx's own program, run with an argument array, never a shell: the piece goes to a temp file,
 * the program prints the result as a JSON object with its "text" (sherpa-onnx docs: NeMo transducer models), which is
 * looked for on either output stream.
 */
export class Parakeet implements Recognizer {
  constructor(private readonly program: string, private readonly model: string, private readonly tmp: string, private readonly path: string) {}
  async transcribe(piece: Uint8Array, signal: AbortSignal): Promise<Heard> {
    // Asked to stop before it starts: no program is started.
    if (signal.aborted) return { ok: false, cause: line("causeStopped") };
    mkdirSync(this.tmp, { recursive: true });
    // The piece is written into the work folder, which lies outside the Hub's home by design: it must not itself be a link.
    if (linkFree(dirname(this.tmp), this.tmp) !== "ok") return { ok: false, cause: line("causeBehindLink", { path: this.tmp }) };
    const dir = mkdtempSync(join(this.tmp, "piece-"));
    try {
      const wav = join(dir, "piece.wav");
      writeFileSync(wav, piece);
      const m = (f: string) => join(this.model, f);
      let launched;
      try {
        launched = spawnProcess([this.program, `--encoder=${m("encoder.int8.onnx")}`, `--decoder=${m("decoder.int8.onnx")}`, `--joiner=${m("joiner.int8.onnx")}`,
        `--tokens=${m("tokens.txt")}`, "--model-type=nemo_transducer", wav], { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { PATH: this.path, LANG: "C" }, cwd: dir }, { signal });
      } catch (e) { return { ok: false, cause: String((e as Error).message ?? e).slice(0, 200) }; }
      const { child } = launched;
      try {
        const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), launched.exited]);
        if (signal.aborted) return { ok: false, cause: line("causeTimedOut", { wait: 0 }) };
        const found = [...`${out}\n${err}`.matchAll(/^\s*(\{.*"text".*\})\s*$/gm)].map((x) => { try { return JSON.parse(x[1]!); } catch { return null; } }).find((x) => x && typeof x.text === "string");
        if (code !== 0 || !found) return { ok: false, cause: (err.trim().split("\n").at(-1) || `exit ${code}`).slice(0, 200) };
        return { ok: true, words: String(found.text).trim() };
      } finally { launched.stop(); await launched.exited; }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
}

/** The program sherpa-onnx's archive brings, found on the machine's PATH first, then where the install unpacked it. */
export function parakeetProgram(home: Home, programs: Machine): string | null {
  const onPath = Bun.which(PARAKEET_PROGRAM, { PATH: programs.path });
  if (onPath) return onPath;
  // The release's archive unpacks into a folder named after it, with its programs in bin.
  const dir = voiceDir(home);
  if (!existsSync(dir)) return null;
  for (const d of readdirSync(dir).filter((n) => n.startsWith("sherpa-onnx-v")).sort().reverse()) {
    const program = join(dir, d, "bin", PARAKEET_PROGRAM);
    if (existsSync(program)) return program;
  }
  return null;
}

/** What each recognizer needs, there or not: Deepgram's key, and Parakeet's program with its model. */
export const voiceReady = (home: Home, programs: Machine): { key: boolean; parakeet: boolean } =>
  ({ key: !!readValue(home, "keys/deepgram")?.trim(), parakeet: parakeetProgram(home, programs) !== null && existsSync(join(voiceDir(home), PARAKEET_MODEL)) });

/**
 * The household's one recognizer as the settings choose it now, or null when none is set (VN03 VN04 VN23). Deepgram
 * with no key leaves the work to Parakeet where it is installed, so a pick made before its key stops no voice message.
 */
export function recognizerFor(home: Home, programs: Machine, s: Settings, tmp: string): Recognizer | null {
  if (s.recognizer === "deepgram") {
    const key = readValue(home, "keys/deepgram")?.trim() ?? "";
    if (!key && voiceReady(home, programs).parakeet) return recognizerFor(home, programs, { ...s, recognizer: "parakeet", recognizerModel: "" }, tmp);
    return new Deepgram(deepgramApi(home), key, s.recognizerModel || DEEPGRAM_MODEL);
  }
  if (s.recognizer === "parakeet") {
    const program = parakeetProgram(home, programs) ?? PARAKEET_PROGRAM;
    return new Parakeet(program, join(voiceDir(home), s.recognizerModel || PARAKEET_MODEL), tmp, programs.path);
  }
  return null;
}
