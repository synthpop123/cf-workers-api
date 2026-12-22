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

[AGENTS.md](AGENTS.md) holds the invariants the tests can't check, with their reasons: narrowing upstreams, untrusted keys, migrations and the free-plan budgets. The ones they can are in `test/invariants.spec.ts` and `test/services.spec.ts`. Tests run in `workerd` with every upstream mocked, so they need no credentials.
