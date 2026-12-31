# Changelog

## 0.9.7 - 2026-12-17 (security review update 2026-12-23)

- Added the AXRNET favicon to generated starter projects.
- Published the binary favicon asset inside the CLI package.
- Added icon metadata and binary asset regression assertions.
- Hardened Redis rate-limit expiry repair, fail-closed in-memory rate-limit capacity, session-bound CSRF, CORS validation and cookie serialization.
- Hardened filesystem storage metadata parsing and symlink checks, including dangling links; documented the remaining local filesystem race boundary.
- Restricted React navigation caching to explicit positive max-age policies and fixed Vary-sensitive reuse and redirect handling.
- Hardened the admin demo against untrusted percentage values and spreadsheet formula injection; the unauthenticated demo now binds to loopback only.
- Corrected static audit false positives for generated package entrypoints, inherited TypeScript strict settings, centralized tests and Redis' Lua eval API.
- Added security regression tests, package license files, a coordinated security policy document and the 2026-12-23 review report.

## 0.9.6 - 2026-12-17

- Fixed the generated dynamic blog route by adding generateStaticParams().
- Added CLI scaffold regression assertions for generated blog parameters.
- Updated package versions, internal dependency ranges and runtime metadata.

## 0.9.5 - 2026-12-15

- Corrected the React hydration API return type to expose a typed root handle.
- Added an explicit promise type to the generated production server shutdown flow.
- Corrected generated starter dependency ranges and runtime version metadata for this release.

## 0.9.4 - 2026-12-11

- Fixed the browser-entry compatibility regression test for TypeScript 7. The test now uses Vite 6's `transformWithEsbuild` to compile the TSX entry for the project's ES2020 browser target, so unsupported top-level await is rejected by the same transform pipeline used by Vite.
- Kept the runtime browser entry free of top-level await and added a regression check using Vite 6 `transformWithEsbuild` with `target: es2020`. This avoids relying on the TypeScript 7 legacy compiler AST enum, which is not exposed by the installed compiler package.
- Aligned all public package manifests, CLI templates, examples, verification scripts and release documentation to `0.9.4`.
- This is a test and release-metadata patch; it does not claim new runtime capabilities or external production integrations.

## 0.9.3 - 2026-12-11

- Fixed the React browser entry for Vite production targets that do not support top-level await by moving hydration into an async bootstrap function.
- Added an AST-based regression test that rejects top-level await in the browser entry.
- Updated the real Vite production integration test to validate the 0.9.3 client manifest and Node SSR output.
- Aligned all package manifests, CLI output, examples, verification scripts and release documentation to `0.9.3`.

- Fixed root workspace resolution for the `@axrnet/ssr` package subpath export tests by declaring the package as a direct root development dependency.
- Added explicit pnpm 12 `allowBuilds` approvals for `esbuild` and optional native `argon2` only; all other dependency build scripts remain blocked by default.
- Aligned all package manifests, CLI output, examples, verification scripts and release documentation to `0.9.3`.

## 0.9.1 - 2026-12-11

- Fixed monorepo installation: internal `@axrnet/*` package references now use `workspace:*` so pnpm links local workspace packages instead of attempting to fetch unpublished packages from npm.
- Updated release verification to validate workspace protocol references and leave version rewriting to `pnpm publish`.
- Added the missing `.env.integration.example` file required by project verification and documented live-service test endpoints.
- Updated the public release workflow and project manifests to `0.9.1`.
- Updated the project generator template to depend on published AXRNET `0.9.1` packages.


## 0.9.0 — 2026-12-11 — Final planned development milestone and release hardening

- Added a Node WebSocket Gateway with origin and authentication hooks, subscription authorization hooks, frame/message limits, heartbeat, backpressure handling, pending-upgrade limits, Redis subscription cleanup and graceful close behavior.
- Added bounded-concurrency SQL Queue Worker supervision, graceful draining, lease heartbeat and at-least-once delivery documentation.
- Added Prometheus exposition for counters, gauges and histograms plus an optional protected metrics endpoint.
- Added RFC 6238 TOTP, hashed single-use recovery codes, Redis session storage, purpose-bound one-time account tokens and an injected Argon2id password-hasher adapter contract.
- Added optional Vue and Svelte SSR/hydration runtime adapters.
- Expanded the generated starter with loading/not-found/error pages, environment template, Dockerfile and Compose example; fixed template README escaping and preserved secure secret defaults.
- Added live PostgreSQL/MySQL/Redis/SMTP integration harness, Playwright browser E2E harness, local integration Compose services and release/publish workflows.
- Added package-manifest verification and npm pack dry-run checks for all public packages.
- Clarified production semantics and remaining verification gates: no RSC/Flight protocol, no exactly-once queues, no npm publication or independent production security certification is claimed.
- Final authoring verification: 134/134 Node tests passed, all 28 TypeScript package configs compiled with TypeScript 5.8.3, release manifests passed and npm pack dry-runs succeeded for 34 packages. Four opt-in live-service tests skipped because external service URLs were not configured.


## 0.8.0 — 2026-12-11 — Client experience, Server Actions, SEO and images

- Added same-origin client navigation, intent prefetch, bounded HTML cache, browser history handling and route re-hydration.
- Added action-bound short-lived HMAC tokens, POST-only Server Action endpoint, origin and Fetch Metadata checks, body limits and browser client helper.
- Expanded React metadata rendering for canonical URLs, hreflang, Open Graph, Twitter, icons, robots, verification and JSON-LD.
- Added `@axrnet/seo` sitemap, robots.txt and JSON-LD utilities.
- Added `@axrnet/images` image URL generation, local public-file loading with path/symlink containment, allow-listed remote source policy, transformation endpoint and optional Sharp adapter.
- Improved `create-axrnet` starter with SEO routes, Server Action wiring and a commented optional action secret.
- Added Vite development loading of server-only action registries when an operator configures a valid secret.
- Added CLI `.env` loading for dev, build, prerender and start commands.
- Added release validation for the new server and browser action modules and generated starter files.

## 0.7.0 — 2026-12-11 — Durable backend adapters and ORM relations

- Added PostgreSQL/MySQL `DatabaseSessionStore`, session identifier rotation and expired-session cleanup.
- Added portable PBKDF2-HMAC-SHA-256 `PasswordHasher` implementation with a configurable work factor and injectable hasher contract.
- Added Redis-backed JSON cache with TTL and prefix-scoped SCAN deletion.
- Added SQL durable queue for PostgreSQL/MySQL 8+ with SKIP LOCKED reservation, fenced leases, lease extension, retries and dead-letter records.
- Added ORM eager loading for belongsTo, hasOne, hasMany and belongsToMany relations, plus model lifecycle hooks.
- Added local filesystem storage with lexical/real-path containment checks and an injected S3-compatible client adapter.
- Added Nodemailer transport adapter, Redis Pub/Sub realtime fan-out, Redis scheduler TTL lock and Redis-backed distributed rate limiting.
- Added migration status reporting and dialect-aware PostgreSQL advisory / MySQL GET_LOCK migration coordination.
- Added adapter contract tests for password hashing, SQL sessions, Redis, SQL queue, ORM relations, storage, mail, scheduler, realtime and rate limiting.
- Verification in the authoring environment: 29 official workspace packages plus `create-axrnet` verified, package TypeScript source compiled with TypeScript 5.8.3, and 97 Node tests passed. These tests include fake external-service clients; live MySQL/PostgreSQL/Redis/SMTP/S3 integration and a security audit remain release gates.

## 0.6.0 — 2026-12-11 — Rendering, static generation and page caching

- Added opt-in App Router page caching with per-route `revalidate`, `dynamic`, and cache tags. Authenticated/cookie-bearing requests bypass shared page caching.
- Added a durable single-host `FileSystemPageCache` with TTL, stale-while-revalidate, request coalescing, tag invalidation, atomic writes and privacy bypasses.
- Added `generateStaticSite()` and the `axrnet prerender` workflow for static routes and dynamic routes exporting `generateStaticParams()`.
- Added route-level `loading.tsx` and safe `error.tsx` boundary data to the App Router renderer contract.
- Added optional React Suspense fallback composition and Web Streams SSR through an injected `renderToReadableStream` runtime.
- Updated the generated website starter to wire the file page cache and to include a production prerender command.
- Added tests for persistent cache behavior, stale regeneration, tag invalidation, static generation, dynamic parameter safety, loading/error boundaries and streaming response behavior.
- Verified all package builds and 85 Node tests in the local development environment. React streaming is tested through injected runtime contracts; a real React/ReactDOM browser E2E run, real database integration, distributed cache locking and streaming stress tests remain release gates.

## 0.5.0 — 2026-12-11 — Vite runtime and website starter foundation

- Added Node adapter Connect middleware support and static file middleware with path traversal protection, ETag, GET/HEAD handling and cache headers.
- Added `createAxrnetDevServer()` to run the App Router with Vite middleware mode, Vite SSR module loading and HMR attached to the shared Node HTTP server.
- Added `buildAxrnetApp()` for separate client and Node SSR builds, client-manifest validation and a framework build manifest.
- Added `createAxrnetViteConfig()` baseline configuration helper.
- Expanded the CLI with `dev`, `build` and `start` commands and a React website scaffold containing app routes, layouts, API routes, browser hydration and a Node SSR entry.
- Added the `create-axrnet` workspace package wrapper for the planned `npm create axrnet` installation flow.
- Added tests for Vite runtime orchestration/build orchestration and Node static middleware.
- Verified all TypeScript package builds and 70 Node tests in the local build environment. Vite itself is represented by an injected test double in these tests; real Vite/React/browser and production database tests remain release gates.

## 0.4.2 — 2026-12-11 — Scheduler timezone and Windows CLI test fixes

- Made scheduler cron evaluation timezone-aware with an explicit IANA `timeZone` option; UTC is the deterministic default.
- Added timezone coverage for UTC and `Asia/Baku`, and reject invalid timezone identifiers at scheduler construction.
- Fixed the CLI scaffold test on Windows by converting the CLI file URL with `fileURLToPath()` rather than passing URL.pathname to `spawnSync`.
- Bumped the root and all workspace package versions consistently to `0.4.2`.
- This is a patch release; it does not add production-ready SSR, SSG/ISR, Server Components, distributed scheduling or real-database integration guarantees.

## 0.4.0 — 2026-12-11 — MySQL and App Router foundation

- Added the `@axrnet/database-mysql` adapter for `mysql2/promise`.
- Added database dialect metadata and dialect-aware SQL generation for PostgreSQL and MySQL.
- Added MySQL placeholder compilation, identifier quoting, result-header normalization and transaction support.
- Updated repository CRUD behavior to work with PostgreSQL `RETURNING` and MySQL `insertId` semantics.
- Added `@axrnet/app` file-based route manifest and request dispatcher.
- Added optional `@axrnet/react` SSR page-renderer and client hydration helpers.
- Added static, dynamic, catch-all and optional catch-all matching, route groups, nested layout discovery, page loaders, metadata and root not-found rendering.
- Added Node app-directory scanner and runnable app-router example.
- Expanded automated coverage for MySQL and file-based routing.
- Updated workspace verification and recursive package build scripts.

## 0.3.0 — 2026-12-11 — Backend and ecosystem foundations

- Added request-scoped DI, route groups and URL generation.
- Added database, authentication, security, cache, queue, scheduler, events, storage, mail, notifications and observability foundations.
- Added template, Vite manifest and generic SSR helpers.
- Added the AXRNET Studio dashboard prototype and design system.

## 0.2.0 — 2026-12-11 — UI/UX foundation

- Added AXRNET Studio dashboard prototype, shared design tokens, light/dark theme and responsive layout.

## 0.1.0 — 2026-12-11 — Core foundation

- Added the initial TypeScript monorepo, Core, DI, HTTP router, middleware, plugin lifecycle and Node adapter.
