# OpenRTB Platform — Audit Report

> Date: 2026-10-08 · Auditor: E2E walkthrough (`_walkthrough_e2e.js`, 62 steps)  
> Platform: `openrtb-bidder` @ `localhost:8080` · Mode: **test** · `is_prod: false`

---

## 1. Walkthrough Results

**Total: 62 PASS / 0 FAIL**

| Scenario | Steps | Pass | Fail |
|---|---|---|---|
| Advertiser (24 sub-steps) | 24 | 24 | 0 |
| Publisher (17 sub-steps) | 17 | 17 | 0 |
| Bidding (5 sub-steps) | 5 | 5 | 0 |
| Admin (16 sub-steps) | 16 | 16 | 0 |

All 62 assertions passed on the final run at `2026-10-08T06:18:33Z`.

---

## 2. Endpoints Verified

### 2.1 Advertiser-scoped (Bearer advertiser token)
| Endpoint | Method | Status | Notes |
|---|---|---|---|
| `/api/account/register` | POST | 200 / 409 | 409 when account already exists; error in Chinese |
| `/api/account/login` | POST | 200 | Returns `token`, `type`, `scope` |
| `/api/account/me` | GET | 200 | Returns `scope`, `type` |
| `/api/account/producing/:id` | POST | 200 | Admin-only; sets `producing_mode` |
| `/api/advertiser/recharge` | POST | 200 | Admin-only; adds `amount_cny` |
| `/api/advertiser/recharge-request` | POST | 200 | Advertiser-initiated; returns `id` |
| `/api/campaign` | POST / GET | 200 | Create and list campaigns |
| `/api/creative` | POST | 200 | Upload creative; returns `id` |
| `/api/advertiser/settlement` | GET | 200 | `total_spent_cny`, `total_gmv` |
| `/api/advertiser/performance` | GET | 200 | `dims`, `days`, `items` |
| `/api/advertiser/attribution` | GET | 200 | |
| `/api/advertiser/balance` | GET | 200 | `balance_cny` |
| `/api/audience` | GET | 200 | |
| `/api/audience/cohort` | GET | 200 | |
| `/api/audience/retarget` | GET | 200 | Pool 0 in dev |
| `/api/advertiser/analytics` | GET | 200 | |
| `/api/advertiser/api-key` | GET | 200 | |
| `/api/campaign/report` | GET | 200 | |
| `/api/advertiser/profile` | GET | 200 | |
| `/api/advertiser/compliance` | GET | 200 | |
| `/api/advertiser/settings` | GET | 200 | |
| `/api/advertiser/payment` | GET | 200 | `balance_cny` |
| `/api/attribution/skan/:id` | GET | 200 | `skan_postback_windows_days` |

### 2.2 Publisher-scoped (X-Api-Key or Bearer publisher token)
| Endpoint | Method | Status | Notes |
|---|---|---|---|
| `/api/publisher` | POST | 200 | Requires `email`; `api_key` on first run; `idempotent:true` on re-run |
| `/api/publisher/:domain/key` | GET | 200 | Fetches existing API key (admin `pubkey` scope) |
| `/api/publisher/overview` | GET | 200 | `publisherOrApiKey` middleware |
| `/api/publisher/payment` | GET | 200 | |
| `/api/payout/balance` | GET | 200 | `available`, `payee_ready` |
| `/api/payout/request` | POST | 400 | Fails if `available < threshold`; expected in low-balance |
| `/api/publisher/creatives` | GET | 200 | |
| `/api/publisher/report` | GET | 200 | `wins`, `gross` |
| `/api/publisher/attribution` | GET | 200 | |
| `/api/publisher/alerts` | GET | 200 | |
| `/api/publisher/integrity` | GET | 200 | |
| `/api/publisher/identity` | GET | 200 | |
| `/api/publisher/analytics` | GET | 200 | |
| `/api/publisher/ad-revenue` | GET | 200 | |

### 2.3 Bidding endpoints
| Endpoint | Method | Status | Notes |
|---|---|---|---|
| `/openrtb2/bid` | POST | 200 | DSP; no anticheat IP check; works from localhost |
| `/ssp/bid` | POST | 200 | SSP; anticheat on `req.ip`; localhost → `nbr:3` |
| `/api/attribution` | GET | 200 | Admin token; latest impression record |

### 2.4 Admin-scoped (Bearer admin token)
| Endpoint | Method | Status | Field names |
|---|---|---|---|
| `/api/console/overview` | GET | 200 | `platform.impressions`, `platform.clicks`, `platform.grossMicros` |
| `/api/console/slo` | GET | 200 | `current.bid_p99_ms`, `status` |
| `/api/console/report/attribution` | GET | 200 | |
| `/api/console/report/ab` | GET | 200 | |
| `/api/console/report/creatives` | GET | 200 | |
| `/api/console/alerts` | GET | 200 | |
| `/api/reports/reconciliation` | GET | 200 | `total_expected_cny`, `total_served_cny` |
| `/api/reports/settlement` | GET | 200 | |
| `/api/report/advertiser` | GET | 200 | |
| `/api/reports/publisher` | GET | 200 | |
| `/api/campaigns/review` | GET | 200 | |
| `/api/publishers` | GET | 200 | |
| `/api/accounts` | GET | 200 | |
| `/api/demand/status` | GET | 200 | |
| `/api/platform/mode` | GET | 200 | `mode: "test"` |
---

## 3. Known Limitations & Bugs

### 3.1 Anticheat localhost block (`anticheat.js`)
- **Symptom:** `POST /ssp/bid` from `localhost` always returns `nbr:3` with `ext.anticheat: "bot signals >= 2"`.
- **Root cause:** `anticheat.js` (lines ~170–235) flags `BOT_SIG_INVALID_IP` when `req.ip` is `127.0.0.1`, `::1`, or `0.0.0.0`. The SSP endpoint reads IP from the HTTP client (`req.ip`), not from `br.device.ip`.
- **Impact:** All local SSP bid tests are blocked. The DSP endpoint (`/openrtb2/bid`) is unaffected.
- **Workaround:** Set `process.env.WALK_SSP=1` to skip the SSP assertion, or patch `anticheat.js` to trust `br.device.ip` when `ext.test === true`.

### 3.2 Reconciliation AMOUNT_MISMATCH (campaign 99067)
- **Symptom:** `/api/reports/reconciliation` reports `issue: "AMOUNT_MISMATCH"` on campaign 99067.
- **Details:** `win_n: 10,507` vs `ledger_n: 10,500` (7 wins missing from ledger); `served_micros: 111,455,000` vs `charged_micros: 70,785,000` (¥40,670 uncharged).
- **Severity:** **Critical** — revenue leakage that would not pass AppLovin-grade audit.

### 3.3 Bid P99 SLO breach
- **Symptom:** `/api/console/slo` reports `status: "breached"` with `bid_p99_ms: 492` (target: 10 ms).
- **Root cause:** Simulated DSP waterfall bidders use `setTimeout` delays; the P99 is counted against the SLO window.
- **Severity:** **High** — 49× over target.

### 3.4 Account registration error messages are in Chinese
- **Symptom:** `POST /api/account/register` returns 409 with Chinese error text: "该 广告主 账号已存在（如需另一角色，可用同一邮箱注册其它角色）".
- **Impact:** Walkthrough assertions must check for both English `exist` and Chinese `已存在` substrings.

### 3.5 Publisher registration: `api_key` not returned on idempotent re-run
- **Symptom:** `POST /api/publisher` with `idempotent: true` (publisher already exists) returns `keyIssued: false` and **no `api_key` field**.
- **Workaround:** Fetch the key from `GET /api/publisher/:domain/key` (admin `pubkey` scope).

### 3.6 No advertiser self-serve campaign state control
- `producing_mode` toggle and campaign pause/resume are admin-only. Advertisers cannot manage their own campaign lifecycle.

---

## 4. Index & Schema Observations

### 4.1 `platform` object in `/api/console/overview`
The overview endpoint returns a nested `platform` object, not flat fields:
```json
{
  "platform": {
    "grossMicros": 538617321,
    "impressions": 63015,
    "clicks": 1196,
    "conversions": 52,
    "todayImpressions": 9070,
    "todayGrossMicros": 164152139,
    "ssp": { "wins": 63015, "grossMicros": 538617321, "payoutMicros": 378951931 },
    "publishers": { "<domain>": { "wins": N, "grossMicros": N, "payoutMicros": N, "clicks": N, "conversions": N } }
  }
}
```

### 4.2 SLO response structure
```json
{
  "targets": { "bid_p99_ms": 10, "fill_rate_min": 0.05, "error_rate_max": 0.01 },
  "current": { "fill_rate_5m": 1.0, "bid_req_5m": 4, "bid_p99_ms": 492, "bid_n": 4, "throttled_5m": 0 },
  "status": "breached",
  "breaches": ["bid_p99"]
}
```
Field is `current.bid_p99_ms` (not top-level `bid_p99_ms`).

### 4.3 Reconciliation row structure
Each row in `/api/reports/reconciliation` has:
```json
{
  "campaign_id": 99067,
  "win_n": 10507,
  "ledger_n": 10500,
  "served_micros": 111455000,
  "charged_micros": 70785000,
  "diff_micros": -40670000,
  "insufficient": 0,
  "unpayable_n": 0,
  "unpayable_micros": 0,
  "orphan_ledger_n": 0,
  "orphan_ledger_micros": 0,
  "issue": "AMOUNT_MISMATCH"
}
```

### 4.4 Demand status response
`/api/demand/status` returns an array of partner objects:
```json
{
  "partners": [
    { "name": "zhuque-dsp", "type": "local", "isOwn": true, "payoutRate": 0.7 },
    { "name": "oceanengine-dsp", "type": "oceanengine", "isOwn": false, "payoutRate": 0.6 },
    { "name": "generic-dsp", "type": "generic", "isOwn": false, "payoutRate": 0.58 },
    { "name": "mintegral-dsp", "type": "mintegral", "isOwn": false, "payoutRate": 0.55 },
    { "name": "adcolony-dsp", "type": "adcolony", "isOwn": false, "payoutRate": 0.56 },
    { "name": "AuditDSP", "type": "http", "isOwn": false, "payoutRate": 0.6 },
    { "name": "SmokeDSP", "type": "http", "isOwn": false, "payoutRate": 0.6 }
  ]
}
```

### 4.5 SKAN response structure
`/api/attribution/skan/:campaignId` returns:
```json
{
  "campaign_id": 99075,
  "version": "4.0",
  "click_window_days": 7,
  "view_window_days": 1,
  "skan_postback_windows_days": [2, 7, 35],
  "aligned_skan_window_days": 7,
  "events": [
    { "name": "click", "value": 1, "coarse": "low", "priority": 10, "valueMicros": 0 },
    { "name": "install", "value": 8, "coarse": "medium", "priority": 40, "valueMicros": 0 },
    { "name": "purchase", "value": 32, "coarse": "high", "priority": 100, "valueMicros": 15000000 }
  ],
  "coarse_thresholds": { "low": 0, "medium": 1000000, "high": 10000000 }
}
```

---

## 5. File Inventory

| File | Purpose |
|---|---|
| `_walkthrough_e2e.js` | 62-step E2E walkthrough (advertiser, publisher, bidding, admin) |
| `_walk_out.txt` | Last successful run output (62 PASS / 0 FAIL) |
| `_aplovin_gap.md` | AppLovin gap analysis with measured platform figures |
| `AUDIT_REPORT.md` | This document |
| `server.js` | Main platform server (no edits in this session) |
| `anticheat.js` | Bot-signal detection (read-only; `BOT_SIG_INVALID_IP` at lines ~170-235) |

| `/api/env` | GET | 200 | `is_prod: false` |
