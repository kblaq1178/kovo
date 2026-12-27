import { errorResponse, originFor, runDemo, runMode } from "../../../server/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Latest run of the three tasks without and with Kovo (runs one if none is recent). */
export async function GET(request: Request) {
  try {
    return Response.json(await runDemo(originFor(request)));
  } catch (e) {
    return errorResponse(e);
  }
}

/** Runs the three tasks now. Body: { "mode": "both" | "direct" | "kovo" } (default "both"). */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { mode?: string };
    const mode = body.mode ?? "both";
    const origin = originFor(request);
    if (mode === "both") return Response.json(await runDemo(origin, { fresh: true }));
    if (mode === "direct" || mode === "kovo") return Response.json(await runMode(origin, mode));
    return Response.json({ error: 'mode must be "both", "direct" or "kovo"' }, { status: 400 });
  } catch (e) {
    return errorResponse(e);
  }
}
