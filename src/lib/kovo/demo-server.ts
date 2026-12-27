/**
 * Local demo services: the paid-data seller and the BEP-322 dry-run simulator, on node:http.
 * The website (Milestone 7) serves the same handlers as API routes.
 */
import http from "node:http";
import type net from "node:net";
import { BEP322_PATH, Bep322Simulator } from "./bep322";
import { ALPHA_PATH, AlphaSeller, type SimpleRequest, type SimpleResponse } from "./seller";
import { isLoopbackAddress } from "./scrub";

export interface DemoServer {
  baseUrl: string;
  seller: AlphaSeller;
  simulator: Bep322Simulator;
  close(): Promise<void>;
}

export const OBSERVATIONS_PATH = "/api/v1/observations";

export async function startDemoServer(opts: {
  host?: string;
  port?: number;
  seller?: AlphaSeller;
  simulator?: Bep322Simulator;
  /** Serve /api/v1/observations too. Off for anything exposed through a tunnel. Default true. */
  observations?: boolean;
} = {}): Promise<DemoServer> {
  const seller = opts.seller ?? new AlphaSeller();
  const simulator = opts.simulator ?? new Bep322Simulator();
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(", ") : v;
    const peer = req.socket.remoteAddress ?? "";
    const sreq: SimpleRequest = {
      method: req.method ?? "GET",
      path: req.url ?? "/",
      headers,
      body: Buffer.concat(chunks).toString("utf8"),
      remoteAddress: peer,
      // A connection from this machine with forwarding headers came through a local hop
      // (for example a tunnel such as cloudflared), which added those headers itself.
      forwardedByProxy: isLoopbackAddress(peer.replace(/^::ffff:/, "")) && "x-forwarded-for" in headers,
    };
    const path = new URL(sreq.path, "http://x").pathname;
    let out: SimpleResponse;
    try {
      if (path === ALPHA_PATH) out = await seller.handle(sreq);
      else if (path === BEP322_PATH) out = await simulator.handle(sreq);
      else if (path === OBSERVATIONS_PATH && opts.observations !== false)
        out = { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ seller: seller.observations.slice(-50), submissions: simulator.observations.slice(-50) }) };
      else out = { status: 404, headers: { "content-type": "application/json" }, body: '{"error":"not found"}' };
    } catch (e) {
      out = { status: 500, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: (e as Error).message }) };
    }
    res.writeHead(out.status, out.headers);
    res.end(out.body);
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", () => r()));
  const addr = server.address() as net.AddressInfo;
  return {
    baseUrl: `http://${opts.host ?? "127.0.0.1"}:${addr.port}`,
    seller,
    simulator,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
