# @axrnet/vite

Vite integration for AXRNET App Router applications.

## Development server

`createAxrnetDevServer()` creates one Node HTTP server, attaches Vite middleware and HMR to that same server, scans the `app/` directory, builds the AXRNET route manifest and loads TS/TSX route modules using Vite's `ssrLoadModule()`. HTML responses from the App Router are also passed through Vite's `transformIndexHtml()` hook so development plugins (including React Refresh) can inject their required document bootstrap. Streaming SSR keeps its stream and receives the React Refresh preamble without buffering the full response. It also watches structural changes under the app directory (route files and directories added or removed), rebuilds the manifest with a short debounce, and sends a Vite full reload only after a valid manifest has been installed. A failed scan or duplicate route leaves the previous valid manifest active and can be observed through `onManifestError`.

```ts
import { createAxrnetDevServer } from '@axrnet/vite';
import { createReactPageRenderer } from '@axrnet/react';
import React from 'react';
import { renderToString } from 'react-dom/server';

const server = await createAxrnetDevServer({
  root: process.cwd(),
  renderPage: createReactPageRenderer({
    React,
    ReactDOMServer: { renderToString },
    clientEntry: '/src/entry-client.tsx',
  }),
});

console.log(server.address);
// On shutdown: await server.close();
```

The `vite` package is an optional peer dependency. The app must install Vite and the selected renderer.

## Production build

`buildAxrnetApp()` runs a browser build and a Node SSR build, validates Vite's client manifest, and writes `.axrnet/build-manifest.json`.

```ts
import { buildAxrnetApp } from '@axrnet/vite';
await buildAxrnetApp({ root: process.cwd() });
```

Defaults: `src/entry-client.tsx`, `src/entry-server.tsx`, `.axrnet/client` and `.axrnet/server`.

## Current limitations in 0.9.7

The integration supports App Router dispatch, structural route-manifest refresh during development, `loading.tsx` Suspense fallback wiring, optional React Web Streams SSR, static generation via `@axrnet/ssr/prerender`, and a file-backed ISR cache via `@axrnet/ssr/cache`. Client-side navigation and intent prefetch are provided by `@axrnet/react`; they fetch same-origin HTML and re-hydrate the route, not React Server Components. Navigation resolves route modules before committing DOM changes; stale navigations are discarded without forcing full-page fallbacks over newer navigations. Real Vite + real React browser E2E verification is still required; automated runtime tests use injected browser and Vite-compatible test doubles.
