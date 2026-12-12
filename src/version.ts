import pkg from "../package.json" with { type: "json" };

/** The version of this core, as the package names it. Core's part of the Vault Rules carries it (RL11). */
export const CORE_VERSION: string = pkg.version;
