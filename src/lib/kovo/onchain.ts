/**
 * Real transactions on BSC Testnet (chain 97): sign, broadcast, and wait for the mined receipt.
 *
 * Every JSON-RPC call here, including eth_sendRawTransaction and the eth_getTransactionReceipt
 * polling, goes through `rpcCall`, so through `ctx.transport`: in Kovo mode that is the Nym
 * SOCKS5 proxy, and a dead proxy stops the request (KovoFailClosedError) with no direct fallback.
 */
import {
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { CHAINS, CONTRACTS } from "./config";
import { RpcError, rpcCall, type RpcContext } from "./rpc";
import type { StealthAnnouncement } from "./session";

export const TESTNET_CHAIN_ID = 97;
export const SPONSOR_TOPUP_LABEL = "Testnet sponsor top-up (temporary until Privacy Pools)";

export const ERC5564_ANNOUNCER_ABI = parseAbi([
  "function announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata)",
  "event Announcement(uint256 indexed schemeId, address indexed stealthAddress, address indexed caller, bytes ephemeralPubKey, bytes metadata)",
]);

/** The deployed IdentityRegistry on chain 97 (AgentIdentity, AGENT, getVersion() 2.0.0), checked by selector. */
export const ERC8004_IDENTITY_ABI = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function balanceOf(address owner) view returns (uint256)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

export interface TxRecord {
  label: string;
  from: Address;
  to: Address;
  valueWei: string;
  txHash: Hex;
  blockNumber: number;
  gasUsed: string;
  status: "success";
  explorerUrl: string;
  /** From eth_sendRawTransaction to the mined receipt (through the transport in Kovo mode), ms. */
  durationMs?: number;
}

export class TxFailedError extends Error {
  override readonly name = "TxFailedError";
  constructor(message: string, readonly txHash: Hex | null = null) {
    super(message);
  }
}

export function explorerTxUrl(chainId: number, txHash: Hex): string {
  const explorer = chainId === CHAINS["bsc-testnet"].id ? CHAINS["bsc-testnet"].explorer : CHAINS["bsc-mainnet"].explorer;
  return `${explorer}/tx/${txHash}`;
}

interface Receipt {
  status: Hex;
  blockNumber: Hex;
  gasUsed: Hex;
  logs: { address: Address; topics: Hex[]; data: Hex }[];
}

/**
 * Broadcasts a signed transaction and waits for its receipt (one confirmation: the block that
 * mined it). A reverted transaction (status 0x0) is an error. Kovo mode: every call is proxied.
 */
export async function sendRawAndWait(
  ctx: RpcContext,
  rpcUrl: string,
  raw: Hex,
  opts: { timeoutMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ txHash: Hex; receipt: Receipt; durationMs: number }> {
  const started = performance.now();
  const expected = keccak256(raw);
  const sent = await rpcCall<Hex>(ctx, rpcUrl, "eth_sendRawTransaction", [raw]);
  const txHash = (sent ?? expected).toLowerCase() as Hex;
  if (txHash !== expected.toLowerCase()) throw new TxFailedError(`eth_sendRawTransaction returned ${txHash}, expected ${expected}`, txHash);
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
  for (;;) {
    const receipt = await rpcCall<Receipt | null>(ctx, rpcUrl, "eth_getTransactionReceipt", [txHash]);
    if (receipt) {
      if (receipt.status !== "0x1") throw new TxFailedError(`Transaction ${txHash} reverted (status ${receipt.status})`, txHash);
      return { txHash, receipt, durationMs: Math.round(performance.now() - started) };
    }
    if (Date.now() > deadline) throw new TxFailedError(`No receipt for ${txHash} after ${Math.round((opts.timeoutMs ?? 120_000) / 1000)} s`, txHash);
    await sleep(opts.pollMs ?? 2_000);
  }
}

/** Signs a legacy transaction for chain 97 with the account's own nonce, gas price and gas estimate, then broadcasts it. */
export async function signAndSend(
  ctx: RpcContext,
  rpcUrl: string,
  account: PrivateKeyAccount,
  tx: { to: Address; value?: bigint; data?: Hex; gas?: bigint; label: string },
  opts: { timeoutMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ record: TxRecord; receipt: Receipt; raw: Hex }> {
  const from = account.address;
  const value = tx.value ?? 0n;
  const nonce = Number(BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_getTransactionCount", [from, "pending"])));
  const gasPrice = BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_gasPrice"));
  const call = { from, to: tx.to, value: `0x${value.toString(16)}`, ...(tx.data ? { data: tx.data } : {}) };
  const gas = tx.gas ?? (BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_estimateGas", [call])) * 12n) / 10n;
  const raw = await account.signTransaction({ type: "legacy", chainId: TESTNET_CHAIN_ID, nonce, gasPrice, gas, to: tx.to, value, data: tx.data });
  const { txHash, receipt, durationMs } = await sendRawAndWait(ctx, rpcUrl, raw, opts);
  return {
    raw,
    receipt,
    record: {
      durationMs,
      label: tx.label,
      from,
      to: getAddress(tx.to),
      valueWei: value.toString(),
      txHash,
      blockNumber: Number(BigInt(receipt.blockNumber)),
      gasUsed: BigInt(receipt.gasUsed).toString(),
      status: "success",
      explorerUrl: explorerTxUrl(TESTNET_CHAIN_ID, txHash),
    },
  };
}

export async function balanceOf(ctx: RpcContext, rpcUrl: string, address: Address): Promise<bigint> {
  return BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_getBalance", [address, "latest"]));
}

/** Sends `amountWei` from the sponsor to `to` and waits for one confirmation. */
export async function sponsorTopUp(
  ctx: RpcContext,
  rpcUrl: string,
  sponsor: PrivateKeyAccount,
  to: Address,
  amountWei: bigint,
  opts?: Parameters<typeof sendRawAndWait>[3],
): Promise<TxRecord> {
  return (await signAndSend(ctx, rpcUrl, sponsor, { to, value: amountWei, gas: 21_000n, label: SPONSOR_TOPUP_LABEL }, opts)).record;
}

export function announceCalldata(a: StealthAnnouncement): Hex {
  return encodeFunctionData({
    abi: ERC5564_ANNOUNCER_ABI,
    functionName: "announce",
    args: [BigInt(a.schemeId), getAddress(a.stealthAddress), a.ephemeralPublicKey, a.metadata],
  });
}

/** ERC-5564 announce on chain 97, sent by the sponsor (the sender that funded the stealth address). */
export async function announceOnChain(
  ctx: RpcContext,
  rpcUrl: string,
  sender: PrivateKeyAccount,
  a: StealthAnnouncement,
  opts?: Parameters<typeof sendRawAndWait>[3],
): Promise<TxRecord> {
  const announcer = getAddress(CONTRACTS.erc5564Announcer);
  const { record, receipt } = await signAndSend(ctx, rpcUrl, sender, { to: announcer, data: announceCalldata(a), label: "ERC-5564 announce" }, opts);
  const seen = receipt.logs.some((l) => {
    if (getAddress(l.address) !== announcer) return false;
    try {
      const ev = decodeEventLog({ abi: ERC5564_ANNOUNCER_ABI, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
      return ev.eventName === "Announcement" && getAddress(ev.args.stealthAddress) === getAddress(a.stealthAddress);
    } catch {
      return false;
    }
  });
  if (!seen) throw new TxFailedError(`announce ${record.txHash} was mined but emitted no Announcement for ${a.stealthAddress}`, record.txHash);
  return record;
}

/** Agent registration file (ERC-8004), as a data: URI so nothing needs hosting. No personal details. */
export function agentRegistrationUri(name = "Kovo agent"): string {
  const file = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name,
    description: "An AI agent on BNB Chain that uses Kovo: Nym for its network traffic, a separate ERC-5564 spending wallet, and payments without identifying details.",
  };
  return `data:application/json;base64,${Buffer.from(JSON.stringify(file)).toString("base64")}`;
}

export interface IdentityRegistration {
  chainId: number;
  registry: Address;
  identityAddress: Address;
  alreadyRegistered: boolean;
  agentId: string | null;
  agentURI: string | null;
  /** The sponsor's gas top-up to the identity wallet, when one was needed. */
  gasTopUp: TxRecord | null;
  registration: TxRecord | null;
  simulated: { agentId: string | null; gasEstimate: string | null; error: string | null } | null;
  broadcast: boolean;
  note: string;
}

/**
 * Registers the agent's ERC-8004 identity on chain 97, or reports it is already registered.
 * The identity wallet signs `register`; the sponsor only tops up its gas. With `live: false`,
 * nothing is sent: the registration is simulated with eth_call and eth_estimateGas.
 * Kept apart from spending runs: it reads and writes the identity, never the spending wallet.
 */
export async function registerIdentity(
  ctx: RpcContext,
  rpcUrl: string,
  opts: {
    identity: PrivateKeyAccount;
    live: boolean;
    sponsor?: PrivateKeyAccount;
    knownAgentId?: string | null;
    agentURI?: string;
    tx?: Parameters<typeof sendRawAndWait>[3];
  },
): Promise<IdentityRegistration> {
  const registry = getAddress(CONTRACTS.erc8004IdentityRegistry[97]);
  const owner = opts.identity.address;
  const chainId = BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_chainId"));
  if (chainId !== 97n) throw new TxFailedError(`Identity registration runs on BSC Testnet (chain 97); the RPC reported chain ${chainId}`);
  const call = async <T>(data: Hex, fn: "balanceOf" | "ownerOf" | "tokenURI"): Promise<T> => {
    return decodeFunctionResult({ abi: ERC8004_IDENTITY_ABI, functionName: fn, data: await rpcCall<Hex>(ctx, rpcUrl, "eth_call", [{ to: registry, data }, "latest"]) }) as T;
  };
  const base = { chainId: 97, registry, identityAddress: owner, gasTopUp: null, registration: null, simulated: null };
  const held = await call<bigint>(encodeFunctionData({ abi: ERC8004_IDENTITY_ABI, functionName: "balanceOf", args: [owner] }), "balanceOf");
  if (held > 0n) {
    let agentId = opts.knownAgentId ?? null;
    let agentURI: string | null = null;
    if (agentId) {
      const o = await call<Address>(encodeFunctionData({ abi: ERC8004_IDENTITY_ABI, functionName: "ownerOf", args: [BigInt(agentId)] }), "ownerOf");
      if (getAddress(o) !== owner) agentId = null;
      else agentURI = await call<string>(encodeFunctionData({ abi: ERC8004_IDENTITY_ABI, functionName: "tokenURI", args: [BigInt(agentId)] }), "tokenURI");
    }
    return { ...base, alreadyRegistered: true, agentId, agentURI, broadcast: false, note: `Already registered: the identity holds ${held} agent identit${held === 1n ? "y" : "ies"} in the registry${agentId ? "" : " (agent ID not recorded on this machine)"}.` };
  }

  const agentURI = opts.agentURI ?? agentRegistrationUri();
  const data = encodeFunctionData({ abi: ERC8004_IDENTITY_ABI, functionName: "register", args: [agentURI] });
  const sim = { from: owner, to: registry, data };
  let simAgentId: string | null = null;
  let gasEstimate: bigint | null = null;
  let simError: string | null = null;
  try {
    simAgentId = (decodeFunctionResult({ abi: ERC8004_IDENTITY_ABI, functionName: "register", data: await rpcCall<Hex>(ctx, rpcUrl, "eth_call", [sim, "latest"]) }) as bigint).toString();
    gasEstimate = BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_estimateGas", [sim]));
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    simError = e.message;
  }
  const simulated = { agentId: simAgentId, gasEstimate: gasEstimate?.toString() ?? null, error: simError };
  if (!opts.live) {
    return { ...base, simulated, alreadyRegistered: false, agentId: null, agentURI, broadcast: false, note: "Dry run: registration simulated with eth_call; nothing was sent. Add --live-tx to register on BSC Testnet." };
  }
  if (simError || gasEstimate === null) throw new TxFailedError(`Registration would fail: ${simError}`);
  if (!opts.sponsor) throw new TxFailedError("A live registration needs the testnet sponsor (BSC_TESTNET_PRIVATE_KEY) to pay the identity's gas");

  const gas = (gasEstimate * 12n) / 10n;
  const gasPrice = BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_gasPrice"));
  const need = (gas * gasPrice * 15n) / 10n;
  const have = await balanceOf(ctx, rpcUrl, owner);
  let gasTopUp: TxRecord | null = null;
  if (have < need) {
    gasTopUp = (await signAndSend(ctx, rpcUrl, opts.sponsor, { to: owner, value: need - have, gas: 21_000n, label: "Testnet sponsor gas top-up for the identity registration" }, opts.tx)).record;
  }
  const { record, receipt } = await signAndSend(ctx, rpcUrl, opts.identity, { to: registry, data, gas, label: "ERC-8004 register" }, opts.tx);
  let agentId: string | null = null;
  for (const l of receipt.logs) {
    if (getAddress(l.address) !== registry) continue;
    try {
      const ev = decodeEventLog({ abi: ERC8004_IDENTITY_ABI, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
      if (ev.eventName === "Registered" && getAddress(ev.args.owner) === owner) agentId = ev.args.agentId.toString();
    } catch {
      /* another event */
    }
  }
  if (agentId === null) throw new TxFailedError(`register ${record.txHash} was mined but emitted no Registered event for ${owner}`, record.txHash);
  return { ...base, simulated, gasTopUp, registration: record, alreadyRegistered: false, agentId, agentURI, broadcast: true, note: "Registered on BSC Testnet." };
}

// ---------------------------------------------------------------------------------------------
// x402 settlement on chain 97 (KovoX402Settlement)
// ---------------------------------------------------------------------------------------------

export interface SettlementDeployment {
  chainId: 97;
  deployer: Address;
  broadcast: boolean;
  /** Dry run: the estimated gas and cost. */
  gasEstimate: string;
  gasPriceWei: string;
  estimatedCostWei: string;
  contractAddress: Address | null;
  txHash: Hex | null;
  blockNumber: number | null;
  gasUsed: string | null;
  explorerUrl: string | null;
  addressUrl: string | null;
  /** The code at the new address equals the compiled runtime bytecode. */
  runtimeMatches: boolean | null;
  note: string;
}

export function explorerAddressUrl(address: Address): string {
  return `${CHAINS["bsc-testnet"].explorer}/address/${address}`;
}

/**
 * Deploys KovoX402Settlement on chain 97 from `deployer` (the testnet sponsor), through ctx.transport.
 * Without `live`, only estimates: nothing is sent.
 */
export async function deploySettlement(
  ctx: RpcContext,
  rpcUrl: string,
  deployer: PrivateKeyAccount,
  opts: { live: boolean; tx?: Parameters<typeof sendRawAndWait>[3] },
): Promise<SettlementDeployment> {
  const { X402_SETTLEMENT_BYTECODE, X402_SETTLEMENT_RUNTIME_BYTECODE } = await import("./contracts/x402-settlement");
  const chainId = BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_chainId"));
  if (chainId !== 97n) throw new TxFailedError(`KovoX402Settlement deploys to BSC Testnet (chain 97); the RPC reported chain ${chainId}`);
  const gasPrice = BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_gasPrice"));
  const estimate = BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_estimateGas", [{ from: deployer.address, data: X402_SETTLEMENT_BYTECODE }]));
  const gas = (estimate * 12n) / 10n;
  const base: SettlementDeployment = {
    chainId: 97,
    deployer: deployer.address,
    broadcast: false,
    gasEstimate: estimate.toString(),
    gasPriceWei: gasPrice.toString(),
    estimatedCostWei: (gas * gasPrice).toString(),
    contractAddress: null,
    txHash: null,
    blockNumber: null,
    gasUsed: null,
    explorerUrl: null,
    addressUrl: null,
    runtimeMatches: null,
    note: "Dry run: nothing was sent. Add --live-tx to deploy on BSC Testnet.",
  };
  if (!opts.live) return base;
  const nonce = Number(BigInt(await rpcCall<Hex>(ctx, rpcUrl, "eth_getTransactionCount", [deployer.address, "pending"])));
  const raw = await deployer.signTransaction({ type: "legacy", chainId: TESTNET_CHAIN_ID, nonce, gasPrice, gas, data: X402_SETTLEMENT_BYTECODE });
  const { txHash, receipt } = await sendRawAndWait(ctx, rpcUrl, raw, opts.tx);
  const created = (receipt as Receipt & { contractAddress?: Address | null }).contractAddress;
  if (!created) throw new TxFailedError(`Deployment ${txHash} was mined but reported no contract address`, txHash);
  const contractAddress = getAddress(created);
  const code = await rpcCall<Hex>(ctx, rpcUrl, "eth_getCode", [contractAddress, "latest"]);
  const runtimeMatches = code.toLowerCase() === X402_SETTLEMENT_RUNTIME_BYTECODE.toLowerCase();
  if (!runtimeMatches) throw new TxFailedError(`The code at ${contractAddress} does not match KovoX402Settlement`, txHash);
  return {
    ...base,
    broadcast: true,
    contractAddress,
    txHash,
    blockNumber: Number(BigInt(receipt.blockNumber)),
    gasUsed: BigInt(receipt.gasUsed).toString(),
    explorerUrl: explorerTxUrl(TESTNET_CHAIN_ID, txHash),
    addressUrl: explorerAddressUrl(contractAddress),
    runtimeMatches,
    note: "Deployed on BSC Testnet.",
  };
}

export const SETTLEMENT_EVENT_ABI = parseAbi([
  "function pay(address recipient, bytes32 nonce, uint256 expiry, bytes32 resourceCommitment) payable",
  "event PaymentSettled(address indexed payer, address indexed recipient, uint256 amount, bytes32 indexed nonce, bytes32 resourceCommitment)",
]);

export function payCalldata(recipient: Address, nonce: Hex, expiry: number, commitment: Hex): Hex {
  return encodeFunctionData({ abi: SETTLEMENT_EVENT_ABI, functionName: "pay", args: [getAddress(recipient), nonce, BigInt(expiry), commitment] });
}

/** Pays an x402 challenge on chain 97 from the spending wallet and waits for the mined receipt. */
export async function payOnChain(
  ctx: RpcContext,
  rpcUrl: string,
  payer: PrivateKeyAccount,
  p: { settlementContract: Address; recipient: Address; amountWei: bigint; nonce: Hex; expiry: number; resourceCommitment: Hex },
  opts?: Parameters<typeof sendRawAndWait>[3],
): Promise<TxRecord> {
  return (
    await signAndSend(ctx, rpcUrl, payer, { to: p.settlementContract, value: p.amountWei, data: payCalldata(p.recipient, p.nonce, p.expiry, p.resourceCommitment), label: "x402 payment (KovoX402Settlement.pay)" }, opts)
  ).record;
}

export interface ExpectedSettlement {
  settlementContract: Address;
  payer: Address;
  recipient: Address;
  amountWei: bigint;
  nonce: Hex;
  resourceCommitment: Hex;
}

/**
 * Checks a transaction receipt against the payment the seller expects: mined successfully, sent to
 * the settlement contract, and a PaymentSettled log from it with exactly this payer, recipient,
 * amount, nonce and resource commitment. Returns null when it matches, else the reason.
 */
export function checkSettlementReceipt(receipt: (Receipt & { to?: Address | null }) | null, e: ExpectedSettlement): string | null {
  if (!receipt) return "tx-not-found";
  if (receipt.status !== "0x1") return "tx-reverted";
  if (!receipt.to || getAddress(receipt.to) !== getAddress(e.settlementContract)) return "tx-wrong-contract";
  for (const l of receipt.logs) {
    if (getAddress(l.address) !== getAddress(e.settlementContract)) continue;
    try {
      const ev = decodeEventLog({ abi: SETTLEMENT_EVENT_ABI, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
      if (ev.eventName !== "PaymentSettled") continue;
      const a = ev.args;
      if (
        getAddress(a.payer) === getAddress(e.payer) &&
        getAddress(a.recipient) === getAddress(e.recipient) &&
        a.amount === e.amountWei &&
        a.nonce.toLowerCase() === e.nonce.toLowerCase() &&
        a.resourceCommitment.toLowerCase() === e.resourceCommitment.toLowerCase()
      ) return null;
    } catch {
      /* another event */
    }
  }
  return "settlement-mismatch";
}
