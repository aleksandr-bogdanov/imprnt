import { dlopen, ptr } from "bun:ffi";
import { closeSync, constants, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { addressesUp } from "./database-wait.ts";
import { homeAt, linkFree, writeInHome } from "./home.ts";
import { HubError } from "./errors.ts";
import { line } from "./text/catalog.ts";

// launchd has already dropped to UserName. Open stdio here, never in the privileged manager,
// then replace this process so launchd supervises the program itself, including Postgres (IH04 SR13).
const [part, root, ...command] = process.argv.slice(2);
if (!part || !["database", "board", "chats", "repair"].includes(part) || !root || !command.length) process.exit(2);
const home = homeAt(root);
const file = join(home.logs, `${part}.log`);
if (linkFree(home.root, file, "file") === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: file }));
if (linkFree(home.root, home.logs) === "absent") mkdirSync(home.logs, { recursive: true, mode: 0o700 });
if (linkFree(home.root, file, "file") === "absent") writeInHome(home, file, "", { fresh: true, mode: 0o600 });
const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  dup2: { args: ["i32", "i32"], returns: "i32" },
  execve: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
});
try {
  if (libc.symbols.dup2(fd, 1) < 0 || libc.symbols.dup2(fd, 2) < 0) throw new HubError("SERVICE_REFUSED", line("serviceLogFailed"));
} finally { closeSync(fd); }
if (part === "database") await addressesUp(home.data);
const args = command.map((s) => Buffer.from(s + "\0"));
const env = Object.entries(process.env).filter(([, v]) => v !== undefined).map(([k, v]) => Buffer.from(`${k}=${v}\0`));
const pointers = (strings: Buffer[]) => new BigUint64Array([...strings.map((s) => BigInt(ptr(s))), 0n]);
libc.symbols.execve(args[0]!, pointers(args), pointers(env));
throw new HubError("SERVICE_REFUSED", line("serviceStartFailed"));
