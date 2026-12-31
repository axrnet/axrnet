import React from 'react';
import { renderToString } from 'react-dom/server';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createReactPageRenderer } from '../../packages/react/dist/index.js';
import { createAxrnetDevServer } from '../../packages/vite/index.mjs';

export async function startViteReactExample(options = {}) {
  const root = resolve('examples/vite-react');
  const renderPage = createReactPageRenderer({
    React,
    ReactDOMServer: { renderToString },
    clientScripts: ['/src/entry-client.tsx'],
    documentLanguage: 'en',
  });
  return createAxrnetDevServer({
    root,
    renderPage,
    host: options.host ?? '127.0.0.1',
    port: options.port ?? Number(process.env.PORT ?? 3200),
    viteConfig: { logLevel: 'error', server: { strictPort: false } },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await startViteReactExample();
  console.log(`AXRNET Vite + React example running at http://${server.address.host}:${server.address.port}`);
  console.log('Try /, /about, /blog/hello-world, or /api/health');
  const shutdown = async () => { await server.close(); process.exit(0); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
