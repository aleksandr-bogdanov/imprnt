/** Ordinary Board requests are bounded even when chunked. A vault push and the file socket have no total-size ceiling. */
export const BOARD_BODY_LIMIT = 1024 * 1024;
/** Bun's own ceiling on a request body is lifted: the Hub sets no limit on a vault push (VN17), and bounds the rest itself. */
export const NO_SERVER_LIMIT = Number.MAX_SAFE_INTEGER;
export const tooLarge = () => new Response(null, { status: 413, headers: { connection: "close" } });

/** Called after the route has proved its caller; null means the request exceeded the bound. */
export async function boundedBody(request: Request, limit = BOARD_BODY_LIMIT): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader?.read();
      if (!part || part.done) break;
      size += part.value.byteLength;
      if (size > limit) { await reader?.cancel(); return null; }
      chunks.push(part.value);
    }
  } finally { reader?.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
