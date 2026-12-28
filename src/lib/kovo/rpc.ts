/** BSC JSON-RPC over the selected transport. In Kovo mode it never falls back to direct HTTP. */
import { decodeFunctionResult, encodeFunctionData, formatEther, getAddress, parseAbi, type Address, type Hex } from "viem";
import { CONTRACTS } from "./config";
import { outboundHeaders, type AgentContext } from "./scrub";
import type { KovoMode } from "./session";
import type { FlowName, KovoTransport } from "./transport/index";

/** Response header a mock/test JSON-RPC node sets so reports can never present its data as live. */
export const MOCK_CHAIN_HEADER = "x-kovo-mock-chain";

export class RpcError extends Error {
  override readonly name = "RpcError";
  constructor(message: string, readonly code?: number, readonly data?: unknown) {
    super(message);
  }
}

export interface RpcContext {
  transport: KovoTransport;
  mode: KovoMode;
  agent: AgentContext;
  flow: FlowName;
}

let rpcId = 0;
export async function rpcCall<T = unknown>(ctx: RpcContext, url: string, method: string, params: unknown[] = []): Promise<T> {
  return (await rpcCallFull<T>(ctx, url, method, params)).result;
}

/** Like rpcCall, but also returns the whole response object (for extra fields such as `observed`). */
export async function rpcCallFull<T = unknown>(
  ctx: RpcContext,
  url: string,
  method: string,
  params: unknown[] = [],
): Promise<{ result: T; response: Record<string, unknown> }> {
  const { headers } = outboundHeaders(ctx.mode, ctx.agent, { "content-type": "application/json", accept: "application/json" });
  const res = await ctx.transport.request(
    url,
    { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }), timeoutMs: 60_000 },
    { flow: ctx.flow, purpose: method },
  );
  if (res.headers[MOCK_CHAIN_HEADER]) ctx.transport.ledger.mockChainResponses += 1;
  let j: { result?: T; error?: { code: number; message: string; data?: unknown } };
  try {
    j = JSON.parse(res.body);
  } catch {
    throw new RpcError(`${method}: HTTP ${res.status}, non-JSON response`);
  }
  if (j.error) throw new RpcError(`${method}: ${j.error.message}`, j.error.code, j.error.data);
  if (res.status >= 400) throw new RpcError(`${method}: HTTP ${res.status}`);
  return { result: j.result as T, response: j as Record<string, unknown> };
}

export const PANCAKE_V2_ROUTER_ABI = parseAbi([
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
]);

export const CAKE_MAINNET: Address = "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82";

/**
 * "identity": the agent's public ERC-8004 identity wallet.
 * "spending": the wallet that pays and signs this session (the identity itself in Direct mode).
 */
export type AccountRole = "identity" | "spending";

export interface ChainSnapshot {
  chain: "bsc-mainnet" | "bsc-testnet";
  expectedChainId: number;
  chainId: number;
  chainIdMatches: boolean;
  blockNumber: number;
  gasPriceWei: string;
  /** The account read: the spending wallet in a normal run, the identity only in an identity check. */
  account: { role: AccountRole; address: Address; balanceWei: string; balanceBnb: string; nonce: number };
  erc8004Registry: { address: Address; hasCode: boolean; codeBytes: number };
  registeredOnChain: boolean;
  registrationNote: string;
}

/**
 * Chain state for one chain (block, chain ID, gas price, ERC-8004 registry code) plus the
 * balance and nonce of exactly one account. Callers choose which account, so a Kovo-mode
 * spending run never sends the identity address to the RPC provider.
 */
export async function readChainSnapshot(
  ctx: RpcContext,
  url: string,
  chain: "bsc-mainnet" | "bsc-testnet",
  account: { role: AccountRole; address: Address },
): Promise<ChainSnapshot> {
  const identity = account.address;
  const expectedChainId = chain === "bsc-mainnet" ? 56 : 97;
  const registry = getAddress(CONTRACTS.erc8004IdentityRegistry[expectedChainId]);
  const blockHex = await rpcCall<Hex>(ctx, url, "eth_blockNumber");
  const chainIdHex = await rpcCall<Hex>(ctx, url, "eth_chainId");
  const balance = await rpcCall<Hex>(ctx, url, "eth_getBalance", [identity, "latest"]);
  const nonce = await rpcCall<Hex>(ctx, url, "eth_getTransactionCount", [identity, "latest"]);
  const gasPrice = await rpcCall<Hex>(ctx, url, "eth_gasPrice");
  const code = await rpcCall<Hex>(ctx, url, "eth_getCode", [registry, "latest"]);
  const chainId = Number(BigInt(chainIdHex));
  return {
    chain,
    expectedChainId,
    chainId,
    chainIdMatches: chainId === expectedChainId,
    blockNumber: Number(BigInt(blockHex)),
    gasPriceWei: BigInt(gasPrice).toString(),
    account: { role: account.role, address: identity, balanceWei: BigInt(balance).toString(), balanceBnb: formatEther(BigInt(balance)), nonce: Number(BigInt(nonce)) },
    erc8004Registry: { address: registry, hasCode: code !== "0x" && code.length > 2, codeBytes: Math.max(0, (code.length - 2) / 2) },
    registeredOnChain: false,
    registrationNote: "Spending runs do not read the identity's ERC-8004 registration. Check or register it with `kovo register-identity` (BSC Testnet), kept separate from spending runs.",
  };
}

export interface PancakeQuote {
  amountInWei: string;
  path: Address[];
  amountOut: string;
  router: Address;
}

/** PancakeSwap V2 getAmountsOut via eth_call on BSC mainnet. */
/** getAmountsOut on the PancakeSwap V2 router of `chainId` (the RPC at `url` must serve that chain). */
export async function quotePancakeV2(ctx: RpcContext, url: string, amountInWei: bigint, path: Address[], chainId: 56 | 97 = 56): Promise<PancakeQuote> {
  const router = getAddress(CONTRACTS.pancakeV2Router[chainId]);
  const data = encodeFunctionData({ abi: PANCAKE_V2_ROUTER_ABI, functionName: "getAmountsOut", args: [amountInWei, path] });
  const out = await rpcCall<Hex>(ctx, url, "eth_call", [{ to: router, data }, "latest"]);
  const amounts = decodeFunctionResult({ abi: PANCAKE_V2_ROUTER_ABI, functionName: "getAmountsOut", data: out });
  return { amountInWei: amountInWei.toString(), path, amountOut: amounts[amounts.length - 1]!.toString(), router };
}
