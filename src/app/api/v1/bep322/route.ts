import { simulator } from "../../../../server/site";
import { fromSimpleResponse, toSimpleRequest } from "../../../../server/simple-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** BEP-322 private submission dry-run simulator. Never broadcasts. */
export async function POST(request: Request) {
  return fromSimpleResponse(await simulator().handle(await toSimpleRequest(request)));
}
