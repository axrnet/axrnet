# @axrnet/config

Typed, framework-neutral configuration utilities for AXRNET.

## Installation

```bash
pnpm add @axrnet/config
```

Requires Node.js 22.16.0 or later.

## Configuration store

```ts
import { createConfig } from '@axrnet/config';

const config = createConfig({
  app: {
    name: 'My Website',
    port: 3000
  },
  debug: false
});

const port = config.get<number>('app.port', 8080);
const name = config.require<string>('app.name');

console.log({ name, port });
```

`ConfigStore` supports dot-separated paths:

- `get(path, fallback?)` returns a value or fallback.
- `require(path)` throws `ConfigError` for missing, null or empty-string values.
- `has(path)` checks whether a value is defined.
- `all()` returns the configuration object as a readonly TypeScript view.

`createConfig()` recursively freezes the supplied configuration structure.

## Environment parsing

```ts
import { parseEnv } from '@axrnet/config';

const values = parseEnv(
  'PORT=3000\nAPP_NAME="AXRNET Site"\n',
  process.env
);

console.log(values.PORT);
```

`parseEnv()` returns a new object. It does not mutate `process.env`.

Existing target values take precedence by default. Set `override: true` to allow parsed values to replace them.

Variable expansion is opt-in:

```ts
const values = parseEnv(
  'HOST=localhost\nURL=http://${HOST}:3000',
  {},
  { expandVariables: true }
);
```

Expansion reads variables already parsed from the input and values in the supplied target object.

## Errors

Invalid assignments and unclosed quoted values raise `ConfigError`.

## Scope and limitations

This package does not load files from disk, access a secret manager, validate an application schema or automatically populate `process.env`. Read the desired environment file in your application and pass its contents to `parseEnv()`.

The parser implements a practical dotenv subset, not the complete specification of every dotenv implementation.

## Public exports

`ConfigStore`, `ConfigError`, `createConfig`, `parseEnv`, `ConfigValue`, `ConfigObject` and `EnvParseOptions`.