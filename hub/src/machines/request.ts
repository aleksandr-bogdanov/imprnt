/** Machine credentials travel in headers, so routes can prove the caller before reading a body. */
export function machineHeaders<T extends { machine?: unknown; key?: unknown; proof?: unknown }>(r: T): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-imprnt-machine": encodeURIComponent(String(r.machine ?? "")),
    ...(typeof r.key === "string" ? { "x-imprnt-key": r.key } : {}),
    ...(typeof r.proof === "string" ? { "x-imprnt-proof": r.proof } : {}),
  };
}
