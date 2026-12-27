import { seller } from "../../../../server/site";
import { fromSimpleResponse, toSimpleRequest } from "../../../../server/simple-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Demo paid-data seller: HTTP 402 challenge, then a signed EIP-712 authorization. */
async function handle(request: Request) {
  return fromSimpleResponse(await seller().handle(await toSimpleRequest(request)));
}
export const GET = handle;
export const POST = handle;
