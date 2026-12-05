# portfolio

- **Returns, never amounts**: never ship dollar totals, share quantities, or individual trades (`cost` per share without quantity is fine; `falls`/`growth`/`best` are pre-computed server-side because `MIN_CAPITAL` and weekly thinning cannot be reconstructed from ratios).
- **Cash**: USD (`CASH_CURRENCY`) only in cash rows and weights; non-USD broker dust stays in total value only.
- **Ledger is split-adjusted**: pre-split trades are entered at post-split price/qty (Yahoo rewrites split history).
- **US market sessions**, not Shanghai days (`toSessions` folds post-midnight Shanghai into the active session; holiday calendars unmodelled). Keep money-movement days and their prior axis day unthinned so deposits/withdrawals never net into weekly steps.
- **Logo URLs carry `LOGO_DEV_TOKEN`**: `lib/images.ts` logs failed mirrors by key, never source URL. Delete the R2 object to refresh a logo.
