# @axrnet/svelte

Optional Svelte 5 SSR and hydration adapter for AXRNET.

The adapter accepts injected Svelte runtime functions. Svelte is an optional peer dependency and is not bundled into AXRNET core.

## Requirements

- Node.js >=22.16.0
- Svelte >=5.0.0

Install the adapter and Svelte in an AXRNET application:

```bash
npm install @axrnet/app @axrnet/svelte svelte
```

## Server-side rendering

Supply the `render` function from `svelte/server` to the adapter.

The adapter supports the shared AXRNET route manifest and server rendering of pages without nested layouts.

## Client hydration

Supply the `hydrate` function from `svelte` to the client hydration integration.

The Svelte runtime is injected by the application instead of being loaded internally by the AXRNET package.

## Nested layouts

When using nested layouts, provide an application-specific `composePage()` implementation.

Svelte snippets and children composition are compile-time and application-specific. AXRNET intentionally does not invent a generic runtime wrapper that could fail to preserve Svelte's compiled slot/snippet semantics.

## Scope and limitations

This package is a rendering and hydration adapter, not a complete SvelteKit replacement.

It does not bundle the Svelte compiler, provide a complete Svelte application build pipeline or include built-in client-side route navigation.

Use the AXRNET Vite and CLI packages for the framework build and development workflow.
