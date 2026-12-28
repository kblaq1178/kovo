# Demo video plan: 90 seconds (draft, for Kehinde's review)

Nothing here has been recorded or published.

**Goal:** show the Nym judges, in one take of the real product, that all three of an agent's flows go
through Nym, that Kovo stops when Nym is down, and that the identity and payment protections hold.
Each claim matches the saved live report
(`reports/live-nym/kovo-proof-live-nym-2026-12-28T07-27-37-731Z.md`).

**Format:** 1920×1080 screen recording with a voice-over, recorded on Kehinde's Windows PC. Silent
captions burned in, so the video works without sound. About 210 spoken words.

## Before recording

- **Your own IP address must never be on screen.** `npm run kovo -- status` prints the direct IP: crop
  or blur that line, or show the saved report instead, where it is already masked.
- Never use `stealth --unsafe-print-key`. Close `.env` and `data\` in the editor and file explorer.
- Start the Nym client first (`start-nym-wsl.ps1`) and wait for the website to show **Live Nym** in
  its status label.
- Run the website locally with live Nym (`npm run build`, then `npm start`), so the demo shows Nym
  rather than the test connection. The hosted website uses the Local Mixnet Proxy Harness and says
  so; don't present it as Nym.
- Font size 16+ in the terminal; browser zoom 125%; notifications off.

## Shot list

| Time | On screen | Voice-over |
| --- | --- | --- |
| 0:00–0:08 | Hero: the line from the public identity to the spending wallet, cut in orange; requests moving through Nym. | "An AI agent that buys data and trades on BNB Chain gives itself away three ways: its IP address, its wallet, and its payment details." |
| 0:08–0:22 | Demo: **Run the demo**. "What changed", Without Kovo column: identity wallet pays and signs, seller receives `resource_url`, `description`, `reason`, and headers. | "Without Kovo, the seller sees the agent's public identity paying, what it's buying and why, and headers that fingerprint it." |
| 0:22–0:38 | Same table, With Kovo column: a new spending wallet, "not sent" rows, headers "none". Hover the ERC-5564 wallet in the sidebar. | "With Kovo, each session pays and signs from a fresh ERC-5564 stealth wallet, separate from the ERC-8004 identity, and the payment carries only what's needed to verify it." |
| 0:38–0:55 | Terminal: `npm run kovo -- run` (direct IP line cropped). Then the status label **Live Nym** and the exit address. | "Network traffic goes through the Nym mixnet: paid data, BNB Chain reads and the trade. DNS is resolved by Nym, so services see a Nym exit, not my address." |
| 0:55–1:08 | Stop the Nym client. Click **Test a lost connection**: "3/3 refused · 0 direct fallbacks". | "If Nym goes down, Kovo stops every request. Nothing is sent directly." |
| 1:08–1:22 | Proof section: the four parts, the **Saved live Nym run** card (5 runs per mode, 8 of 8 checks, medians). Open the Markdown report. | "Every claim is checked in a four-part routing report. Our live run over Nym passed all eight checks. Nym adds seconds per request, and the report shows exactly how many." |
| 1:22–1:30 | Developers section: SDK snippet and `npm run proxy`. End card: Kovo, the one-line pitch, the links. | "Kovo works as an SDK, a local proxy, or a CLI. Payments are signed, not settled, and the trade is a dry run. Kovo: privacy for AI agents on BNB Chain." |

## Captions (burned in)

1. Three leaks: IP address, wallet, payment details
2. Without Kovo: the seller sees your identity and intent
3. With Kovo: a fresh ERC-5564 spending wallet; details removed
4. All three flows through the Nym mixnet (socks5h)
5. Nym down: 3/3 refused · 0 direct fallbacks
6. Live run: 5 runs per mode, 8 of 8 checks passed
7. Demo: payments signed, not settled; trade is a dry run

## Honesty checks before publishing

- Say "Nym" only for footage recorded with live Nym; the hosted website shows the harness label.
- Don't call Kovo anonymous or untraceable, and make no MEV claims. Mention that transactions on
  BNB Chain stay public (the end card or the description).
- Numbers come from the saved live report only.
