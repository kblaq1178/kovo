import { errorResponse, lostConnection, originFor } from "../../../server/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Lost-connection test: Kovo pointed at a closed SOCKS5 port runs the three tasks. */
export async function POST(request: Request) {
  try {
    return Response.json(await lostConnection(originFor(request)));
  } catch (e) {
    return errorResponse(e);
  }
}
