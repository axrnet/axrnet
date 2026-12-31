# AXRNET Feature Matrix — 0.9.7

This matrix distinguishes source implementation, automated contract tests and validation that still requires real third-party services or deployment environments. A passing unit test does not prove production readiness. The 2026-12-23 source review and its remediation are recorded in [`audits/AXRNET-0.9.7-review.md`](audits/AXRNET-0.9.7-review.md).

The review snapshot passed 165 root unit/contract tests (excluding one Vite-import test that could not load in the review container), all 28 package TypeScript configurations under TypeScript 5.8.3, the workspace/release manifest checks and the npm pack dry-run for 34 public packages. Live database services and Playwright browser E2E were not re-run in that review container.

| Area | 0.9.7 status | Remaining verification / known limits |
|---|---|---|
| Core lifecycle / DI | Implemented | Runtime-neutral Fetch contract, singleton/transient/request scopes, disposal and circular dependency checks. Public API stability and long-term compatibility still require maintenance policy. |
| HTTP / Node adapter | Implemented foundation | Node HTTP adapter, Connect middleware, static files, request body forwarding and graceful app shutdown paths. TLS termination, HTTP/2, trusted proxy policy and multiple Node LTS integration need deployment verification. |
| Router | Implemented foundation | Route groups, middleware, named routes, URL generation, 404/405, HEAD and OPTIONS. Advanced constraints and exhaustive route-performance tests remain. |
| App Router | Implemented foundation | File-based static/dynamic/catch-all/optional catch-all routes, route groups, nested layout discovery, page loaders, API routes, metadata and loading/error/not-found conventions. Not full Next.js parity. |
| Client navigation | Implemented and tested foundation | Same-origin navigation, bounded prefetch/cache, history updates, metadata synchronization and re-hydration. The v0.9.7 Playwright E2E suite passed 7/7. Scroll restoration, focus management and complex transition semantics are not certified as complete. |
| React integration | Optional adapter | React SSR, hydration and same-origin client navigation. The adapter exposes opt-in streaming through an injected renderToReadableStream implementation. Vite/React integration tests passed 2/2 and the E2E suite passed 7/7. Full React streaming runtime/backpressure/disconnect behavior is not independently certified. |
| Vue / Svelte | Optional injected-runtime adapters | Vue 3.5+ and Svelte 5+ SSR/hydration adapters using injected runtimes. Vue client-side navigation is not built in. These are integration adapters, not complete compiler, bundler or framework replacements. |
| Vite | Runtime/build orchestration | Middleware mode, SSR module loading, HMR wiring, separate client/server builds and manifest helpers. The v0.9.7 Vite/React integration suite passed 2/2. This does not certify every browser, operating system or Vite/plugin combination. |
| SSR / Streaming | Implemented rendering contracts | React string rendering and opt-in injected renderToReadableStream support are implemented. Streaming contract tests pass. React Server Components/RSC and Flight are not implemented; production backpressure and disconnect behavior remain additional verification items. |
| SSG | Implemented and consumer-validated foundation | Static route generation and dynamic parameters through generateStaticParams(). A fresh generated v0.9.7 consumer prerendered 4 pages with 0 skipped. Dynamic data dependencies must remain deterministic and external side effects should be avoided during prerender. |
| ISR | Single-host implementation | File-backed cache, TTL, stale-while-revalidate, tag invalidation, coalesced misses and privacy bypasses. No distributed locking or multi-region consistency. |
| Metadata / SEO | Implemented utilities | Title templates, canonical, hreflang, robots, Open Graph, Twitter, JSON-LD, sitemap and robots.txt. Validate output with external search crawlers and project-specific metadata. |
| Images | Transformation foundation | Safe same-origin URL generation, local public assets, traversal/symlink checks, allow-listed remote loader contract, ETags and optional Sharp adapter. Live Sharp, remote DNS/egress hardening, responsive image component and visual regression not certified. |
| Server Actions | Security foundation | Dedicated POST endpoint, action-bound short-lived HMAC token, Origin/Fetch Metadata/content-type checks and body limit. Tokens can be replayed until expiry; each action must authenticate, authorize, validate, rate-limit and handle idempotency. |
| CLI / `create-axrnet` | Generator and fresh consumer validated | A fresh v0.9.7 application was generated from the local Verdaccio registry. Consumer installation, typecheck, build and prerender succeeded. Development and production HTTP smoke tests returned 200 for the generated favicon. Native Windows/macOS/Linux compatibility and public npm consumer installation remain additional release gates. |
| Configuration / logging | Implemented foundation | Dotenv parser, typed key access, structured logs and redaction. Secret manager integration, schema validation and telemetry transports are application choices. |
| Validation | Adapter contract | Framework-neutral parse/safeParse adapter; install Zod or another validator and bind it to route schemas as needed. Automatic complete form/API schema derivation is not included. |
| Security | Foundation and primitives | Security headers, CORS, CSRF, rate limiting, signed action tokens, TOTP/recovery primitives, one-time account tokens and injected password hasher. Independent audit, login/registration UX, account enumeration policy, lockout, MFA recovery operations and trusted proxy review remain. |
| PostgreSQL | Adapter and live integration validated | PostgreSQL 19 was used for real integration and resilience tests. The PostgreSQL/MariaDB database integration group passed 4/4 tests. Additional PostgreSQL versions, deployment topologies and production workloads still require validation. |
| MySQL-compatible adapter | Adapter implemented; MariaDB compatibility tested | The mysql2 adapter, transactions, parameter handling and dialect-aware behavior were exercised against MariaDB 10.11.19. This is not equivalent to a separate validation against Oracle MySQL 8.x. MySQL-specific version, deadlock and migration behavior still require direct testing. |
| SQL Query Builder | Foundation | Parameterized SELECT/INSERT/UPDATE/DELETE and common predicates. Advanced joins, aggregates, CTE, unions, subqueries and query-plan optimization are not complete. |
| Migrations | Foundation | Apply/rollback/status primitives and PostgreSQL advisory/MySQL named locks. Schema diff, migration generation safety and MySQL DDL non-transactional semantics require care. |
| ORM | Repository ORM | CRUD, basic belongsTo/hasOne/hasMany/belongsToMany eager loading and lifecycle hooks. Not a complete identity-map/unit-of-work ORM; polymorphic/nested relation planning and schema inference not included. |
| Authentication / sessions | Persistent adapters and primitives | Opaque hashed cookie sessions, SQL/Redis stores, rotation, expiry, purpose-bound one-time tokens. Full auth UI, OAuth/OIDC providers, passkeys, device management and production account workflows are not included. |
| Password hashing | PBKDF2 + injected Argon2 adapter | PBKDF2-HMAC-SHA-256 is portable; Argon2id requires an injected native provider. Run official library tests and tune memory/time cost on production hardware. |
| Authorization | Implemented foundation | Permission registry, policy checks and middleware. Full ABAC, tenant isolation and admin audit workflows must be designed per application. |
| Cache | Memory / Redis adapters | JSON, TTL and prefix clearing. Live Redis failover, cluster mode, eviction policy and stampede controls need deployment validation. |
| Queue | Memory / durable SQL | SQL leases, heartbeat, retries, dead-letter, bounded worker supervisor and graceful stop. At-least-once only; idempotency, poison-job tooling and multi-worker live tests required. |
| Scheduler | In-process / Redis lock | Five-field cron, IANA timezone and distributed lock primitives. Lock renewal/fencing under long jobs and live multi-process testing required. |
| Events | In-process / Redis Pub/Sub paths | Ordered async in-process listeners and Redis fan-out. No durable event log/outbox or replay guarantee. |
| Storage | Memory, filesystem and S3 facade | Filesystem path/symlink containment and injected S3-compatible client. Live S3/MinIO tests, signed URLs, multipart uploads, AV scanning and retention lifecycle not included. |
| Mail / notifications | Adapter-based | Nodemailer transport facade and channel dispatcher. Live SMTP delivery, bounce/complaint tracking and provider-specific retry policies require configuration/testing. |
| Realtime | WebSocket gateway + Redis Pub/Sub adapter | RFC 6455 basic gateway with origin/auth/size/connection/backpressure protections and Redis fan-out. No durable replay, Socket.IO compatibility or managed edge gateway. Load tests and proxy behavior must be tested. |
| Internationalization | Basic implementation | Locale negotiation and interpolation. Plural rules, extraction tooling and full ICU message formatting need expansion. |
| Observability | Metrics / health foundations | Counters, gauges, histograms, Prometheus exposition and health checks. Distributed tracing, alerting backend and audit pipeline not included. |
| OpenAPI | Basic generation | Route metadata and path parameter extraction. Complete request/response schema binding, auth schemes and generated typed client need expansion. |
| Views | Safe template foundation | Escaped variable rendering and partials/SafeHtml. Not a replacement for React/Vue SSR and no comprehensive template inheritance/streaming. |
| UI system | Tokens and accessible primitives | Theme tokens and basic primitives. Full complex components, data grid, accessibility audit and design-system version policy need validation. |
| Admin dashboard | Prototype | Visual reference dashboard with in-memory demo API. Not production admin; no durable DB/auth/tenant/audit. |
| Publishing | Final local packages published and audited; public release pending | All 34 packages are aligned at 0.9.7. Final archives passed the 34-archive, 279-file audit and the README source comparison (34/34). All 34 final packages were published to the independent local Verdaccio registry on port 4877. A fresh consumer installed, typechecked, built and prerendered successfully. Public npm publication has not been performed. |
| Deployment | Local fresh-consumer smoke test passed | A generated consumer passed typecheck, production build, prerender, development HTTP and production HTTP favicon checks. This is not an external production deployment certification. Reverse proxy/TLS, secrets, backups, process management and platform-specific deployment still require verification. |

## Explicit operational semantics

- Server Action tokens are not authentication and can be replayed while valid. Always authenticate and authorize inside each action, validate input, apply rate limits and make mutating operations idempotent when possible.
- Password Argon2id is an injected adapter contract, not a bundled native implementation. PBKDF2 is available but still needs hardware-specific cost calibration.
- SQL Queue is at-least-once. A job can run more than once after a crash or lease expiry; handlers must be idempotent.
- File ISR is single-host. Redis adapters elsewhere do not automatically distribute the ISR cache.
- S3 and Sharp are optional injected integrations. Configure allowed buckets/hosts and protect against private-network access when adding remote source loaders.
- Redis Pub/Sub is fan-out, not durable event storage.
- The WebSocket Gateway requires application-provided authentication and per-channel authorization; never accept arbitrary subscriptions by default.
- The bundled dashboard is an in-memory demonstration with no authentication. Keep it on localhost.

## Verification record for 0.9.7

Verification was performed in the Windows authoring environment on 2026-12-17. Results below describe the tested environment and must not be interpreted as universal platform or production certification.

### Workspace and automated tests

- The project verification script confirmed 33 official @axrnet packages plus create-axrnet, with all package versions aligned at 0.9.7.
- pnpm release:check completed successfully.
- Node unit and contract tests passed: 156/156.
- Real PostgreSQL and MariaDB integration/resilience tests passed: 4/4.
- Vite/React integration tests passed: 2/2.
- Playwright E2E tests passed: 7/7.
- Release package verification completed for all 34 publishable packages.

### Package archive audit

- 34 package tarballs were created for the 33 scoped packages plus create-axrnet.
- The v0.9.7 tarball audit passed for 34 archives, 34 packages and 279 package files.
- The final packed README files matched their current source README files byte-for-byte: 34/34.
- Package names, versions, entry points and workspace references were checked.
- The CLI archive includes the favicon asset, verified as a valid ICO file and byte-for-byte identical to the source asset.
- All 34 final packages were published successfully to the independent local Verdaccio registry on port 4877. No public npm publication was performed.

### Fresh consumer verification

A fresh v0.9.7 application was generated from the final 34-package publication in the independent local Verdaccio registry on port 4877.

- Consumer dependency installation completed after approving the esbuild build script in pnpm.
- Consumer typecheck passed.
- Consumer production build passed.
- Prerender generated 4 pages and skipped 0.
- The generated favicon was present in the consumer public directory and matched the packaged source asset.
- Development HTTP request for the favicon returned 200 with content type image/x-icon and content length 6254 bytes.
- Production HTTP request for the favicon returned 200 with content type image/x-icon and content length 6254 bytes.
- The prerendered favicon matched the public source asset byte-for-byte.
- The final Consumer public/favicon.ico and dist/favicon.ico files were both 6254 bytes. Windows fc /b reported no differences.

These checks validate the tested Windows consumer and local runtime. They do not replace testing against public npm or independent deployment environments.

### Known limitations and outstanding verification

- React Server Components/RSC and the React Flight protocol are not implemented. Streaming SSR is opt-in and uses an injected React DOM server runtime. Contract tests do not certify all production streaming, backpressure and disconnect scenarios.
- The MySQL-compatible adapter was exercised against MariaDB 10.11.19. A separate Oracle MySQL 8.x server validation is not claimed.
- Live Redis, SMTP, S3/MinIO, Sharp and native Argon2id production integration is not certified by the v0.9.7 release verification record.
- No independent security audit, comprehensive cross-browser compatibility certification, performance/load certification or external production deployment sign-off is claimed.
- The dashboard remains an in-memory prototype, not a production administration system.
- Final package archives were regenerated after the README revisions, audited successfully and published to the independent local registry. No local archive-refresh or README synchronization gate remains for this source snapshot.
- The patch-specific root README.txt was removed from the public source layout; README.md is the canonical project entry point.
- Official repository, homepage and issue-tracker metadata must be configured using maintainer-confirmed URLs before final publication.

### Interpretation

AXRNET 0.9.7 is a pre-1.0 compatibility and maintenance release with substantial local verification. It is not a stable 1.0 release, not a claim of full Next.js parity and not evidence that every optional production service or deployment environment has been validated.
