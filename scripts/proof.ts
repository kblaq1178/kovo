/**
 * npm run proof [-- --out <dir>] [--samples <n>] [--privacy-pools]
 *
 * Runs the three tasks without and with Kovo, the lost-connection test, and writes the
 * four-part report as Markdown and JSON. Live Nym reports go to reports/live-nym/, harness
 * reports to reports/harness/. Uses the transport from KOVO_TRANSPORT (default: nym).
 */
import { loadConfig } from "../src/lib/kovo/config.js";
import { loadOrCreateIdentity } from "../src/lib/kovo/crypto/identity.js";
import { startDemoServer, type DemoServer } from "../src/lib/kovo/demo-server.js";
import { flowUrlsFromConfig } from "../src/lib/kovo/flows.js";
import { runProofHarness } from "../src/lib/kovo/proof.js";
import { writeProofReport } from "../src/lib/kovo/proof-render.js";
import { KovoTransport, resolveTransportFromConfig, type TransportStatus } from "../src/lib/kovo/transport/index.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<number> {
  const config = loadConfig();
  const samples = Number(arg("--samples") ?? 3);
  if (!Number.isInteger(samples) || samples < 1 || samples > 50) throw new Error("--samples must be an integer from 1 to 50");

  const identity = loadOrCreateIdentity(config.dataDir);
  if (identity.warning) console.warn(identity.warning);

  console.log("Checking the transport...");
  const resolved = await resolveTransportFromConfig(config);
  console.log(`Transport: ${resolved.status.label}`);
  if (!resolved.status.usable) {
    console.error(resolved.status.detail);
    console.error("No report written: Kovo stopped every request, so there is nothing to prove.");
    return 1;
  }

  let demo: DemoServer | null = null;
  const urls = flowUrlsFromConfig(config);
  const hasRemoteDemo = Boolean(config.publicBaseUrl || (config.alphaUrl && config.bep322Url));
  if (!hasRemoteDemo) {
    if (resolved.status.state === "live-nym") {
      console.error("Live Nym needs a public seller and simulator: set KOVO_PUBLIC_BASE_URL (or KOVO_ALPHA_URL and KOVO_BEP322_URL).");
      return 1;
    }
    demo = await startDemoServer();
    urls.alphaUrl = `${demo.baseUrl}/api/v1/alpha`;
    urls.bep322Url = `${demo.baseUrl}/api/v1/bep322`;
    console.log(`Started the local demo seller and BEP-322 simulator at ${demo.baseUrl}`);
  }

  const secrets: Uint8Array[] = [];
  try {
    const report = await runProofHarness({
      identity,
      direct: new KovoTransport({ mode: "direct", status: {} as TransportStatus }),
      kovo: new KovoTransport({ mode: "kovo", status: resolved.status, ledger: resolved.ledger }),
      urls,
      samples,
      harnessConnects: resolved.harness?.connects ?? null,
      privacyPools: process.argv.includes("--privacy-pools"),
      onProgress: (m) => console.log(m),
      collectSecrets: secrets,
    });
    const written = writeProofReport(report, { outDir: arg("--out"), secrets });
    console.log("");
    for (const c of report.summary) console.log(`${c.pass === null ? "n/a " : c.pass ? "pass" : "FAIL"}  ${c.name}`);
    console.log("");
    console.log(report.honesty);
    console.log(`Markdown: ${written.markdownPath}`);
    console.log(`JSON:     ${written.jsonPath}`);
    return report.summary.some((c) => c.pass === false) ? 2 : 0;
  } finally {
    await demo?.close();
    await resolved.harness?.stop();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`${(e as Error).name}: ${(e as Error).message}`);
    process.exit(1);
  },
);
