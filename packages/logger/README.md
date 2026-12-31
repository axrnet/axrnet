# @axrnet/logger

Structured JSON logging with log levels, contextual bindings and sensitive-key redaction.

## Installation

```bash
pnpm add @axrnet/logger
```

Requires Node.js 22.16.0 or later.

## Basic usage

```ts
import { createLogger } from '@axrnet/logger';

const logger = createLogger({
  level: 'info',
  bindings: {
    service: 'website-api'
  }
});

logger.info('server.started', { port: 3000 });
logger.error('request.failed', { requestId: 'req-1' });
```

The default sink writes JSON records to the console.

## Child loggers

```ts
const requestLoggerInstance = logger.child({
  requestId: 'req-123'
});

requestLoggerInstance.info('request.completed', {
  status: 200
});
```

Child loggers inherit parent bindings and merge additional context.

## Levels and options

Supported levels are `debug`, `info`, `warn` and `error`. The default threshold is `info`.

`LoggerOptions` supports:

- `level`: minimum emitted level.
- `bindings`: fields attached to each record.
- `redactKeys`: sensitive property names to redact.
- `sink`: custom record destination.
- `clock`: injectable clock for deterministic timestamps and tests.

## Redaction

The default sensitive property names are:

`password`, `token`, `authorization`, `cookie`, `secret`, `apiKey` and `api_key`.

Matching is case-insensitive and is applied recursively to nested objects and arrays.

Important: supplying `redactKeys` replaces the default list. Include the default names yourself when adding custom sensitive keys.

Redaction is based on property names. It cannot identify every secret embedded in arbitrary strings or messages. Avoid logging credentials and sensitive request data.

## Request logging middleware

`requestLogger(logger)` creates a middleware-compatible function which records request completion status and duration or logs a failure before rethrowing it.

It expects a context containing `request`, `requestId` and route `method`/`path` information.

## Limitations

This package does not provide log shipping, file rotation, retention, distributed tracing or an external telemetry backend.

## Public exports

`createLogger`, `StructuredLogger`, `Logger`, `LoggerOptions`, `LogLevel`, `LogRecord`, `requestLogger` and related request-context types.