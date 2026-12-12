import { chmodSync, statSync } from "node:fs";
import { CoreError } from "../errors.ts";
import { line } from "../text/catalog.ts";
import { powerShell } from "../windows.ts";

/** Lock a folder to its owner, returning the old protection when it needed changing (SU07). */
export function lockFolder(folder: string): string | null {
  if (process.platform !== "win32") {
    const mode = statSync(folder).mode & 0o777;
    chmodSync(folder, 0o700);
    return mode === 0o700 ? null : mode.toString(8);
  }
  const r = powerShell(`
$p = $env:IMPRNT_ACL_PATH
$owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$system = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$acl = Get-Acl -LiteralPath $p
$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
$private = $acl.AreAccessRulesProtected -and $rules.Count -eq 2
foreach ($sid in @($owner, $system)) {
  $match = @($rules | Where-Object { $_.IdentityReference -eq $sid -and $_.AccessControlType -eq 'Allow' -and $_.FileSystemRights -eq 'FullControl' -and $_.InheritanceFlags -eq 'ContainerInherit, ObjectInherit' -and $_.PropagationFlags -eq 'None' -and -not $_.IsInherited })
  $private = $private -and $match.Count -eq 1
}
if (-not $private) {
  $acl = [System.Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($owner)
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($sid in @($owner, $system)) {
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
  }
  Set-Acl -LiteralPath $p -AclObject $acl
  'changed'
}`.trim(), { IMPRNT_ACL_PATH: folder });
  if (r.status !== 0) throw new CoreError("VAULT_PERMISSIONS", `cannot lock ${folder} to its owner: ${(r.error?.message ?? r.stderr).replace(/\s+/g, " ").trim()}. Restore permission to change the folder's ACL and run setup again.`);
  // A folder that was not private held rules for other accounts, or took them from its parent.
  return r.stdout.trim() ? line("openToOthers") : null;
}
