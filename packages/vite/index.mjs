import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

export { ViteAssets } from './dist/index.js';

/**
 * Start the AXRNET App Router on a Node HTTP server with Vite in middleware mode.
 * Vite owns TS/TSX transformation, SSR module loading, client assets and HMR.
 * React (or another view renderer) remains an explicitly supplied adapter.
 */
export async function createAxrnetDevServer(options = {}) {
  const root = resolve(options.root ?? process.cwd());
  const appDirectory = resolve(root, options.appDirectory ?? 'app');
  const routeManifestDebounceMs = options.routeManifestDebounceMs ?? 30;
  if (!Number.isFinite(routeManifestDebounceMs) || routeManifestDebounceMs < 0) {
    throw new RangeError('routeManifestDebounceMs must be a non-negative finite number');
  }
  const viteApi = options.vite ?? await import('vite');
  const appApi = options.appApi ?? await import('@axrnet/app');
  const nodeApi = options.nodeAdapter ?? await import('@axrnet/node-adapter');

  const files = await nodeApi.scanAppDirectory(appDirectory);
  const manifest = appApi.createAppManifest(files);
  if (!manifest.routes.length && !options.allowEmptyApp) {
    throw new Error(`No AXRNET routes found in ${appDirectory}. Add app/page.tsx or app/api/.../route.ts.`);
  }

  const placeholder = { fetch: async () => new Response('AXRNET is starting', { status: 503 }) };
  const adapter = nodeApi.createNodeServer(placeholder, {
    host: options.host ?? process.env.HOST ?? '127.0.0.1',
    port: options.port ?? Number(process.env.PORT ?? 3000),
  });
  let viteServer;
  let handle;
  let watcher;
  let watcherListener;
  let refreshTimer;
  let refreshQueue = Promise.resolve();
  let closed = false;
  let closePromise;

  const detachManifestWatcher = () => {
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    refreshTimer = undefined;
    if (watcher && watcherListener) {
      try {
        if (typeof watcher.off === 'function') watcher.off('all', watcherListener);
        else if (typeof watcher.removeListener === 'function') watcher.removeListener('all', watcherListener);
      } catch (error) { reportManifestError(error); }
    }
    watcherListener = undefined;
  };

  const reportManifestError = (error) => {
    try { options.onManifestError?.(error); } catch { /* diagnostics must not break the dev server */ }
  };

  const refreshRouteManifest = () => {
    refreshQueue = refreshQueue.then(async () => {
      if (closed) return;
      try {
        const nextFiles = await nodeApi.scanAppDirectory(appDirectory);
        const nextManifest = appApi.createAppManifest(nextFiles);
        if (closed) return;
        if (JSON.stringify(manifest) === JSON.stringify(nextManifest)) return;

        // Keep the manifest object identity stable: the App Router and the handle
        // returned to callers both reference this object.
        for (const key of Object.keys(manifest)) delete manifest[key];
        Object.assign(manifest, nextManifest);
        try { viteServer.ws?.send?.({ type: 'full-reload' }); }
        catch (error) { reportManifestError(error); }
      } catch (error) {
        // A malformed intermediate filesystem state (for example a duplicate
        // route during a rename) must not replace the last known-good manifest.
        reportManifestError(error);
      }
    });
    return refreshQueue;
  };

  const scheduleRouteManifestRefresh = () => {
    if (closed) return;
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refreshRouteManifest();
    }, routeManifestDebounceMs);
  };

  try {
    const userServer = options.viteConfig?.server && typeof options.viteConfig.server === 'object'
      ? options.viteConfig.server
      : {};
    const userHmr = userServer.hmr && typeof userServer.hmr === 'object' ? userServer.hmr : {};
    viteServer = await viteApi.createServer({
      ...(options.viteConfig ?? {}),
      root,
      appType: 'custom',
      server: {
        ...userServer,
        middlewareMode: true,
        hmr: { ...userHmr, server: adapter.server },
      },
    });

    let serverActions = options.serverActions;
    if (options.serverActionsModule && options.serverActionSecret) {
      if (Buffer.byteLength(options.serverActionSecret) < 32) throw new RangeError('AXRNET Server Action secret must contain at least 32 bytes.');
      const registryModule = await viteServer.ssrLoadModule(toViteModuleId(options.serverActionsModule));
      const registry = registryModule.serverActions ?? registryModule.default;
      if (!registry || typeof registry !== 'object' || Array.isArray(registry)) {
        throw new TypeError(`Server Action module ${options.serverActionsModule} must export a serverActions object.`);
      }
      const { createServerActionHandler } = await import('@axrnet/app/actions');
      serverActions = {
        path: options.serverActionsPath ?? '/__axrnet/action',
        handle: createServerActionHandler({ secret: options.serverActionSecret, actions: registry }),
      };
    }

    const renderPage = options.renderPage
      ? async (input) => transformViteHtmlResponse(
        await options.renderPage(input),
        viteServer,
        input.context.url,
      )
      : undefined;

    const router = appApi.createAppRouter({
      manifest,
      loadModule: async (file) => viteServer.ssrLoadModule(toViteModuleId(file)),
      ...(renderPage ? { renderPage } : {}),
      ...(options.pageCache ? { pageCache: options.pageCache } : {}),
      ...(options.cacheKey ? { cacheKey: options.cacheKey } : {}),
      ...(options.onError ? { onError: options.onError } : {}),
      ...(serverActions ? { serverActions } : {}),
    });
    adapter.setApplication(router);
    adapter.useMiddleware(viteServer.middlewares);

    watcher = viteServer.watcher;
    if (watcher && typeof watcher.on === 'function') {
      watcherListener = (event, changedPath) => {
        if (!['add', 'unlink', 'addDir', 'unlinkDir'].includes(event) || typeof changedPath !== 'string') return;
        if (!isPathInsideDirectory(appDirectory, changedPath, root)) return;
        const relativePath = normalizePath(relative(appDirectory, resolveWatchPath(changedPath, root)));
        if (event === 'addDir' || event === 'unlinkDir' || /\.(?:tsx?|jsx?|mjs)$/i.test(relativePath)) {
          scheduleRouteManifestRefresh();
        }
      };
      watcher.on('all', watcherListener);
      watcher.add?.(appDirectory);
    }

    handle = await adapter.listen();

    return {
      address: handle.address,
      manifest,
      vite: viteServer,
      server: handle.server,
      close() {
        if (closePromise) return closePromise;
        closed = true;
        detachManifestWatcher();
        closePromise = (async () => {
          await refreshQueue;
          const results = await Promise.allSettled([handle.close(), viteServer.close()]);
          const failed = results.find((result) => result.status === 'rejected');
          if (failed?.status === 'rejected') throw failed.reason;
        })();
        return closePromise;
      },
    };
  } catch (error) {
    closed = true;
    detachManifestWatcher();
    await refreshQueue.catch(() => {});
    await Promise.allSettled([
      handle?.close?.() ?? adapter.close(),
      viteServer?.close?.() ?? Promise.resolve(),
    ]);
    throw error;
  }
}


const REACT_REFRESH_PREAMBLE_MARKER = '__vite_plugin_react_preamble_installed__';

/**
 * Run Vite's HTML transforms for App Router HTML responses. Vite's Connect
 * middleware does not transform HTML produced directly by a Fetch router, so
 * plugin hooks such as @vitejs/plugin-react's refresh preamble would otherwise
 * be missing from SSR documents.
 */
async function transformViteHtmlResponse(response, viteServer, requestUrl) {
  const transformIndexHtml = viteServer?.transformIndexHtml;
  const contentType = response?.headers?.get?.('content-type') ?? '';
  if (typeof transformIndexHtml !== 'function'
    || !contentType.toLowerCase().includes('text/html')
    || response.body === null) {
    return response;
  }

  const url = `${requestUrl.pathname}${requestUrl.search}`;
  const headers = new Headers(response.headers);
  // The transformed body may have a different byte length.
  headers.delete('content-length');

  if (response.headers.get('x-axrnet-render-mode') === 'stream') {
    // Preserve streaming SSR: ask Vite to transform an empty document shell,
    // extract the React Refresh preamble, then inject it when the streamed head
    // is emitted. Buffering the full React stream would defeat streaming SSR.
    const shell = '<!doctype html><html><head></head><body></body></html>';
    const transformedShell = await transformIndexHtml.call(viteServer, url, shell, url);
    const preamble = extractReactRefreshPreamble(transformedShell);
    if (!preamble) return response;
    return new Response(injectBeforeHeadClose(response.body, preamble), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  const html = await response.text();
  if (html.includes(REACT_REFRESH_PREAMBLE_MARKER)) {
    return new Response(html, { status: response.status, statusText: response.statusText, headers });
  }
  const transformedHtml = await transformIndexHtml.call(viteServer, url, html, url);
  return new Response(transformedHtml, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function extractReactRefreshPreamble(html) {
  const scripts = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? [];
  return scripts.find((script) => script.includes(REACT_REFRESH_PREAMBLE_MARKER)) ?? '';
}

/** Inject a script before </head> while retaining Web Stream backpressure. */
function injectBeforeHeadClose(body, injection) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const marker = '</head>';
  let pending = '';
  let injected = false;
  let completed = false;

  return new ReadableStream({
    async pull(controller) {
      if (completed) return;
      try {
        while (true) {
          const { value, done } = await reader.read();
          const decoded = done ? decoder.decode() : decoder.decode(value, { stream: true });

          if (injected) {
            if (decoded) controller.enqueue(encoder.encode(decoded));
            if (done) {
              completed = true;
              controller.close();
            }
            return;
          }

          pending += decoded;
          const headEnd = pending.toLowerCase().indexOf(marker);
          if (headEnd >= 0) {
            const currentHead = pending.slice(0, headEnd);
            if (!currentHead.includes(REACT_REFRESH_PREAMBLE_MARKER)) {
              pending = `${currentHead}${injection}${pending.slice(headEnd)}`;
            }
            if (pending) controller.enqueue(encoder.encode(pending));
            pending = '';
            injected = true;
            if (done) {
              completed = true;
              controller.close();
            }
            return;
          }

          if (done) {
            if (pending) controller.enqueue(encoder.encode(pending));
            pending = '';
            completed = true;
            controller.close();
            return;
          }

          // Keep enough trailing text to detect </head> even when it is split
          // across two or more incoming stream chunks.
          const safeLength = Math.max(0, pending.length - marker.length + 1);
          if (safeLength > 0) {
            controller.enqueue(encoder.encode(pending.slice(0, safeLength)));
            pending = pending.slice(safeLength);
            return;
          }
        }
      } catch (error) {
        completed = true;
        controller.error(error);
        await reader.cancel(error).catch(() => undefined);
      }
    },
    async cancel(reason) {
      completed = true;
      await reader.cancel(reason);
    },
  });
}

/**
 * Build the browser entry and the Node SSR entry into a deterministic AXRNET output tree.
 * The generated client manifest is validated and copied into the framework build manifest.
 */
export async function buildAxrnetApp(options = {}) {
  const root = resolve(options.root ?? process.cwd());
  const clientEntry = options.clientEntry ?? 'src/entry-client.tsx';
  const serverEntry = options.serverEntry ?? 'src/entry-server.tsx';
  const outDir = options.outDir ?? '.axrnet';
  const clientOutDir = resolve(root, outDir, 'client');
  const serverOutDir = resolve(root, outDir, 'server');
  const viteApi = options.vite ?? await import('vite');

  await Promise.all([
    assertFile(resolve(root, clientEntry), 'client entry'),
    assertFile(resolve(root, serverEntry), 'server entry'),
  ]);

  const baseConfig = options.viteConfig ?? {};
  await viteApi.build({
    ...baseConfig,
    root,
    appType: 'custom',
    build: {
      ...(baseConfig.build ?? {}),
      outDir: relative(root, clientOutDir).replaceAll('\\', '/'),
      emptyOutDir: true,
      manifest: true,
      ssrManifest: true,
      rollupOptions: {
        ...(baseConfig.build?.rollupOptions ?? {}),
        input: resolve(root, clientEntry),
        output: {
          ...(baseConfig.build?.rollupOptions?.output ?? {}),
          entryFileNames: 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  });

  await viteApi.build({
    ...baseConfig,
    root,
    appType: 'custom',
    build: {
      ...(baseConfig.build ?? {}),
      outDir: relative(root, serverOutDir).replaceAll('\\', '/'),
      emptyOutDir: true,
      // The SSR bundle executes in the configured Node runtime, not in browsers.
      target: options.serverTarget ?? 'node22',
      ssr: resolve(root, serverEntry),
      rollupOptions: {
        ...(baseConfig.build?.rollupOptions ?? {}),
        input: undefined,
        output: {
          ...(baseConfig.build?.rollupOptions?.output ?? {}),
          entryFileNames: 'entry-server.js',
          chunkFileNames: 'chunks/[name]-[hash].js',
        },
      },
    },
  });

  const manifestPath = resolve(clientOutDir, '.vite', 'manifest.json');
  let clientManifest;
  try { clientManifest = JSON.parse(await readFile(manifestPath, 'utf8')); }
  catch (error) { throw new Error(`Vite client manifest was not produced at ${manifestPath}`, { cause: error }); }
  const normalizedClientEntry = clientEntry.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!clientManifest[normalizedClientEntry]?.file) {
    throw new Error(`Vite manifest does not contain client entry "${normalizedClientEntry}"`);
  }

  const output = {
    framework: 'AXRNET',
    version: options.version ?? '0.9.7',
    builtAt: new Date().toISOString(),
    clientEntry: normalizedClientEntry,
    clientFile: clientManifest[normalizedClientEntry].file,
    clientManifest,
    serverEntry: resolve(serverOutDir, 'entry-server.js'),
  };
  const buildManifestPath = resolve(root, outDir, 'build-manifest.json');
  await mkdir(dirname(buildManifestPath), { recursive: true });
  await writeFile(buildManifestPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  return { ...output, buildManifestPath, clientOutDir, serverOutDir };
}

/** Return a small, opinionated baseline config for AXRNET applications. */
export function createAxrnetViteConfig(options = {}) {
  return {
    root: options.root,
    appType: 'custom',
    plugins: Array.isArray(options.plugins) ? [...options.plugins] : [],
    base: options.base ?? '/',
    resolve: { dedupe: ['react', 'react-dom'], ...(options.resolve ?? {}) },
    server: { host: options.host ?? '127.0.0.1', port: options.port ?? 3000, ...(options.server ?? {}) },
    build: { manifest: true, ...(options.build ?? {}) },
  };
}

function normalizePath(value) {
  return value.replaceAll('\\', '/');
}

function resolveWatchPath(file, root) {
  return resolve(isAbsolute(file) ? file : root, isAbsolute(file) ? '' : file);
}

function isPathInsideDirectory(directory, file, root) {
  const absolute = resolveWatchPath(file, root);
  const pathFromDirectory = normalizePath(relative(directory, absolute));
  return pathFromDirectory === '' || (pathFromDirectory !== '..' && !pathFromDirectory.startsWith('../') && !pathFromDirectory.startsWith('/'));
}

function toViteModuleId(file) {
  const normalized = String(file).replaceAll('\\', '/').replace(/^\.\//, '');
  return normalized.startsWith('/') ? normalized : `/${normalized}`;
}

async function assertFile(path, label) {
  try { await access(path); }
  catch (error) { throw new Error(`AXRNET ${label} not found: ${path}`, { cause: error }); }
}
