# CODE_AUDIT.md - AppLink Code Audit

Date: 2026-10-12

---

## Summary

| Area | Status | Priority |
|------|--------|----------|
| identity_graph.js dual-role | Missing | P0 |
| AI attribution model | Partial (27 generic features) | P2 |
| MVP sandbox | Not started | P1 |
| Dual-role settlement backend | Missing | P1 |
| Market data verification | Annotated (pending validation) | P3 |

---

## P0: identity_graph.js

BP.md Sections 6, 8, 12 promise dual-role linking (advertiser_id <-> publisher_id). Codebase only has device-level union-find.

Required: Add linkEntities(advertiserId, publisherId, verificationToken) function.

## P2: AI Features

ml/feature_store.js has 27 generic features, no AI-specific interaction features.

Required: Add session_turn_count, task_completion_depth, content_generation_engagement.

## P1: MVP Sandbox

/ai-mvp-sandbox/ does not exist. Required: frontend directory + 5 backend API endpoints.

## P1: Dual-Role Settlement

No server.js found. Required: POST /settle/dual-role webhook + HMAC validation.

## P3: Market Data

AI developer count (800k) needs third-party validation.

---

*Methodology: Ponytail - minimal viable additions only*
