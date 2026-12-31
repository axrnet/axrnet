# @axrnet/ssr

Framework-neutral SSR helpers for AXRNET.

- The root export contains `SsrEngine` and its adapter contract.
- `@axrnet/ssr/cache` exposes `FileSystemPageCache`, a durable single-host ISR cache with stale-while-revalidate, request coalescing, and tag invalidation.
- `@axrnet/ssr/prerender` exposes `generateStaticSite`, which writes static and `generateStaticParams()` pages to an output directory and emits a prerender manifest.

The file cache survives process restarts, but it is not a distributed cache. For multi-instance deployments use a shared cache implementation and distributed revalidation locks. Static generation requires a renderer adapter and does not bundle or compile application modules by itself; use the AXRNET Vite build pipeline for that step.
