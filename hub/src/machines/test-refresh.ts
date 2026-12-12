// Test-only: installed Grafana through fake Docker and a loopback HTTP API, for real CLI refreshes.
import { join } from "node:path";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import { onDone, type TestHome } from "../test-home.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { installGrafana } from "../grafana/grafana.ts";
import { installFakeDocker } from "../grafana/test-docker.ts";
import { FakeGrafana } from "../grafana/test-grafana.ts";

export async function refreshGrafana(t: TestHome) {
  const fake = new FakeGrafana();
  onDone(async () => fake.stop());
  const docker = installFakeDocker(t.bin, join(t.root, "docker"));
  const saved = saveSettings(t.home.settings, { grafanaPort: new URL(fake.url).port }, readSettings(t.home.settings).version);
  if (!saved.ok) throw new Error(saved.line);
  const sql = connect(t.home, machineLogin(t.machine));
  try {
    const installed = await installGrafana({ ...t, sql, portFree: () => true });
    if (!installed.ok) throw new Error(installed.said.join("\n"));
  } finally { await sql.close(); }
  return { fake, docker };
}
