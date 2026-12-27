/**
 * Example agent using the Kovo SDK directly.
 *   npm run example
 * Uses .env / environment settings. With the default transport (nym) it needs a running,
 * verified Nym client; with KOVO_TRANSPORT=harness it uses the labelled local test hop.
 */
import { loadDotEnv } from "../src/lib/kovo/config.js";
import { createKovoClient, KovoFailClosedError } from "../src/sdk/index.js";

loadDotEnv();
const kovo = createKovoClient({ mode: "kovo" });

try {
  const status = await kovo.status();
  console.log(`Transport: ${status.label}`);

  const wallet = kovo.deriveStealthWallet("agent-session");
  console.log(`Spending wallet: ${wallet.spendingAddress} (public identity ${wallet.identityAddress} stays out of payments and trades)`);

  const alpha = await kovo.fetchPaidAlpha(process.env.KOVO_ALPHA_URL);
  console.log(`Paid data: ${alpha.ok ? "received" : `failed (${alpha.failure})`}; payer ${alpha.receipt?.payer ?? "n/a"}; ${alpha.note}`);
  if (alpha.signal) console.log("  Signal:", JSON.stringify(alpha.signal));

  const block = await kovo.rpc<string>("eth_blockNumber");
  console.log(`BSC block: ${BigInt(block)}`);

  const swap = await kovo.submitPrivateSwap({ amountInWei: 10n ** 15n });
  console.log(`Trade: ${swap.ok ? "simulated, signed and accepted" : `failed (${swap.failure})`}; signer ${swap.signedTx.recoveredSigner ?? "n/a"}; ${swap.note}`);
  process.exitCode = alpha.ok && swap.ok ? 0 : 1;
} catch (e) {
  if (e instanceof KovoFailClosedError) {
    console.error(`${e.message} Nothing was sent directly.`);
    process.exitCode = 2;
  } else throw e;
} finally {
  await kovo.close();
}
