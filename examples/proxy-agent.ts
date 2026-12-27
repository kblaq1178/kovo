/**
 * Example agent that only speaks HTTP to the Kovo local proxy (any language can do this).
 *   npm run proxy            (in one window)
 *   npm run example:proxy    (in another)
 * KOVO_PROXY_URL overrides http://127.0.0.1:8787.
 */
import { loadDotEnv } from "../src/lib/kovo/config.js";

loadDotEnv();
const PROXY = (process.env.KOVO_PROXY_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");

async function call(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(`${PROXY}${path}`, init);
  } catch {
    throw new Error(`Cannot reach the Kovo proxy at ${PROXY}. Start it with: npm run proxy`);
  }
  const body = (await res.json()) as Record<string, unknown>;
  if (res.status === 503 && body.failClosed) {
    throw Object.assign(new Error(`${body.message} (reason: ${body.reason}). Nothing was sent directly.`), { failClosed: true });
  }
  return body;
}

try {
  const status = await call("/status");
  console.log(`Transport: ${(status.status as { label: string }).label}; spending wallet ${status.wallet}`);

  const alpha = await call("/alpha");
  console.log(`Paid data: ${alpha.ok ? "received" : `failed (${alpha.failure})`}; payer ${(alpha.receipt as { payer?: string } | null)?.payer ?? "n/a"}`);

  const rpc = await call("/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", "x-agent-id": "this header is never forwarded" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
  });
  console.log(`BSC block: ${rpc.result ? BigInt(rpc.result as string) : JSON.stringify(rpc.error)}`);

  const swap = await call("/swap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amountInWei: "1000000000000000" }) });
  console.log(`Trade: ${swap.ok ? "simulated, signed and accepted" : `failed (${swap.failure})`}; ${swap.note ?? ""}`);
  process.exitCode = alpha.ok && swap.ok ? 0 : 1;
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = (e as { failClosed?: boolean }).failClosed ? 2 : 1;
}
