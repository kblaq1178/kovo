/**
 * KovoX402Settlement: the real compiled bytecode, run in an in-process EVM.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createEVM } from "@ethereumjs/evm";
import { Address, bytesToHex, createAccount, hexToBytes } from "@ethereumjs/util";
import { decodeEventLog, encodeFunctionData, keccak256, toBytes, toEventSelector, toFunctionSelector, type Hex } from "viem";
import { compileSettlement, renderArtifact } from "../src/lib/kovo/contracts/compile";
import { X402_SETTLEMENT_ABI, X402_SETTLEMENT_BYTECODE, X402_SETTLEMENT_RUNTIME_BYTECODE } from "../src/lib/kovo/contracts/x402-settlement";

type Evm = Awaited<ReturnType<typeof createEVM>>;
const PAYER = new Address(hexToBytes("0x1000000000000000000000000000000000000001"));
const OTHER = new Address(hexToBytes("0x1000000000000000000000000000000000000002"));
const RECIPIENT = "0x2000000000000000000000000000000000000002" as const;
const RESOURCE = keccak256(toBytes("/api/v1/alpha"));
const NOW = 1_800_000_000n;
let evm: Evm;
let contract: Address;

const block = (ts = NOW) => ({ header: { timestamp: ts, number: 1n, coinbase: new Address(new Uint8Array(20)), gasLimit: 30_000_000n, baseFeePerGas: 0n, difficulty: 0n, prevRandao: new Uint8Array(32), getBlobGasPrice: () => 0n } });
const balance = async (a: string) => (await evm.stateManager.getAccount(new Address(hexToBytes(a as Hex))))?.balance ?? 0n;
async function pay(o: { caller?: Address; recipient?: string; nonce?: Hex; expiry?: bigint; value?: bigint; ts?: bigint; to?: Address }) {
  const data = encodeFunctionData({ abi: X402_SETTLEMENT_ABI, functionName: "pay", args: [(o.recipient ?? RECIPIENT) as Hex, o.nonce ?? keccak256(toBytes("n1")), o.expiry ?? NOW + 120n, RESOURCE] });
  const r = await evm.runCall({ caller: o.caller ?? PAYER, to: o.to ?? contract, data: hexToBytes(data), value: o.value ?? 10n ** 14n, gasLimit: 200_000n, block: block(o.ts) as never });
  const reason = r.execResult.exceptionError ? Buffer.from(r.execResult.returnValue).toString("latin1").replace(/[^\x20-\x7e]/g, "").trim() : null;
  return { r, reason };
}

beforeAll(async () => {
  evm = await createEVM();
  for (const a of [PAYER, OTHER]) await evm.stateManager.putAccount(a, createAccount({ balance: 10n ** 18n }));
  const dep = await evm.runCall({ caller: PAYER, data: hexToBytes(X402_SETTLEMENT_BYTECODE), gasLimit: 1_000_000n });
  expect(dep.execResult.exceptionError).toBeUndefined();
  contract = dep.createdAddress!;
});

describe("KovoX402Settlement (real bytecode)", () => {
  it("the committed artifact is exactly what solc compiles from contracts/KovoX402Settlement.sol, with no warnings", () => {
    const source = fs.readFileSync(path.resolve("contracts/KovoX402Settlement.sol"), "utf8");
    expect(source).toMatch(/^\/\/ SPDX-License-Identifier: MIT/);
    const compiled = compileSettlement(source);
    expect(renderArtifact(compiled)).toBe(fs.readFileSync(path.resolve("src/lib/kovo/contracts/x402-settlement.ts"), "utf8"));
  }, 60_000);

  it("keeps the pay selector and the PaymentSettled topic (only parameter names changed)", () => {
    expect(toFunctionSelector("pay(address,bytes32,uint256,bytes32)")).toBe("0x29703ee9");
    expect(X402_SETTLEMENT_RUNTIME_BYTECODE).toContain(toFunctionSelector("pay(address,bytes32,uint256,bytes32)").slice(2));
    expect(X402_SETTLEMENT_RUNTIME_BYTECODE).toContain(toEventSelector("PaymentSettled(address,address,uint256,bytes32,bytes32)").slice(2));
  });

  it("deploys, and the code at the new address is the runtime bytecode in the artifact", async () => {
    expect(bytesToHex(await evm.stateManager.getCode(contract))).toBe(X402_SETTLEMENT_RUNTIME_BYTECODE);
  });

  it("pay forwards the whole value to the recipient, records the nonce and emits PaymentSettled", async () => {
    const before = await balance(RECIPIENT);
    const nonce = keccak256(toBytes("settle-1"));
    const { r, reason } = await pay({ nonce });
    expect(reason).toBeNull();
    expect((await balance(RECIPIENT)) - before).toBe(10n ** 14n);
    expect(await balance(contract.toString())).toBe(0n);
    const [, topics, data] = r.execResult.logs![0]!;
    const ev = decodeEventLog({ abi: X402_SETTLEMENT_ABI, topics: topics.map((t) => bytesToHex(t)) as [Hex, ...Hex[]], data: bytesToHex(data) as Hex });
    expect(ev).toMatchObject({ eventName: "PaymentSettled", args: { payer: PAYER.toString(), recipient: RECIPIENT, amount: 10n ** 14n, nonce, resourceCommitment: RESOURCE } });
    const used = await evm.runCall({ caller: PAYER, to: contract, gasLimit: 100_000n, data: hexToBytes(encodeFunctionData({ abi: X402_SETTLEMENT_ABI, functionName: "usedNonces", args: [PAYER.toString() as Hex, nonce] })) });
    expect(BigInt(bytesToHex(used.execResult.returnValue))).toBe(1n);
  });

  it("refuses a reused nonce from the same payer, but not the same nonce from another payer", async () => {
    const nonce = keccak256(toBytes("settle-2"));
    expect((await pay({ nonce })).reason).toBeNull();
    expect((await pay({ nonce })).reason).toMatch(/KovoX402: nonce used$/);
    expect((await pay({ nonce, caller: OTHER })).reason).toBeNull();
  });

  it("refuses zero value, the zero recipient, and a call after the expiry", async () => {
    expect((await pay({ nonce: keccak256(toBytes("z1")), value: 0n })).reason).toMatch(/KovoX402: zero value$/);
    expect((await pay({ nonce: keccak256(toBytes("z2")), recipient: "0x0000000000000000000000000000000000000000" })).reason).toMatch(/KovoX402: zero recipient$/);
    expect((await pay({ nonce: keccak256(toBytes("z3")), expiry: NOW, ts: NOW })).reason).toBeNull();
    expect((await pay({ nonce: keccak256(toBytes("z4")), expiry: NOW, ts: NOW + 1n })).reason).toMatch(/KovoX402: expired$/);
  });

  it("reverts, keeping nothing, when the recipient refuses the transfer", async () => {
    // The contract itself has no receive function, so it refuses plain transfers.
    const nonce = keccak256(toBytes("refuse"));
    const { reason } = await pay({ nonce, recipient: contract.toString() });
    expect(reason).toMatch(/KovoX402: transfer failed$/);
    expect(await balance(contract.toString())).toBe(0n);
    expect((await pay({ nonce })).reason).toBeNull(); // the failed call did not use the nonce
  });
});
