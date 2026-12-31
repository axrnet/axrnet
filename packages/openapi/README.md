# @axrnet/openapi

Generate a basic OpenAPI 3.1 document from route metadata.

## Installation

```bash
pnpm add @axrnet/openapi
```

Requires Node.js 22.16.0 or later.

## Usage

```ts
import { generateOpenApi } from '@axrnet/openapi';

const document = generateOpenApi(
  [
    {
      method: 'GET',
      path: '/api/users/:userId',
      name: 'users.show',
      summary: 'Show a user',
      tags: ['Users']
    }
  ],
  {
    title: 'Website API',
    version: '1.0.0',
    serverUrl: 'https://api.example.com'
  }
);

console.log(JSON.stringify(document, null, 2));
```

## Route metadata

`OpenApiRoute` accepts:

- `method` and `path`
- optional `name` or `operationId`
- optional `summary` and `description`
- optional `tags`
- optional `deprecated`

Supported methods are GET, POST, PUT, PATCH, DELETE, OPTIONS and HEAD. Unsupported methods are skipped.

Named path parameters such as `:userId` are converted to OpenAPI path parameters such as `{userId}`. Generated path parameters are required strings.

## Generated document

The result uses OpenAPI version `3.1.0`. It includes basic operation metadata and generic `200`, `400` and `500` response descriptions.

## Limitations

This is a basic document generator, not a complete OpenAPI schema inference system.

It does not infer request bodies, response schemas, validation schemas, security schemes, authentication flows, reusable components or typed clients. The generic response descriptions are placeholders and should be reviewed before publishing an API specification.

## Public exports

`generateOpenApi`, `OpenApiRoute`, `OpenApiOptions` and `OpenApiDocument`.