import { runInstallCommand } from "./install-command.ts";
import type { Line } from "./text/catalog.ts";
import { systemClock, type Clock } from "./clock.ts";
import type { Machine } from "./prerequisites.ts";
import { accountName } from "./home.ts";
import { line } from "./text/catalog.ts";
import { runProgram, type Runner } from "./runner.ts";

export interface HttpsCertificate { name: string; cert: string; key: string; port: number }
export const TOOL_HTTPS_PORT = 8443;
export type HttpsFailure = { why: "disabled" | "unavailable" } | { why: "permission"; account: string };
export type HttpsAnswer = { certificate: HttpsCertificate } | HttpsFailure;
export interface OperatorDeps extends CertificateDeps { runner: Runner; say?(...lines: Line[]): void; terminal?: () => boolean }
export interface CertificateDeps { programs: Machine; clock: Clock; signal?: AbortSignal }

const pemPair = (text: string) => ({
  cert: text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)?.join("\n") ?? "",
  key: text.match(/-----BEGIN (?:RSA |EC |)PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC |)PRIVATE KEY-----/)?.[0] ?? "",
});

// The Tailscale seam supplies the machine's private address and its HTTPS name and certificate (IH25 LG30). The Board and the database listen only there and on the machine itself (IH20).

export interface Tailscale {
  /** This machine's Tailscale address, or null when Tailscale is not up. */
  address(signal?: AbortSignal): Promise<string | null>;
  certificate(d: CertificateDeps): Promise<HttpsAnswer>;
  setOperator(d: OperatorDeps): Promise<boolean>;
}

type Command = (args: string[]) => ReturnType<typeof runProgram>;
const environment = (d: CertificateDeps) => ({ PATH: d.programs.path, HOME: d.programs.home, LANG: "C.UTF-8" });
const commandFor = (d: CertificateDeps, program: string): Command => args => runProgram([program, ...args], { env: environment(d), clock: d.clock, withinMs: 30_000, signal: d.signal });
const denied = (err: string) => /access denied|permission denied|requires root/i.test(err);

/** The install runs as the same account as its user services. Only a permission refusal asks sudo for access.
 * https://tailscale.com/docs/reference/tailscale-cli#set (--operator)
 * https://tailscale.com/docs/integrations/web-servers/caddy/caddy-certificates#provide-non-root-users-with-access-to-fetch-certificate
 */
async function configureOperator(d: OperatorDeps, program: string, account: string, run: Command): Promise<boolean> {
  const args = ["set", `--operator=${account}`];
  const result = await run(args);
  if (result?.code === 0) return true;
  if (!result || !denied(result.err)) return false;
  // sudo owns the password prompt and terminal; the Hub neither reads nor stores the password.
  const failure = await runInstallCommand(d.runner, ["sudo", "--", program, ...args], d.programs, d);
  if (failure && !d.signal?.aborted) d.say?.(failure);
  return failure === null;
}

/** Shared by the real CLI and fake CLI replies, including the daemon's permission refusal. */
async function certificateFor(account: string, run: Command, port: number): Promise<HttpsAnswer> {
  try {
    const status = await run(["status", "--json"]);
    if (!status || status.code !== 0) return { why: "unavailable" };
    const info = JSON.parse(status.out) as { BackendState?: string; Self?: { DNSName?: string }; CertDomains?: string[] };
    if (info.BackendState !== "Running") return { why: "unavailable" };
    const name = info.Self?.DNSName?.replace(/\.$/, "");
    if (!info.CertDomains?.length) return { why: "disabled" };
    if (!name || !/^[a-z0-9-]+\.[a-z0-9.-]+\.ts\.net$/.test(name) || !info.CertDomains.includes(name)) return { why: "unavailable" };
    // stdout avoids copying the private key into another file. Tailscale renews its cached certificate.
    // https://tailscale.com/docs/reference/tailscale-cli#cert
    const result = await run(["cert", "--min-validity=168h", "--cert-file=-", "--key-file=-", name]);
    if (result && result.code !== 0 && denied(result.err)) return { why: "permission", account };
    if (!result || result.code !== 0) return { why: "unavailable" };
    const pair = pemPair(result.out);
    return pair.cert && pair.key ? { certificate: { name, ...pair, port } } : { why: "unavailable" };
  } catch { return { why: "unavailable" }; }
}

export const operatorFix = (account: string) => line("toolHttpsPermission", { account });

/** The real one: `tailscale ip -4`, whose first line is the address, run without holding the Board (BD17). */
export const realTailscale: Tailscale = {
  async setOperator(d) {
    if (process.env.IMPRNT_HUB_FAKES === "1") return new FakeTailscale().setOperator(d);
    const program = Bun.which("tailscale", { PATH: d.programs.path });
    return program ? configureOperator(d, program, accountName(), commandFor(d, program)) : false;
  },
  async certificate(d) {
    if (process.env.IMPRNT_HUB_FAKES === "1") return new FakeTailscale().certificate(d);
    const program = Bun.which("tailscale", { PATH: d.programs.path });
    return program ? certificateFor(accountName(), commandFor(d, program), TOOL_HTTPS_PORT) : { why: "unavailable" };
  },
  async address(signal) {
    const program = Bun.which("tailscale");
    if (!program) return null;
    try {
      const r = await runProgram([program, "ip", "-4"], { env: { PATH: "/usr/bin:/bin" }, clock: systemClock, withinMs: 15_000, signal });
      if (!r || r.code !== 0) return null;
      const first = r.out.split("\n")[0]?.trim() ?? "";
      return /^\d+\.\d+\.\d+\.\d+$/.test(first) ? first : null;
    } catch { return null; }
  },
};

/** The fake for tests and IMPRNT_HUB_FAKES=1: the address is the machine itself, and a test can take Tailscale down or hold its answer. */
export class FakeTailscale implements Tailscale {
  private pair: Promise<{ cert: string; key: string }> | undefined;
  rotateCertificate(): void { this.pair = undefined; }
  httpsEnabled = true;
  httpsUnavailable = false;
  account = "hub-user";
  operator: string | null = this.account;
  commands: string[][] = [];
  certificateCalls = 0;
  /** A slow daemon call, which must finish even after its signal is aborted. */
  certificateWait: ((signal?: AbortSignal) => Promise<void>) | null = null;
  async setOperator(d: OperatorDeps): Promise<boolean> {
    const ok = await configureOperator(d, "tailscale", this.account, args => this.command(d, args));
    if (ok) this.operator = this.account;
    return ok;
  }
  async certificate(d: CertificateDeps): Promise<HttpsAnswer> {
    this.certificateCalls++;
    await this.certificateWait?.(d.signal);
    if (d.signal?.aborted) return { why: "unavailable" };
    return certificateFor(this.account, args => this.command(d, args), 0);
  }
  private async command(d: CertificateDeps, args: string[]): ReturnType<Command> {
    this.commands.push(args);
    const ok = (out = "") => ({ code: 0, out, err: "" });
    const refused = (err: string) => ({ code: 1, out: "", err });
    if (args[0] === "set") return this.operator === this.account ? ok() : refused("Access denied: prefs write access denied");
    if (args[0] === "status") return ok(JSON.stringify({ BackendState: this.current ? "Running" : "Stopped", Self: { DNSName: "hub.household.ts.net." }, CertDomains: this.httpsEnabled ? ["hub.household.ts.net"] : [] }));
    // Tailscale localapi/cert.go refuses callers with neither PermitWrite nor PermitCert.
    if (this.operator !== this.account) return refused("500 Internal Server Error: cert access denied");
    if (this.current !== "127.0.0.1" || this.httpsUnavailable) return refused("daemon unavailable");
    // A real TLS handshake in tests, with a freshly generated test-only certificate, never a real Tailscale call.
    this.pair ??= (async () => {
      const r = await runProgram(["/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-keyout", "/dev/stdout", "-out", "/dev/stdout", "-config", "/dev/stdin", "-extensions", "v3"], {
        env: { HOME: d.programs.home, LANG: "C.UTF-8" }, clock: d.clock, withinMs: 30_000, signal: d.signal,
        input: "[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=hub.household.ts.net\n[v3]\nsubjectAltName=DNS:hub.household.ts.net,IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n",
      });
      if (!r || r.code !== 0) throw new Error("FAKE_CERT_FAILED");
      return pemPair(r.out);
    })();
    const pair = await this.pair;
    return ok(pair.cert + "\n" + pair.key);
  }
  /** While set, every answer waits for it. */
  held: Promise<void> | null = null;
  constructor(public current: string | null = "127.0.0.1") {}
  async address() {
    await this.held;
    return this.current;
  }
}
