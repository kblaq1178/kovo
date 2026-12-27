import http from "node:http";
import type net from "node:net";
import { decodeFunctionData, encodeFunctionResult, toFunctionSelector, type Hex } from "viem";
import { PANCAKE_V2_ROUTER_ABI } from "../../src/lib/kovo/rpc.js";

export const QUOTE_OUT = 123_456_789_000_000_000n;
const GET_AMOUNTS = toFunctionSelector("getAmountsOut(uint256,address[])");
const SWAP = toFunctionSelector("swapExactETHForTokens(uint256,address[],address,uint256)");

export interface MockBsc {
  mainnetUrl: string;
  testnetUrl: string;
  requests: { chain: string; method: string; params: unknown[]; headers: Record<string, string | string[] | undefined> }[];
  swapMode: "needs-override" | "revert" | "ok";
  close(): Promise<void>;
}

/** A small stand-in for BSC JSON-RPC (mainnet at /mainnet, testnet at /testnet). */
export async function startMockBsc(): Promise<MockBsc> {
  const mock = { requests: [], swapMode: "needs-override" } as unknown as MockBsc;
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
      case "eth_getBalance": return ok("0x0");
      case "eth_getTransactionCount": return ok("0x0");
      case "eth_gasPrice": return ok("0x3b9aca00");
      case "eth_getCode": return ok("0x608060405234801561001057600080fd5b50");
      case "eth_estimateGas": return ok("0x2dc6c");
      case "eth_call": {
        const call = params[0] as { data: Hex };
        if (call.data.startsWith(GET_AMOUNTS)) {
          const { args } = decodeFunctionData({ abi: PANCAKE_V2_ROUTER_ABI, data: call.data });
          return ok(encodeFunctionResult({ abi: PANCAKE_V2_ROUTER_ABI, functionName: "getAmountsOut", result: [args[0] as bigint, QUOTE_OUT] }));
        }
        if (call.data.startsWith(SWAP)) {
          if (mock.swapMode === "revert") return err(3, "execution reverted: PancakeRouter: INSUFFICIENT_OUTPUT_AMOUNT");
          if (mock.swapMode === "needs-override" && !params[2]) return err(-32000, "insufficient funds for gas * price + value: balance 0, tx cost 1300000000000000");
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
