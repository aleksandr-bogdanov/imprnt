import { readFileSync } from "node:fs";
import { join } from "node:path";
import { uninstallServices } from "./install.ts";
import { HubError } from "./errors.ts";
import { linkFree, type Home } from "./home.ts";
import { line } from "./text/catalog.ts";
import { ServiceError, type Services } from "./services.ts";
import { containers, docker, dockerProgram, inspectOwn, networkOwned, ownContainer, OWN, type DockerAt } from "./grafana/docker.ts";
import { definition as loginAgent, LABEL, removeDockerStartup, xml } from "./grafana/startup.ts";

/**
 * What uninstall left in place because it is not this home's: the account's Docker login agent, or null, and the
 * Hub-named Docker parts another home's Grafana uses.
 */
export interface Uninstalled { keptLogin: string | null; keptDocker: string[] }

/** Stop repair before removing its parts, including Docker restart registrations (IH04).
 * Host-mounted Grafana data and shared Docker installation/service are kept.
 */
export async function uninstallHub(services: Services, at: DockerAt & { home: Home; platform: NodeJS.Platform }): Promise<Uninstalled> {
  let checked: Awaited<ReturnType<typeof check>>;
  try { checked = await check(services, at); }
  catch (e) {
    // The repair line asks for another home's uninstall before an install; here the person is already uninstalling.
    if (e instanceof ServiceError && e.said.key === "repairCauseForeignService") throw new HubError("SERVICE_REFUSED", line("uninstallForeignOwner"));
    throw e;
  }
  await services.stop("repair");
  for (const name of checked.remove) if ((await docker(at, ["rm", "--force", name]))?.code !== 0) throw new ServiceError({ key: "repairCauseRemove" });
  if (checked.network && (await docker(at, ["network", "rm", OWN.network]))?.code !== 0) throw new ServiceError({ key: "repairCauseRemove" });
  if (checked.login === "ours") removeDockerStartup(at);
  await uninstallServices(services);
  return { keptLogin: checked.login === "other" ? loginFile(at) : null, keptDocker: checked.kept };
}

const loginFile = (at: DockerAt) => join(at.programs.home, "Library/LaunchAgents", `${LABEL}.plist`);

/** Every owner uninstall depends on, read before anything is stopped or removed (IH04). */
async function check(services: Services, at: DockerAt & { home: Home; platform: NodeJS.Platform }) {
  const docker = await checkDocker(at);
  // Last, because on macOS it makes uninstall's first change: repair stopped through the helper.
  await services.checkUninstall?.();
  return docker;
}

async function checkDocker(at: DockerAt & { home: Home; platform: NodeJS.Platform }) {
  const installed = linkFree(at.home.root, join(at.home.root, "grafana")) !== "absent";
  const remove: string[] = [];
  const kept: string[] = [];
  let network = false;
  // Docker and its login agent are consulted only when this home installed Grafana.
  if (!installed) return { remove, kept, network, login: "none" as const };
  if (!dockerProgram(at.programs)) throw new ServiceError({ key: "uninstallDockerMissing" });
  const login = loginOwner(at);
  const listed = await containers(at);
  // A stopped daemon cannot remove registrations. Report failure so uninstall can be retried after it starts.
  if (!listed) throw new ServiceError({ key: "uninstallDockerStopped" });
  let networkUsed = false;
  for (const name of [OWN.front, OWN.grafana]) {
    const container = listed.find((c) => c.Names === name);
    if (!container) continue;
    if (!ownContainer(container)) throw new ServiceError({ key: "repairCauseForeignService" });
    const inspected = await inspectOwn(at, name);
    if (!inspected) throw new ServiceError({ key: "repairCauseForeignService" });
    // A Hub container on another home's data is that home's Grafana, not this install's registration: it stays.
    if (inspected.mounts.some((m) => m.startsWith(join(at.home.root, "grafana") + "/"))) remove.push(name);
    else { kept.push(`container ${name}`); networkUsed ||= inspected.networks.includes(OWN.network); }
  }
  const owner = await networkOwned(at);
  if (owner === "foreign") throw new ServiceError({ key: "repairCauseForeignService" });
  if (owner === null) throw new ServiceError({ key: "uninstallDockerStopped" });
  // Docker refuses to remove a network a container is attached to, and the kept container still needs it.
  if (owner === "ours" && networkUsed) kept.push(`network ${OWN.network}`);
  network = owner === "ours" && !networkUsed;
  return { remove, kept, network, login };
}

/**
 * The account has one Docker login agent. One naming this home must be exactly what removal accepts, so an edited one
 * is refused before anything stops; anything else was not written for this home and is left for its owner.
 */
function loginOwner(at: DockerAt & { home: Home; platform: NodeJS.Platform }): "none" | "ours" | "other" {
  if (at.platform !== "darwin") return "none";
  const file = loginFile(at);
  const state = linkFree(at.programs.home, file, "file");
  if (state === "absent") return "none";
  if (state !== "ok") return "other";
  const text = readFileSync(file, "utf8");
  if (text.match(/<key>WorkingDirectory<\/key><string>([^<]*)<\/string>/)?.[1] !== xml(at.home.root)) return "other";
  if (text !== loginAgent(at.home)) throw new HubError("SERVICE_REFUSED", line("uninstallLoginEdited", { file }));
  return "ours";
}
