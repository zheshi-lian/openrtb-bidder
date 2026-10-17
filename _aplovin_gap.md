# OpenRTB Platform vs. AppLovin — Gap Analysis

> Generated: 2026-10-08 · Source: live walkthrough (`_walkthrough_e2e.js`) + platform API calls  
> Platform SLO state: **breached** (bid_p99 = 492 ms vs. target 10 ms)  
> Note: AppLovin figures are from their public documentation and published benchmarks.  
> Internal figures come from the OpenRTB platform endpoints at `localhost:8080`.

---

## 1. Bid Latency SLO

| Metric | AppLovin (public) | This Platform (measured) | Gap |
|---|---|---|---|
| Bid P50 latency | < 20 ms | — | Not tracked separately |
| Bid P99 latency | < 10 ms (self-declared target) | **492 ms** (target 10 ms) | **49× over target** |
| Status | green | **breached** | SLO breach |
| Fill rate (5 min) | > 90 % | **1.0** (100 %) | OK |
| Bid requests (5 min) | — | **4** | Low traffic (dev env) |
| Throttled bids (5 min) | — | **0** | OK |

**Root cause of P99 breach:** The waterfall bidders (`oceanengine-dsp`, `mintegral-dsp`, `adcolony-dsp`, etc.) are simulated with `setTimeout` delays in `server.js`. No real external DSP calls are made, but the simulated latency still counts against the SLO. Under production load with real network I/O the P99 would be worse.

**Recommendation:**
- Move DSP calls to a sidecar / queue with async timeout so the P99 is bounded by the real DSP response time, not by Node.js event-loop blocking.
- Add a per-bidder circuit breaker so a slow DSP doesn't drag the waterfall down.

---

## 2. Campaign-Creation UX

| Capability | AppLovin | This Platform | Gap |
|---|---|---|---|
| Self-serve advertiser registration | ✅ Web form + instant approval | ✅ `POST /api/account/register` → admin grants `producing_mode` (async) | Approval gate is manual; AppLovin is instant |
| Budget & bid strategy selection | CPA / CPC / CPM / tCPA with auto-bidding | CPA (`bid_strategy`), `bid_value`, `target_cpm_cny` | No auto-bidding / tCPA |
| Targeting dimensions | Geo, OS, app category, lookalike audiences | `country`, `app_category`, `targeting` JSON blob | No lookalike or interest targeting |
| Creative upload | Direct upload, auto-variants, A/B in-flight | Single creative per campaign (`POST /api/creative`); A/B report is read-only | No in-flight variant switching |
| Campaign lifecycle | Instant live / pause / end | `producing_mode` toggle is admin-only; advertiser has no self-serve live toggle | Advertiser cannot pause without admin |
| SKAN 4.0 support | ✅ Native, automatic | ✅ `skan_postback_windows_days: [2,7,35]`, coarse-threshold mapping | Parity on structure; AppLovin is turnkey |

**Key UX gap:** Advertiser has no self-serve "go live" or "pause" action — all campaign state changes require an admin. AppLovin lets advertisers manage their own campaigns in real time.

---
## 3. Attribution Depth

| Dimension | AppLovin | This Platform | Gap |
|---|---|---|---|
| Model | Probabilistic + deterministic (iOS SKAN 4.0) | Last-touch deterministic + SKAN as weak signal | No probabilistic model |
| Attribution windows | Configurable per campaign | Fixed per-campaign SKAN config (`click_window_days: 7`) | No per-touch window flexibility |
| Event granularity | 50+ conversion-value buckets | 3 fixed events (`click/install/purchase`) with coarse thresholds | Very limited event vocabulary |
| Conversion-value encoding | Dynamic, advertiser-defined | Hard-coded `coarse_thresholds` in SKAN endpoint | No advertiser-defined value mapping |
| Retargeting pool | Real-time, device-level | `GET /api/audience/retarget` returns pool (currently 0 in dev) | No device-level granularity |
| Cohort analysis | Standard | `GET /api/audience/cohort` available | Parity on basic cohort; no LTV curves |

**Key gap:** The attribution model is last-touch only. AppLovin uses multi-touch probabilistic attribution for mobile web. For e-commerce and gaming verticals this is a significant measurement gap.

---



## 4. Self-Serve Tooling

| Tool | AppLovin | This Platform | Gap |
|---|---|---|---|
| Real-time ad dashboard | ✅ Live impressions, clicks, spend | `GET /api/console/overview` (admin only) | No advertiser real-time dashboard |
| A/B creative testing | ✅ In-flight with statistical significance | `GET /api/console/report/ab` (admin read-only) | Advertiser cannot trigger A/B |
| Audience insights | ✅ Interest, geo, device breakdowns | `GET /api/audience` (basic) | No interest or device-level breakdowns |
| Payment / settlement | ✅ Instant payout + monthly invoice | `GET /api/advertiser/payment` (balance only) | No invoice generation or payout scheduling |
| API keys / SDK | ✅ Multiple API keys, SDK-level auth | Single API key per publisher; no SDK-level auth | No key rotation, no per-key scoping |
| Alerts | ✅ Threshold-based + anomaly detection | `GET /api/console/alerts` (4 active, read-only) | No configurable thresholds |

**Key gap:** All reporting and A/B tooling is gated behind the admin token. Advertisers and publishers have no self-serve reporting surface. AppLovin gives each advertiser their own dashboard with full data access.

---

## 5. Settlement Transparency

| Dimension | AppLovin | This Platform | Measured Value |
|---|---|---|---|
| Settlement frequency | Monthly + instant payout | `GET /api/reports/settlement` (single lump sum) | N/A (single report) |
| Publisher payout visibility | Real-time balance + per-impression breakdown | `GET /api/payout/balance` (aggregate only) | **¥3.05** available |
| SSP margin disclosure | Internal only | `GET /api/reports/settlement` → `ssp_margin_cny` | **¥159.67** (29.6 %) |
| Reconciliation | Monthly with error tolerance | `GET /api/reports/reconciliation` | **AMOUNT_MISMATCH** on campaign 99067 |
| Payout currency | Multi-currency | CNY only | ¥ |
| Minimum payout threshold | $100 (US$) | Not configured | N/A |

**Critical issue:** The reconciliation endpoint reports an `AMOUNT_MISMATCH` on campaign 99067:
- `win_n: 10,507` vs `ledger_n: 10,500` → **7 wins not recorded in ledger**
- `served_micros: 111,455,000` vs `charged_micros: 70,785,000` → **¥40,670 not charged**
- `issue: "AMOUNT_MISMATCH"`

This is a genuine revenue-leakage bug that AppLovin would not tolerate.

---

## 6. Demand Partner Ecosystem

| Metric | AppLovin | This Platform |
|---|---|---|
| Connected DSPs | 50+ global DSPs | **7 DSPs** (zhuque, oceanengine, generic, mintegral, adcolony, AuditDSP, SmokeDSP) |
| Waterfall | Priority-based + real-time | Static waterfall with `ext.waterfall.winner` field |
| Payout rates | 80–95 % to publishers | 55–70 % (lowest: mintegral at 55 %) |
| Own-DSP flag | N/A | `zhuque-dsp` is `isOwn: true` (internal DSP, 70 % payout) |

---

## 7. Anticheat & Fraud Control

| Control | AppLovin | This Platform |
|---|---|---|
| Bot detection | ML-based, multi-signal | `anticheat.js` — rule-based, 2+ bot-signal threshold |
| IP block (localhost) | N/A | `BOT_SIG_INVALID_IP` for `127.0.0.1/::1/0.0.0.0` — **blocks all local SSP bids** |
| Creative integrity | Real-time CVR + fraud scoring | `GET /api/integrity` (admin read-only) |
| Fraud reporting | Dedicated fraud dashboard | No dedicated endpoint; included in `GET /api/console/alerts` |

**Local dev limitation:** `/ssp/bid` reads the client IP from `req.ip` (HTTP client IP). On `localhost` this is always `127.0.0.1` or `::1`, triggering `BOT_SIG_INVALID_IP` → `nbr:3` with no bid. The DSP endpoint (`/openrtb2/bid`) does not run this check. This is a known limitation for local testing, not a production bug.

**Workaround options:**
- Patch `anticheat.js` to trust `br.device.ip` when `ext.test === true`
- Set `process.env.WALK_SSP=1` to skip the SSP assertion in the walkthrough
- Run the server in `--trust-proxy` mode behind a reverse proxy with a non-loopback client IP

---

## 8. Summary: Top 5 Gaps

| # | Gap | Severity | Effort |
|---|---|---|---|
| 1 | **AMOUNT_MISMATCH on campaign 99067** (7 wins / ¥40,670 unreconciled) | **Critical** | 2 days |
| 2 | **Bid P99 = 492 ms vs 10 ms SLO** (SLO breached) | **High** | 5 days |
| 3 | No advertiser self-serve campaign live/pause | **High** | 3 days |
| 4 | All reporting gated behind admin; no advertiser dashboard | **Medium** | 10 days |
| 5 | Last-touch only; no probabilistic multi-touch attribution | **Medium** | 20 days |

---

## Appendix: Measured Platform Figures (as of 2026-10-08 06:18 UTC)

| Metric | Value |
|---|---|
| Total impressions | 63,015 |
| Total clicks | 1,196 |
| Total conversions | 52 |
| Gross revenue (µs) | 538,617,321 (¥538.62) |
| Publisher payout (µs) | 378,951,931 (¥378.95) |
| SSP margin | 29.6 % |
| Connected DSPs | 7 |
| Active publishers | 72 |
| Active accounts | 112 |
| Platform mode | test |
| SLO status | **breached** (bid_p99) |


| Dimension | AppLovin | This Platform | Gap |
|---|---|---|---|
| Model | Probabilistic + deterministic (iOS SKAN 4.0) | Last-touch deterministic + SKAN as weak signal | No probabilistic model |
| Attribution windows | Configurable per campaign | Fixed per-campaign SKAN config (`click_window_days: 7`) | No per-touch window flexibility |
| Event granularity | 50+ conversion-value buckets | 3 fixed events (`click/install/purchase`) with coarse thresholds | Very limited event vocabulary |
| Conversion-value encoding | Dynamic, advertiser-defined | Hard-coded `coarse_thresholds` in SKAN endpoint | No advertiser-defined value mapping |
| Retargeting pool | Real-time, device-level | `GET /api/audience/retarget` returns pool (currently 0 in dev) | No device-level granularity |
| Cohort analysis | Standard | `GET /api/audience/cohort` available | Parity on basic cohort; no LTV curves |

**Key gap:** The attribution model is last-touch only. AppLovin uses multi-touch probabilistic attribution for mobile web. For e-commerce and gaming verticals this is a significant measurement gap.
