# Repository structure

- `packages/` — the 34 public workspace packages (33 `@axrnet/*` packages plus `create-axrnet`).
- `scripts/` — workspace verification, release checks, audit utility and manual database smoke tests.
- `tests/` — unit, integration and Playwright E2E tests.
- `examples/` — runnable examples and the admin dashboard prototype.
- `templates/` — generated production server and test templates used by the starter tooling.
- `docs/` — architecture RFCs, testing guides, design-system notes, feature matrix and release status.
- `.github/workflows/` — continuous integration workflows.

Generated `dist/` output and `node_modules/` are intentionally excluded from source control. Run `pnpm install` and `pnpm build` to recreate generated package output.

Local secrets and registry configuration, including `.env.integration`, `.npmrc` and Verdaccio configuration, must remain outside the public repository.
