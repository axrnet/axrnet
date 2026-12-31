# RFC 0002 — Vite App Runtime

- Status: Accepted for the 0.5.0 development milestone
- Date: 2026-12-11
- Scope: App Router development runtime, Vite integration, SSR/client build orchestration and website CLI scaffold

## Goals

1. Make AXRNET a website framework rather than only an HTTP/backend toolkit.
2. Keep React optional in the core and load TS/TSX route files through a bundler.
3. Run Vite middleware, HMR and the AXRNET App Router on one Node HTTP server.
4. Produce distinct browser and Node SSR build outputs with a validated client manifest.
5. Let a developer scaffold a website and start development with CLI commands.

## Runtime shape

`createAxrnetDevServer()` creates a Node adapter server first, passes that server to Vite's HMR configuration, creates Vite in `middlewareMode`, scans `app/`, creates the App Router manifest, and loads route modules through `ssrLoadModule()`. Vite middleware executes before the Fetch application so Vite can serve its client, transformed modules and HMR endpoints.

React rendering remains injected through the renderer callback. The CLI starter injects `createReactPageRenderer()` with React and React DOM Server. Browser hydration uses the same route manifest conventions and Vite's `import.meta.glob()` module registry.

## Build shape

`buildAxrnetApp()` performs a browser build with a Vite manifest and a separate SSR build using the Node server entry. It validates the client entry in `.axrnet/client/.vite/manifest.json` and writes `.axrnet/build-manifest.json`. The generated server entry reads that manifest, renders pages, and serves browser assets through the Node adapter static middleware.

## Security and operational constraints

- Vite dev mode is a development server and must not be exposed as a production server.
- Static file middleware canonicalizes the root and target file paths, rejects traversal and symlink escapes, supports GET/HEAD and ETag revalidation.
- The initial production entry is a starter template, not a substitute for reverse-proxy/TLS configuration, process supervision, monitoring or security review.
- Server-to-client state must remain JSON-serializable and is escaped before insertion into HTML.

## Non-goals in 0.5.0

Client-side navigation, route prefetch, React Server Components, streaming/Suspense, Server Actions, SSG, ISR, image optimization, Vue/Svelte renderers and production cache invalidation are not included in this milestone.

## Verification

Automated tests validate the Vite-compatible runtime contract with an injected Vite test double, route module loading, same-server HMR wiring, client/SSR build orchestration, manifest validation, Node middleware execution, static file serving, ETag and HEAD behavior. Real Vite/React browser end-to-end tests are a release gate before production readiness.
