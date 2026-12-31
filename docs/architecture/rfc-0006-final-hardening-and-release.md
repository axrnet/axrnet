# RFC 0006 — Final Hardening, Integration Evidence and Release Policy

- Status: Accepted for AXRNET 0.9.4 final planned development milestone
- Date: 2026-12-11

## Context

AXRNET is a modular TypeScript full-stack web framework. Earlier milestones implemented broad framework surfaces, but source-level adapters and mocked contract tests are not sufficient evidence of production compatibility. The final planned development milestone must make these distinctions explicit and provide repeatable release gates.

## Decisions

### 1. One version train

All public `@axrnet/*` packages and `create-axrnet` use the same version. Internal package dependencies use published semver ranges (`^0.9.4`), never `workspace:` ranges. Package manifests must declare public access and explicit publish files/readmes.

### 2. Consumer installation is a first-class test

The CLI-generated starter must include a complete package manifest, Vite config, app routes, server/client entries, environment example, Dockerfile and compose file. A CI job must install the public package graph in a clean folder and run dev/build/start/prerender smoke checks after publication is available.

### 3. Optional integrations are optional peers

Database drivers, Redis, Nodemailer, Sharp, Argon2, React/Vue/Svelte and Playwright must not be bundled implicitly into the core. Their adapters accept maintained external implementations and declare optional peers where appropriate. Documentation must state which package is required for each adapter.

### 4. Real-service tests are separate from unit tests

The default unit suite remains deterministic and must not require external services. `tests/integration` accepts explicit environment URLs and exercises live PostgreSQL, MySQL, Redis and SMTP. Missing URLs cause explicit skips, not fake success. `compose.integration.yaml` binds local ports to loopback only.

### 5. Browser E2E is a separate release gate

Playwright covers the actual App Router server, route transitions and API behavior using a real Chromium process. The test suite is separate because it requires a browser download. Real React/Vite HMR and production build smoke tests must be recorded in CI.

### 6. Security contract

Server Action tokens are not authentication. Application-level authentication, authorization, input validation, origin checks, rate limiting and idempotency remain mandatory. SQL Queue is at-least-once. WebSocket channel subscriptions must be authorized. Argon2id is injected; this project does not bundle a native binary or assert parameter suitability for every host.

### 7. Release checks

The release check validates:

- Project inventory and version alignment.
- Public package access and README presence.
- Exports, main/module/types and published files.
- Internal semver dependencies and absence of `workspace:` references.
- Package tarball dry runs.
- Full unit/typecheck test command.

Public publication is a separate maintainer action requiring npm ownership and `NPM_TOKEN`.

## Consequences

AXRNET 0.9.4 can be the final planned feature milestone without pretending all external deployment environments have been proven. Only after the browser, service integration, package consumer, security and deployment gates are satisfied should the maintainers decide whether to tag stable 1.0.0.
