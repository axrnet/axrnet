# AXRNET 0.9.7 — Verification and Release Status

AXRNET 0.9.7 is a pre-1.0 compatibility and maintenance release. It consolidates the current framework packages, rendering adapters, CLI generator, documentation and release verification. It is not a stable 1.0 release declaration.

## Included surface

- Full-stack TypeScript monorepo containing 33 official @axrnet packages plus create-axrnet.
- Core lifecycle, dependency injection, request scopes, plugin lifecycle, Fetch HTTP interfaces and Node adapter.
- File-based App Router, API routes, nested layout discovery, loading/error/not-found conventions and metadata handling.
- Optional React SSR and hydration, same-origin client navigation, prefetch, and opt-in injected streaming SSR.
- Vue and Svelte injected-runtime SSR/hydration adapters.
- Vite development/build orchestration, static site generation and file-backed ISR foundation.
- PostgreSQL and MySQL-compatible SQL adapters, query builder, migrations, repository ORM and basic relation loading.
- SQL/Redis session adapters, one-time account tokens, PBKDF2 and injected Argon2id contract, permissions, TOTP and recovery primitives.
- Redis cache/rate-limit/scheduler/PubSub adapters, durable SQL queue, worker supervisor and WebSocket Gateway.
- Filesystem and injected S3-compatible storage, Nodemailer adapter, notifications, image transformation foundation, SEO, OpenAPI, i18n, views, metrics and health endpoints.
- UI tokens/primitives, AXRNET Studio prototype, CLI generator and website starter template.
- Integration-test harnesses, Playwright E2E tests and package release checks.

## What 0.9.7 does not mean

- It does not mean Next.js parity. React Server Components/RSC and the Flight protocol are not implemented.
- React streaming SSR is optional and requires a compatible injected React DOM server implementation. The existence of streaming contract tests does not certify every production streaming, backpressure or disconnect scenario.
- The MySQL-compatible adapter was tested against MariaDB 10.11.19. A separate Oracle MySQL 8.x server validation is not claimed.
- PostgreSQL 19 and MariaDB 10.11.19 integration/resilience tests passed, but this does not certify every database version or production topology.
- It does not certify live Redis, SMTP, S3/MinIO, Sharp or native Argon2id production integrations.
- It does not certify complete cross-browser behavior, all operating systems, production performance or load capacity.
- It does not include an independent security audit, production threat-model sign-off or backup/restore certification.
- It does not make the dashboard production-ready. It remains an in-memory prototype.
- It does not represent a public npm release. All 34 packages were published only to a local Verdaccio registry.

## v0.9.7 verification results

Updated verification snapshot: 2026-12-31.

The results below were observed in the Windows authoring environment.
They describe the current source tree after the Redis lifecycle fixes,
Vue/Svelte peer dependency corrections, MetricsRegistry cardinality
hardening, release metadata updates and CI configuration changes.

### Automated test suites

- Frozen pnpm lockfile installation: passed with no lockfile changes.
- Workspace build: passed.
- UI and JavaScript syntax checks: passed.
- Node core and contract tests: 219/219 passed.
- PostgreSQL and MariaDB integration/resilience tests: 6/6 passed.
- Vite/React runtime integration tests: 2/2 passed.
- Playwright Chromium E2E tests: 7/7 passed.
- Project structure verification: passed; 33 official @axrnet packages
  plus create-axrnet, version 0.9.7.

The database integration run used PostgreSQL 19.0 and MariaDB 10.11.19.
The automated resilience tests covered deadlock handling, pool lifecycle,
connection replacement and concurrent operations. Those tests explicitly
do not simulate a complete database service or network outage.

### Package and manifest verification

- All 34 publishable package manifests are version 0.9.7.
- All 34 manifests include repository, homepage, bugs, author and keywords.
- Repository metadata points to the AXRNET GitHub repository.
- Each package declares its own repository directory.
- All package entrypoints and published files passed release verification.
- Internal workspace dependencies are rewritten by pnpm publish.
- npm pack dry-run succeeded for all 34 public packages.

The npm pack dry-run is not a substitute for regenerating and auditing
the actual release tarballs after the latest source and manifest changes.

### Browser and CI configuration

- The browser job no longer repeats the full integration test suite.
- Playwright uses its managed Chromium browser in CI and the configured
  Chrome channel in the local Windows environment.
- Local Playwright E2E passed 7/7.
- The GitHub Actions workflow has not yet been executed against the
  public repository.
- Local Docker Compose validation was not completed because Docker
  was unavailable in the Windows authoring environment.

### Current-source tarball and generated-consumer verification

Updated verification snapshot: 2026-12-31.

All 34 actual package tarballs were regenerated from the current source
after the package metadata and MetricsRegistry changes.

#### Archive audit

- 34/34 package archives generated successfully.
- All archives contain version 0.9.7.
- SHA-256 checksums were generated and verified.
- No unresolved workspace, link or file dependencies were found.
- Package entrypoints and published paths were verified.
- 32/32 library ESM imports passed.
- All 34 tarballs were installed in an independent offline consumer.
- All 34 package README and LICENSE files matched their source files
  byte-for-byte: 68/68 comparisons passed.
- The inspected archive contained 279 package files.
- The release archive SHA-256 was:
  495C8AB14C05A1D8A748A5DA36875A4E7A3F471F9B9D789FE4D57BBD7F7C17E5

#### Independent generated application

A fresh application was generated using the installed create-axrnet
0.9.7 package.

Its AXRNET dependencies were installed from the regenerated local
tarballs, while external dependencies were installed through npm.

- 82 dependencies installed successfully.
- Installed AXRNET packages resolved to version 0.9.7.
- TypeScript NodeNext strict typecheck passed.
- Production build passed.
- Static prerender generated 4 pages with 0 skipped.
- Production SSR returned valid HTML without Vite development assets.
- Home, About, two blog routes, API health, robots.txt, sitemap.xml,
  favicon.ico and axrnet-logo.svg returned HTTP 200.
- Hashed production JavaScript, CSS and Font Awesome assets returned HTTP 200.
- API health returned valid JSON with status "ok" and framework "AXRNET".
- HEAD request for favicon returned HTTP 200.
- An unknown route correctly returned HTTP 404.
- The production server was stopped after the test.

The generated starter references optional IRANSansWeb font files.
Those licensed font files were not included in the test fixture, so
Vite reported unresolved-at-build-time font references. This did not
prevent the production build or runtime tests from passing.

The runtime test confirmed application behavior on the Windows
authoring machine. It does not certify production network exposure,
deployment security, cross-platform support or production capacity.
### Publication status

- No public npm publication has been performed.
- The npm publishing workflow remains intentionally disabled.
- The local Git repository has been initialized, but the first public
  source commit and GitHub Actions execution are still pending.
- Public release approval remains withheld.

## Outstanding documentation and publication gates

The current-source tarballs, archive audit, README/LICENSE parity,
independent consumer installation, TypeScript validation, production
build, prerender and production runtime checks have passed.

Before publishing v0.9.7 to public npm:

1. Complete the final public-source pre-commit security and file review.
2. Push the approved source tree to the intended GitHub repository.
3. Run and review the actual GitHub Actions workflows.
4. Complete final security, dependency and operational review.
5. Verify public repository and website metadata.
6. Obtain explicit maintainer sign-off before enabling npm publication.

The npm publishing workflow remains intentionally disabled.

Do not interpret successful local tests as proof of production readiness,
independent security certification, cross-platform compatibility or
public npm publication.
## Local validation commands

Run these from the AXRNET workspace root:

- pnpm install
- pnpm release:check
- pnpm test:e2e
- node scripts/verify-project.mjs

Optional services and environment-specific tests must use their documented service URLs and isolated test data. Never treat a skipped integration test as a pass.

## Maintainer sign-off

AXRNET 0.9.7 has substantial automated and local consumer verification, but public publication and production readiness remain separate decisions. A maintainer should approve the regenerated package archives, public-registry consumer smoke test, security review, deployment evidence and final release artifacts before publishing or declaring a stable 1.0 release.
