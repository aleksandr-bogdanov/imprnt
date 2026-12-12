/** A single filename component shared by all filesystems a vault can move between (X41). */
export function portableName(name: string): string {
  const clean = name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "-").replace(/[. ]+$/, "");
  return /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(clean) ? `file-${clean}` : clean;
}
