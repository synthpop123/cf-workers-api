# switch

- **Parental Controls (znma) API limits**: `PCTL_SESSION_TOKEN` is Parental Controls-only (not NSO); no f-token/imink signing; bump app version in `moon/config.ts` on `update_required`. Only 4 routes exist (no monthly summary); `firstPlayDate` exists only on `whitelistedApplicationList`.
- **Playtime is `daily_games`**, never `daily_summaries.playing_time` (which includes HOME/eShop/settings).
- **Rolling window**: sync upserts and never deletes (D1 is the only history beyond Nintendo's window); recompute `games` aggregates from `daily_games`, never increment. Strip `unlockCode`/`synchronizedUnlockCode` before storing `raw`.
- **Health is the last `ok` row of `sync_runs`**, not the snapshot's day: any read past midnight recomposes the view from D1, sync or no sync.
- **Storefront**: HK for HKD price, US for canonical title (znma ignores language headers). Retry misses monthly (max 12/sync), COALESCE updates, never fail sync on store/FX/image errors.
