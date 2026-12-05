# Contributing

This is a personal API wired to one person's accounts and self-hosted apps, but bug reports and fixes are welcome.

## Workflow

```sh
npm install
cp .dev.vars.example .dev.vars
npm run check      # wrangler types, Biome format + lint, tsc, vitest (workerd)
```

`npm run check` is the deploy gate (mirrored across parallel jobs in `.github/workflows/ci.yml`). Run `npm run format` to fix formatting.

## Commits

Follow [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`, where scope is a service (`tokens`, `switch`, `flights`, …) or shared module (`router`, `snapshot`, `schedule`), explaining *why* in the body. Bump `SITE_VERSION` and `contract/versions.json` on any view shape change.

## Conventions

- **Service boundaries & snapshots**: routes/KV keys live under `/<name>/…` and `<name>:…`; serve views via `lib/snapshot.ts`, outbound requests via `lib/http.ts` (`test/services.spec.ts` and `test/invariants.spec.ts` enforce these).
- **Narrow upstreams by hand**: build public bodies field-by-field from typed slices and pin redaction in tests.
- **No plain-object lookup on untrusted keys**: use `Map` or `Object.create(null)`.
- **D1 migrations are append-only**; tests run in `workerd` with mocked upstream `fetch`.

See [AGENTS.md](AGENTS.md) for deployment and domain invariants.
