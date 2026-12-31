# @axrnet/testing

Small Fetch API request and response assertion helpers for AXRNET tests.

## Installation

```bash
pnpm add @axrnet/testing
```

Requires Node.js 22.16.0 or later.

## Create a request

```ts
import {
  createRequest,
  expectStatus,
  expectJson,
  expectHeader
} from '@axrnet/testing';

const request = createRequest('/health', {
  baseUrl: 'http://localhost:3000',
  method: 'GET'
});
```

When `baseUrl` is omitted, `http://localhost` is used.

## Assert a response

```ts
const response = Response.json(
  { status: 'ok' },
  {
    headers: {
      'x-service': 'axrnet'
    }
  }
);

await expectStatus(response, 200);

const body = await expectJson<{ status: string }>(response);

await expectHeader(response, 'x-service', 'axrnet');

console.log(body.status);
```

## API

- `createRequest(path, options?)` creates a standard Web `Request`.
- `expectStatus(response, status)` checks the HTTP status.
- `expectJson(response)` checks for an `application/json` content type and parses the response body.
- `expectHeader(response, name, expected)` checks an exact header value.

## Limitations

This package is a helper library, not a test runner or assertion framework. Use it with Node.js `node:test`, Vitest or another test runner.

Header assertions use exact value equality. JSON detection checks whether the content type includes `application/json`.

## Public exports

`createRequest`, `expectStatus`, `expectJson`.
`expectHeader`.