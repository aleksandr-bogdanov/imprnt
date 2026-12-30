import { claudeDriver, claudeSession } from "./claude.ts";
import { codexDriver, codexSession } from "./codex.ts";
import type { Driver } from "./driver.ts";
import { opencodeDriver, opencodeSession } from "./opencode.ts";
import type { Engine } from "./presets.ts";
import type { SessionDriver } from "./session.ts";

/** The three engines, one driver each, all driven the same way (EN01). */
export const DRIVERS = { "claude-code": claudeDriver, codex: codexDriver, opencode: opencodeDriver } satisfies Record<Engine, Driver>;

/** Each engine's kept-running mode (EN33): every one of the three documents a long-lived input. */
export const SESSIONS: Record<Engine, SessionDriver> = { "claude-code": claudeSession, codex: codexSession, opencode: opencodeSession };
