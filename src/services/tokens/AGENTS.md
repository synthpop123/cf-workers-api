# tokens

- **Quota plans live in D1 (`quota_plans`), one row per provider, not KV**: legs use independent credentials and must fail independently; KV would burn ~190 writes/day of the 1,000 free-plan budget. `capturedAt` is server-clock per plan.
- **Claude cloud session credits** are an expiring allowance (`expiresAt`, renamed from Anthropic's `resets_at`), not a refilling window.
- **Composition queries stay bounded by `u.date <= today`** (Asia/Shanghai), even though submissions may carry dates up to 2 days ahead.
- **A missing count is an error, never zero** (`payload.ts`): under a full-coverage manifest an empty day deletes history, so only an explicit `clients: []` with zero totals may be one.
- **Every write to `TOKENS_ARCHIVE` goes through `archive()`** (`backup.ts`), which takes the object back when a wipe landed meanwhile.
- **Single public read endpoint (`/tokens/site`) is intentional**: do not add general filter/query endpoints without an existing caller; ad-hoc queries use `wrangler d1 execute`.
- **Host ops & collectors**: see `docs/tokens-reporters.md` (systemd/LaunchAgent restarts, single-device Cursor rule, 3h Cursor sync timer, Claude OAuth refresh rotation in `scripts/tokens/report-claude-quota.py`).
