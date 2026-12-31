# RFC 0005 — Client navigation, Server Actions and website tooling

- Status: Accepted for AXRNET 0.8.0 development milestone
- Scope: `@axrnet/app`, `@axrnet/react`, `@axrnet/vite`, `@axrnet/cli`

## Client navigation

The optional React adapter intercepts eligible same-origin anchors, prefetches on pointer intent/focus, fetches an HTML document, updates the managed document head and history, then re-hydrates the route from the generated client module manifest. The HTML cache is bounded and short-lived. Non-AXRNET documents and failed navigation requests fall back to normal browser navigation. This is not the React Server Components Flight protocol; the current contract is document-fetch navigation with route re-hydration.

## Server Actions

Actions are exposed through a dedicated POST-only JSON endpoint. Requests must carry an action-bound HMAC token, a same-origin Origin header, acceptable Fetch Metadata and a bounded payload. The registry is server-only and may be loaded through Vite SSR in development. The CLI reads `.env` before starting dev/build/prerender/start. A secret is optional and disabled in the starter until an operator configures a unique value of at least 32 random bytes.

The token is a CSRF defense, not authentication. It is not single-use and can be replayed before expiry. Applications must authenticate the caller, authorize the requested operation, validate input, rate-limit requests and apply idempotency controls to non-repeatable operations. Never import the server registry from a client entry.

## SEO and images

`@axrnet/seo` provides sitemap, robots and JSON-LD utilities. `@axrnet/images` provides an explicit image handler and local loader; it does not perform arbitrary remote fetches. The transformer is injected and may be backed by the optional Sharp package. Default cache headers are short-lived; immutable cache headers should be configured only for versioned or content-addressed source URLs. Remote source loaders require allow-lists and network egress controls against private IP and DNS rebinding targets.

## Release caveats

Tests exercise fake document/runtime and fake service adapters. Browser E2E with real Vite, React and ReactDOM, live databases, Redis, S3, SMTP and real Sharp transforms remain release gates.
