# @axrnet/react

Optional React 18 integration for AXRNET. React and React DOM are optional peer dependencies and are not bundled into AXRNET core. The adapter accepts injected runtime objects, so projects that do not use React do not need to load the React runtime.

```bash
npm install @axrnet/app @axrnet/react react react-dom
```

## Server-side rendering

`createReactPageRenderer()` creates the `renderPage` callback used by `createAppRouter()`. It renders a page with its nested layouts, route props and supported document metadata.

The adapter receives React and React DOM server runtime functions through its options rather than importing them internally. The standard rendering path uses `ReactDOMServer.renderToString`.

### Streaming SSR

Streaming SSR is available as an opt-in mode. Set `streaming: true` and provide `ReactDOMServer.renderToReadableStream` from the React DOM server runtime.

The streaming renderer uses Web Streams and React streaming output to produce the document shell and application content. React controls the Suspense rendering behavior.

Enabling streaming without supplying `renderToReadableStream` throws an explicit error. Streaming is not enabled by default.

## Client hydration

`hydrateReactRoute()` loads the matched page and layout modules through the supplied module loader and hydrates the existing AXRNET root with React DOM `hydrateRoot()`.

The adapter also exposes `readHydrationState()` for reading the serialized route hydration data.

Security note: hydration reuses same-origin server-rendered HTML as trusted application markup. Do not put unsanitized user-controlled HTML into that markup, including through React `dangerouslySetInnerHTML`; sanitize rich HTML with a maintained HTML sanitizer before rendering it.

## Client-side navigation

`startReactNavigation()` provides same-origin client navigation. Its capabilities include:

- Same-origin anchor interception and history updates.
- Route prefetching and bounded in-memory HTML response caching.
- Reuse of prefetched HTML only when the server explicitly marks a 200 response cacheable.
- Respect for `Cache-Control` max-age and rejection of `no-store`, `no-cache`, and unsupported `Vary` dimensions.
- Loading the matched route module through the injected module loader.
- Updating managed document metadata and the document language.
- Replacing the route root and hydrating the new route.
- Full-document navigation fallback when the response is not a supported AXRNET HTML document.

Start the navigation controller after the initial `hydrateReactRoute()` call and pass its returned root handle as `initialRoot`.

Stop the controller when the application is disposed by calling its `stop()` method.

Dynamic metadata emitted by the renderer is marked with `data-axrnet-managed` so the navigation runtime can identify and replace managed elements during client transitions. The HTML cache is deliberately opt-in: responses without an explicit cache policy, non-200 responses, and responses that vary on request headers other than the fixed navigation `Accept` and `X-Axrnet-Navigation` headers are not cached.

## Server Actions

The `@axrnet/react/actions` entry point provides the React-side Server Action client utilities. Action requests use same-origin HTTP requests. Server-side action execution and authorization remain responsibilities of the AXRNET application.

## Scope and limitations

This package is a React rendering, hydration and navigation adapter. It is not a replacement for the complete React or Next.js runtime.

- React and React DOM are supplied by the application and are not bundled into AXRNET core.
- Browser route modules are loaded through an injected module loader.
- Streaming SSR requires a compatible React DOM server runtime and explicit opt-in.
- React Server Components and the React Flight protocol are not implemented.
- The adapter does not independently provide a complete application bundler or automatic route-module loader.

Use the separate AXRNET Vite and CLI packages for the framework build and development workflow.
