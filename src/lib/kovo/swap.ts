/** Flow 3: a real PancakeSwap V2 trade, simulated, signed, and submitted as a BEP-322 dry run. */
import {
  encodeFunctionData,
  getAddress,
  recoverTransactionAddress,
  type Address,
  type Hex,
  type TransactionSerialized,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { CONTRACTS } from "./config.js";
import { CAKE_MAINNET, PANCAKE_V2_ROUTER_ABI, RpcError, quotePancakeV2, rpcCall, rpcCallFull, type RpcContext } from "./rpc.js";
import type { DryRunResult, SubmissionObservation } from "./bep322.js";

export const SWAP_FALLBACK_GAS = 300_000n;
const OVERRIDE_BALANCE = 10n ** 20n; // 100 BNB, simulation only

export interface SwapParams {
  amountInWei?: bigint;
  slippageBps?: number;
  deadlineSeconds?: number;
  path?: Address[];
}

export interface SwapResult {
  ok: boolean;
  wallet: Address;
  router: Address;
  path: Address[];
  amountInWei: string;
  quoteAmountOut: string | null;
  amountOutMin: string;
  deadline: number;
  nonce: number;
  gasPriceWei: string;
  calldataSelector: Hex;
  simulation: {
    ok: boolean;
    balanceOverrideUsed: boolean;
    callError: string | null;
    gasEstimate: string | null;
    gasSource: "eth_estimateGas" | "fallback";
    estimateError: string | null;
  };
  /** The signed raw transaction is public data (what a broadcast would publish); never a key. */
  signedTx: { raw: Hex | null; hash: Hex | null; recoveredSigner: Address | null; signerMatches: boolean };
  submission: {
    attempted: boolean;
    accepted: boolean;
    method: "eth_sendPrivateTransaction";
    endpointHost: string;
    result: DryRunResult | null;
    error: string | null;
    signerMatches: boolean;
    /** What the submission endpoint reported receiving (demo simulator only). */
    observed: SubmissionObservation | null;
  };
  broadcast: false;
  note: "Signed dry run, not broadcast.";
  failure: string | null;
}

function isFundsError(e: unknown): boolean {
  return /insufficient funds|insufficient balance|exceeds balance|gas \* price \+ value/i.test((e as Error).message ?? "");
}

export async function runSwapDryRun(
  ctx: RpcContext,
  opts: { rpcUrl: string; bep322Url: string; account: PrivateKeyAccount; params?: SwapParams; nowMs?: number },
): Promise<SwapResult> {
  const wallet = opts.account.address;
  const router = getAddress(CONTRACTS.pancakeV2Router[56]);
  const path = opts.params?.path ?? [getAddress(CONTRACTS.wbnb[56]), CAKE_MAINNET];
  const amountIn = opts.params?.amountInWei ?? 10n ** 15n; // 0.001 BNB
  const slippage = BigInt(opts.params?.slippageBps ?? 100);
  const deadline = Math.floor((opts.nowMs ?? Date.now()) / 1000) + (opts.params?.deadlineSeconds ?? 600);

  const nonce = Number(BigInt(await rpcCall<Hex>(ctx, opts.rpcUrl, "eth_getTransactionCount", [wallet, "pending"])));
  const gasPrice = BigInt(await rpcCall<Hex>(ctx, opts.rpcUrl, "eth_gasPrice"));
  const quote = await quotePancakeV2(ctx, opts.rpcUrl, amountIn, path);
  const amountOutMin = (BigInt(quote.amountOut) * (10_000n - slippage)) / 10_000n;
  const data = encodeFunctionData({
    abi: PANCAKE_V2_ROUTER_ABI,
    functionName: "swapExactETHForTokens",
    args: [amountOutMin, path, wallet, BigInt(deadline)],
  });
  const call = { from: wallet, to: router, value: `0x${amountIn.toString(16)}`, data, gasPrice: `0x${gasPrice.toString(16)}` };
  const override = { [wallet]: { balance: `0x${OVERRIDE_BALANCE.toString(16)}` } };

  const result: SwapResult = {
    ok: false,
    wallet,
    router,
    path,
    amountInWei: amountIn.toString(),
    quoteAmountOut: quote.amountOut,
    amountOutMin: amountOutMin.toString(),
    deadline,
    nonce,
    gasPriceWei: gasPrice.toString(),
    calldataSelector: data.slice(0, 10) as Hex,
    simulation: { ok: false, balanceOverrideUsed: false, callError: null, gasEstimate: null, gasSource: "fallback", estimateError: null },
    signedTx: { raw: null, hash: null, recoveredSigner: null, signerMatches: false },
    submission: { attempted: false, accepted: false, method: "eth_sendPrivateTransaction", endpointHost: new URL(opts.bep322Url).host, result: null, error: null, signerMatches: false, observed: null },
    broadcast: false,
    note: "Signed dry run, not broadcast.",
    failure: null,
  };

  // Simulate. A fresh spending wallet has no BNB, so retry with a balance override and say so.
  try {
    await rpcCall(ctx, opts.rpcUrl, "eth_call", [call, "latest"]);
    result.simulation.ok = true;
  } catch (e) {
    if (!(e instanceof RpcError) || !isFundsError(e)) {
      if (!(e instanceof RpcError)) throw e;
      result.simulation.callError = e.message;
    } else {
      result.simulation.balanceOverrideUsed = true;
      try {
        await rpcCall(ctx, opts.rpcUrl, "eth_call", [call, "latest", override]);
        result.simulation.ok = true;
      } catch (e2) {
        if (!(e2 instanceof RpcError)) throw e2;
        result.simulation.callError = e2.message;
      }
    }
  }
  if (!result.simulation.ok) {
    result.failure = `Simulation failed: ${result.simulation.callError}`;
    return result;
  }

  let gas = SWAP_FALLBACK_GAS;
  try {
    const est = await rpcCall<Hex>(
      ctx,
      opts.rpcUrl,
      "eth_estimateGas",
      result.simulation.balanceOverrideUsed ? [call, "latest", override] : [call, "latest"],
    );
    gas = (BigInt(est) * 12n) / 10n; // 20% headroom
    result.simulation.gasEstimate = BigInt(est).toString();
    result.simulation.gasSource = "eth_estimateGas";
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    result.simulation.estimateError = e.message; // eth_call succeeded; use a fixed gas limit
  }

  const raw = await opts.account.signTransaction({
    type: "legacy",
    chainId: 56,
    nonce,
    gasPrice,
    gas,
    to: router,
    value: amountIn,
    data,
  });
  const recovered = await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized });
  result.signedTx = { raw, hash: null, recoveredSigner: recovered, signerMatches: recovered === wallet };
  if (!result.signedTx.signerMatches) {
    result.failure = "Recovered signer does not match the wallet";
    return result;
  }

  result.submission.attempted = true;
  try {
    const { result: dry, response } = await rpcCallFull<DryRunResult>(ctx, opts.bep322Url, "eth_sendPrivateTransaction", [{ tx: raw }]);
    result.submission.observed = (response.observed as SubmissionObservation | undefined) ?? null;
    result.submission.result = dry;
    result.signedTx.hash = dry.txHash;
    result.submission.signerMatches = dry.signer === wallet;
    result.submission.accepted = dry.dryRun === true && dry.broadcast === false;
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    result.submission.error = e.message;
  }
  result.ok = result.simulation.ok && result.signedTx.signerMatches && result.submission.accepted && result.submission.signerMatches;
  if (!result.ok && !result.failure) result.failure = result.submission.error ?? "Submission was not accepted as a dry run";
  return result;
}
