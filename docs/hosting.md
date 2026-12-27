# Hosting the demo (planned, not deployed)

The website needs a **persistent Node.js server** (for example Render, a "Web Service"), not
short-lived serverless functions: the demo keeps its seller and simulator state in memory, and
report generation runs in the background for about 30 seconds.

Report generation does not depend on long requests: `POST /api/report` answers at once with a job,
and the page collects the finished report from `GET /api/report?job=<id>`. The process itself must
stay alive while the job runs.

## Build and start

```bash
npm ci
```
```bash
npm run build
```
```bash
npm run start
```

`npm run start` serves on the `PORT` the host provides.

## Settings for the hosted demo

| Setting | Value | Why |
| --- | --- | --- |
| `KOVO_TRANSPORT` | `harness` | The host cannot run the Nym client; the page labels this "Local test connection, not Nym" |
| `KOVO_PUBLIC_BASE_URL` | the site's public `https://` address | Flows 1 and 3 call the demo seller and simulator here; forwarded host headers are never trusted |
| `KOVO_TRUST_PROXY` | `1` | The host's proxy sets `X-Forwarded-For`; the demo seller and simulator take the caller IP from it and do not count it as a header the agent sent. Leave unset anywhere that does not run behind a proxy |
| `KOVO_CHALLENGE_MAC_KEY` | a random secret set in the host's dashboard | Payment challenges stay valid across restarts |
| `NODE_ENV` | `production` | |

The identity file lives in `KOVO_DATA_DIR` (default `data/`); if the disk is not persistent, a new
demo identity is created after each restart, which is fine for a demo.

Not done: creating the service, setting the secret, or deploying. Those wait for approval.
