# Agent notes

The Cloudflare Worker behind lkwplus.com, whose source is the sibling checkout `../homepage`.

## Checks & deploy

- `npm run check` is the whole gate: Workers Builds runs it on every push to `main`, then deploys. Run it before pushing. `npm run format` fixes formatting.
- Deploy by pushing, not with `wrangler deploy`, which would ship the working tree past that gate (`--dry-run` is fine).
- `.github/workflows/ci.yml` lists the steps of `check` one by one to run them in parallel, so a new step has to be added there too.
- **D1 migrations are not part of a deploy.** Apply one before pushing code that needs it: `npx wrangler d1 migrations apply <tokens-usage|switch-play|whoop-health> --remote`. This writes to production data that can't be regenerated, so read the SQL first. Applied files are matched by name: add a new one rather than renaming or collapsing old ones, since a renamed file runs again and some of them drop tables.
- **`/site` contract**: the homepage accepts exactly one `SITE_VERSION` per view. On a shape change, bump it, push this Worker first, then update the homepage's decoder and fixture from the live endpoint.
- When routes or their meaning change, update `README.md` and `../homepage/src/pages/api.astro`; no check covers the write routes.
- Commits are Conventional Commits (`type(scope): summary`), with the reason in the body.

## Free-plan budgets

These are account-wide, so this repo can't show how much is left.

- **Cron triggers**: 5, of which other Workers hold 3 and this one 2. A new poller is a cadence on the heartbeat in `src/schedule.ts`, not a trigger.
- **KV**: 1,000 writes a day. That is why `store` skips unchanged bytes; a poller whose payload carries a volatile metric defeats it.
- **D1**: 50 queries per invocation. Send changed rows as one JSON parameter expanded with `json_each`, in one atomic batch.

## Invariants

- **Narrow upstreams field by field** (`lib/narrow.ts`). Spreading an upstream object would publish whatever it adds next, and private fields (device ids, account identity, PNRs, seats, serials, unlock codes, money amounts) are kept out only by never being copied. Pin redaction in tests.
- **Empty is not unread**: when an upstream list has rows and none fits, its shape changed, so throw (`narrowRows`). Storing the empty result would replace the last good snapshot while `/health` stays green.
- **Untrusted keys** (from a request or an upstream) go in a `Map`, or an `Object.create(null)` when serialized to JSON. On a plain object, `constructor` or `__proto__` finds something that isn't data.
- **Images are optional**: a failed mirror omits the image and never fails a composition or sync.
- **Days are Asia/Shanghai** (`TIME_ZONE` in `lib/http.ts`), while the runtime's clock is UTC. Portfolio returns are the exception: they follow US market sessions.

Some services keep an `AGENTS.md` beside their code with upstream quirks and privacy rules; read it before editing there. For anything in `scripts/tokens/`, read `docs/tokens-reporters.md`, since those files run on other machines and a push doesn't update them.
