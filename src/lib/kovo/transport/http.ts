import http from "node:http";
import https from "node:https";

export interface HttpRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  durationMs: number;
}

export interface LowLevelOptions {
  agent?: http.Agent;
  /** DNS lookup hook; Kovo mode installs a trap here so any local DNS query is counted and refused. */
  lookup?: (hostname: string, options: unknown, cb: (...args: unknown[]) => void) => void;
}

/** Minimal HTTP(S) client on node:http so a SOCKS agent can be attached. */
export function rawRequest(url: string, init: HttpRequestInit, low: LowLevelOptions): Promise<HttpResponse> {
  const u = new URL(url);
  const mod = u.protocol === "https:" ? https : u.protocol === "http:" ? http : null;
  if (!mod) return Promise.reject(new Error(`Unsupported URL scheme: ${u.protocol}`));
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const req = mod.request(
      u,
      {
        method: init.method ?? "GET",
        headers: init.headers,
        agent: low.agent,
        ...(low.lookup ? { lookup: low.lookup as never } : {}),
        timeout: init.timeoutMs ?? 30_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(", ") : v;
          }
          resolve({
            status: res.statusCode ?? 0,
            headers,
            body: Buffer.concat(chunks).toString("utf8"),
            durationMs: performance.now() - started,
          });
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`request timed out after ${init.timeoutMs ?? 30_000} ms`)));
    req.on("error", reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}
