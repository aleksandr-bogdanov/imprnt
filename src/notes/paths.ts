/** Complete machine paths, excluding surrounding prose punctuation (VU45). */
export const ABSOLUTE = /(?<![\p{L}\p{N}_./:\]-])(?:\/(?!\/)|[A-Za-z]:[\\/]|\\\\)[^\s)\]>"'`,;|]+/gu;

/** Replace only the detected path, preserving punctuation and paths with a longer filename. */
export function replacePath(line: string, from: string, to: string): string {
  return line.replace(ABSOLUTE, (whole) => {
    const path = whole.replace(/[.:]+$/, "");
    return path === from ? to + whole.slice(path.length) : whole;
  });
}
