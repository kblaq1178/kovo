/** BSC JSON-RPC over the selected transport. In Kovo mode it never falls back to direct HTTP. */
import { decodeFunctionResult, encodeFunctionData, formatEther, getAddress, parseAbi, type Address, type Hex } from "viem";
import { CONTRACTS } from "./config.js";
import { outboundHeaders, type AgentContext } from "./scrub.js";
import type { KovoMode } from "./session.js";
import type { FlowName, KovoTransport } from "./transport/index.js";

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
  const { headers } = outboundHeaders(ctx.mode, ctx.agent, { "content-type": "application/json", accept: "application/json" });
  const res = await ctx.transport.request(
    url,
    { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }), timeoutMs: 60_000 },
    { flow: ctx.flow, purpose: method },
  );
  let j: { result?: T; error?: { code: number; message: string; data?: unknown } };
  try {
    j = JSON.parse(res.body);
  } catch {
    throw new RpcError(`${method}: HTTP ${res.status}, non-JSON response`);
  }
  if (j.error) throw new RpcError(`${method}: ${j.error.message}`, j.error.code, j.error.data);
  if (res.status >= 400) throw new RpcError(`${method}: HTTP ${res.status}`);
  return j.result as T;
}

export const PANCAKE_V2_ROUTER_ABI = parseAbi([
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
]);

export const CAKE_MAINNET: Address = "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82";

export interface ChainSnapshot {
  chain: "bsc-mainnet" | "bsc-testnet";
  expectedChainId: number;
  chainId: number;
  chainIdMatches: boolean;
  blockNumber: number;
  gasPriceWei: string;
  identity: { address: Address; balanceWei: string; balanceBnb: string; nonce: number };
  erc8004Registry: { address: Address; hasCode: boolean; codeBytes: number };
  registeredOnChain: false;
  registrationNote: string;
}

/** ERC-8004 identity reads (section 8.4) plus chain state, for one chain. */
export async function readIdentitySnapshot(
  ctx: RpcContext,
  url: string,
  chain: "bsc-mainnet" | "bsc-testnet",
  identity: Address,
): Promise<ChainSnapshot> {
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
    identity: { address: identity, balanceWei: BigInt(balance).toString(), balanceBnb: formatEther(BigInt(balance)), nonce: Number(BigInt(nonce)) },
    erc8004Registry: { address: registry, hasCode: code !== "0x" && code.length > 2, codeBytes: Math.max(0, (code.length - 2) / 2) },
    registeredOnChain: false,
    registrationNote: "The identity is not registered on-chain in this demo. Registration is optional and needs gas.",
  };
}

export interface PancakeQuote {
  amountInWei: string;
  path: Address[];
  amountOut: string;
  router: Address;
}

/** PancakeSwap V2 getAmountsOut via eth_call on BSC mainnet. */
export async function quotePancakeV2(ctx: RpcContext, url: string, amountInWei: bigint, path: Address[]): Promise<PancakeQuote> {
  const router = getAddress(CONTRACTS.pancakeV2Router[56]);
  const data = encodeFunctionData({ abi: PANCAKE_V2_ROUTER_ABI, functionName: "getAmountsOut", args: [amountInWei, path] });
  const out = await rpcCall<Hex>(ctx, url, "eth_call", [{ to: router, data }, "latest"]);
  const amounts = decodeFunctionResult({ abi: PANCAKE_V2_ROUTER_ABI, functionName: "getAmountsOut", data: out });
  return { amountInWei: amountInWei.toString(), path, amountOut: amounts[amounts.length - 1]!.toString(), router };
}
