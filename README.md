# cf-workers-api

[![CI](https://github.com/synthpop123/cf-workers-api/actions/workflows/ci.yml/badge.svg)](https://github.com/synthpop123/cf-workers-api/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Every backend behind [lkwplus.com](https://lkwplus.com) in **one Cloudflare Worker**, served at [api.lkwplus.com](https://api.lkwplus.com). Each service precomposes an upstream into a versioned JSON **snapshot** in KV, refreshed by write events or the scheduler rather than TTLs, so reads are one KV lookup and revalidations are `304`.

```mermaid
flowchart LR
  subgraph writers[Writers]
    CLI["tokens CLI<br/>(each machine)"]
    Collectors["quota collectors"]
  end
  subgraph upstreams[Upstreams, polled]
    Nintendo["Nintendo<br/>Parental Controls"]
    AirTrail["AirTrail"]
    Koito["Koito"]
    Letterboxd["Letterboxd RSS"]
    Wealthfolio["Wealthfolio (MCP)"]
    Ghostfolio["Ghostfolio"]
    Beszel["Beszel hub"]
    Whoop["WHOOP"]
  end
  subgraph worker[cf-workers-api]
    Router["router"]
    Scheduler["scheduler<br/>(2 cron triggers)"]
    Services["services/<br/>tokens · switch · flights · music · movies · memos · portfolio · now · homelab · whoop"]
  end
  CLI & Collectors -->|POST /tokens/…| Router
  Scheduler --> Services
  Router --> Services
  Services -->|history| D1[("D1<br/>tokens-usage · switch-play · whoop-health")]
  Services -->|snapshots| KV[("KV<br/>CACHE")]
  Services -->|artwork, backups| R2[("R2")]
  Nintendo & AirTrail & Koito & Letterboxd & Wealthfolio & Ghostfolio & Beszel & Whoop --> Services
  KV -->|"GET /&lt;service&gt;/site · /misc"| Site["lkwplus.com"]
  Router -->|"GET /whoop/api/… (key)"| Assistants["AI assistants"]
```

## Services

| Service | Source | Storage | Refreshed |
|---|---|---|---|
| [`tokens`](src/services/tokens) | [`tokens`](https://github.com/missuo/tokens) CLI submissions + subscription quota collectors | D1 `tokens-usage`, R2 `tokens-archive` | on submission / quota report |
| [`switch`](src/services/switch) | Nintendo Parental Controls (znma) API; eShop (HK price, US title) | D1 `switch-play`, R2 `imagebed` | daily sync, 09:00 Asia/Shanghai |
| [`flights`](src/services/flights) | self-hosted [AirTrail](https://github.com/johanohly/AirTrail) (map/tallies only, no log) | — | hourly |
| [`music`](src/services/music) | self-hosted [Koito](https://github.com/gabehf/Koito) | — | every 5 min |
| [`movies`](src/services/movies) | Letterboxd diary RSS | R2 `imagebed` (posters) | every 3 h |
| [`memos`](src/services/memos) | self-hosted Mastodon public statuses | R2 `imagebed` (photos, 640 & 1600w WebP) | every 5 min |
| [`portfolio`](src/services/portfolio) | self-hosted [Wealthfolio](https://github.com/wealthfolio/wealthfolio) (MCP, returns only) & [Ghostfolio](https://github.com/ghostfolio/ghostfolio) (profiles/closes); logo.dev | R2 `imagebed` (logos) | hourly at :05 |
| [`now`](src/services/now) | stored `music`, `movies`, `tokens`, `portfolio`, and `whoop` snapshots | — | every 5 min, right after `music` |
| [`homelab`](src/services/homelab) | self-hosted [Beszel](https://github.com/henrygd/beszel) hub (read-only user) | — | polled every 5 min; stored on health change or every 30 min |
| [`whoop`](src/services/whoop) | WHOOP developer API (OAuth): cycles, recoveries, sleeps, workouts, body measurements | D1 `whoop-health` | on webhook, within 5 min; polled every 30 min |

## API

Reads are public (`Access-Control-Allow-Origin: *`), serve `Cache-Control: no-cache` + strong `ETag` (`304` when unchanged), and support `HEAD`. Every view carries `schemaVersion`, validated strictly by consumers.

| Route | Returns |
|---|---|
| `GET /tokens/site` | AI token-usage dashboard view + reported subscription quotas |
| `GET /switch/site` | Switch stats, a year of daily play, catalog ranked by lifetime play |
| `GET /flights/site` | airports, merged routes, airline/aircraft tallies, totals |
| `GET /music/site` | Koito stats, dense year of daily plays, latest listens |
| `GET /movies/site` | latest diary entries with mirrored posters |
| `GET /memos/site` | latest memos with resolved media attachments |
| `GET /portfolio/site` | growth index and holdings by weight per account (returns only, no amounts), daily closes + benchmark |
| `GET /now/site` | `{listen, film, tokens, portfolio, health}` for the homepage Now section |
| `GET /homelab/site` | `{hosts: [{name, status, seenAt, cpu, memory, disk, load, bootedAt, cores, memoryBytes, arch, os, health, containers}]}` |
| `GET /whoop/site` | two weeks of recovery, strain and lengths of sleep by stage |
| `GET /misc` | `{"flights":…,"movies":…,"music":…,"portfolio":…,"switch":…,"whoop":…}` (each view or `null`) |
| `GET /health` | `{"ok", "services", "views"}`; `503` when a scheduled view is overdue, judged for Switch and WHOOP by the last successful sync (`syncedAt`) |

Writes require a bearer token:

| Route | Secret | Purpose |
|---|---|---|
| `POST /tokens/api/submit` | `TOKENS_API_TOKEN` | CLI submission (`TOKENS_API_URL=https://api.lkwplus.com/tokens`) |
| `GET /tokens/api/auth/token` | `TOKENS_API_TOKEN` | `tokens login --token` |
| `DELETE /tokens/api/settings/submitted-data` | `TOKENS_API_TOKEN` | wipe submitted token data, backups & the views showing it |
| `POST /tokens/quota/{codex,claude,opencode}` | `TOKENS_API_TOKEN` | subscription quota report |
| `POST /switch/sync` | `SWITCH_API_TOKEN` | trigger Switch sync now |
| `POST /whoop/connect` | `WHOOP_API_TOKEN` | a link that authorizes this Worker with WHOOP; it returns to `GET /whoop/callback` |
| `POST /whoop/webhook` | signed with `WHOOP_CLIENT_SECRET` | WHOOP's change events, queued for the next heartbeat |

The rest of the health data is private: these reads require `Authorization: Bearer <WHOOP_API_TOKEN>`, for the owner's own assistants. [`/whoop/openapi.json`](https://api.lkwplus.com/whoop/openapi.json) (public) describes them. All but `body` take `?start=&end=` (`YYYY-MM-DD`, both included; 30 days by default, 366 at most).

| Route | Returns |
|---|---|
| `GET /whoop/api/days` | recovery, sleep, strain and workouts joined by day |
| `GET /whoop/api/{cycles,recoveries,sleeps,workouts}` | WHOOP's full records |
| `GET /whoop/api/body` | height, weight and maximum heart rate, by the day they changed |

## Architecture

- **Services & snapshots**: each directory under [`src/services/`](src/services) default-exports a [`Service`](src/lib/service.ts) registered in [`src/services/index.ts`](src/services/index.ts). Snapshots ([`src/lib/snapshot.ts`](src/lib/snapshot.ts)) store JSON in KV under `<name>:site` with version/day/etag/changedAt metadata, skip writes when bytes and day are unchanged, serve an earlier day while recomposing in the background, and intentionally omit `caches.default` (cannot be event-invalidated).
- **Scheduler** ([`src/schedule.ts`](src/schedule.ts)): uses 2 of the account's 5 free-plan cron triggers — `*/5 * * * *` runs heartbeat cadences (`music` → `now`, `memos`, `homelab` every 5m; `flights` hourly; `portfolio` hourly at :05; `movies` every 3h; `whoop` checks its queue every 5m), and `0 1 * * *` runs the Switch sync on its own CPU/subrequest budget.
- **Artwork** ([`src/lib/images.ts`](src/lib/images.ts)): mirrors third-party images into public R2 (`imagebed`) as resized WebP under content-addressed keys (`immutable`). Mirror failures omit the image without failing composition.
- **Privacy by construction**: every public view is built field-by-field from a hand-narrowed upstream slice; private fields (device ids, account identity, PNRs, seats, serials, unlock codes, dollar amounts) never enter the public types, and upstream renames fail loudly rather than shifting contracts.

## Deployment & Development

Pushing to `main` deploys via Cloudflare Workers Builds (gated by `npm run check`). Three things stay outside Git deploy:

- **D1 migrations** (append-only, applied before pushing the code that needs them): `npx wrangler d1 migrations apply <tokens-usage|switch-play|whoop-health> --remote`.
- **Secrets**: declared under `secrets.required` in [`wrangler.jsonc`](wrangler.jsonc) (mirrored in `.dev.vars.example`); set in production with `npx wrangler secret put <NAME>`.
- **Tokens reporters**: per-machine setup and runbook in [docs/tokens-reporters.md](docs/tokens-reporters.md).

```sh
cp .dev.vars.example .dev.vars   # local secrets
npm run dev                      # wrangler dev (local D1/KV/R2)
npm run check                    # wrangler types + Biome + tsc + vitest (workerd)
npm run format                   # Biome format
```

```
src/         index.ts, schedule.ts, misc.ts, health.ts, services/, lib/
migrations/  append-only D1 SQL migrations (tokens/, switch/, whoop/)
scripts/     tokens quota collectors & systemd/LaunchAgent unit files
contract/    versions.json (read by lkwplus.com CI)
docs/        operational guides
test/        workerd integration & unit tests (every upstream mocked)
```

## Contributing & License

See [CONTRIBUTING.md](CONTRIBUTING.md). [MIT](LICENSE).
