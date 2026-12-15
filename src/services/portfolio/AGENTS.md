# portfolio

- **Returns, never amounts**: never ship dollar totals, share quantities, or individual trades (`cost` per share without quantity is fine; `falls`/`growth`/`best` are pre-computed server-side because `MIN_CAPITAL` and weekly thinning cannot be reconstructed from ratios).
- **Cash**: USD (`CASH_CURRENCY`) only in cash rows and weights; non-USD broker dust stays in total value only.
- **Ledger is split-adjusted**: pre-split trades are entered at post-split price/qty (Yahoo rewrites split history).
- **US market sessions**, not Shanghai days (`toSessions` folds post-midnight Shanghai *values* into the active session, never later *money*: a closed session's return must not move with the clock; holiday calendars unmodelled). Keep money-movement days and their prior axis day unthinned so deposits/withdrawals never net into weekly steps.
- **Logo URLs carry `LOGO_DEV_TOKEN`**: `lib/images.ts` logs failed mirrors by key, never source URL. To refresh a logo, raise its entry in `REVISIONS` (`logos.ts`); deleting the R2 object does nothing, since the stored body still links the key and browsers hold it as immutable.
