/**
 * OPTIONAL, SIMULATED 0xbow Privacy Pools v2 funding receipt for the spending wallet.
 * Off by default and kept out of Kovo's main claims. Everything here is local: a note, its
 * commitment, a nullifier hash, and a Merkle inclusion proof against a simulated association
 * set. No deposit is made, and no deposit transaction hash is ever invented.
 * (Real Privacy Pools use Poseidon over BN254; this simulation uses keccak256 on purpose,
 * since Kovo does not use BN254.)
 */
import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";
import { bytesToHex, randomBytes } from "@noble/hashes/utils";

export const SIMULATED_LABEL = "Simulated";
const rand32 = (): Hex => `0x${bytesToHex(randomBytes(32))}`;

function hashPair(a: Hex, b: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [a, b]));
}

export interface InclusionProof {
  leaf: Hex;
  leafIndex: number;
  siblings: Hex[];
  pathIndices: number[]; // 0 = leaf is on the left at that level
  root: Hex;
}

export function buildMerkleProof(leaves: Hex[], index: number): InclusionProof {
  if (leaves.length === 0 || (leaves.length & (leaves.length - 1)) !== 0) throw new Error("leaf count must be a power of two");
  let level = leaves.slice();
  let i = index;
  const siblings: Hex[] = [];
  const pathIndices: number[] = [];
  while (level.length > 1) {
    siblings.push(level[i ^ 1]!);
    pathIndices.push(i & 1);
    const next: Hex[] = [];
    for (let j = 0; j < level.length; j += 2) next.push(hashPair(level[j]!, level[j + 1]!));
    level = next;
    i >>= 1;
  }
  return { leaf: leaves[index]!, leafIndex: index, siblings, pathIndices, root: level[0]! };
}

export function verifyMerkleProof(p: InclusionProof): boolean {
  let h = p.leaf;
  p.siblings.forEach((s, k) => {
    h = p.pathIndices[k] === 0 ? hashPair(h, s) : hashPair(s, h);
  });
  return h === p.root;
}

export interface SimulatedFundingReceipt {
  simulated: true;
  label: typeof SIMULATED_LABEL;
  protocol: "0xbow Privacy Pools v2 (simulated)";
  spendingAddress: Address;
  valueWei: string;
  commitment: Hex;
  nullifierHash: Hex;
  associationSet: { root: Hex; size: number; leafIndex: number };
  inclusionProof: InclusionProof & { verified: boolean };
  depositTxHash: null;
  note: string;
}

/** Note secrets stay in this function; only hashes are returned. */
export function prepareCompliantFunding(opts: { spendingAddress: Address; valueWei?: bigint; associationSetSize?: number }): SimulatedFundingReceipt {
  const value = opts.valueWei ?? 10n ** 16n;
  const size = opts.associationSetSize ?? 16;
  const nullifier = rand32();
  const secret = rand32();
  const commitment = keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }],
      [value, opts.spendingAddress, nullifier, secret],
    ),
  );
  const nullifierHash = keccak256(nullifier);
  const leafIndex = Math.floor(Math.random() * size);
  const leaves = Array.from({ length: size }, (_, k) => (k === leafIndex ? commitment : rand32()));
  const proof = buildMerkleProof(leaves, leafIndex);
  return {
    simulated: true,
    label: SIMULATED_LABEL,
    protocol: "0xbow Privacy Pools v2 (simulated)",
    spendingAddress: opts.spendingAddress,
    valueWei: value.toString(),
    commitment,
    nullifierHash,
    associationSet: { root: proof.root, size, leafIndex },
    inclusionProof: { ...proof, verified: verifyMerkleProof(proof) },
    depositTxHash: null,
    note: "Simulated. No on-chain deposit was made; this receipt is not proof of funding.",
  };
}
