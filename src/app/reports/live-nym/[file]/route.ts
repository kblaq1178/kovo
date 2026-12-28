import { readLiveReportFile } from "../../../../server/live-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Serves the saved live Nym report files exactly as committed. Only report file names are accepted. */
export async function GET(_request: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  const body = readLiveReportFile(file);
  if (body === null) return Response.json({ error: "Not found" }, { status: 404 });
  const json = file.endsWith(".json");
  return new Response(body, {
    headers: {
      "content-type": json ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}
