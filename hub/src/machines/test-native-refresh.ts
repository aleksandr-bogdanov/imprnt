// A detached refresh with the real installer and native service adapter, backed only by fake managers.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { managerServices } from "../service-manager.ts";
import { installFakeManager } from "../test-manager.ts";
import { onDone, type TestHome } from "../test-home.ts";
import { realRunner, type Runner } from "../runner.ts";

export function nativeRefresh(t: TestHome, platform: "linux" | "darwin") {
  const hub = { bun: process.execPath, cli: join(t.root, "service.ts") };
  writeFileSync(hub.cli, "setInterval(() => {}, 1000);\n");
  const fake = installFakeManager(t.bin, join(t.root, "manager"));
  onDone(() => fake.powerOff());
  const config = { home: t.home, platform, programs: t.programs, hub, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers };
  const services = managerServices({ ...config, clock: t.clock });
  const refresh = join(t.bin, "imprnt-hub");
  writeFileSync(refresh, `#!${process.execPath}
    import { install } from ${JSON.stringify(import.meta.dir + "/../install.ts")};
    import { managerServices } from ${JSON.stringify(import.meta.dir + "/../service-manager.ts")};
    import { systemClock } from ${JSON.stringify(import.meta.dir + "/../clock.ts")};
    import { FakeTailscale } from ${JSON.stringify(import.meta.dir + "/../tailscale.ts")};
    import { realRunner } from ${JSON.stringify(import.meta.dir + "/../runner.ts")};
    const config = ${JSON.stringify(config)};
    if (!process.argv.includes("--refresh")) process.exit(9);
    // Select the services stage to isolate registration from unrelated main-machine setup.
    process.exit(await install({ ...config, clock: systemClock, services: managerServices({ ...config, clock: systemClock }),
      machine: ${JSON.stringify(t.machine)}, tailscale: new FakeTailscale(), runner: realRunner, log: { write() {} },
      deferStart: process.argv.includes("--defer-start"), say() {}, ask: async () => null,
    }, "services", false, true));
  `, { mode: 0o755 });
  const saved = new Map<string, string | undefined>();
  const environment = (values: Record<string, string>) => {
    for (const [k, v] of Object.entries(values)) {
      if (!saved.has(k)) saved.set(k, process.env[k]);
      process.env[k] = v;
    }
  };
  onDone(async () => { for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  environment({ PATH: t.bin, HOME: t.fakeHome });
  let version = "1.3.0";
  const runner: Runner = { async run(c, opts) {
    if (c[0] === "npm") { version = c.at(-1)!.split("@")[1]!; return 0; }
    return await realRunner.run(c, opts);
  } };
  return { fake, services, hub, runner, environment, version: () => version };
}
