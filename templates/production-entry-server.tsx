import React from 'react';
import { renderToString } from 'react-dom/server';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createAppManifest, createAppRouter, type AppRouteModule } from '@axrnet/app';
import { createServerActionHandler } from '@axrnet/app/actions';
import { serverActions } from './server-actions';
import { createReactPageRenderer } from '@axrnet/react';
import { FileSystemPageCache } from '@axrnet/ssr/cache';
import { ViteAssets } from '@axrnet/vite';
import { createNodeServer, staticFiles } from '@axrnet/node-adapter';

// Eagerly bundle the application's server route modules into the production entry.
const modules = import.meta.glob('/app/**/*.{js,jsx,ts,tsx,mjs}', { eager: true });
const files = Object.keys(modules).map((file) => file.replace(/^\//, ''));
const manifest = createAppManifest(files);
const clientManifestPath = resolve('.axrnet/client/.vite/manifest.json');
const clientManifest = JSON.parse(await readFile(clientManifestPath, 'utf8'));
const clientAssets = new ViteAssets(clientManifest).resolve('src/entry-client.tsx');
const clientFile = clientManifest['src/entry-client.tsx']?.file;
if (!clientFile) throw new Error('AXRNET client entry is missing from the Vite manifest');

const renderPage = createReactPageRenderer({
  React,
  ReactDOMServer: { renderToString },
  clientEntry: '/' + clientFile,
  clientStyles: clientAssets.styles,
  clientPreloads: clientAssets.preloads,
  documentLanguage: process.env.AXRNET_LANG ?? 'en',
});

const actionSecret = process.env.AXRNET_ACTION_SECRET;
if (actionSecret && Buffer.byteLength(actionSecret) < 32) {
  throw new Error('AXRNET_ACTION_SECRET must contain at least 32 bytes.');
}
const actionHandler = actionSecret
  ? createServerActionHandler({ secret: actionSecret, actions: serverActions })
  : undefined;

const app = createAppRouter({
  manifest,
  loadModule: async (file) => {
    const module = modules['/' + file];
    if (!module) throw new Error('AXRNET server module not found: ' + file);
    return module as AppRouteModule;
  },
  renderPage,
  pageCache: new FileSystemPageCache({ directory: resolve('.axrnet/cache') }),
  ...(actionHandler ? { serverActions: { handle: actionHandler } } : {}),
});

const server = createNodeServer(app, {
  host: process.env.HOST ?? '0.0.0.0',
  port: Number(process.env.PORT ?? 3000),
});
server.useMiddleware(staticFiles({
  root: resolve('.axrnet/client/assets'),
  prefix: '/assets/',
  immutable: true,
  maxAge: 31536000,
}));
server.useMiddleware(staticFiles({ root: resolve('.axrnet/client'), maxAge: 3600 }));

const handle = await server.listen();
console.log('AXRNET production server running at http://' + handle.address.host + ':' + handle.address.port);

// Stop accepting new connections and let active requests finish before exiting.
let shutdownPromise: Promise<void> | undefined;
function shutdown(signal: NodeJS.Signals): void {
  if (shutdownPromise) return;
  console.log(`AXRNET received ${signal}; shutting down gracefully.`);
  shutdownPromise = handle.close().then(() => {
    console.log('AXRNET production server stopped.');
    if (process.connected) process.disconnect();
  }).catch((error: unknown) => {
    console.error('AXRNET production server shutdown failed:', error);
    process.exitCode = 1;
    if (process.connected) process.disconnect();
  });
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.on('message', (message: unknown) => {
  if (!message || typeof message !== 'object') return;
  const command = message as { type?: unknown; signal?: unknown };
  if (command.type === 'axrnet:shutdown') {
    shutdown(command.signal === 'SIGTERM' ? 'SIGTERM' : 'SIGINT');
  }
});
