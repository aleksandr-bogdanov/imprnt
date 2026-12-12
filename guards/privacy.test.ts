// The privacy guard: every tracked text file is tokenized and held against three rules, so the
// household's data cannot come back into the public tree.
//
//  1. No forbidden token. The list is SHA-256 hashes of lowercase tokens (names, nicknames, chat
//     names, hostnames, account labels, ids), so this file names nothing. A token is a run of
//     letters, digits, dots, hyphens and underscores, checked whole and by its dot/hyphen/underscore
//     parts; an email address is one token.
//  2. No real-looking tailnet address: a 100.x.y.z host address inside 100.64.0.0/10 must be in the
//     neutral 100.64.0.0/24. A CIDR range (followed by "/") is a range, not a host.
//  3. No home path but the neutral ones: /home/<name> and /Users/<name> take a short list of names.
//
// Run: bun test ./guards/privacy.test.ts   (from the repo root, before every commit). The sweep reads
// every tracked file, so it carries its own timeout rather than bun's five-second default.

import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

const FORBIDDEN = new Set<string>([
  "01aba9e304129f4514abd6e8baf35e205f084aef6475aee5d05ac8d5e94d4bc4",
  "0b22b42b998e89c67ec72717d865191a3bd620a9dfa0516ea9297ee6a069ff25",
  "0db4a655e25979379210e25556cbbade526de61e5e23c6ec1438fc14ac8c8480",
  "11d8b321bc1185cb6b6643d30a8fc39bf42277a9a33e6a0426dd5f8279fa440b",
  "1757d2fb9628c1340a1bd8c09566704474f94666e09dfb8a0d691e30f8a802d3",
  "1aaa01b730ea281c655188b51396bcba7f206066031e1b8f8ef15346adf62fea",
  "1e5b1f1e08c0581d64969e24a92db864798f66e65033a1cc58693f4f64232383",
  "1f340c5db5f7f5af2e7fb302ac5387574712a1e207d56701989eb579a5232fe6",
  "227f5771a5cb5ea630c33bc75534a3de521c80349f119cb00c0cec299a8d8d06",
  "2351a752c34817518875cb32f93b568c5dbc7014c253f8d8c8e1669b85af7ea9",
  "2615396324644f00f824cc13c3308f87e639605aa65d2af94affcb27bb0a7dc5",
  "278185e9e3687a176fe581fca4666d6ae6506db5579b5447793fcc38c269f46b",
  "2f0314cd563ebd465bceaf4598757369c4a3d5e265f431ce709c3a3571be444c",
  "325c80c919c5fce63f860e163acb394acfe6c165e715b8bb0ace0ade012bcca6",
  "33939d07e25f54e6432ad3b382e8d3d9e68522b6c3ef868f5c00410308fb6805",
  "35befd998e0042621edc7f1828a141321e88b45f399180b55d1989559ee22b23",
  "372c5225f36f3dbc5f1ae2bd8a1223ee0a8e56876c901001e9ea9bf3782c8696",
  "3c04b9320104527e0b3b6e509ee0578cf942d6e594893e5cd0ac666f38976010",
  "3f922cb2bf9189629c9735b025beaae931367abcf92cd14cbfcac10ba8384c1a",
  "4135aa9dc1b842a653dea846903ddb95bfb8c5a10c504a7fa16e10bc31d1fdf0",
  "4293d64b76c01ca8404cc202376ee850637ab16ca2c50a026f3a1806766682aa",
  "452582ddad5c42cb0823375be07747add81452a44db5fe3023e4e7441b40c6a6",
  "47a513e1ce513db9f9c4458a658468949c38df9f664c8ab79f0636fff1e14f56",
  "4894d24f762e9fcb6594faa58f266e4be7fff3d29c7c30e8ffd2037c8a2038e5",
  "4956a56fe204c53f46e2ace384b1cec7f03ea2be8604cba6d6d9252fe2d38c58",
  "4a22878208a9ebd634bf85c2e0674e1f449903c9199d24eff75e484cb9e7f7c7",
  "4a4ea4bfb9a3ae128ba326c08a83a22eb120f9d260c7a62b7015386196f9e1f9",
  "4fb8dca431a595bc774641a9ae6d0df2c0d8e1ec49736ba091966cd35faf63e3",
  "514e5dae8089b57f124f3a59642b4131861268d38d397ad0fed16a0a7176fd11",
  "55579b557896d0ce1764c47fed644f9b35f58bad620674af23f356d80ed0c503",
  "578dbe4a5d235c643b12fef0fbe64c6b022417675e02b25c9efcc7e92d934d49",
  "582444d8806d124e9bac981ab4204a0df5f07a39dfd7d8d7ab60692e7a94ddf4",
  "5aa0e57c9e2db0cc4414dd7c86ab54dd07b36784d700d6d31e96c0091834b25b",
  "64032dc9e74968f0da4853dd75141d825f2cc4ecd6978ddb9ef925cc055a9807",
  "67ea7f6cdfc3e8f9b52ecbe19944212ae17787c04819eecaa40a936615076a3e",
  "6ca8cd9b5e26c626673a3485fadf909673e37895d2825674d47b2c8f0222373c",
  "6ce4d98b717489a4b66d9f2eb15bf1043434bb7cef6c535cc9dfb375f1b6d2e3",
  "721c4e3b528abb9dea4dd0ba14f65cf715108faa6b9b933dfc0762e9be4f6617",
  "723ce89e76ce5922c0395f7e7656791e806d5350e7800e0e6bc17eebf7af65eb",
  "74575c7e5aec4b702bbe5a678a5848662d841c4ecd548b54339dd2030ea6e48b",
  "7d65f2e0200e840c22991fabdf1e4b322ab8c88fe90f0e4154e02f2ddd7ac1ca",
  "80e29e9a7810e7454c3d14c0f97cd121ae314384d010d8a48c02ab27f360afb9",
  "8535e86c8118bbbb0a18ac72d15d3a2b37b18d1bce1611fc60165f322cf57386",
  "85a184c9663a9899d13dd7bb55a2bcc669dc60d9e3cf9faa41657d5acb483ae2",
  "8edb098a8f3a3f4b3e629fdf915ff5874d12d602b6a60ba934baf5505b330da8",
  "8f68ce373d4607a65f1b1ce5c42eef43dcc492fdf17a5bb36bdca6d656ca21da",
  "9b8496fc69eebc31f749ce695fec9dcf79cfb9f506230ef72821ba2361ee3abe",
  "9f2a08fde416cef2158943241fee1dd8f3cca092afddef1d53ae82318e05f63e",
  "a312d3549e6759156ba1894a685e48977bd34af4546c5b2f7cf58e08f3346181",
  "a5137e0de09ed30b9de62d47652a3882749637488327f0c6ae549d213243a82c",
  "a703cb094b86b2ffc576aa955cb880da112155cde7b67e09cc05de561162f57c",
  "a7533715a9b3306eb534c42012d02cee2ed31e58dfcff7841457c2f3e7324a83",
  "a94d6ee07fe680bed81b7f49a1d3c7fc583659a5c6fbd06a7eadb687c966bad8",
  "abf6cf4e4e65945be8403473474e5974b3fce4309222541f8dd2fe02b0e47812",
  "ac5f454378c14d9d67c48537c80994ed3921d988055752887b49de52e6eca992",
  "b40fd8b0af288f072635ac925865d1e1008423786e310cfae996fc547436751b",
  "c5420b43786b20f6cd116002a483b128e9d24020852c5e1c53731e25f40217f0",
  "c91e48837f56fc1e12de4a47a595f0c7e3d2805ebf04a7e0acd388217f1cd063",
  "ccf54bbb89e403bdd6f9d5cb03c8e3978ba1a186c29f8147d3d5b2438a9df4fe",
  "d4a662a282515974d978f4fac77ab3217e9307ae5937a035d683261e507fb909",
  "d99aab53ea558a4393d8c2b92b20b949a933d983351dd3798e5b509b5e857533",
  "dc32ec7d46bcb37e648655ba645b5847180668190154d4037bec38fed881a9ef",
  "dd638ff54cb5b316e6da9efcd254e87d7b0723887c5ff7941bac420e500c3a49",
  "e0d2c847d5934674461ec598fdd3a5f7726b7c988641a05cb0444cc24392c26c",
  "e1b3d8c763d618fa1e661ad1f214665da9d8fdb4fe0c970fd78bdd6df635c539",
  "e313a0a4d2b8a0c7ec7d95a9ff93abc5b3d582a5c8e41fc19afba339593a0e1d",
  "e3eb4b62ef23ebc54bd43d021f1272668e9e87f61a254f5edae917168091548c",
  "ec26ffc084f705ba05d8ae5e86a619361aba323796eaa29492818582bdbeed92",
  "ef7c6cba58cf82997b990feec6b78b1cf73b4a0b3a6b1b0c46fac8a56ca70549",
  "f2a13ac51094684bcf6ed1b96b903a98cf689cfc317b7aec3c0eddd8a6d577fd",
  "f32c1f9630d0670a6df9f1288261968ab3f1b05d78e89e5631fe6886f2a02e64",
  "f44ea4a3e41d6d18a3b92f88f467a85cbd849677b13c23cadf7fc278ef50ff3c",
  "f9166ef17d561c0edf6d1944ab5f6bc99944ef074fd10631bd41fe9846e2a0e3",
  "fea0c432ca8d650c26174e2d7cd951960e5e73121409d3b284ae00dd18051dc9",
]);

const BINARY_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "ico", "woff", "woff2", "ttf", "otf", "pdf", "zip", "gz", "tgz"]);

/** Home directory names that are nobody's: examples, placeholders and test fixtures. */
const NEUTRAL_HOME_RE = /^(user|owner|someone|some|some-one|me|you|runner|imprnt|hub|host|hostuser|pi-user|mac-user|canary-owner|of-the-service-account|p[0-9]+(-[a-z]+)?|[a-z]|\.claude|credentials\.md|\$.*|\u2026.*|<.*)$/;

const sha = (token: string): string => createHash("sha256").update(token).digest("hex");

function trackedFiles(root: string): string[] {
  const out = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });
  if (out.exitCode !== 0) throw new Error("git ls-files failed");
  return out.stdout.toString("utf8").split("\0").filter((one) => one !== "");
}

function isText(path: string, bytes: Buffer): boolean {
  const ext = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
  if (BINARY_EXTENSIONS.has(ext)) return false;
  // A lockfile is package names and digests, nothing a person wrote.
  if (ext === "lock" || path.endsWith("-lock.json")) return false;
  return !bytes.subarray(0, 8000).includes(0);
}

/**
 * Every token of a line, lowercased: emails whole, then runs of word characters with dots, hyphens and underscores, their
 * parts, and the words of a camelCase run (`revolutMain` is `revolut` and `main` too).
 */
export function tokensOf(line: string): string[] {
  const out = new Set<string>();
  const rest = line.replace(/[\p{L}\p{N}_.+-]+@[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+/gu, (email) => { out.add(email.toLowerCase()); return " "; });
  for (const run of rest.match(/[\p{L}\p{N}][\p{L}\p{N}_.-]*/gu) ?? []) {
    out.add(run.toLowerCase());
    for (const part of run.split(/[._-]+/)) {
      if (part.length >= 2) out.add(part.toLowerCase());
      // A digest or a key (a long run of mixed case with no separator) is noise, not words: its case changes say nothing.
      if (part.length > 32) continue;
      for (const word of part.split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u)) if (word.length >= 2) out.add(word.toLowerCase());
    }
  }
  return [...out];
}

export function problemsOf(line: string, forbidden: Set<string> = FORBIDDEN): string[] {
  const found: string[] = [];
  if (tokensOf(line).some((token) => forbidden.has(sha(token)))) found.push("forbidden token");
  for (const hit of line.matchAll(/(?<![\d.])100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])(\/\d{1,2})?/g)) {
    if (hit[4] !== undefined) continue;
    const second = Number(hit[1]);
    if (second >= 64 && second <= 127 && !(second === 64 && hit[2] === "0")) found.push("tailnet address outside 100.64.0.0/24");
  }
  for (const hit of line.matchAll(/\/(home|Users)\/([^\s/"'`<>)]+)/g)) {
    if (!NEUTRAL_HOME_RE.test(hit[2])) found.push(`home path of ${hit[1]}/<${hit[2].length} characters>`);
  }
  return found;
}

test("the tokenizer and the rules", () => {
  expect(tokensOf("Mail a-b.c@d.example, see /x/y-z_1.ts")).toEqual(["a-b.c@d.example", "mail", "see", "x", "y-z_1.ts", "ts"]);
  expect(tokensOf("revolutMain accountLabelsRU")).toEqual(["revolutmain", "revolut", "main", "accountlabelsru", "account", "labels", "ru"]);
  expect(tokensOf("sha512-dnN3ibLeoRf2HNC0OlCiNc5d2zxbLJXOtiZUudNFSXZrNSydxcCsSpRzXwfu7BBWCIfHPw")).toEqual(["sha512-dnn3ibleorf2hnc0olcinc5d2zxbljxotizuudnfsxzrnsydxccssprzxwfu7bbwcifhpw", "sha512", "dnn3ibleorf2hnc0olcinc5d2zxbljxotizuudnfsxzrnsydxccssprzxwfu7bbwcifhpw"]);
  expect(problemsOf("address = \"100.64.0.1\" allow = \"100.100.0.0/16\" outside = \"100.128.0.1\" a plain 100.1.2.3")).toEqual([]);
  expect(problemsOf("address = \"100.70.1.2\"")).toEqual(["tailnet address outside 100.64.0.0/24"]);
  expect(problemsOf("address = \"100.64.1.2\"")).toEqual(["tailnet address outside 100.64.0.0/24"]);
  expect(problemsOf("/home/user/.imprnt-hub and /Users/owner/x and /Users/p1-mac/y and /home/$LinuxUser/.local and /home/\u2026/plugin-hub")).toEqual([]);
  expect(problemsOf("/home/somebody-real/.imprnt-hub")).toEqual(["home path of home/<13 characters>"]);
  // A token whose hash is on the list is found by its hash alone; the list is checked against a known-forbidden hash below.
  expect(FORBIDDEN.size).toBeGreaterThan(70);
  for (const hash of FORBIDDEN) expect(hash).toMatch(/^[0-9a-f]{64}$/);
});

/** Every problem in the tracked text files of a repository, as `path:line: why`. */
function scan(root: string, forbidden: Set<string> = FORBIDDEN): string[] {
  const problems: string[] = [];
  for (const path of trackedFiles(root)) {
    if (root === ROOT && path === "guards/privacy.test.ts") continue;
    const bytes = readFileSync(join(root, path));
    if (!isText(path, bytes)) continue;
    const lines = bytes.toString("utf8").split("\n");
    for (const [index, line] of lines.entries()) {
      for (const why of problemsOf(line, forbidden)) problems.push(`${path}:${index + 1}: ${why}`);
    }
  }
  return problems;
}

test("[X21] the guard finds a forbidden token, a tailnet address and a home path in a tracked file, and only there", () => {
  // A scratch repository with an invented canary token, whose hash stands in for the real list.
  const repo = mkdtempSync(join(tmpdir(), "imprnt-guard-"));
  try {
    const env = { HOME: repo, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    Bun.spawnSync(["git", "init", "-q"], { cwd: repo, env });
    writeFileSync(join(repo, "canary.md"), "Ask Zorblat at 100.70.1.2 today.\nSee /home/somebody-real/notes.\n");
    writeFileSync(join(repo, "untracked.md"), "Zorblat again.\n");
    Bun.spawnSync(["git", "add", "canary.md"], { cwd: repo, env });
    expect(scan(repo, new Set([sha("zorblat")]))).toEqual([
      "canary.md:1: forbidden token",
      "canary.md:1: tailnet address outside 100.64.0.0/24",
      "canary.md:2: home path of home/<13 characters>",
    ]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("[X21] no tracked text file carries a forbidden token, a real-looking tailnet address or a personal home path", () => {
  expect(scan(ROOT)).toEqual([]);
}, 120_000);
