/**
 * BEP-322 private submission simulator (demo endpoint, e.g. /api/v1/bep322).
 * Accepts the private-submission JSON-RPC methods, decodes the raw transaction, recovers the
 * signer, and returns a dry-run result. This module contains no network code: it can never
 * broadcast anything.
 */
import { keccak256, parseTransaction, recoverTransactionAddress, type Address, type Hex, type TransactionSerialized } from "viem";
import { IDENTIFYING_HEADERS } from "./scrub";
import { callerIpOf, countsAsCallerHeader, type ForwardedHeaders, type SimpleRequest, type SimpleResponse } from "./seller";

export const BEP322_PATH = "/api/v1/bep322";
export const DRY_RUN_NOTE = "Signed dry run, not broadcast.";
export const PRIVATE_SUBMISSION_METHODS = ["eth_sendPrivateTransaction", "eth_sendPrivateRawTransaction", "eth_sendBundle"] as const;

export interface DryRunResult {
  dryRun: true;
  broadcast: false;
  simulator: "kovo-bep322-dry-run";
  method: string;
  txHash: Hex;
  signer: Address;
  to: Address | null;
  valueWei: string;
  nonce: number;
  chainId: number | null;
  selector: Hex | null;
  note: typeof DRY_RUN_NOTE;
}

export interface SubmissionObservation {
  at: string;
  callerIp: string | null;
  method: string;
  signer: Address | null;
  identifyingHeaders: Record<string, string>;
  /** Whether this endpoint was configured to trust forwarding headers (behind a tunnel or host). */
  forwardedHeaders: ForwardedHeaders;
  accepted: boolean;
  error: string | null;
}

function extractRawTxs(method: string, params: unknown): Hex[] {
  const p = Array.isArray(params) ? params[0] : undefined;
  if (method === "eth_sendBundle") {
    const txs = (p as { txs?: unknown })?.txs;
    return Array.isArray(txs) ? (txs as Hex[]) : [];
  }
  if (typeof p === "string") return [p as Hex];
  if (p && typeof (p as { tx?: unknown }).tx === "string") return [(p as { tx: Hex }).tx];
  return [];
}

export class Bep322Simulator {
  readonly observations: SubmissionObservation[] = [];
  readonly trustProxy: boolean;

  /** trustProxy: trust X-Forwarded-For (only behind a tunnel or hosting proxy). Default false. */
  constructor(opts: { trustProxy?: boolean } = {}) {
    this.trustProxy = opts.trustProxy === true;
  }

  async handle(req: SimpleRequest): Promise<SimpleResponse> {
    let id: unknown = null;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = v;
    const identifying: Record<string, string> = {};
    for (const n of IDENTIFYING_HEADERS) {
      const v = headers[n];
      if (!v) continue;
      if (!countsAsCallerHeader(n, v, this.trustProxy)) continue;
      identifying[n] = v;
    }
    const obs: SubmissionObservation = {
      at: new Date().toISOString(),
      callerIp: callerIpOf(req, this.trustProxy),
      method: "",
      signer: null,
      identifyingHeaders: identifying,
      forwardedHeaders: this.trustProxy ? "trusted" : "not-trusted",
      accepted: false,
      error: null,
    };
    const reply = (body: unknown, status = 200): SimpleResponse => {
      this.observations.push(obs);
      if (this.observations.length > 500) this.observations.shift();
      return { status, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    };
    const error = (code: number, message: string) => {
      obs.error = message;
      return reply({ jsonrpc: "2.0", id, error: { code, message } });
    };

    if (req.method !== "POST") return error(-32600, "POST a JSON-RPC request");
    let msg: { id?: unknown; method?: string; params?: unknown };
    try {
      msg = JSON.parse(req.body ?? "");
    } catch {
      return error(-32700, "parse error");
    }
    id = msg.id ?? null;
    obs.method = String(msg.method ?? "");
    if (!PRIVATE_SUBMISSION_METHODS.includes(obs.method as (typeof PRIVATE_SUBMISSION_METHODS)[number])) {
      return error(-32601, `method not supported by the dry-run simulator: ${obs.method}`);
    }
    const raws = extractRawTxs(obs.method, msg.params);
    if (raws.length === 0) return error(-32602, "no raw transaction in params");

    const results: DryRunResult[] = [];
    for (const raw of raws) {
      try {
        const tx = parseTransaction(raw as TransactionSerialized);
        const signer = await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized });
        results.push({
          dryRun: true,
          broadcast: false,
          simulator: "kovo-bep322-dry-run",
          method: obs.method,
          txHash: keccak256(raw),
          signer,
          to: tx.to ?? null,
          valueWei: (tx.value ?? 0n).toString(),
          nonce: tx.nonce ?? 0,
          chainId: tx.chainId ?? null,
          selector: tx.data && tx.data.length >= 10 ? (tx.data.slice(0, 10) as Hex) : null,
          note: DRY_RUN_NOTE,
        });
      } catch (e) {
        return error(-32602, `invalid signed transaction: ${(e as Error).message.split("\n")[0]}`);
      }
    }
    obs.signer = results[0]!.signer;
    obs.accepted = true;
    const result = obs.method === "eth_sendBundle" ? { bundle: results } : results[0];
    return reply({ jsonrpc: "2.0", id, result, observed: obs });
  }
}
