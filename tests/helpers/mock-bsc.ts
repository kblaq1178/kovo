import http from "node:http";
import type net from "node:net";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  getAddress,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  toFunctionSelector,
  type Address,
  type Hex,
  type TransactionSerialized,
} from "viem";
import { createEVM } from "@ethereumjs/evm";
import { Address as EvmAddress, bytesToHex as evmBytesToHex, createAccount, hexToBytes } from "@ethereumjs/util";
import { PANCAKE_V2_ROUTER_ABI } from "../../src/lib/kovo/rpc";
import { ERC5564_ANNOUNCER_ABI, ERC8004_IDENTITY_ABI } from "../../src/lib/kovo/onchain";
import { CONTRACTS } from "../../src/lib/kovo/config";

export const QUOTE_OUT = 123_456_789_000_000_000n;
const GET_AMOUNTS = toFunctionSelector("getAmountsOut(uint256,address[])");
const SWAP = toFunctionSelector("swapExactETHForTokens(uint256,address[],address,uint256)");
const REGISTRY_97 = getAddress(CONTRACTS.erc8004IdentityRegistry[97]);
const ANNOUNCER = getAddress(CONTRACTS.erc5564Announcer);
export const MOCK_AGENT_ID = 3462n;

/** A transaction the mock "mined" (live tests only; nothing is broadcast anywhere real). */
export interface MinedTx { chain: string; raw: Hex; hash: Hex; from: Address; to: Address | null; value: bigint; data: Hex; chainId: number | undefined; status: "0x1" | "0x0" }

export interface MockBsc {
  mainnetUrl: string;
  testnetUrl: string;
  requests: { chain: string; method: string; params: unknown[]; headers: Record<string, string | string[] | undefined> }[];
  swapMode: "needs-override" | "revert" | "ok";
  /** Live tests: balances (wei) by lowercase address. Unset addresses hold 0, as before. */
  balances: Map<string, bigint>;
  /** Live tests: transactions mined by eth_sendRawTransaction. */
  mined: MinedTx[];
  /** Live tests: mine transactions to this address with status 0x0 (reverted). */
  revertTo: Address | null;
  /** Live tests: make getAmountsOut fail (to test a failure after the top-up and announce). */
  quoteError: string | null;
  close(): Promise<void>;
}

/** A small stand-in for BSC JSON-RPC (mainnet at /mainnet, testnet at /testnet). */
export async function startMockBsc(): Promise<MockBsc> {
  const mock = { requests: [], swapMode: "needs-override", balances: new Map(), mined: [], revertTo: null, quoteError: null } as unknown as MockBsc;
  const nonces = new Map<string, number>();
  const receipts = new Map<string, { receipt: Record<string, unknown>; polled: boolean }>();
  const agents = new Map<string, bigint[]>();
  let nextAgentId = MOCK_AGENT_ID;
  let block = 0x3b9aca0;
  // Contracts deployed on the mock chain run their real bytecode in an in-process EVM.
  let evmP: ReturnType<typeof createEVM> | null = null;
  const evm = () => (evmP ??= createEVM());
  const contracts = new Set<string>();
  const evmBlock = () => ({ header: { timestamp: BigInt(Math.floor(Date.now() / 1000)), number: BigInt(block), coinbase: new EvmAddress(new Uint8Array(20)), gasLimit: 30_000_000n, baseFeePerGas: 0n, difficulty: 0n, prevRandao: new Uint8Array(32), getBlobGasPrice: () => 0n } });
  const bal = (a: string) => mock.balances.get(a.toLowerCase()) ?? 0n;
  const hex = (n: bigint | number) => `0x${n.toString(16)}`;
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const chain = req.url?.includes("testnet") ? "testnet" : "mainnet";
    const { id, method, params = [] } = JSON.parse(raw) as { id: number; method: string; params: unknown[] };
    mock.requests.push({ chain, method, params, headers: req.headers });
    const ok = (result: unknown) => res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    const err = (code: number, message: string) => res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));
    res.setHeader("content-type", "application/json");
    res.setHeader("x-kovo-mock-chain", "1");
    switch (method) {
      case "eth_blockNumber": return ok(chain === "mainnet" ? "0x2e1a3b0" : "0x3b9aca0");
      case "eth_chainId": return ok(chain === "mainnet" ? "0x38" : "0x61");
      case "eth_getBalance": return ok(hex(bal(String(params[0]))));
      case "eth_getTransactionCount": return ok(hex(nonces.get(String(params[0]).toLowerCase()) ?? 0));
      case "eth_sendRawTransaction": {
        const raw = params[0] as Hex;
        const tx = parseTransaction(raw as TransactionSerialized);
        const from = await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized });
        const value = tx.value ?? 0n;
        const gasUsed = tx.data && tx.data !== "0x" ? 120_000n : 21_000n;
        const fee = gasUsed * (tx.gasPrice ?? 0n);
        if (bal(from) < value + fee) return err(-32000, `insufficient funds for gas * price + value: balance ${bal(from)}, tx cost ${value + fee}`);
        const hash = keccak256(raw);
        const to = tx.to ? getAddress(tx.to) : null;
        if (!to || contracts.has(to.toLowerCase())) {
          // A deployment, or a call to a deployed contract: run the real bytecode.
          const vm = await evm();
          const caller = new EvmAddress(hexToBytes(from));
          const nonce = nonces.get(from.toLowerCase()) ?? 0;
          await vm.stateManager.putAccount(caller, createAccount({ nonce: BigInt(nonce), balance: bal(from) }));
          const r = await vm.runCall({ caller, ...(to ? { to: new EvmAddress(hexToBytes(to)) } : {}), data: hexToBytes((tx.data ?? "0x") as Hex), value, gasLimit: tx.gas ?? 1_000_000n, block: evmBlock() as never });
          const ok1 = !r.execResult.exceptionError;
          const used = r.execResult.executionGasUsed + 21_000n;
          const fee1 = used * (tx.gasPrice ?? 0n);
          const logs1 = ok1 ? (r.execResult.logs ?? []).map(([a, t, d]) => ({ address: getAddress(evmBytesToHex(a)), topics: t.map((x) => evmBytesToHex(x)) as Hex[], data: evmBytesToHex(d) as Hex })) : [];
          mock.balances.set(from.toLowerCase(), bal(from) - fee1 - (ok1 ? value : 0n));
          // The contract forwards the value: credit the PaymentSettled recipient.
          for (const l of logs1) {
            if (l.topics.length === 4) {
              const recipient = getAddress(`0x${l.topics[2]!.slice(26)}`);
              const amount = BigInt(`0x${l.data.slice(2, 66)}`);
              mock.balances.set(recipient.toLowerCase(), bal(recipient) + amount);
            }
          }
          const created = !to && ok1 && r.createdAddress ? getAddress(r.createdAddress.toString()) : null;
          if (created) contracts.add(created.toLowerCase());
          nonces.set(from.toLowerCase(), nonce + 1);
          block += 1;
          receipts.set(hash, { polled: false, receipt: { transactionHash: hash, status: ok1 ? "0x1" : "0x0", blockNumber: hex(block), gasUsed: hex(used), to, contractAddress: created, logs: logs1 } });
          mock.mined.push({ chain, raw, hash, from, to: to ?? created, value, data: (tx.data ?? "0x") as Hex, chainId: tx.chainId, status: ok1 ? "0x1" : "0x0" });
          return ok(hash);
        }
        const reverted = !!mock.revertTo && to === getAddress(mock.revertTo);
        mock.balances.set(from.toLowerCase(), bal(from) - fee - (reverted ? 0n : value));
        if (to && !reverted) mock.balances.set(to.toLowerCase(), bal(to) + value);
        nonces.set(from.toLowerCase(), (nonces.get(from.toLowerCase()) ?? 0) + 1);
        const logs: { address: Address; topics: Hex[]; data: Hex }[] = [];
        if (!reverted && to === ANNOUNCER && tx.data) {
          const { args } = decodeFunctionData({ abi: ERC5564_ANNOUNCER_ABI, data: tx.data });
          logs.push({
            address: ANNOUNCER,
            topics: encodeEventTopics({ abi: ERC5564_ANNOUNCER_ABI, eventName: "Announcement", args: { schemeId: args[0], stealthAddress: args[1], caller: from } }) as Hex[],
            data: encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }], [args[2], args[3]]),
          });
        }
        if (!reverted && to === REGISTRY_97 && tx.data) {
          const { args } = decodeFunctionData({ abi: ERC8004_IDENTITY_ABI, data: tx.data });
          const id = nextAgentId++;
          agents.set(from.toLowerCase(), [...(agents.get(from.toLowerCase()) ?? []), id]);
          logs.push({
            address: REGISTRY_97,
            topics: encodeEventTopics({ abi: ERC8004_IDENTITY_ABI, eventName: "Registered", args: { agentId: id, owner: from } }) as Hex[],
            data: encodeAbiParameters([{ type: "string" }], [args![0] as string]),
          });
        }
        block += 1;
        receipts.set(hash, { polled: false, receipt: { transactionHash: hash, status: reverted ? "0x0" : "0x1", blockNumber: hex(block), gasUsed: hex(gasUsed), to, contractAddress: null, logs } });
        mock.mined.push({ chain, raw, hash, from, to, value, data: (tx.data ?? "0x") as Hex, chainId: tx.chainId, status: reverted ? "0x0" : "0x1" });
        return ok(hash);
      }
      case "eth_getTransactionReceipt": {
        const r = receipts.get(String(params[0]).toLowerCase());
        if (!r) return ok(null);
        // The first poll finds it pending, so callers must really wait for the receipt.
        if (!r.polled) { r.polled = true; return ok(null); }
        return ok(r.receipt);
      }
      case "eth_gasPrice": return ok("0x3b9aca00");
      case "eth_getCode": {
        const at = String(params[0]).toLowerCase();
        if (contracts.has(at)) return ok(evmBytesToHex(await (await evm()).stateManager.getCode(new EvmAddress(hexToBytes(at as Hex)))));
        return ok("0x608060405234801561001057600080fd5b50");
      }
      case "eth_estimateGas": return ok("0x2dc6c");
      case "eth_call": {
        const call = params[0] as { data: Hex; to?: string; from?: string; value?: Hex; gas?: Hex; gasPrice?: Hex };
        // Like BSC Testnet: a router call on the wrong chain hits an address with no pair behind it
        // and reverts with empty data.
        const routerHere = getAddress(CONTRACTS.pancakeV2Router[chain === "testnet" ? 97 : 56]);
        if ((call.data.startsWith(GET_AMOUNTS) || call.data.startsWith(SWAP)) && call.to && getAddress(call.to) !== routerHere) {
          return err(3, "execution reverted: 0x");
        }
        if (call.data.startsWith(GET_AMOUNTS) && mock.quoteError) return err(3, mock.quoteError);
        if (call.to && getAddress(call.to) === REGISTRY_97) {
          const { functionName, args } = decodeFunctionData({ abi: ERC8004_IDENTITY_ABI, data: call.data });
          const owned = (a: string) => agents.get(a.toLowerCase()) ?? [];
          if (functionName === "balanceOf") return ok(encodeFunctionResult({ abi: ERC8004_IDENTITY_ABI, functionName, result: BigInt(owned(args![0] as string).length) }));
          if (functionName === "register") return ok(encodeFunctionResult({ abi: ERC8004_IDENTITY_ABI, functionName, result: nextAgentId }));
          if (functionName === "ownerOf") {
            const owner = [...agents].find(([, ids]) => ids.includes(args![0] as bigint))?.[0];
            return owner ? ok(encodeFunctionResult({ abi: ERC8004_IDENTITY_ABI, functionName, result: getAddress(owner) })) : err(3, "execution reverted: ERC721NonexistentToken");
          }
          if (functionName === "tokenURI") return ok(encodeFunctionResult({ abi: ERC8004_IDENTITY_ABI, functionName, result: "data:application/json;base64,e30=" }));
        }
        if (call.data.startsWith(GET_AMOUNTS)) {
          const { args } = decodeFunctionData({ abi: PANCAKE_V2_ROUTER_ABI, data: call.data });
          return ok(encodeFunctionResult({ abi: PANCAKE_V2_ROUTER_ABI, functionName: "getAmountsOut", result: [args[0] as bigint, QUOTE_OUT] }));
        }
        if (call.data.startsWith(SWAP)) {
          if (mock.swapMode === "revert") return err(3, "execution reverted: PancakeRouter: INSUFFICIENT_OUTPUT_AMOUNT");
          // Like BSC Testnet: with gasPrice but no gas, the node assumes 50,000,000 gas for the balance check.
          const assumedGas = call.gas ? BigInt(call.gas) : call.gasPrice ? 50_000_000n : 0n;
          const need = BigInt(call.value ?? "0x0") + assumedGas * BigInt(call.gasPrice ?? "0x0");
          if (!params[2] && call.from && bal(call.from) > 0n && bal(call.from) < need) {
            return err(-32000, `err: insufficient funds for gas * price + value: address ${call.from} have ${bal(call.from)} want ${need} (supplied gas ${call.gas ? BigInt(call.gas) : 50_000_000n})`);
          }
          const funded = !!call.from && bal(call.from) >= BigInt(call.value ?? "0x0");
          if (mock.swapMode === "needs-override" && !params[2] && !funded) return err(-32000, "insufficient funds for gas * price + value: balance 0, tx cost 1300000000000000");
          return ok(encodeFunctionResult({ abi: PANCAKE_V2_ROUTER_ABI, functionName: "swapExactETHForTokens", result: [10n ** 15n, QUOTE_OUT] }));
        }
        return err(-32000, "unknown call");
      }
      default:
        return err(-32601, `method not found: ${method}`);
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as net.AddressInfo).port;
  mock.mainnetUrl = `http://127.0.0.1:${port}/mainnet`;
  mock.testnetUrl = `http://127.0.0.1:${port}/testnet`;
  mock.close = () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
  return mock;
}

export async function startEcho(): Promise<{ url: string; hits: () => number; close(): Promise<void> }> {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ip: req.socket.remoteAddress?.replace(/^::ffff:/, "") }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/?format=json`,
    hits: () => hits,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
