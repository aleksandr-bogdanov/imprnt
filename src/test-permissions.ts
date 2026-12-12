// Test-only permission changes. NTFS chmod changes only the read-only attribute, not who may read a file.
import { dlopen, FFIType, ptr } from "bun:ffi";
import { spawnSync } from "node:child_process";
import { chmodSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Node and Bun open every file with backup semantics, so a process whose token has the backup and restore privileges
 * enabled, as an elevated SSH session's has, reads and writes through any deny ACL, while git, which opens files
 * without them, is refused. A person's ordinary session holds neither enabled. The tests turn both off in this process's
 * own token, which every child they start inherits, so a denial means for Core what it means for that person. Nothing
 * outside this process changes, and a token without the privileges is left as it is.
 */
function runAsOrdinaryUser(): void {
  const kernel = dlopen("kernel32.dll", { GetCurrentProcess: { args: [], returns: FFIType.ptr }, GetLastError: { args: [], returns: FFIType.u32 } });
  const advapi = dlopen("advapi32.dll", {
    OpenProcessToken: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
    LookupPrivilegeValueW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    AdjustTokenPrivileges: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  });
  const token = new BigUint64Array(1);
  const TOKEN_ADJUST_PRIVILEGES = 0x20, TOKEN_QUERY = 0x8;
  if (!advapi.symbols.OpenProcessToken(kernel.symbols.GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, ptr(token))) throw new Error("cannot open the test process's token");
  for (const name of ["SeBackupPrivilege", "SeRestorePrivilege"]) {
    // TOKEN_PRIVILEGES with one entry: its count, the privilege's LUID, and attributes 0, which turns it off.
    const privileges = new Uint32Array(4);
    if (!advapi.symbols.LookupPrivilegeValueW(null, ptr(Buffer.from(`${name}\0`, "utf16le")), ptr(privileges, 4))) throw new Error(`cannot look up ${name}`);
    privileges[0] = 1;
    const ERROR_NOT_ALL_ASSIGNED = 1300;
    if (!advapi.symbols.AdjustTokenPrivileges(Number(token[0]) as unknown as Parameters<typeof advapi.symbols.AdjustTokenPrivileges>[0], 0, ptr(privileges), 0, null, null)) throw new Error(`cannot turn off ${name}`);
    const last = kernel.symbols.GetLastError();
    if (last !== 0 && last !== ERROR_NOT_ALL_ASSIGNED) throw new Error(`cannot turn off ${name}: error ${last}`);
  }
}
if (process.platform === "win32") runAsOrdinaryUser();

const denied = new Set<string>();
let sid: string;
export function userSid(): string {
  if (!sid) {
    const r = spawnSync(join(process.env.SystemRoot!, "System32", "whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" });
    sid = r.stdout?.match(/S-1-\d+(?:-\d+)+/)?.[0] ?? "";
    if (r.status !== 0 || !sid) throw new Error(`cannot find test account SID: ${r.stderr}`);
  }
  return sid;
}

export function icacls(path: string, ...args: string[]): void {
  const r = spawnSync(join(process.env.SystemRoot!, "System32", "icacls.exe"), [path, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`test ACL change failed: ${r.stderr} ${r.stdout}`);
}

/**
 * Zero denies reading; 0555 denies writes; other modes restore access. 0444 on a folder lets it list its names but
 * not be entered: on Windows, where every account may pass through any folder, nothing inside it can be opened.
 */
export function permissions(path: string, mode: number): void {
  if (process.platform !== "win32") { chmodSync(path, mode); return; }
  const user = `*${userSid()}`;
  icacls(path, "/remove:d", user);
  denied.delete(path);
  if ([0, 0o444, 0o555].includes(mode)) denied.add(path);
  if (mode === 0) icacls(path, "/deny", `${user}:(RD)`);
  else if (mode === 0o444 && statSync(path).isDirectory()) icacls(path, "/deny", `${user}:(OI)(CI)(IO)(RD)`);
  else if (mode === 0o555) icacls(path, "/deny", `${user}:(WD,AD,WEA,WA,DC)`);
  else chmodSync(path, mode);
}

/** Restore test denials before removing a scratch tree, including when an assertion failed. */
export function restorePermissions(root: string): void {
  for (const path of [...denied].sort((a, b) => a.length - b.length)) {
    if (!path.startsWith(root)) continue;
    try { icacls(path, "/remove:d", `*${userSid()}`); } catch { /* the writer may already have removed its working copy */ }
    denied.delete(path);
  }
}
