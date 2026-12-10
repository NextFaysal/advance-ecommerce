/**
 * Programme config loading — server-only.
 *
 * Wraps the foundation resolver (src/lib/programme-config.ts
 * getProgrammeConfig, settings-backed) and normalizes its shape into
 * the domain ProgrammeConfig (programme.ts). Every domain function
 * also accepts an explicit `config` override — an order-time
 * programmeConfigSnapshot or a test config — which always wins over
 * live settings, so an order's economics never reprice after the fact.
 */
import { getProgrammeConfig } from "../lib/programme-config";
import { normalizeProgrammeConfig, type ProgrammeConfig } from "./programme";

export type { ProgrammeConfig };

export async function loadProgrammeConfig(override?: unknown): Promise<ProgrammeConfig> {
  if (override !== undefined) return normalizeProgrammeConfig(override);
  return normalizeProgrammeConfig(await getProgrammeConfig());
}
