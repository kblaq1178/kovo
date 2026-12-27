import { errorResponse, getJob, jobView, originFor, startReport } from "../../../server/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const samplesOf = (v: unknown) => {
  const n = Number(v ?? 3);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 3;
};

/**
 * Starts the four-part report in the background and answers at once (HTTP 202) with a job.
 * Body: { "samples": 1..10 } (default 3). If a report is already running, that job is returned.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { samples?: number };
    const job = await startReport(originFor(request), samplesOf(body.samples));
    return Response.json(jobView(job), { status: job.status === "running" ? 202 : 200 });
  } catch (e) {
    return errorResponse(e);
  }
}

/**
 * GET /api/report?job=<id>                 job status (with the report once done)
 * GET /api/report?job=<id>&format=md|json  download the finished report
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const job = getJob(q.get("job") ?? "");
  if (!job) return Response.json({ error: "No such report. Start one with POST /api/report." }, { status: 404 });
  const format = q.get("format");
  if (!format) return Response.json(jobView(job), { status: job.status === "running" ? 202 : 200 });
  if (job.status !== "done" || !job.result) return Response.json({ error: job.error ?? "The report is not ready yet.", status: job.status }, { status: job.status === "error" ? 500 : 409 });
  const json = format === "json";
  return new Response(json ? job.result.json : job.result.markdown, {
    headers: {
      "content-type": json ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${job.result.fileBase}.${json ? "json" : "md"}"`,
    },
  });
}
