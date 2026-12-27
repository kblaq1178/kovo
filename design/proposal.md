# Kovo website: design proposal (Milestone 6)

Status: **version 2 approved** (`design/mockup-v2/`, `design/screenshots-v2/`). Version 1 below is
kept for reference only. Nothing here is built into the app yet. The mockup is a
static page in `design/mockup/index.html`; screenshots are in `design/screenshots/`.

## Brand idea: one cut

*Kovo* is Greek for "I cut". An agent gives itself away because three threads run unbroken from
the operator to every service it touches: **where it connects from** (network), **who is paying**
(identity), and **what it says about itself** (payment details).

The whole brand is one gesture: **a single short orange cut across those threads.** Without Kovo
the threads run straight from your agent to each service. With Kovo, one cut goes through all of
them at once; past the cut the requests come from a new wallet, carry no extra details, and travel
through Nym. If Nym is down, the threads stop at the cut and nothing goes further.

That gesture is used for exactly two things on the whole site, which is also how orange is
rationed: the main action, and the moment a link is cut (in the hero, and in the "What changed"
table, where each row that really changed gets the same small orange cut mark).

## Tokens

### Colour (from the brief, plus derived neutrals)

| Name | Hex | Use |
| --- | --- | --- |
| Paper | `#FFFFFF` | Page background |
| Mist | `#F8F9FB` | The Nym band in the visual, the demo and developer sections, code blocks |
| Ink | `#0B0D10` | Text, threads, primary buttons |
| Cut | `#FF5500` | The cut mark and the main action only |
| Graphite | `#5B616B` | Secondary text (derived from Ink, AA on Paper and Mist) |
| Hairline | `#DADDE2` | Rules, stopped threads, table lines (derived) |

No gradients, no shadows, no tinted cards.

### Type

- **Familjen Grotesk** (400–700) for everything readable. Its slightly angled, sliced terminals
  echo the cut without any extra decoration; it stays plain at text sizes. Addresses and IPs are
  set in it with tabular figures, not in a monospace face.
- **JetBrains Mono** only inside real code blocks (Developers section).
- Scale (≈1.25 ratio, 18px body): 14 / 16 / 18 / 22 / 28 / 36 / 56 / 76 px. Body line-height 1.55,
  headings 1.05–1.15, headline tracking −0.025em. Measure ≤ 68 characters.
- Sentence case everywhere. No all-caps labels, no tracked-out eyebrows; the one eyebrow the brief
  asks for ("Privacy for AI agents on BNB Chain") is set in sentence case, Graphite.

### Layout

Left-aligned, 12-column grid, 1200px max, generous vertical space (120–160px between sections on
desktop). Sections are separated by space and one background change (Mist), not by boxes.

```
Desktop hero
+-----------------------------------------------------------------------+
| Kovo                How it works  Proof report  Developers   [Install] |
|                                                                       |
| Privacy for AI agents on BNB Chain     [With Kovo|Without Kovo|Nym down]|
| Your AI agent shouldn't                 agent ─┬─╱──[ Nym ]── Data seller|
| reveal everything it does.                     ├─╱──[ band]── BSC RPC   |
| description...                                 └─╱──[     ]── Trades    |
| [See Kovo in action] Connect your agent       wallet 0xEc8a… (new)     |
| - Hide your IP address                  What services see              |
| - New wallet each session               IP address ....... value       |
| - Fewer payment details                 Wallet used ...... value       |
| - Stops if disconnected                 Payment details .. value       |
|                                         On-chain activity  value       |
|                                         demo note                      |
+-----------------------------------------------------------------------+

Mobile: mark + status label + action on one row; headline; buttons; the visual turns
vertical (agent at the top, threads run down through the cut and the Nym band to the
three services at the bottom); "What services see" below it; the four points last.
```

### Principles

1. **The cut is the only flourish.** Everything else is quiet type, hairlines and space.
2. **Equal weight for the three protections.** Network, identity and payments always appear
   together, in the same type size, in the same table, in that order.
3. **Show the product, not a picture of it.** The hero visual and "What services see" are driven
   by real run data (session wallet, seller observations, transport label). No empty panels.
4. **Honest by default.** The transport label sits next to every result. The online demo says,
   in the hero itself, that it does not hide your IP; the IP row reads "not hidden in this online
   demo" instead of pretending.
5. **Secondary detail is folded.** Latency tables, full reports and SDK details open on demand;
   Developers and Limits stay visible.

## Review against generic defaults (what I changed and why)

- *First instinct:* a dark hero with a glowing network graph. **Rejected**: it is the default
  crypto look and the brief fixes a white palette. The visual is three ink threads on white.
- *First instinct:* three feature cards with icons for the three protections. **Changed** to
  one shared "What services see" table, so the protections are compared row by row (equal weight,
  and it shows a real difference instead of claiming one).
- *First instinct:* numbered 01/02/03/04 "How it works" steps. **Changed**: the protections are
  not a sequence, so they are three equal columns plus the safety rule underneath. Numbering is
  used only where the content is ordered: the four official parts of the proof report.
- *First instinct:* monospace for addresses and small labels. **Changed** to the text face with
  tabular figures; mono is kept for code only.
- *Avoided*: arrows appended to buttons, all-caps labels, middle-dot meta strings (the one
  exception is the result string the spec asks for: "3/3 refused · 0 direct fallbacks"),
  shadows, gradients, card grids, decorative dot panels.

## Animations

All motion explains a change; none of it loops for decoration except the request pulses, which
show traffic moving and stop when traffic stops. `prefers-reduced-motion: reduce` turns every
transition into an instant swap and removes the pulses.

| Moment | What moves | Timing |
| --- | --- | --- |
| Page load | The threads draw from the agent to the services once (stroke reveal), then the first mode settles. The only load animation. | 700 ms, ease-out |
| Without → With Kovo | The orange cut draws across all three threads; a white gap opens at the cut; the threads past the cut bend into the Nym band and cross inside it; the new spending wallet appears under the cut, its address resolving left to right; changed values in "What services see" swap with a short vertical slide and gain the orange cut mark. | cut 220 ms, gap 280 ms, re-route 600 ms, address 400 ms, rows staggered 60 ms |
| With → Without Kovo | Reverse: threads straighten, the gap closes, the wallet returns to the public identity, values swap back without marks. | 450 ms |
| Nym down | Pulses run to the cut and stop there, fading out; the threads past the cut fade to dashed hairlines; the band label changes to "Nym unreachable"; every "What services see" value becomes "Nothing sent". | 400 ms |
| New session | Only the spending wallet changes: its address scrambles and resolves to a new one; the view tag updates. | 400 ms |
| Request pulses | Small ink dots travel each thread. Over Nym they enter the band in order and leave it in a different order. | 2.6 s per trip, staggered |
| Demo run | "Run the demo" shows progress text in place; when results arrive, the "What changed" rows fill top to bottom and each real difference gets its cut mark. | 60 ms per row |
| Lost-connection test | The three task rows each end in a short stop tick, then the result line "3/3 refused · 0 direct fallbacks" appears. | 300 ms |
| Folded sections | Height and opacity ease open when the user opens them. | 240 ms |

## Copy

All copy is the approved copy from section 10.4 of the spec, unchanged, plus short UI labels
("Wallet used", "Stops if disconnected", "Nothing sent", "not hidden in this online demo").

## Sample data in the mockup

Wallet addresses come from Kovo runs in Milestones 1–4. IP addresses are documentation-range
placeholders (203.0.113.24 for "yours", 198.51.100.73 for a Nym exit); the built site shows
measured values. The "Live Nym" hero screenshot shows how the hero will look when Kovo runs
locally with Nym; the hosted demo uses the harness and says so.

## Screenshots

| File | What it shows |
| --- | --- |
| `screenshots/desktop-hero-with-kovo.png` | Desktop hero, With Kovo, as the hosted demo (test connection, IP honestly not hidden) |
| `screenshots/desktop-hero-without-kovo.png` | Desktop hero, Without Kovo: straight threads, every leak listed |
| `screenshots/desktop-hero-nym-down.png` | Desktop hero, Nym down: threads stop at the cut, nothing sent |
| `screenshots/desktop-hero-with-kovo-live-nym.png` | Desktop hero, With Kovo, when run locally with live Nym |
| `screenshots/mobile-first-screen.png` | Mobile first screen: mark, status, action on one row |
| `screenshots/mobile-hero-with-kovo.png` | Mobile visual, With Kovo |
| `screenshots/mobile-hero-without-kovo.png` | Mobile visual, Without Kovo |
| `screenshots/mobile-hero-nym-down.png` | Mobile visual, Nym down |
| `screenshots/desktop-full-page.png`, `screenshots/mobile-full-page.png` | Every section |

Open the mockup itself with `design/mockup/index.html` (add `?mode=without`, `?mode=down`, or
`&variant=live`); the mode switch and "New session" work, with the transitions described above.

---

# Version 2 (after the creative references)

`design/mockup-v2/index.html`, screenshots in `design/screenshots-v2/`. Version 1 is kept for
comparison.

## What changed from version 1, and why

| Taken from the references | How it appears in Kovo |
| --- | --- |
| Dot-matrix illustration that carries meaning (Setter, Barsaat) | The hero is a dot scene: each black dot is one request; the cut is an orange dot-matrix slash; the mixnet is a dithered field the requests pass through and leave in a different order. With Nym down, requests pile up against the cut. Every dot field shows something; none is a decorative background. |
| Real data pinned onto the picture (Barsaat's "Lowest point" tags) | "Data seller saw / BSC RPC node saw / Trade endpoint saw" callouts sit next to each service, plus "Your agent" and "New spending wallet". On mobile they become the "What services see" list. |
| Big centred headline with a wide visual below (all three) | Centred hero; the scene spans the full width under the mode tabs. |
| Show the product in a frame, with tabs (Setter's incident page) | The demo is a "Kovo run" window: What changed / Tasks / Lost connection. |
| Bold section rhythm (Setter) | White, soft grey, and three near-black bands (How it works, Proof report, closing). |
| Drawn icons instead of stock icons (Setter) | Dot-matrix marks for the agent, the three services, the three protections, the four report parts (dotted numerals) and the logo, whose cut is the one orange dot. |

Kept from version 1: the brand idea (one cut across three threads), the palette, the approved
copy, equal weight for the three protections, honest labels, and orange only for the main
actions and the cut.

Not taken: the references' colours (pink, cream, green, yellow), their layouts, illustrations and
copy, and decorative dot backgrounds.

## Animation changes

| Moment | Version 2 |
| --- | --- |
| Without → With Kovo | The orange slash draws top to bottom, clearing a gap in the threads; the mixnet field dithers in dot by dot; requests entering it wander, slow or speed up, and leave in a new order; the "saw" callouts swap values and gain cut marks; the wallet callout appears. |
| Nym down | Requests run to the cut and stack up behind it; the field and everything past the cut fade; the service marks dim; every callout reads "Nothing sent". |
| New session | Only the wallet values change. |
| Reduced motion | The scene is drawn once in its final state, with no moving requests. |
