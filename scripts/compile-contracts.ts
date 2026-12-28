/**
 * Compiles contracts/KovoX402Settlement.sol with solcjs (no Foundry or Hardhat needed) and writes
 * the ABI and bytecode to src/lib/kovo/contracts/x402-settlement.ts.
 *   npx tsx scripts/compile-contracts.ts          write the artifact
 *   npx tsx scripts/compile-contracts.ts --check  fail if the committed artifact is out of date
 */
import fs from "node:fs";
import path from "node:path";
import { compileSettlement, renderArtifact } from "../src/lib/kovo/contracts/compile";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "src", "lib", "kovo", "contracts", "x402-settlement.ts");
const text = renderArtifact(compileSettlement(fs.readFileSync(path.join(root, "contracts", "KovoX402Settlement.sol"), "utf8")));
if (process.argv.includes("--check")) {
  const same = fs.existsSync(out) && fs.readFileSync(out, "utf8") === text;
  console.log(same ? "x402-settlement.ts is up to date." : "x402-settlement.ts is out of date: run npx tsx scripts/compile-contracts.ts");
  process.exit(same ? 0 : 1);
}
fs.writeFileSync(out, text);
console.log(`Wrote ${path.relative(root, out)}`);
