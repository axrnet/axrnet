# @axrnet/vue

Optional Vue 3 SSR and hydration adapter for AXRNET. Vue is an optional peer dependency and is not loaded by AXRNET core.

## Requirements

- Vue `>=3.5.0`
- A Vue runtime supplied by the application.

Install the adapter and Vue in an application that consumes AXRNET packages:

```bash
npm install @axrnet/app @axrnet/vue vue
```

## Server-side rendering

`createVuePageRenderer()` creates an AXRNET-compatible page renderer using runtime functions supplied by the application.

The adapter accepts Vue runtime functions such as `createSSRApp`, `h` and `renderToString`. It supports server rendering, nested layout composition, route props and shared AXRNET route manifests.

The Vue runtime is injected rather than imported internally. This keeps Vue optional for applications that use other rendering adapters.

## Client hydration

`hydrateVueRoute()` provides the client hydration entry point for a matched AXRNET route.

`readVueHydrationState()` reads the serialized hydration state emitted for the route. The application supplies the Vue runtime functions required by the adapter.

## Routing

The adapter can use the shared AXRNET route manifest, but it does not provide built-in Vue client-side route navigation or anchor interception.

Use ordinary document navigation unless the application integrates its own Vue Router or another client-side navigation solution.

## Scope and limitations

This package provides the Vue rendering and hydration integration layer. It does not bundle Vue, provide a complete Vue application framework, or replace an application-specific client router.
