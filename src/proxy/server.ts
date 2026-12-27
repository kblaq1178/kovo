/**
 * Kovo local proxy: an HTTP server an agent can point its requests at.
 *
 *   GET  /status    transport state and label
 *   GET  /alpha     paid-data flow (x402/B402) through Kovo; optional ?url=
 *   POST /rpc       JSON-RPC passthrough through Kovo; optional ?chain=testnet
 *   POST /swap      PancakeSwap V2 trade dry run through Kovo
 *   POST /forward   {url, method?, headers?, body?}: any HTTPS URL through Kovo
 *
 * Always Kovo mode: every endpoint applies all three protections. The agent's own headers are
 * never forwarded. When Kovo stops a request the answer is HTTP 503 with failClosed: true.
 * Listens on 127.0.0.1 only and rejects other Host headers (DNS-rebinding guard).
 */
import http from "node:http";
import type net from "node:net";
import { KovoConfigError, KovoFailClosedError } from "../lib/kovo/transport/index.js";
import { createKovoClient, type KovoClient, type KovoClientOptions } from "../sdk/index.js";

export const DEFAULT_PROXY_PORT = 8787;

export interface ProxyOptions extends Omit<KovoClientOptions, "mode"> {
  port?: number;
  /** Fixed spending wallet for this proxy run; omit for a fresh wallet per run. */
  sessionLabel?: string;
  /** Tests only: allow http:// in /forward. */
  allowHttpForward?: boolean;
  client?: KovoClient;
}

export interface RunningProxy {
  url: string;
  port: number;
  client: KovoClient;
  close(): Promise<void>;
}

const MAX_BODY = 1_000_000;

function send(res: http.ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(text);
}

function errorBody(e: unknown) {
  if (e instanceof KovoFailClosedError) {
    return { status: 503, body: { failClosed: true, error: e.name, reason: e.reason, message: e.message } };
  }
  if (e instanceof KovoConfigError) return { status: 400, body: { failClosed: false, error: e.name, message: e.message } };
  return { status: 502, body: { failClosed: false, error: (e as Error).name ?? "Error", message: (e as Error).message } };
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new KovoConfigError("request body too large");
    chunks.push(c as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new KovoConfigError("body must be a JSON object");
}

export async function startLocalProxy(opts: ProxyOptions = {}): Promise<RunningProxy> {
  const client = opts.client ?? createKovoClient({ ...opts, mode: "kovo" });
  if (client.mode !== "kovo") throw new Error("the local proxy always runs in Kovo mode");
  const session = client.deriveStealthWallet(opts.sessionLabel);
  let port = opts.port ?? DEFAULT_PROXY_PORT;

  const server = http.createServer(async (req, res) => {
    const host = (req.headers.host ?? "").toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      return send(res, 403, { error: "Forbidden", message: "The Kovo proxy only answers requests addressed to 127.0.0.1 or localhost." });
    }
    const u = new URL(req.url ?? "/", `http://${host}`);
    try {
      if (req.method === "GET" && u.pathname === "/status") {
        const status = await client.status();
        return send(res, 200, { status, wallet: session.spendingAddress, identity: client.identity.address });
      }
      if (req.method === "GET" && u.pathname === "/alpha") {
        const r = await client.fetchPaidAlpha(u.searchParams.get("url") ?? undefined);
        return send(res, r.ok ? 200 : 502, {
          ok: r.ok,
          signal: r.signal,
          receipt: r.receipt,
          payer: r.payer,
          sellerObserved: r.sellerObserved,
          failure: r.failure,
          note: r.note,
        });
      }
      if (req.method === "POST" && u.pathname === "/rpc") {
        const body = await readJson(req);
        if (typeof body.method !== "string") throw new KovoConfigError("JSON-RPC body needs a method");
        const params = Array.isArray(body.params) ? body.params : [];
        const chain = u.searchParams.get("chain") === "testnet" ? "testnet" : "mainnet";
        try {
          const result = await client.rpc(body.method, params, { chain });
          return send(res, 200, { jsonrpc: "2.0", id: body.id ?? null, result });
        } catch (e) {
          if (e instanceof Error && e.name === "RpcError") {
            const re = e as Error & { code?: number; data?: unknown };
            return send(res, 200, { jsonrpc: "2.0", id: body.id ?? null, error: { code: re.code ?? -32000, message: re.message, data: re.data } });
          }
          throw e;
        }
      }
      if (req.method === "POST" && u.pathname === "/swap") {
        const body = await readJson(req);
        const amount = body.amountInWei;
        const r = await client.submitPrivateSwap({
          amountInWei: amount === undefined ? undefined : BigInt(String(amount)),
          slippageBps: typeof body.slippageBps === "number" ? body.slippageBps : undefined,
        });
        return send(res, r.ok ? 200 : 502, r);
      }
      if (req.method === "POST" && u.pathname === "/forward") {
        const body = await readJson(req);
        const target = new URL(String(body.url ?? ""));
        if (target.protocol !== "https:" && !(opts.allowHttpForward && target.protocol === "http:")) {
          throw new KovoConfigError("/forward only accepts https:// URLs");
        }
        const headers = body.headers && typeof body.headers === "object" ? (body.headers as Record<string, string>) : {};
        const r = await client.forward(target.toString(), {
          method: typeof body.method === "string" ? body.method : "GET",
          headers,
          body: typeof body.body === "string" ? body.body : undefined,
        });
        return send(res, 200, r);
      }
      return send(res, 404, { error: "Not found", endpoints: ["GET /status", "GET /alpha", "POST /rpc", "POST /swap", "POST /forward"] });
    } catch (e) {
      const { status, body } = errorBody(e);
      return send(res, status, body);
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  port = (server.address() as net.AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    client,
    close: async () => {
      await new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      });
      if (!opts.client) await client.close();
    },
  };
}

