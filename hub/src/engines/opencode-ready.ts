/** OpenCode 2.1.4's local plugin API, restricted to discovery; no model request or tool execution. */
interface Discovery {
  options: { servers: string[]; waitMs: number };
  mcp: { list(): Promise<{ data: { name: string; status: { status: string } }[] }> };
  tool: { list(): Promise<{ options?: { namespace?: string } }[]> };
  session: { hook(name: string, fn: () => Promise<void>): Promise<unknown> };
}

/**
 * The shipped McpTool takes an immediate snapshot, then debounces connection events. SessionContext.flush only
 * joins that first snapshot. Gate the prompt on the MCP status and registered tools of the servers named, the Hub's and
 * Core's own, before the first SessionContext.select. A local plugin uses the same private server; a second CLI would
 * start another one. Its throw never reaches a person in its own words: ACP answers the prompt with its internal error,
 * which the Hub reads as these tools not starting.
 */
export async function opencodeReady(api: Discovery): Promise<void> {
  await api.session.hook("prompt", async () => {
    const until = Date.now() + api.options.waitMs;
    while (Date.now() < until) {
      const rows = (await api.mcp.list()).data;
      const states = api.options.servers.map((name) => rows.find((r) => r.name === name)?.status.status);
      if (states.some((s) => s === "failed" || s === "needs_auth" || s === "disabled")) throw new Error("hub-mcp-not-ready");
      const tools = await api.tool.list();
      if (states.every((s) => s === "connected") && api.options.servers.every((name) => tools.some((t) => t.options?.namespace === name))) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("hub-mcp-not-ready");
  });
}
