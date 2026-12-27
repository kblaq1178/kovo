import { errorResponse, generateReport, originFor } from "../../../server/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const samplesOf = (v: unknown) => {
  const n = Number(v ?? 3);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 3;
};

/** Generates the four-part report. Returns the Markdown, the JSON, and the report object. */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { samples?: number };
    const { report, markdown, json, fileBase } = await generateReport(originFor(request), samplesOf(body.samples));
    return Response.json({ report, markdown, json, fileBase });
  } catch (e) {
    return errorResponse(e);
  }
}

/** Direct download: /api/report?format=md or ?format=json (optional &samples=1..10). */
export async function GET(request: Request) {
  try {
    const q = new URL(request.url).searchParams;
    const format = q.get("format") === "json" ? "json" : "md";
    const { markdown, json, fileBase } = await generateReport(originFor(request), samplesOf(q.get("samples")));
    return new Response(format === "json" ? json : markdown, {
      headers: {
        "content-type": format === "json" ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8",
        "content-disposition": `attachment; filename="${fileBase}.${format}"`,
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
