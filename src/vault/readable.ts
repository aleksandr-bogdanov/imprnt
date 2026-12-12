import { accessSync, closeSync, constants, openSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CoreError } from "../errors.ts";

export const UNREADABLE = "cannot be read. Restore read permissions and try again";

/** Writers must see the whole vault before starting or publishing; git metadata is not vault content (HV21 VU30). */
export function requireReadable(vault: string, path = ""): void {
  const full = join(vault, path);
  let children: string[] = [];
  try {
    const st = lstatSync(full);
    if (st.isDirectory()) {
      accessSync(full, constants.R_OK | constants.X_OK);
      children = readdirSync(full).filter((name) => name !== ".git").sort();
    } else if (st.isFile()) probeFile(full);
  } catch {
    throw new CoreError("VAULT_UNREADABLE", `${path.replace(/[\r\n]/g, " ") || "."} ${UNREADABLE}`);
  }
  for (const name of children) requireReadable(vault, path ? `${path}/${name}` : name);
}

/** Opening checks Windows ACLs too, without reading an original into memory. */
export function probeFile(path: string): void {
  closeSync(openSync(path, "r"));
}
