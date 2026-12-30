/** OpenCode 2.1.4's local plugin API: its discovery, and a message into a conversation it runs. */
interface Local {
  options: { servers: string[]; waitMs: number; handed: string };
  mcp: { list(): Promise<{ data: { name: string; status: { status: string } }[] }> };
  tool: {
    list(): Promise<{ options?: { namespace?: string } }[]>;
    hook(name: "execute.after", fn: (call: { sessionID: string }) => Promise<void>): Promise<unknown>;
  };
  session: {
    hook(name: string, fn: () => Promise<void>): Promise<unknown>;
    prompt(message: { sessionID: string; text: string; delivery: "steer" }): Promise<unknown>;
  };
}

/**
 * The shipped McpTool takes an immediate snapshot, then debounces connection events. SessionContext.flush only
 * joins that first snapshot. Gate the prompt on the MCP status and registered tools of the servers named, the Hub's and
 * Core's own, before the first SessionContext.select. A local plugin uses the same private server; a second CLI would
 * start another one. Its throw never reaches a person in its own words: ACP answers the prompt with its internal error,
 * which the Hub reads as these tools not starting.
 *
 * It also hands the running turn what the person wrote meanwhile (MS34): ACP refuses a second prompt while one runs
 * ("Session already has an active ACP prompt", 2.1.4), and OpenCode's own `steer` delivery gives a message to the
 * agent at its next step. The Hub leaves each message as a file named by its number, and it goes in once a tool has
 * ended, when a step always follows: one left after the last tool is never read here, and OpenCode never begins a
 * turn of its own on it. The file goes once OpenCode has the message. Its source is written out whole, so it imports
 * what it needs itself.
 */
export async function opencodeReady(api: Local): Promise<void> {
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
  const { readdir, readFile, rm } = await import("node:fs/promises");
  // One at a time, in the order they were written: tools that ran side by side end side by side.
  let handing = Promise.resolve();
  await api.tool.hook("execute.after", ({ sessionID }) => handing = handing.then(async () => {
    const names = (await readdir(api.options.handed)).filter((name) => /^\d+$/.test(name)).sort((a, b) => Number(a) - Number(b));
    for (const name of names) {
      const file = `${api.options.handed}/${name}`;
      await api.session.prompt({ sessionID, text: await readFile(file, "utf8"), delivery: "steer" });
      await rm(file);
    }
  }).catch(() => { /* It stays the chat's next message; a tool's end never fails for it. */ }));
}
