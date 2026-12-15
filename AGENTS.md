# Agent notes

## Deploy, migrations & verification

- **Git-driven deploys**: pushing to `main` deploys to production via Cloudflare Workers Builds (gated by `npm run check`). Never run `npx wrangler deploy` manually (`--dry-run` is fine).
- **Verify**: `npm run check` (`wrangler types` + Biome + `tsc -p test` + `vitest run` in `workerd`). `npm run format` fixes formatting. Keep `.github/workflows/ci.yml` in step when `check` changes.
- **D1 migrations are append-only and manual**: after adding one, run `npx wrangler d1 migrations apply <tokens-usage|switch-play> --remote`. Never rename or collapse old files (both DBs have destructive `*_rebuild.sql` in history).
- **Cron trigger quota**: account-wide free-plan cap is 5 triggers (3 held by other Workers). Stay within 2 triggers in `wrangler.jsonc`; add new pollers as cadences on the existing heartbeat in `src/schedule.ts`.
- **Cross-repo `/site` contract**: `SITE_VERSION` (`contract/versions.json`) is validated strictly by `lkwplus.com`. On any shape change, **ship this Worker first**, then refresh the homepage decoder and fixture from the live endpoint. Update `lkwplus.com/api` (`homepage/src/pages/api.astro`) and `README.md` when routes or semantics change.
- **Commits**: Conventional Commits (`type(scope): summary`), explaining *why* in the body.

## Domain invariants (beyond automated checks)

- **Narrow every upstream field-by-field**: build public bodies from hand-narrowed slices (`lib/narrow.ts`) so upstream renames fail loudly (composition error or `400`) and private fields (device ids, account identity, PNRs, seats, serials, unlock codes, money amounts) are dropped structurally. Pin redaction in tests.
- **Empty is not unread**: an upstream list where no row fits is a changed shape and must throw (`narrowRows`); only a list that arrives empty is empty.
- **Never key plain objects by request or upstream input**: use `Map`, or `Object.create(null)` where serializing to JSON (prevents `constructor`/`toString`/`__proto__` bugs).
- **KV write budget**: 1,000 writes/day account-wide on free plan. Keep `store` skip-on-unchanged-bytes intact; pass `known` (`linkedKeys`) to `lib/images.ts` to avoid redundant R2 lookups. Failed image mirrors omit the image and never fail composition or sync.
- **Set-based D1 writes**: pass changed rows as JSON parameters expanded with `json_each` in one atomic batch (50-query free-plan cap per invocation).
- **Calendar day**: every view composes as of today in `Asia/Shanghai` (`TIME_ZONE` in `lib/http.ts`).
- **Service notes**: read `src/services/<name>/AGENTS.md` (when present) before editing `tokens`, `portfolio`, `switch`, `homelab`, or `flights`/`music`/`movies`.
