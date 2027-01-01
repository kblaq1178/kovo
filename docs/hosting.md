# Hosting the demo

The website is deployed on **Railway**: https://kovo-web-production-b1d7bd4b.up.railway.app

It runs as a **persistent Node.js server**, not short-lived serverless functions: the demo keeps its
seller and simulator state in memory, and report generation runs in the background. `POST
/api/report` answers at once with a job, and the page collects the finished report from
`GET /api/report?job=<id>`, so the process must stay alive while the job runs.

## The Railway service

| Item | Value |
| --- | --- |
| Project and service | `kovo`, service `kovo-web` (production environment, region `iad`) |
| Source | GitHub `kblaq1178/kovo`, branch `main`; a push to `main` redeploys |
| Build command | `npm run build` |
| Start command | `npm start` (`next start` listens on the `PORT` Railway provides) |
| Health check | `/api/status`: a new deploy takes traffic only once Kovo answers |
| Node.js | 22 or newer (`engines` in `package.json`) |

## Settings

| Setting | Value | Why |
| --- | --- | --- |
| `KOVO_TRANSPORT` | `harness` | The host cannot run the Nym client. The page says **Local Mixnet Proxy Harness** and claims no Nym exit. |
| `KOVO_PUBLIC_BASE_URL` | `https://kovo-web-production-b1d7bd4b.up.railway.app` | Flows 1 and 3 call the demo seller and simulator at this address. Forwarded host headers are never trusted. |
| `KOVO_TRUST_PROXY` | `1` | Railway's proxy sets `X-Forwarded-For`. The demo seller and simulator take the caller IP from it and don't count it as a header the agent sent. |
| `NEXT_TELEMETRY_DISABLED` | `1` | The server sends no Next.js usage data. |
| `KOVO_CHALLENGE_MAC_KEY` | optional; not set | Without it, the seller makes a random key each time it starts, so a payment challenge stays valid until the next restart. That's fine for one instance. To keep challenges valid across restarts, set a random secret of at least 32 characters in Railway's dashboard. It also derives the on-chain commitment salts, so it must stay secret. |

The demo identity file lives in `KOVO_DATA_DIR` (default `data/`). The service has no permanent
disk, so a new demo identity wallet is created after each redeploy. That's a test wallet only, and it
doesn't affect the saved live Nym report.

**Seller IP on the hosted demo:** the website's demo calls its own public address through Railway's
edge, so "IP address the seller saw" shows a Railway address, not a visitor's address.

## Checks on the live site (2026-12-28, deployment of commit `9cf1b53`)

Run with Railway's verifiers, which test the public site from Railway's side:

| Check | Result |
| --- | --- |
| Homepage label | Pass: "Local Mixnet Proxy Harness"; the status check claims no Nym exit. |
| Demo in both modes | Pass: three tasks done without and with Kovo, with live BSC data. Without Kovo, the identity pays and signs and the seller sees the payment details. With Kovo, a verified ERC-5564 spending wallet pays and signs, and the seller receives no `resource_url`, `description`, `reason` or identifying headers. |
| Lost-connection test | Pass: "3/3 refused · 0 direct fallbacks", from the API and from the page's button. |
| Saved live Nym report | Pass: the card shows "8 of 8 checks passed"; both files download byte for byte as approved (matching SHA-256); other paths under `/reports/live-nym/` return 404. |
| Fresh harness report | Pass: done in 11 seconds with live chain data; Markdown and JSON download with the four parts in order, labelled as the harness. |

The mobile layout was not checked on the live site (Railway's browser check uses a desktop screen); it
was checked locally ([verification.md](verification.md)).
