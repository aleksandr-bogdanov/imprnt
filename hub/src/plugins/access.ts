import { readSettings } from "../settings/settings.ts";
import { toolsOf } from "../tools/logins.ts";
import { Proxy } from "../tools/proxy.ts";
import type { PluginDeps } from "./plugin.ts";

/**
 * A person's own sign-in to one of their tools, for a plugin that works for them there (PG09): the tool whose address
 * begins with `address`, and what opens it now. Null when they have no such tool, or it wants a new sign-in. The Hub
 * renews it, so a plugin asks again for each piece of work and keeps nothing.
 */
export async function toolAccess(d: Pick<PluginDeps, "home">, person: number, address: string): Promise<{ url: string; bearer: string } | null> {
  const tool = toolsOf(readSettings(d.home.settings).agents).find((t) => t.person === person && t.url.startsWith(address));
  const held = tool && await new Proxy({ home: d.home, person, tool: tool.name, chat: null }).current(tool);
  return held ? { url: tool.url, bearer: held.bearer } : null;
}
