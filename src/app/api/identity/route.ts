import { errorResponse, identityView } from "../../../server/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The agent's public ERC-8004 identity wallet. Never includes a key. */
export async function GET() {
  try {
    return Response.json({
      ...identityView(),
      registeredOnChain: false,
      note: "Not registered on-chain in this demo. Registration is optional and needs gas.",
    });
  } catch (e) {
    return errorResponse(e);
  }
}
