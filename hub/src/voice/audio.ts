import { spawnProcess } from "../engines/processes.ts";
import type { Machine } from "../prerequisites.ts";
import { line } from "../text/catalog.ts";

// A voice note's audio, through ffmpeg run with an argument array (never a shell): decoded to mono 16-bit PCM at
// 16 kHz, the rate both recognizers take, then cut into pieces of the Piece length at the quietest moment near each
// boundary, so a word is not cut in two (VN05). Each piece goes to the recognizer as a WAV file of its own.

export const RATE = 16_000;
/** The stretch the quietest moment is looked for in, on each side of a boundary: a quarter of a piece, at most 5 s. */
const SEARCH_S = 5;
/** The length of the stretch whose loudness is compared. */
const FRAME = RATE / 50;

/** ffmpeg on this machine's PATH, a program the voice part of the install brings. */
export const ffmpegOf = (programs: Machine): string | null => Bun.which("ffmpeg", { PATH: programs.path });

/** The audio of a file as mono 16-bit samples at 16 kHz; throws with ffmpeg's own words when it cannot read it. */
export async function decode(ffmpeg: string, path: string, programs: Machine, signal?: AbortSignal): Promise<Int16Array> {
  // Asked to stop before it starts: it never starts.
  if (signal?.aborted) throw new Error(line("causeStopped"));
  const launched = spawnProcess([ffmpeg, "-nostdin", "-v", "error", "-i", path, "-f", "s16le", "-ac", "1", "-ar", String(RATE), "-"], {
    stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { PATH: programs.path, HOME: programs.home, LANG: "C" }, cwd: programs.home,
  }, { signal });
  const { child } = launched;
  try {
    const [out, err, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), launched.exited]);
    if (code !== 0) throw new Error(err.trim().split("\n").at(-1) || `ffmpeg exit ${code}`);
    return new Int16Array(out, 0, Math.floor(out.byteLength / 2));
  } finally { launched.stop(); await launched.exited; }
}

/**
 * Where the pieces start and end, in samples: one piece for a Piece length of 0 or a note no longer than one piece;
 * otherwise each cut falls at the quietest frame within the search stretch around where the piece would end.
 */
export function cuts(pcm: Int16Array, pieceSeconds: number): number[] {
  const n = pcm.length;
  const piece = pieceSeconds * RATE;
  if (piece <= 0 || n <= piece) return [0, n];
  const search = Math.min(SEARCH_S * RATE, Math.floor(piece / 4));
  const out = [0];
  let start = 0;
  while (n - start > piece) {
    const target = start + piece;
    let best = target;
    let quietest = Infinity;
    for (let f = Math.max(start + FRAME, target - search); f + FRAME <= Math.min(n, target + search); f += FRAME / 2) {
      let energy = 0;
      for (let i = f; i < f + FRAME; i++) energy += pcm[i]! * pcm[i]!;
      if (energy < quietest) { quietest = energy; best = f + FRAME / 2; }
    }
    out.push(best);
    start = best;
  }
  out.push(n);
  return out;
}

/** Samples as a WAV file: the RIFF header, then mono 16-bit PCM at 16 kHz. */
export function wav(pcm: Int16Array, from: number, to: number): Uint8Array {
  const samples = pcm.subarray(from, to);
  const bytes = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(bytes.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  text(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE");
  text(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  text(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, samples[i]!, true);
  return bytes;
}
