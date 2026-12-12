import { dlopen, ptr } from "bun:ffi";

/** Terminal job control keeps sudo in this session, in a group that cancellation can safely end. */
export const terminal = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  setpgid: { args: ["i32", "i32"], returns: "i32" },
  tcgetpgrp: { args: ["i32"], returns: "i32" },
  tcsetpgrp: { args: ["i32", "i32"], returns: "i32" },
  signal: { args: ["i32", "u64"], returns: "u64" },
}).symbols;

export function foreground(fd: number, group: number): boolean {
  const sig = 22; // SIGTTOU on macOS and Linux.
  const previous = terminal.signal(sig, 1); // SIG_IGN while reclaiming the terminal from a finished child.
  try { return terminal.tcsetpgrp(fd, group) === 0; }
  finally { terminal.signal(sig, previous); }
}

/**
 * Becomes the administrator command in place: execve keeps this process's group, which the caller made the terminal's
 * foreground, so sudo leads its own group and reads the terminal itself. The engine launcher starts engines as children
 * instead (engines/launch.ts); a terminal job has no engine record and needs the group led by the command (IH25 IH16).
 */
function execInPlace({ command, env }: { command: string[]; env: NodeJS.ProcessEnv }): void {
  const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    execve: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
    ioctl: { args: ["i32", "u64"], returns: "i32" },
  });
  const args = command.map((s) => Buffer.from(s + "\0"));
  const vars = Object.entries(env).filter(([, v]) => v !== undefined).map(([k, v]) => Buffer.from(`${k}=${v}\0`));
  const pointers = (strings: Buffer[]) => new BigUint64Array([...strings.map((s) => BigInt(ptr(s))), 0n]);
  // Bun's private IPC is fd 3: close it on exec (FIOCLEX), so the command never holds the caller's pipe.
  if (libc.symbols.ioctl(3, process.platform === "darwin" ? 0x20006601 : 0x5451) === 0) libc.symbols.execve(args[0]!, pointers(args), pointers(vars));
  process.exit(127);
}

if (import.meta.main) {
  if (terminal.setpgid(0, 0) !== 0) process.exit(1);
  process.once("disconnect", () => process.exit(1));
  process.once("message", execInPlace);
  process.send!("ready");
}
