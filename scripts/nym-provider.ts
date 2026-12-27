/**
 * Picks a current Nym Network Requester provider from Harbourmaster, or checks one.
 *
 *   npx tsx scripts/nym-provider.ts                 prints one current provider address
 *   npx tsx scripts/nym-provider.ts --check <addr>  exit 0 if <addr> is current, 2 if stale/unknown
 *
 * Never uses provider addresses from old Nym documentation examples: they are stale.
 */
export const HARBOURMASTER_URL = "https://mainnet-node-status-api.nymtech.cc/v2/services";
export const MAX_PING_AGE_MS = 3 * 60 * 60 * 1000; // last successful ping within 3 hours
export const MIN_ROUTING_SCORE = 0.9;
const RECIPIENT = /^[1-9A-HJ-NP-Za-km-z]+\.[1-9A-HJ-NP-Za-km-z]+@[1-9A-HJ-NP-Za-km-z]+$/;

export interface HarbourmasterService {
  service_provider_client_id: string;
  routing_score: number;
  last_successful_ping_utc: string;
  hostname?: string | null;
  ip_address?: string | null;
}

export interface CurrentProvider {
  address: string;
  routingScore: number;
  lastPing: string;
  pingAgeMinutes: number;
  hostname: string | null;
}

/** Current providers, best first: valid address, high routing score, recently pinged. */
export function currentProviders(items: HarbourmasterService[], now = Date.now()): CurrentProvider[] {
  return items
    .filter((i) => typeof i.service_provider_client_id === "string" && RECIPIENT.test(i.service_provider_client_id))
    .map((i) => ({ i, t: Date.parse(i.last_successful_ping_utc) }))
    .filter(({ i, t }) => Number.isFinite(t) && now - t <= MAX_PING_AGE_MS && now - t >= -5 * 60_000 && i.routing_score >= MIN_ROUTING_SCORE)
    .sort((a, b) => b.i.routing_score - a.i.routing_score || b.t - a.t)
    .map(({ i, t }) => ({
      address: i.service_provider_client_id,
      routingScore: i.routing_score,
      lastPing: i.last_successful_ping_utc,
      pingAgeMinutes: Math.round((now - t) / 60_000),
      hostname: i.hostname ?? null,
    }));
}

async function fetchAll(): Promise<HarbourmasterService[]> {
  const out: HarbourmasterService[] = [];
  for (let page = 0; page < 20; page++) {
    const res = await fetch(`${HARBOURMASTER_URL}?page=${page}&size=100`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`Harbourmaster returned HTTP ${res.status}`);
    const j = (await res.json()) as { items?: HarbourmasterService[]; total?: number; size?: number };
    const items = j.items ?? [];
    out.push(...items);
    if (items.length === 0 || out.length >= (j.total ?? 0)) break;
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const providers = currentProviders(await fetchAll());
  if (args[0] === "--check") {
    const addr = args[1] ?? "";
    const hit = providers.find((p) => p.address === addr);
    if (hit) {
      console.error(`Provider is current: last ping ${hit.pingAgeMinutes} min ago, routing score ${hit.routingScore}.`);
      process.exit(0);
    }
    console.error("Provider is not in Harbourmaster's current list (stale, low score, or unknown).");
    process.exit(2);
  }
  if (providers.length === 0) {
    console.error("Harbourmaster lists no current Network Requester providers right now. Try again later.");
    process.exit(1);
  }
  // Spread load across the best few rather than always picking the first.
  const top = providers.slice(0, Math.min(5, providers.length));
  const pick = top[Math.floor(Math.random() * top.length)]!;
  console.error(
    `Selected provider (${providers.length} current): last ping ${pick.pingAgeMinutes} min ago, routing score ${pick.routingScore}${pick.hostname ? `, ${pick.hostname}` : ""}`,
  );
  console.log(pick.address);
}

const invokedDirectly = process.argv[1] && /nym-provider\.ts$/.test(process.argv[1]);
if (invokedDirectly) {
  main().catch((e) => {
    console.error(`Could not reach Harbourmaster: ${(e as Error).message}`);
    process.exit(1);
  });
}
