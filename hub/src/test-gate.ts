import { test } from "bun:test";

/**
 * A slow test that runs only in the release gate, `bun run test --gate`, before a release that is not a beta. Every
 * other run skips it, so the everyday run stays short; the gate runs the whole suite.
 */
export const releaseTest = test.skipIf(process.env.IMPRNT_HUB_GATE !== "1");
