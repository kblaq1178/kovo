/**
 * Flow 3: a real PancakeSwap V2 trade. By default it is simulated, signed, and submitted as a
 * BEP-322 dry run (never broadcast). With `live` (BSC Testnet only), the fresh spending wallet is
 * topped up by the testnet sponsor, the ERC-5564 announcement is published, and the signed swap is
 * broadcast with eth_sendRawTransaction and mined. Every RPC call goes through ctx.transport.
 */
import {
  encodeFunctionData,
  getAddress,
  recoverTransactionAddress,
  type Address,
  type Hex,
  type TransactionSerialized,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { CONTRACTS } from "./config";
import { SPONSOR_TOPUP_LABEL, TESTNET_CHAIN_ID, TxFailedError, announceOnChain, balanceOf, explorerTxUrl, sendRawAndWait, sponsorTopUp, type TxRecord } from "./onchain";
import type { StealthAnnouncement } from "./session";
import { CAKE_MAINNET, PANCAKE_V2_ROUTER_ABI, RpcError, quotePancakeV2, rpcCall, rpcCallFull, type RpcContext } from "./rpc";
import type { DryRunResult, SubmissionObservation } from "./bep322";

export const SWAP_FALLBACK_GAS = 300_000n;
const OVERRIDE_BALANCE = 10n ** 20n; // 100 BNB, simulation only

export interface SwapParams {
  amountInWei?: bigint;
  slippageBps?: number;
  deadlineSeconds?: number;
  path?: Address[];
}

export type TradeChainId = 56 | 97;

/** Live broadcast on BSC Testnet: who tops up the fresh wallet, and what to announce. */
export interface LiveTxOptions {
  sponsor: PrivateKeyAccount;
  topUpWei: bigint;
  /** The session's ERC-5564 announcement (Kovo mode); null skips the announce. */
  announcement: StealthAnnouncement | null;
  tx?: Parameters<typeof sendRawAndWait>[3];
  /** The session's shared setup (already run, or run once on first use). Omitted: the swap runs it. */
  setup?: () => Promise<LiveSetupRecords>;
}

/** The once-per-session live setup: the sponsor's top-up and the ERC-5564 announcement. */
export interface LiveSetupRecords {
  topUp: TxRecord | null;
  topUpSkipped: string | null;
  announce: TxRecord | null;
}

/** Tops up `wallet` to `topUpWei` (unless it already holds that) and announces it, through ctx.transport. */
export async function fundAndAnnounce(ctx: RpcContext, rpcUrl: string, wallet: Address, live: Pick<LiveTxOptions, "sponsor" | "topUpWei" | "announcement" | "tx">): Promise<LiveSetupRecords> {
  const out: LiveSetupRecords = { topUp: null, topUpSkipped: null, announce: null };
  const held = await balanceOf(ctx, rpcUrl, wallet);
  if (held >= live.topUpWei) out.topUpSkipped = `the wallet already holds ${held} wei`;
  else out.topUp = await sponsorTopUp(ctx, rpcUrl, live.sponsor, wallet, live.topUpWei - held, live.tx);
  if (live.announcement) out.announce = await announceOnChain(ctx, rpcUrl, live.sponsor, live.announcement, live.tx);
  return out;
}

export interface LiveTxRecords {
  chainId: 97;
  sponsor: Address;
  sponsorLabel: typeof SPONSOR_TOPUP_LABEL;
  topUp: TxRecord | null;
  /** Why no top-up was sent (the wallet already held enough), when none was. */
  topUpSkipped: string | null;
  announce: TxRecord | null;
  swap: TxRecord | null;
}

export interface SwapResult {
  ok: boolean;
  chainId: TradeChainId;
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
  broadcast: boolean;
  note: "Signed dry run, not broadcast." | "Broadcast on BSC Testnet and mined.";
  /** Set when the swap was broadcast and mined (live BSC Testnet only). */
  txHash: Hex | null;
  blockNumber: number | null;
  gasUsed: string | null;
  explorerUrl: string | null;
  live: LiveTxRecords | null;
  failure: string | null;
}

function isFundsError(e: unknown): boolean {
  return /insufficient funds|insufficient balance|exceeds balance|gas \* price \+ value/i.test((e as Error).message ?? "");
}

export async function runSwapDryRun(
  ctx: RpcContext,
  opts: {
    rpcUrl: string;
    bep322Url: string;
    account: PrivateKeyAccount;
    params?: SwapParams;
    nowMs?: number;
    /** 56 (default, BSC Mainnet) or 97 (BSC Testnet). */
    chainId?: TradeChainId;
    /** Broadcast for real (chain 97 only). Without it, the trade is a signed dry run. */
    live?: LiveTxOptions;
  },
): Promise<SwapResult> {
  const wallet = opts.account.address;
  const chainId: TradeChainId = opts.chainId ?? 56;
  if (opts.live && chainId !== TESTNET_CHAIN_ID) throw new Error("Live transactions run on BSC Testnet (chain 97) only");
  const router = getAddress(CONTRACTS.pancakeV2Router[chainId]);
  const path = opts.params?.path ?? (chainId === 97 ? [getAddress(CONTRACTS.wbnb[97]), getAddress(CONTRACTS.busdTestnet)] : [getAddress(CONTRACTS.wbnb[56]), CAKE_MAINNET]);
  const amountIn = opts.params?.amountInWei ?? (chainId === 97 ? 5n * 10n ** 14n : 10n ** 15n); // 0.0005 tBNB / 0.001 BNB
  const slippage = BigInt(opts.params?.slippageBps ?? 100);
  const deadline = Math.floor((opts.nowMs ?? Date.now()) / 1000) + (opts.params?.deadlineSeconds ?? 600);

  // Live: fund the fresh spending wallet, then announce it, before anything reads its nonce.
  let live: LiveTxRecords | null = null;
  if (opts.live) {
    live = { chainId: 97, sponsor: opts.live.sponsor.address, sponsorLabel: SPONSOR_TOPUP_LABEL, topUp: null, topUpSkipped: null, announce: null, swap: null };
    const failLive = (failure: string): SwapResult => ({ ...emptyResult(chainId, wallet, router, path, amountIn, deadline, opts.bep322Url), live, failure });
    if (opts.live.topUpWei <= amountIn) return failLive(`The top-up (${opts.live.topUpWei} wei) must be larger than the trade amount (${amountIn} wei), to leave gas`);
    try {
      // The session's shared setup when the flows provide it (one top-up for Flow 1 and Flow 3).
      const setup = opts.live.setup ? await opts.live.setup() : await fundAndAnnounce(ctx, opts.rpcUrl, wallet, opts.live);
      Object.assign(live, setup);
    } catch (e) {
      if (!(e instanceof TxFailedError) && !(e instanceof RpcError)) throw e;
      return failLive(`Live setup failed: ${e.message}`);
    }
  }

  try {
    return await simulateSignSubmit();
  } catch (e) {
    // After a live top-up or announce has been mined, never lose those records: return them with
    // the failure. A stopped transport (KovoFailClosedError) still stops the flow, carrying them.
    if (!live || (!live.topUp && !live.announce)) throw e;
    const partial: SwapResult = { ...emptyResult(chainId, wallet, router, path, amountIn, deadline, opts.bep322Url), live, failure: `Failed after the live setup was mined: ${(e as Error).message}` };
    if (e instanceof RpcError || e instanceof TxFailedError) return partial;
    Object.defineProperty(e as object, "partialResult", { value: partial, enumerable: false });
    throw e;
  }

  async function simulateSignSubmit(): Promise<SwapResult> {
  const nonce = Number(BigInt(await rpcCall<Hex>(ctx, opts.rpcUrl, "eth_getTransactionCount", [wallet, "pending"])));
  const gasPrice = BigInt(await rpcCall<Hex>(ctx, opts.rpcUrl, "eth_gasPrice"));
  const quote = await quotePancakeV2(ctx, opts.rpcUrl, amountIn, path, chainId);
  const amountOutMin = (BigInt(quote.amountOut) * (10_000n - slippage)) / 10_000n;
  const data = encodeFunctionData({
    abi: PANCAKE_V2_ROUTER_ABI,
    functionName: "swapExactETHForTokens",
    args: [amountOutMin, path, wallet, BigInt(deadline)],
  });
  // An explicit gas cap: with gasPrice but no gas, BSC nodes assume 50,000,000 gas for the balance
  // check, so a wallet holding a 0.002 tBNB top-up would look unable to pay.
  const call = { from: wallet, to: router, value: `0x${amountIn.toString(16)}`, data, gasPrice: `0x${gasPrice.toString(16)}`, gas: `0x${SWAP_FALLBACK_GAS.toString(16)}` };
  const override = { [wallet]: { balance: `0x${OVERRIDE_BALANCE.toString(16)}` } };

  const result: SwapResult = {
    ...emptyResult(chainId, wallet, router, path, amountIn, deadline, opts.bep322Url),
    quoteAmountOut: quote.amountOut,
    amountOutMin: amountOutMin.toString(),
    nonce,
    gasPriceWei: gasPrice.toString(),
    calldataSelector: data.slice(0, 10) as Hex,
    live,
  };

  // Simulate. A fresh spending wallet has no BNB, so retry with a balance override and say so.
  try {
    await rpcCall(ctx, opts.rpcUrl, "eth_call", [call, "latest"]);
    result.simulation.ok = true;
  } catch (e) {
    if (!(e instanceof RpcError) || !isFundsError(e) || live) {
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
    chainId,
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

  if (live) {
    // Live: broadcast through ctx.transport (Nym in Kovo mode) and wait for the mined receipt.
    try {
      const { txHash, receipt, durationMs } = await sendRawAndWait(ctx, opts.rpcUrl, raw, opts.live!.tx);
      live.swap = {
        durationMs,
        label: "PancakeSwap V2 swapExactETHForTokens",
        from: wallet,
        to: router,
        valueWei: amountIn.toString(),
        txHash,
        blockNumber: Number(BigInt(receipt.blockNumber)),
        gasUsed: BigInt(receipt.gasUsed).toString(),
        status: "success",
        explorerUrl: explorerTxUrl(97, txHash),
      };
      Object.assign(result, {
        broadcast: true,
        note: "Broadcast on BSC Testnet and mined." as const,
        txHash,
        blockNumber: live.swap.blockNumber,
        gasUsed: live.swap.gasUsed,
        explorerUrl: live.swap.explorerUrl,
      });
      result.signedTx.hash = txHash;
      result.ok = true;
    } catch (e) {
      if (!(e instanceof TxFailedError) && !(e instanceof RpcError)) throw e;
      result.failure = `Broadcast failed: ${e.message}`;
    }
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
}

function emptyResult(chainId: TradeChainId, wallet: Address, router: Address, path: Address[], amountIn: bigint, deadline: number, bep322Url: string): SwapResult {
  return {
    ok: false,
    chainId,
    wallet,
    router,
    path,
    amountInWei: amountIn.toString(),
    quoteAmountOut: null,
    amountOutMin: "0",
    deadline,
    nonce: 0,
    gasPriceWei: "0",
    calldataSelector: "0x7ff36ab5",
    simulation: { ok: false, balanceOverrideUsed: false, callError: null, gasEstimate: null, gasSource: "fallback", estimateError: null },
    signedTx: { raw: null, hash: null, recoveredSigner: null, signerMatches: false },
    submission: { attempted: false, accepted: false, method: "eth_sendPrivateTransaction", endpointHost: new URL(bep322Url).host, result: null, error: null, signerMatches: false, observed: null },
    broadcast: false,
    note: "Signed dry run, not broadcast.",
    txHash: null,
    blockNumber: null,
    gasUsed: null,
    explorerUrl: null,
    live: null,
    failure: null,
  };
}
