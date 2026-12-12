import type { Clock } from "../clock.ts";
import type { Machine } from "../prerequisites.ts";
import { runProgram } from "../runner.ts";

// The Docker seam (page 217): Grafana is the one part of the Hub that runs in Docker (IH03). Docker is only ever the
// program on this machine's own PATH as the Hub's machine settings give it, never one looked up anywhere else, run
// with an argument array and an environment built from nothing. Every container, network and file the Hub makes is
// named as the Hub's own and labelled so; nothing else on the machine is ever stopped, changed or read (GF16 X42).

/**
 * What installs Docker on each platform, run only after a yes (GF01 IH16). Linux needs the person's foreground
 * terminal for sudo's password prompt; the Board tries without a password before giving the manual command.
 */
export const DOCKER_INSTALL: Partial<Record<NodeJS.Platform, string[]>> = { darwin: ["brew", "install", "--cask", "docker"], linux: ["sudo", "apt-get", "install", "--yes", "docker.io"] };

/**
 * What starts Docker's system service on Linux and enables it at boot (IH34). Its start tries it without a password
 * first; when sudo says one is required, this is the command the person's terminal runs, or the one run by hand.
 */
export const DOCKER_START: Partial<Record<NodeJS.Platform, string[]>> = { linux: ["sudo", "systemctl", "enable", "--now", "docker.service"] };

/** The Hub's own names in Docker: its two containers and their network. */
export const OWN = { grafana: "imprnt.hub.grafana", front: "imprnt.hub.grafana-front", network: "imprnt.hub.grafana" } as const;
/** The label every container the Hub makes carries, and only those. */
export const OWN_LABEL = "imprnt.hub.part";

export interface DockerOut { code: number; out: string; err: string }

/** Where Docker is run from: this machine's programs, the Hub's clock for its deadline, and the stop that ends it at once. */
export interface DockerAt { programs: Machine; clock: Clock; signal?: AbortSignal }

/** Docker's program's name, which a warning that its install needs the admin password is kept under (SR16). */
export const DOCKER_NAME = "docker";

/** The `docker` program of this machine, from its own PATH only; null when it has none (GF01). */
export const dockerProgram = (programs: Machine): string | null => Bun.which(DOCKER_NAME, { PATH: programs.path });

/** Runs `docker` with these arguments to its end, at most a few minutes on the Hub's clock or until its stop; null when there is no Docker or it did not end. */
export async function docker(at: DockerAt, args: string[], withinMs = 300_000): Promise<DockerOut | null> {
  const program = dockerProgram(at.programs);
  if (!program) return null;
  return await runProgram([program, ...args], { env: { PATH: at.programs.path, HOME: at.programs.home, LANG: "C.UTF-8" }, clock: at.clock, withinMs, ...(at.signal ? { signal: at.signal } : {}) });
}

/** Whether Docker is missing, stopped, inaccessible to this account, or running (GF01 GF23). */
export async function dockerState(at: DockerAt): Promise<"missing" | "stopped" | "denied" | "running"> {
  if (!dockerProgram(at.programs)) return "missing";
  const r = await docker(at, ["info", "--format", "{{.ServerVersion}}"], 30_000);
  if (r && r.code !== 0 && /permission denied|access is denied/i.test(r.err)) return "denied";
  return r && r.code === 0 && r.out.trim() ? "running" : "stopped";
}

/** One container as `docker ps --format '{{json .}}'` lists it: its name, image, labels, state and published ports. */
export interface Listed { Names: string; Image: string; Labels: string; State: string; Ports: string }

/** Every container on this machine, as Docker lists them; only their names, images, labels and ports are looked at. */
export async function containers(at: DockerAt): Promise<Listed[] | null> {
  const r = await docker(at, ["ps", "--all", "--no-trunc", "--format", "{{json .}}"], 30_000);
  if (!r || r.code !== 0) return null;
  try { return r.out.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Listed); } catch { return null; }
}

/** Whether a listed container is one the Hub made: its name and its label both say so. */
export const ownContainer = (c: Listed) => (c.Names === OWN.grafana || c.Names === OWN.front) && c.Labels.split(",").some((l) => l.startsWith(`${OWN_LABEL}=`));

/** Whether a listed container is a Grafana the Hub did not start (GF16). */
export const otherGrafana = (c: Listed) => !ownContainer(c) && /(^|\/)grafana(-oss|-enterprise)?(:|@|$)/.test(c.Image);

/** Whether a container or network of the Hub's name is the Hub's, by its label alone; a foreign one is never inspected, reused or called (GF16 X42). */
export type Owned = "ours" | "foreign" | "absent";

export async function containerOwned(at: DockerAt, name: (typeof OWN)["grafana" | "front"]): Promise<Owned | null> {
  const listed = await containers(at);
  if (!listed) return null;
  const c = listed.find((x) => x.Names === name);
  return !c ? "absent" : ownContainer(c) ? "ours" : "foreign";
}

/** The Hub's network by its label: Docker's own inspect of its labels (docker network inspect --format). */
export async function networkOwned(at: DockerAt): Promise<Owned | null> {
  const r = await docker(at, ["network", "inspect", "--format", "{{json .Labels}}", OWN.network], 30_000);
  if (!r) return null;
  if (r.code !== 0) return "absent";
  let labels: Record<string, string> = {};
  try { labels = JSON.parse(r.out.trim() || "{}") ?? {}; } catch { return "foreign"; }
  return labels[OWN_LABEL] === "network" ? "ours" : "foreign";
}

/** The complete published bindings, including additional addresses and ports (GF02 GF17). */
export interface Binding { host: string; port: number; target: string }
export interface Inspected {
  memory: number; image: string; binding: { host: string; port: number } | null; running: boolean; mounts: string[]; user: string;
  bindings: Binding[]; published: Binding[]; publishAll: boolean; env: string[]; network: string; networks: string[]; restart: string;
}

const bindings = (ports: Record<string, { HostIp: string; HostPort: string }[] | null> = {}): Binding[] =>
  Object.entries(ports).flatMap(([target, addresses]) => (addresses ?? []).map((b) => ({ host: b.HostIp, port: Number(b.HostPort), target })));

/** Inspects a container only once its label says it is the Hub's own; null for one that is not, or none. */
export async function inspectOwn(at: DockerAt, name: (typeof OWN)["grafana" | "front"]): Promise<Inspected | null> {
  if ((await containerOwned(at, name)) !== "ours") return null;
  const r = await docker(at, ["inspect", "--type", "container", name], 30_000);
  if (!r || r.code !== 0) return null;
  const c = (JSON.parse(r.out) as {
    HostConfig?: { Memory?: number; PortBindings?: Record<string, { HostIp: string; HostPort: string }[]>; PublishAllPorts?: boolean; NetworkMode?: string; RestartPolicy?: { Name?: string } };
    Config?: { Image?: string; User?: string; Labels?: Record<string, string>; Env?: string[] };
    NetworkSettings?: { Networks?: Record<string, unknown>; Ports?: Record<string, { HostIp: string; HostPort: string }[] | null> };
    State?: { Running?: boolean }; Mounts?: { Source?: string; Destination?: string; RW?: boolean }[];
  }[])[0];
  if (!c || !c.Config?.Labels?.[OWN_LABEL]) return null;
  const bound = bindings(c.HostConfig?.PortBindings);
  return {
    memory: c.HostConfig?.Memory ?? 0, image: c.Config?.Image ?? "", binding: bound[0] ? { host: bound[0].host, port: bound[0].port } : null, running: c.State?.Running === true,
    mounts: (c.Mounts ?? []).map((m) => `${m.Source}:${m.Destination}:${m.RW ? "rw" : "ro"}`).sort(), user: c.Config?.User ?? "",
    bindings: bound, published: bindings(c.NetworkSettings?.Ports), publishAll: c.HostConfig?.PublishAllPorts === true,
    env: c.Config?.Env ?? [], network: c.HostConfig?.NetworkMode ?? "", networks: Object.keys(c.NetworkSettings?.Networks ?? {}).sort(), restart: c.HostConfig?.RestartPolicy?.Name ?? "",
  };
}

/** Defaults of the pinned image we run, so ordinary image environment entries are not mistaken for overrides. */
export async function imageEnvironment(at: DockerAt, image: string): Promise<string[] | null> {
  const r = await docker(at, ["image", "inspect", "--format", "{{json .Config.Env}}", image], 30_000);
  if (!r || r.code !== 0) return null;
  try { return JSON.parse(r.out) as string[] ?? []; } catch { return null; }
}
