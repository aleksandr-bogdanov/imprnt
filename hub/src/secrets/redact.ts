// Remove credentials before event persistence as well as display (SE04 X27 PC18).
const SECRET = [
  /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi,
  /\bwww\.\S+/gi,
  // A word may begin with the same letters, such as sketchbooks: a token has a sign after them, or a digit.
  /\b(?:(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abprs]|glpat)(?=[-_]|[A-Za-z]*\d)|AKIA|AIza)[-_A-Za-z0-9]{8,}/g,
  /\bbearer\s+\S+/gi,
  /\b((?:api[_-]?key|token|secret|password|passwd|pwd|auth(?!or(?!i[zs])))[\w-]*\\?["']?\s*[=:]\s*)(?:\\?"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|[^\s&|;]+)/gi,
  // A credential given as a command's argument, its value after a space: --password "correct horse".
  // An argument starts a word, unlike the hyphen in co-author.
  /((?<![\w-])--?(?:api[_-]?key|token|secret|password|passwd|pwd|auth(?!or(?!i[zs])))[\w-]*\s+)(?:"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|[^\s&|;]+)/gi,
  /\b(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[A-Za-z])[A-Za-z0-9_\-]{24,}\b/g,
];

/** Vault names often contain dates. Only the length-and-digits heuristic would mistake them for tokens (PC18). */
export function redact(text: string, vaultName = false): string {
  let out = text;
  for (const re of vaultName ? SECRET.slice(0, -1) : SECRET) out = out.replace(re, (all, key) => (typeof key === "string" && all.startsWith(key) ? `${key}""` : ""));
  return out;
}

/** A field whose name says it holds a credential: its value goes whatever it looks like (PC18). */
const CREDENTIAL = /(?:^|_)(?:password|passwd|pwd|secret|token|api_?key|authorization|auth|credentials?)$/;
const credential = (name: string): boolean => CREDENTIAL.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/-/g, "_").toLowerCase());

/** Every text inside an event with its secrets removed, one by one, and a credential field's text whole (PC18); nothing else of it changes. */
export const cleaned = (v: unknown, field = ""): unknown => typeof v === "string" ? (credential(field) ? "" : redact(v)) : Array.isArray(v) ? v.map((x) => cleaned(x, field))
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleaned(x, k)])) : v;


/** Recovery keeps ordinary links; credential-bearing URLs and secret-shaped values still never enter storage. */
export function secretText(text: string): string {
  let out = text.replace(SECRET[0]!, (url) => {
    try {
      const link = new URL(url);
      const fields = [...link.searchParams.keys(), ...new URLSearchParams(link.hash.slice(1)).keys()];
      if (link.username || link.password || fields.some((k) => credential(k) || /(?:^|[_-])(?:key|signature|sig)$/i.test(k))) return "";
    } catch { /* malformed links still pass through the credential patterns below */ }
    return url;
  });
  // Opaque identifiers are not proof of a credential; progress display alone applies that heuristic.
  // Keep an explicit empty value so another pass cannot consume the following word.
  for (const re of SECRET.slice(2, -1)) out = out.replace(re, (all, key) => typeof key === "string" && all.startsWith(key) ? `${key}""` : "");
  return out;
}

export const withoutSecrets = (v: unknown, field = ""): unknown => typeof v === "string" ? (credential(field) ? "" : secretText(v)) : Array.isArray(v) ? v.map((x) => withoutSecrets(x, field))
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutSecrets(x, k)])) : v;
