import { errorResponse, publicStatus, transportStatus } from "../../../server/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Transport state and label (Live Nym Mixnet, Local Mixnet Proxy Harness, or stopped). */
export async function GET(request: Request) {
  try {
    const refresh = new URL(request.url).searchParams.get("refresh") === "1";
    return Response.json(publicStatus((await transportStatus(refresh)).status));
  } catch (e) {
    return errorResponse(e);
  }
}
