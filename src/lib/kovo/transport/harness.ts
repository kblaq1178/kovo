/**
 * Local Mixnet Proxy Harness.
 *
 * A real SOCKS5 server (RFC 1928, no-auth, CONNECT only) that runs on 127.0.0.1 and
 * forwards connections from this machine, adding simulated mixnet latency. It records
 * every CONNECT (host, port, address type) so tests and reports can prove that
 * destinations arrived as hostnames (DNS resolved at the proxy, not locally).
 *
 * It is NOT Nym: it does not change the public IP address. It is only used when it is
 * explicitly selected (KOVO_TRANSPORT=harness), and it is always labelled
 * "Local Mixnet Proxy Harness".
 */
import net from "node:net";

export type SocksAddressType = "ipv4" | "domain" | "ipv6";

export interface HarnessConnect {
  host: string;
  port: number;
  addressType: SocksAddressType;
  at: string;
  simulatedLatencyMs: number;
  outcome: "connected" | "failed";
}

export interface HarnessOptions {
  /** Simulated per-connection mixnet latency range in ms. Default [120, 450]. */
  latencyMs?: [number, number];
  /** Listen port; 0 picks a free one. */
  port?: number;
}

export class LocalMixnetHarness {
  readonly label = "Local Mixnet Proxy Harness" as const;
  readonly connects: HarnessConnect[] = [];
  private server: net.Server | null = null;
  private sockets = new Set<net.Socket>();
  private latency: [number, number];
  private portWanted: number;
  port = 0;

  constructor(opts: HarnessOptions = {}) {
    this.latency = opts.latencyMs ?? [120, 450];
    this.portWanted = opts.port ?? 0;
  }

  get url(): string {
    if (!this.server) throw new Error("harness not started");
    return `socks5h://127.0.0.1:${this.port}`;
  }

  async start(): Promise<string> {
    if (this.server) return this.url;
    const server = net.createServer((s) => this.handle(s));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.portWanted, "127.0.0.1", () => resolve());
    });
    this.server = server;
    this.port = (server.address() as net.AddressInfo).port;
    return this.url;
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    for (const sock of this.sockets) sock.destroy();
    this.sockets.clear();
    if (s) await new Promise<void>((r) => s.close(() => r()));
  }

  private pickLatency(): number {
    const [lo, hi] = this.latency;
    return Math.round(lo + Math.random() * Math.max(0, hi - lo));
  }

  private handle(client: net.Socket): void {
    this.sockets.add(client);
    client.on("close", () => this.sockets.delete(client));
    client.on("error", () => client.destroy());
    let buf = Buffer.alloc(0);
    let stage: "greeting" | "request" | "piping" = "greeting";

    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === "greeting") {
        if (buf.length < 2) return;
        const n = buf[1]!;
        if (buf.length < 2 + n) return;
        if (buf[0] !== 0x05) return client.destroy();
        const methods = buf.subarray(2, 2 + n);
        buf = buf.subarray(2 + n);
        if (!methods.includes(0x00)) {
          client.end(Buffer.from([0x05, 0xff]));
          return;
        }
        client.write(Buffer.from([0x05, 0x00]));
        stage = "request";
      }
      if (stage === "request") {
        if (buf.length < 5) return;
        const cmd = buf[1]!;
        const atyp = buf[3]!;
        let host: string;
        let addressType: SocksAddressType;
        let off: number;
        if (atyp === 0x01) {
          if (buf.length < 10) return;
          host = Array.from(buf.subarray(4, 8)).join(".");
          addressType = "ipv4";
          off = 8;
        } else if (atyp === 0x03) {
          const len = buf[4]!;
          if (buf.length < 5 + len + 2) return;
          host = buf.subarray(5, 5 + len).toString("utf8");
          addressType = "domain";
          off = 5 + len;
        } else if (atyp === 0x04) {
          if (buf.length < 22) return;
          const parts: string[] = [];
          for (let i = 0; i < 16; i += 2) parts.push(buf.readUInt16BE(4 + i).toString(16));
          host = parts.join(":");
          addressType = "ipv6";
          off = 20;
        } else {
          client.end(reply(0x08));
          return;
        }
        const port = buf.readUInt16BE(off);
        const rest = buf.subarray(off + 2);
        buf = Buffer.alloc(0);
        stage = "piping";
        client.off("data", onData);
        client.pause();
        if (cmd !== 0x01) {
          client.end(reply(0x07));
          return;
        }
        const simulatedLatencyMs = this.pickLatency();
        const record: HarnessConnect = { host, port, addressType, at: new Date().toISOString(), simulatedLatencyMs, outcome: "failed" };
        this.connects.push(record);
        if (this.connects.length > 2000) this.connects.splice(0, this.connects.length - 2000); // long-running servers
        setTimeout(() => {
          if (client.destroyed) return;
          const upstream = net.connect({ host, port });
          this.sockets.add(upstream);
          upstream.on("close", () => this.sockets.delete(upstream));
          upstream.once("connect", () => {
            record.outcome = "connected";
            client.write(reply(0x00));
            if (rest.length) upstream.write(rest);
            client.pipe(upstream);
            upstream.pipe(client);
            client.resume();
          });
          upstream.once("error", () => {
            if (record.outcome === "connected") client.destroy();
            else client.end(reply(0x05));
          });
          client.once("close", () => upstream.destroy());
        }, simulatedLatencyMs);
      }
    };
    client.on("data", onData);
  }
}

function reply(code: number): Buffer {
  return Buffer.from([0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);
}
