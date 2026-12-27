import type { SimpleRequest, SimpleResponse } from "../lib/kovo/seller";

/** Adapts a Fetch API request for the framework-agnostic seller and simulator handlers. */
export async function toSimpleRequest(request: Request): Promise<SimpleRequest> {
  const u = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => (headers[k] = v));
  // Route handlers do not see the socket. The caller IP comes from forwarding headers only when
  // the seller is configured to trust them (KOVO_TRUST_PROXY=1); see callerIpOf.
  return {
    method: request.method,
    path: u.pathname + u.search,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.text(),
    remoteAddress: undefined,
  };
}

export function fromSimpleResponse(r: SimpleResponse): Response {
  return new Response(r.body, { status: r.status, headers: { ...r.headers, "cache-control": "no-store" } });
}
