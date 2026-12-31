# AXRNET Roadmap

## Current baseline: 0.9.7

AXRNET 0.9.7 is a pre-1.0 compatibility and maintenance release. The current workspace contains 33 `@axrnet/*` packages plus `create-axrnet`.

The 0.9.7 source snapshot has passed the following local verification in the Windows authoring environment:

- 156/156 Node unit and contract tests.
- 4/4 PostgreSQL and MariaDB integration/resilience tests.
- 2/2 Vite/React runtime integration tests.
- 7/7 Playwright E2E tests.
- 34/34 package archive audit and 34/34 packed README comparisons.
- A fresh generated consumer passed dependency installation, TypeScript typecheck, production build and prerender (4 generated, 0 skipped).
- The final 34 packages were published to an isolated local Verdaccio registry only. Public npm publication has not been performed.

These results validate the tested environment; they do not certify every operating system, database version, browser, external service or production deployment.

## Security review update — 2026-12-23

The source review hardened session-bound CSRF, Redis and process-local rate limiting, filesystem storage metadata/symlink handling, React navigation caching and redirect handling, and the local dashboard demo. The dashboard now refuses non-loopback binds. Static audit reports 0 Critical, 0 High, 7 contextual HTML-sink review points and 279 Low heuristic/maintainability hints. The seven Medium findings are retained for manual review because the scanner identifies HTML sinks rather than proving exploitability. See [`audits/AXRNET-0.9.7-review.md`](audits/AXRNET-0.9.7-review.md).

The remaining release gaps include a full auth-enabled production admin application, React Server Components/Flight, S3 signed URLs and multipart operations, race-free directory-handle filesystem writes, distributed ISR consistency, durable event replay, independent dependency-advisory review and cross-platform/external-service verification.

## Before a stable 1.0 release

1. Publish the source repository and establish maintainership, contribution and security-reporting processes.
2. Complete package metadata and a gated public npm release workflow, including provenance and a clean public-registry consumer installation.
3. Run the supported build and test matrix on Windows, Linux and macOS using the pinned toolchain.
4. Complete an independent security review, dependency/license review, secret scanning, threat modeling and remediation of findings.
5. Validate Redis, SMTP, S3-compatible storage, Sharp and native Argon2 integrations against the actual supported providers.
6. Perform reproducible load, concurrency, memory and graceful-shutdown tests under documented deployment conditions.
7. Validate reverse-proxy, TLS, trusted-proxy, session-cookie, backup/restore and operational recovery procedures.
8. Publish deployment guidance and document support policy, deprecation policy and stable API compatibility guarantees.

## Maintenance policy for 0.9.x

Until the 1.0 release gates are satisfied, changes should prioritize correctness, security, dependency compatibility, documentation accuracy and release-candidate fixes. New features should be added only when they address a demonstrated requirement and can be tested and maintained.

## Explicit non-goals

- Claiming full Next.js parity. React Server Components and the Flight protocol are not implemented.
- Exactly-once queue execution; the SQL queue provides at-least-once delivery and requires idempotent handlers.
- Distributed or multi-region ISR consistency; the current file-backed implementation is single-host.
- Durable event replay; Redis Pub/Sub is fan-out, not an event store.
- Bundling database servers, Redis, SMTP, object storage or native password-hashing libraries into the framework.
