/**
 * Payment privacy: what the agent's requests say about it.
 *
 * Direct mode sends what a typical agent HTTP client sends: identifying headers and the
 * optional x402 metadata (resource_url, description, reason). Kovo mode removes them all.
 */
import type { KovoMode } from "./session";

export const IDENTIFYING_HEADERS = [
  "user-agent",
  "x-forwarded-for",
  "accept-language",
  "cookie",
  "x-kovo-agent-id",
  "x-agent-id",
] as const;

const METADATA_BASE = ["resource-url", "description", "reason"] as const;
export const METADATA_HEADERS = [
  ...METADATA_BASE.map((h) => `x-${h}`),
  ...METADATA_BASE,
  ...METADATA_BASE.map((h) => `x-kovo-${h}`),
] as const;

export const SCRUBBED_HEADERS: readonly string[] = [...IDENTIFYING_HEADERS, ...METADATA_HEADERS];

export interface AgentContext {
  /** The agent's public identity address (what x-agent-id carries in Direct mode). */
  identityAddress: string;
  /** What the agent is doing; sent as optional payment metadata in Direct mode. */
  purpose?: { resourceUrl?: string; description?: string; reason?: string };
}

export const DEMO_AGENT_USER_AGENT = "tunde-trading-agent/1.4 (strategy=cake-wbnb-15m; node22)";

/** Headers a typical, unprotected agent client attaches to its requests. */
export function typicalAgentHeaders(ctx: AgentContext): Record<string, string> {
  const h: Record<string, string> = {
    "user-agent": DEMO_AGENT_USER_AGENT,
    "accept-language": "en-NG,en;q=0.9",
    "x-agent-id": ctx.identityAddress,
  };
  if (ctx.purpose?.resourceUrl) h["x-resource-url"] = ctx.purpose.resourceUrl;
  if (ctx.purpose?.description) h["x-description"] = ctx.purpose.description;
  if (ctx.purpose?.reason) h["x-reason"] = ctx.purpose.reason;
  return h;
}

export interface ScrubResult {
  headers: Record<string, string>;
  removed: string[];
}

/** Removes every identifying and optional-metadata header (case-insensitive). */
export function scrubHeaders(headers: Record<string, string>): ScrubResult {
  const out: Record<string, string> = {};
  const removed: string[] = [];
  const drop = new Set(SCRUBBED_HEADERS);
  for (const [k, v] of Object.entries(headers)) {
    if (drop.has(k.toLowerCase())) removed.push(k.toLowerCase());
    else out[k] = v;
  }
  return { headers: out, removed };
}

/**
 * Builds the outbound headers for one request.
 * Direct: the typical agent headers plus `extra`. Kovo: the same, then scrubbed, so nothing
 * identifying survives even if the agent's own code added it.
 */
export function outboundHeaders(
  mode: KovoMode,
  ctx: AgentContext,
  extra: Record<string, string> = {},
): ScrubResult {
  const all = { ...typicalAgentHeaders(ctx), ...extra };
  if (mode === "direct") return { headers: all, removed: [] };
  return scrubHeaders(all);
}

/**
 * One canonical text form per address, so the same IPv6 address written two ways compares equal:
 * IPv4-mapped IPv6 becomes IPv4; IPv6 is lower-case and compressed (RFC 5952 via the URL parser).
 */
export function normalizeIp(ip: string): string {
  const t = ip.trim().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(t);
  if (mapped) return mapped[1]!;
  if (!t.includes(":")) return t;
  try {
    return new URL(`http://[${t}]/`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return t.toLowerCase();
  }
}

const LOOPBACK = /^(127\.|::1$|::ffff:127\.|localhost$)/;
export function isLoopbackAddress(ip: string): boolean {
  return LOOPBACK.test(ip.trim());
}
