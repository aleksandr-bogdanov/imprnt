// A file as a ZIP archive of one stored entry (PKWARE's APPNOTE.TXT: local file header, central directory, end of
// central directory record; method 0, stored), cut into numbered volumes name.zip.001, name.zip.002 and on. That is
// how 7-Zip writes and reads a split archive (7-Zip's -v switch: "Create Volumes"), and so do Keka and The Unarchiver
// on a Mac and ZArchiver on Android: a person opens the first part, and the program joins them. On any computer the
// parts joined in order are the ZIP itself.

/** A DOS date and time, as ZIP stores a file's time. */
function dos(at: Date): { time: number; date: number } {
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: (Math.max(0, at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  };
}

/** One file as a ZIP archive, stored as it is, its name marked UTF-8 (general purpose bit 11). Up to 4 GiB less a little. */
export function zipOne(name: string, bytes: Uint8Array, at: Date): Uint8Array {
  const n = new TextEncoder().encode(name);
  const crc = Bun.hash.crc32(bytes) >>> 0;
  const { time, date } = dos(at);
  const local = new Uint8Array(30 + n.length);
  const l = new DataView(local.buffer);
  l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); l.setUint16(8, 0, true);
  l.setUint16(10, time, true); l.setUint16(12, date, true); l.setUint32(14, crc, true);
  l.setUint32(18, bytes.length, true); l.setUint32(22, bytes.length, true); l.setUint16(26, n.length, true); l.setUint16(28, 0, true);
  local.set(n, 30);
  const central = new Uint8Array(46 + n.length);
  const c = new DataView(central.buffer);
  c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
  c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
  c.setUint32(20, bytes.length, true); c.setUint32(24, bytes.length, true); c.setUint16(28, n.length, true);
  c.setUint32(42, 0, true);
  central.set(n, 46);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, 1, true); e.setUint16(10, 1, true);
  e.setUint32(12, central.length, true); e.setUint32(16, local.length + bytes.length, true);
  const out = new Uint8Array(local.length + bytes.length + central.length + end.length);
  out.set(local, 0); out.set(bytes, local.length); out.set(central, local.length + bytes.length); out.set(end, local.length + bytes.length + central.length);
  return out;
}

/** The archive cut into volumes of at most `size` bytes, named name.zip.001 on. */
export function volumes(name: string, zip: Uint8Array, size: number): { name: string; bytes: Uint8Array }[] {
  const out: { name: string; bytes: Uint8Array }[] = [];
  for (let at = 0, i = 1; at < zip.length; at += size, i++) out.push({ name: `${name}.zip.${String(i).padStart(3, "0")}`, bytes: zip.subarray(at, at + size) });
  return out;
}
