# RFC 0003 — Static generation, ISR and streaming rendering

- Status: Accepted for the 0.7.0 development milestone
- Scope: `@axrnet/app`, `@axrnet/react`, `@axrnet/ssr`, `@axrnet/vite`, `@axrnet/cli`

## Goals

1. Generate deterministic HTML files for static routes and explicitly enumerated dynamic routes.
2. Add opt-in Incremental Static Regeneration without forcing a storage provider into the framework core.
3. Support a React streaming renderer using platform Web Streams when the supplied React runtime exposes `renderToReadableStream`.
4. Connect `loading.tsx` to React Suspense and render a safe `error.tsx` fallback for route render failures.

## Static generation

`@axrnet/ssr/prerender` exports `generateStaticSite()`. It receives the route manifest, a module loader, and a renderer. Static page routes are generated automatically. A dynamic route must export `generateStaticParams()` to enumerate parameter records. In strict mode, missing generators fail the build; routes explicitly marked `dynamic = 'force-dynamic'` are skipped. The generator writes each page to `<path>/index.html` and emits `_axrnet/prerender-manifest.json`. Parameter values are encoded and checked against path traversal.

The generator intentionally does not compile application modules or bundle assets. `axrnet prerender` delegates module transforms to Vite's SSR loader, uses the built client manifest to write asset tags, and copies client assets/public files into the selected output folder.

## ISR cache

`@axrnet/ssr/cache` exports `FileSystemPageCache`. The App Router opts into caching when a page exports a positive integer `revalidate`, `revalidate = false`, or `dynamic = 'force-static'`. `dynamic = 'force-dynamic'` disables caching. Cache keys include the complete request URL by default; Authorization and Cookie requests are always bypassed. Responses with Set-Cookie, private cache directives, or any Vary header are also bypassed.

Entries are hashed to filesystem-safe names and written with temp-file + rename. The cache stores response status, safe headers, body bytes, expiry time and tags. Fresh responses return HIT; stale responses are returned during a configurable stale window while a process-local background regeneration runs; misses wait for one coalesced render. `revalidateTag()` deletes entries containing a tag.

The filesystem cache is durable across process restarts on one host. It does not provide distributed locks, shared invalidation across multiple machines, or high-availability guarantees. Multi-instance deployments must inject a shared cache/lock adapter.

## Streaming React renderer

`createReactPageRenderer({ streaming: true })` requires `ReactDOMServer.renderToReadableStream`. It streams an HTML shell, the React Web Stream, hydration state and client scripts. It passes the request AbortSignal to the renderer. It does not provide React Server Components, a Flight protocol, or client navigation.

A route `loading.tsx` is composed as a Suspense fallback for SSR and hydration. A route `error.tsx` is used as a generic 500 UI when page loading or rendering throws; underlying exception details are not passed to the client. Full error-boundary reset/retry semantics and global-error/document boundary behavior remain future work.

## Validation and release caveats

Automated tests cover cache persistence, stale regeneration, tag invalidation, private-response bypass, static output, dynamic param enumeration, unsafe paths, Suspense composition and streaming Web Stream wrapping. These tests use fake React/Vite adapters where appropriate. Before production release, AXRNET still needs real Vite/React browser E2E, database integration, streaming abort/backpressure tests, concurrent multi-process cache tests, client navigation and security review.
