# @axrnet/app

Runtime-neutral file-based App Router for AXRNET.

Supported convention files include `page`, `route`, `layout`, `loading`, `error`, `not-found`, `template` and a root-level `global-error`. The manifest understands static, dynamic, catch-all and optional catch-all segments, route groups, nested layouts and metadata. Dynamic route precedence is segment-based (static before dynamic before catch-all), and structurally duplicate routes are rejected even when parameter names differ.

Page modules may export `revalidate` (seconds or `false`), `dynamic` (`auto`, `force-static`, `force-dynamic`), `tags`, and `generateStaticParams()`. Configure an `AppPageCache` to use ISR-style stale-while-revalidate page caching. A route-level `loading.tsx` is passed to the renderer as a Suspense fallback. The nearest `template.tsx` is passed to the renderer as a wrapper. Throw `notFound()` from a page loader to render the nearest route-level `not-found.tsx`; unmatched URLs select the deepest matching not-found segment boundary. A route `error.tsx` is used first, with root `global-error.tsx` as a fallback if it is absent or fails.

The router dispatches API methods, automatically answers OPTIONS/HEAD where appropriate, runs page loaders and resolves metadata from parent layouts to child pages. A renderer is injected so Core does not force React, Vue or Svelte.

The router itself is runtime-neutral. Use `@axrnet/react` for React SSR/streaming and `@axrnet/ssr/prerender` for static generation. The file cache in `@axrnet/ssr/cache` is durable on one host, but is not a distributed cache for multi-instance deployments.

## Server Actions

`@axrnet/app/actions` exports `createServerActionToken`, `createServerActionHandler` and `invokeServerAction`. Server handlers are action-id registered, POST-only, require JSON, enforce same-origin `Origin`/Fetch Metadata checks by default, verify short-lived action-bound HMAC tokens, and read request bodies incrementally up to the configured byte limit. Mount the handler through `createAppRouter({ serverActions: { handle } })`. Use a unique server secret with at least 32 bytes of entropy; never put it in client code.

## Current limitations

`middleware.ts`, `default.tsx` and parallel-route slots are not executed by this App Router version. File-based middleware and parallel routing require a separate routing/lifecycle design and are not implied by their presence in a scanned directory.
