// The recorded group leader waits for the Hub's private gate before starting any engine code.
// A positive spawn acknowledgment distinguishes startup failure from an engine that exits immediately.
const lost = () => process.exit(1);
process.once("disconnect", lost);
process.once("message", async ({ command, env, cwd }: { command: string[]; env: NodeJS.ProcessEnv; cwd: string }) => {
  try {
    // Flush intent before any engine can run. If this gate dies before its result reaches the Hub,
    // the Hub retains uncertainty instead of resending input the engine may already have received.
    await new Promise<void>((resolve) => process.send!("starting", () => resolve()));
    // Bun resets SIGPIPE for the engine. It inherits this group and the original pipes, but only
    // the engine enters its working folder; the launcher never loads configuration from there.
    const engine = Bun.spawn(command, { cwd, env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    await new Promise<void>((resolve) => process.send!("started", () => {
      process.removeListener("disconnect", lost);
      process.disconnect!();
      resolve();
    }));
    process.exit(await engine.exited);
  } catch {
    // Never send runtime diagnostics, which can contain paths, as a person's refusal.
    process.send!("failed", () => process.exit(127));
  }
});
