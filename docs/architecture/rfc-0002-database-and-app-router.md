# RFC 0002 — Database dialects and File-based App Router

- Status: Accepted for the 0.4.x development line
- Date: 2026-12-11
- Scope: `@axrnet/database`, `@axrnet/database-mysql`, `@axrnet/app`, `@axrnet/node-adapter`, `@axrnet/react`

## Context

AXRNET is intended to be a Full-Stack framework for building websites and web applications. The 0.3.0 line provided backend primitives but had a PostgreSQL-shaped SQL builder and no file-based application router. The 0.4.2 line introduces explicit database dialects and a filesystem route manifest.

## Database decision

The base `@axrnet/database` package owns the `SqlDialect` contract and query builders. Driver adapters expose their active dialect through `DatabaseAdapter`.

- PostgreSQL: double-quoted identifiers, positional `$n` parameters and `RETURNING`.
- MySQL: backtick identifiers, `?` parameters and driver result headers (`insertId`, `affectedRows`).
- `@axrnet/database-mysql` wraps the `mysql2/promise` pool/connection surface structurally. `mysql2` remains a peer dependency and is not bundled.
- The ORM re-reads inserted/updated rows where a driver does not return rows directly.

MySQL DDL may implicitly commit, so the migration runner cannot promise atomic rollback for arbitrary schema-changing statements. This limitation is documented and must be addressed in migration tooling rather than hidden.

## App Router decision

`@axrnet/app` is a runtime-neutral file-based router. It builds a manifest from app-directory paths and supports:

- `page` and `route` convention modules;
- static, dynamic, catch-all and optional catch-all segments;
- route groups that do not appear in the URL;
- nested layout discovery;
- page loaders and metadata exports;
- API method dispatch, automatic OPTIONS and HEAD fallback;
- an injected page renderer and a root not-found module.

`@axrnet/node-adapter` scans the application directory and provides the Node HTTP transport. `@axrnet/react` is optional and accepts React/React DOM runtime objects to provide SSR and hydration helpers without adding React to the framework core.

## Explicitly not solved in 0.4.2

- Vite dev/build and route module orchestration;
- automatic browser route discovery, code splitting and client navigation;
- streaming SSR and Suspense integration;
- Server Components and Server Actions;
- SSG/ISR and durable cache invalidation;
- Vue/Svelte integrations;
- real MySQL/PostgreSQL CI services and independent security review.

These are roadmap items and the release must not be marketed as a complete Next.js alternative yet.

## Validation

The 0.4.2 repository test suite verifies SQL compilation and transaction behavior with a mysql2-shaped fake pool; route matching, API dispatch, layout resolution, metadata rendering and React adapter behavior with injected test runtimes. A real MySQL server test and a test using actual React/React DOM packages remain required before production claims.
