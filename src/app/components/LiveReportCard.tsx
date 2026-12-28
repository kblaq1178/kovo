import { latestLiveReport } from "../../server/live-report";

const TASK: Record<string, string> = { "paid-data": "Buying market data", rpc: "Checking BNB Chain", swap: "Preparing a trade" };
const secs = (ms: number | null) => (ms === null ? "unmeasured" : `${(ms / 1000).toFixed(1)} s`);

/** The saved live Nym run, shown only once its report files exist in reports/live-nym/. */
export function LiveReportCard() {
  const r = latestLiveReport();
  if (!r) return null;
  const passed = r.checks.filter((c) => c.pass === true).length;
  const failed = r.checks.filter((c) => c.pass === false).length;
  const date = r.generatedAt ? new Date(r.generatedAt).toUTCString().replace(/:\d\d GMT$/, " UTC") : "";
  return (
    <div className="live-card">
      <div className="live-head">
        <div>
          <h3>Saved live Nym run</h3>
          <p>
            {r.transportLabel}, recorded {date}. {r.runsPerMode} runs per mode, {passed} of {r.checks.length} checks passed
            {failed ? `, ${failed} failed` : ""}. Lost connection: {r.lostConnection}.
          </p>
        </div>
        <div className="live-links">
          <a className="btn" href={`/reports/live-nym/${r.markdownFile}`}>Read the report</a>
          <a className="btn" href={`/reports/live-nym/${r.jsonFile}`}>JSON</a>
        </div>
      </div>
      <div className="live-body">
        <table className="t">
          <thead><tr><th scope="col">Task</th><th scope="col">Without Kovo (median)</th><th scope="col">Through Nym (median)</th></tr></thead>
          <tbody>
            {r.medians.map((m) => (
              <tr key={m.flow}><td>{TASK[m.flow] ?? m.flow}</td><td>{secs(m.directMs)}</td><td>{secs(m.kovoMs)}</td></tr>
            ))}
          </tbody>
        </table>
        <p className="live-note">
          Services saw the Nym {r.exitIps.length > 1 ? "exits" : "exit"} {r.exitIps.join(", ")} instead of the operator&apos;s address, which is masked in the saved files.
        </p>
      </div>
    </div>
  );
}
