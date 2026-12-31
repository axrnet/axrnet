# @axrnet/node-adapter

Node.js HTTP server adapter for AXRNET's Fetch-compatible application contract. It adapts incoming Node requests to standard `Request` objects, writes `Response` objects, provides middleware composition, static-file serving and directory scanning for the App Router.

## Install

```bash
npm install @axrnet/node-adapter @axrnet/core
```

## Start a Fetch-compatible application

```ts
import { createNodeServer } from '@axrnet/node-adapter';

const app = {
  async fetch(request: Request) {
    return new Response(`Hello from ${new URL(request.url).pathname}`);
  },
};

const server = createNodeServer(app, { host: '127.0.0.1', port: 3000 });
const handle = await server.listen();
console.log(`Listening at http://${handle.address.host}:${handle.address.port}`);

// On shutdown: await handle.close();
```

Bind to loopback during development. In production, place the server behind a TLS-terminating reverse proxy, explicitly configure trusted proxy handling in the deployment layer, apply request/body/time limits and close the server gracefully. The adapter does not itself provide TLS termination, HTTP/2 or a reverse-proxy trust policy.
