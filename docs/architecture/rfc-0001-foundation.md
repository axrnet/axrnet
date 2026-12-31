# AXRNET Architecture RFC v0.1 — Foundation

- Status: Proposed / implementation baseline
- Date: 2026-12-11
- Compiler target: TypeScript 7.0.x (stable line)
- Scope: architectural boundaries and the first executable vertical slice

## 1. Product goal

AXRNET is a modular Full-Stack TypeScript framework for building websites, APIs, admin systems, and application backends. It aims to provide a coherent developer experience while keeping the core small and replaceable infrastructure behind adapters.

The framework is not intended to reimplement every mature ecosystem library. It should own the developer-facing conventions, lifecycle, integration contracts, CLI, and quality bar. Mature implementations such as database drivers, validation engines, and frontend bundlers may be integrated behind AXRNET adapters.

## 2. Architecture style

Use a **Modular Monolith** for the initial product architecture:

- One application and one deployment unit by default.
- Independently testable and optionally installable packages.
- Stable contracts between modules.
- No microservice split until deployment boundaries are justified by real operational needs.

The core must not import database drivers, Redis clients, a frontend framework, or Node-specific APIs.

## 3. Runtime boundary

The application contract is based on Web Platform APIs:

```ts
interface FetchApplication {
  fetch(request: Request): Promise<Response>;
}
```

The first transport adapter is Node.js. Bun and Deno adapters can be added later without changing routing or application code. Edge support is a separate compatibility target because APIs, streaming limits, and deployment constraints differ by provider.

## 4. Package boundaries

### Implemented in the first foundation slice

- `@axrnet/core`: application lifecycle, container, HTTP context, router, middleware, error model, plugin lifecycle.
- `@axrnet/node-adapter`: Node.js HTTP transport adapter.

### Planned official packages

- `@axrnet/config`: environment loading, typed configuration, secret boundaries.
- `@axrnet/validation`: validation adapter contracts and request validation.
- `@axrnet/database`: connections, transactions, health checks, driver adapters.
- `@axrnet/orm`: model layer and query API, initially integrated with Drizzle rather than recreating a SQL engine.
- `@axrnet/migrations`: schema migrations and seeders.
- `@axrnet/auth`: sessions, password authentication, tokens, provider integrations.
- `@axrnet/authorization`: roles, permissions, policies, guards.
- `@axrnet/cache`: cache contract and stores.
- `@axrnet/redis`: Redis adapter.
- `@axrnet/queue`: jobs, workers, retries, backoff, dead-letter handling.
- `@axrnet/scheduler`: recurring and scheduled tasks.
- `@axrnet/events`: in-process events and typed event contracts.
- `@axrnet/broadcast`: event broadcasting adapters.
- `@axrnet/websocket`: WebSocket integration.
- `@axrnet/storage`: local and object storage adapters (S3-compatible first).
- `@axrnet/mail`: mail transport and templates.
- `@axrnet/notifications`: multi-channel notifications.
- `@axrnet/rate-limit`: rate limiting strategies.
- `@axrnet/openapi`: OpenAPI document generation and validation.
- `@axrnet/client`: generated, typed API client.
- `@axrnet/views`: template contracts and layout/component integration.
- `@axrnet/ssr`: server-side rendering integration.
- `@axrnet/vite`: Vite integration and asset manifest.
- `@axrnet/react`, `@axrnet/vue`, `@axrnet/svelte`: frontend adapters.
- `@axrnet/admin`: optional, extendable administration panel.
- `@axrnet/cli`: project creation, generators, migrations, and development commands.
- `@axrnet/testing`: application and integration test helpers.
- `@axrnet/devtools`: local diagnostics and developer tooling.
- `@axrnet/observability`: structured logs, metrics, tracing, and health endpoints.
- `create-axrnet`: project scaffolder.

## 5. Core contracts

### 5.1 Application lifecycle

Initial state machine:

```text
created → starting → ready → closed
                  ↘ failed
```

Routes, middleware, and plugins are registered before initialization. Initialization is idempotent. Once initialization starts, registration is rejected. Closing disposes installed plugins in reverse dependency order.

### 5.2 Dependency injection

The container supports explicit tokens and factories. Singleton is the default lifetime; transient is opt-in. Constructor parameter reflection and implicit auto-wiring are intentionally excluded from v0.1 because they make runtime behavior opaque and are difficult to keep portable.

Future scopes (request, worker, tenant) require a separate RFC and tests for isolation and cleanup.

### 5.3 Routing and middleware

- HTTP method and path matching are case-normalized where appropriate.
- Route parameters are decoded and exposed through `Context`.
- Global middleware wraps route execution using onion semantics.
- Route-specific middleware is supported through route options.
- Missing routes return 404; known paths with unsupported methods return 405 and `Allow`.
- HEAD may reuse GET routes but must not return a response body.
- Unknown errors must not disclose stack traces or internal messages by default in any environment. Developers may explicitly opt into detailed errors for local development using `exposeErrors: true`.

Before 1.0, route groups, named URL generation, host constraints, optional segments, automatic OPTIONS, and advanced content negotiation require explicit design and tests.

### 5.4 Plugin lifecycle

A plugin declares a unique name and may declare dependencies. The manager topologically sorts plugins, registers them in dependency order, runs `onReady` after registration, and disposes them in reverse order. Missing dependencies, duplicate names, and cycles fail startup. The plugin context exposes the container and router so plugins can register routes and middleware during initialization. The router is sealed after initialization completes, including failed initialization. A plugin is added to the rollback list before its `register` hook runs, so `dispose` must tolerate partially completed registration.

Plugins are trusted code. The plugin manager is not a sandbox and must not be marketed as one.

### 5.5 Runtime adapter

Adapters translate runtime-specific transport primitives into Web-standard `Request` and `Response` objects. Core packages must not access `node:http`, `process`, filesystem paths, or Node globals.

## 6. Data and database direction

PostgreSQL is the first supported database target. The first ORM integration should use Drizzle behind an AXRNET-owned adapter contract. AXRNET should not build a custom SQL parser or database driver in the initial release.

Future support targets: MySQL and SQLite. Transaction propagation, connection pooling, migration locking, and multi-database behavior need dedicated design and integration tests.

## 7. Full-Stack direction

Vite is the initial frontend build integration. React is the first complete UI adapter; Vue and Svelte follow after the page, layout, asset, and SSR contracts stabilize.

The framework should support both API-first applications and server-rendered full-stack applications. SSR must be optional and must not be required for a basic JSON API.

## 8. Admin panel direction

The administration panel is an optional official product package, not part of the core. Its first release should provide user/role management, navigation, dashboard widgets, resource CRUD conventions, media management, and an extension API. It must be possible to replace the UI without replacing authentication or authorization services.

## 9. Security baseline

Security is a release requirement, not a later add-on:

- Secure session cookies and session rotation.
- CSRF protection for cookie-authenticated state-changing requests.
- Password hashing through a maintained, reviewed library.
- Authorization checks at service/action boundaries, not only UI visibility.
- Rate limiting and brute-force controls.
- Input validation and safe output encoding.
- Safe file upload defaults and storage isolation.
- No secrets or credentials in logs.
- Production error responses hide internals.
- Dependency and supply-chain scanning in CI.

No cryptographic primitive should be invented by the framework.

## 10. Compatibility and release policy

- SemVer applies to published packages.
- Until 1.0, breaking changes are allowed but must be documented in the changelog.
- Public exports are intentional; internal source files are not stable API.
- A feature is not considered implemented until it has tests, docs, and at least one working example where applicable.
- Supported Node.js versions are defined in the package engines and CI matrix. Node.js 26 LTS is the recommended new deployment target; the foundation currently sets a Node.js 22.16 minimum to permit broader testing.

## 11. First acceptance criteria

The foundation slice is accepted when:

1. An app can register routes and global middleware.
2. The app can be called through the standard `fetch(Request)` contract.
3. Route parameters, 404, 405, HEAD, and centralized errors are tested.
4. The DI container enforces provider registration and lifetime semantics.
5. Plugins resolve dependencies deterministically and dispose in reverse order.
6. The Node adapter can serve a real HTTP request.
7. The source compiles in strict TypeScript mode.
8. Tests run using the built-in Node.js test runner.

## 12. Deferred decisions

The following are deliberately not fixed yet:

- Whether the public controller convention is class-based, function-based, or both.
- Whether AXRNET ships a first-party ORM model layer beyond Drizzle integration.
- Whether a template engine is first-party or an adapter.
- Whether the admin UI is React-only initially or framework-neutral.
- Whether the CLI is implemented in TypeScript and bundled or distributed as JavaScript.
- Whether workers use separate processes, worker threads, or external queue consumers by default.
