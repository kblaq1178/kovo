import type { SimpleRequest, SimpleResponse } from "../lib/kovo/seller";

/** Adapts a Fetch API request for the framework-agnostic seller and simulator handlers. */
export async function toSimpleRequest(request: Request): Promise<SimpleRequest> {
  const u = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => (headers[k] = v));
  const forwarded = headers["x-forwarded-for"]?.split(",")[0]?.trim();
  return {
    method: request.method,
    path: u.pathname + u.search,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.text(),
    remoteAddress: forwarded || headers["x-real-ip"] || undefined,
  };
}

export function fromSimpleResponse(r: SimpleResponse): Response {
  return new Response(r.body, { status: r.status, headers: { ...r.headers, "cache-control": "no-store" } });
}
