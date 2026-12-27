import fs from "node:fs";
import path from "node:path";

/**
 * Loads `.env` from the current folder into process.env, if it exists. Variables already set
 * in the environment win. Used by the CLI and examples only (Next.js loads .env itself).
 */
export function loadDotEnv(file = ".env"): boolean {
  const p = path.resolve(file);
  if (!fs.existsSync(p)) return false;
  const before = { ...process.env };
  process.loadEnvFile(p);
  for (const [k, v] of Object.entries(before)) process.env[k] = v;
  return true;
}
