# @axrnet/core

Runtime-agnostic application core for AXRNET 0.9.7.

This package provides the application lifecycle, Dependency Injection, HTTP routing, request context, middleware and plugin management. It is the foundation used by higher-level AXRNET packages.

## Requirements

- Node.js >=22.16.0
- TypeScript projects should use a compatible TypeScript toolchain.

## Installation

```bash
npm install @axrnet/core
```

## Application lifecycle

Use `createApp()` to create an application.

```ts
import { createApp } from '@axrnet/core';

const app = createApp({
  environment: 'development',
});

app.get('/health', (context) => {
  return context.json({ status: 'ok' });
});

await app.ready();

const response = await app.fetch(
  new Request('http://localhost/health'),
);

await app.close();
```

An Application exposes a Fetch-compatible interface:

- `fetch(request)` handles a Fetch API Request and returns a Response.
- `ready()` initializes registered plugins.
- `close()` disposes application resources.
- `register(...plugins)` adds application plugins.
- `use(...middleware)` registers middleware.
- `state` reports the application lifecycle state.

The application states are `created`, `starting`, `ready`, `failed` and `closed`.

## Routing

Application and Router support the following HTTP methods:

`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` and `HEAD`.

```ts
app.get('/users', (context) => {
  return context.json({ users: [] });
});

app.post('/users', (context) => {
  return context.json({ created: true }, { status: 201 });
});

app.group('/api', (routes) => {
  routes.get('/health', (context) =>
    context.json({ status: 'ok' }),
  );
});
```

Named routes can be registered with route options and resolved through `app.url(name, params)`.

`describeRoutes()` returns route descriptions and their available metadata.

Route options support:

- `name`
- `middleware`
- `summary`
- `description`
- `tags`
- `operationId`
- `deprecated`

## Middleware

Middleware receives the request context and a `next()` callback.

```ts
app.use(async (context, next) => {
  context.setHeader('x-powered-by', 'AXRNET');
  return next();
});
```

Middleware can also be attached to individual routes through route options.

## Dependency Injection

The `Container` supports explicit token-based dependency registration.

Supported lifetimes:

- `singleton`: shared root instance.
- `transient`: resolved as a new instance.
- `scoped`: maintained by a container scope.

```ts
import { Container, createToken } from '@axrnet/core';

interface Logger {
  log(message: string): void;
}

const LOGGER = createToken<Logger>('logger');

const container = new Container();

container.registerValue(LOGGER, {
  log(message) {
    console.log(message);
  },
});

const logger = container.get<Logger>(LOGGER);
logger.log('Application started');
```

Additional APIs include:

- `registerFactory(token, factory, options)`
- `registerScoped(token, factory)`
- `createScope()`
- `clearScope()`
- `has(token)`
- `get(token)`

Child scopes inherit registrations, maintain their own scoped instances and share root singletons. Clear request-scoped instances when the corresponding request finishes.

The container detects circular dependencies, duplicate registrations, missing providers and invalid scoped dependencies.

## Request context

The `Context` object exposes:

- `request`, `url`, `params` and `route`
- `method` and `pathname`
- `requestId`
- `container` when supplied
- `responseHeaders`

Response helpers include `json()`, `text()` and `redirect()`. Context also supports `setHeader()`, `set()` and `get()` for request-local data.

## Plugins

A plugin implements the `NovaPlugin` contract.

```ts
import type { NovaPlugin } from '@axrnet/core';

const loggingPlugin: NovaPlugin = {
  name: 'logging',
  version: '1.0.0',

  register({ container, router }) {
    // Register services or routes.
  },

  async onReady() {
    // Optional initialization hook.
  },

  async dispose() {
    // Optional cleanup hook.
  },
};

app.register(loggingPlugin);
await app.ready();
```

Plugins can declare dependencies. AXRNET resolves installation order using those dependencies.

## Errors and limitations

The public API includes framework errors such as `NotFoundError`, `MethodNotAllowedError`, `DuplicateRouteError` and `PluginError`.

This package is the application foundation, not a complete web framework by itself. File-based routing, React/Vue/Svelte adapters, Node transport, database drivers and build orchestration are provided by separate packages.

AXRNET 0.x APIs may change between development releases.
