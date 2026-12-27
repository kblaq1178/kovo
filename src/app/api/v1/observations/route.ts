import { seller, simulator } from "../../../../server/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the demo seller and simulator actually received (latest 50 each). */
export async function GET() {
  return Response.json({ seller: seller().observations.slice(-50), submissions: simulator().observations.slice(-50) });
}
