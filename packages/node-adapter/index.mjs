import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { readdir, realpath, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';

/**
 * Create an unbound Node HTTP server for a Fetch-compatible AXRNET application.
 * Connect-compatible middleware can be attached before listening. This is used
 * by development integrations such as Vite middleware mode and its HMR server.
 *
 * @param {{ fetch(request: Request): Promise<Response> }} app
 * @param {{ port?: number, host?: string, backlog?: number }} [options]
 */
export function createNodeServer(app, options = {}) {
  let application = app;
  const middlewares = [];
  let listening = false;
  let closePromise;

  const closeServer = () => {
    if (closePromise) return closePromise;
    if (!listening) { closePromise = Promise.resolve(); return closePromise; }
    closePromise = new Promise((resolveClose, reject) => {
      server.close((error) => error ? reject(error) : resolveClose());
    });
    return closePromise;
  };

  const server = createServer((incoming, outgoing) => {
    void handleRequest(incoming, outgoing);
  });

  async function handleRequest(incoming, outgoing) {
    try {
      for (const middleware of middlewares) {
        const handled = await runConnectMiddleware(middleware, incoming, outgoing);
        if (handled) return;
      }

      const request = toWebRequest(incoming);
      const response = await application.fetch(request);
      writeWebResponse(incoming, outgoing, response);
    } catch {
      if (outgoing.headersSent) {
        outgoing.destroy();
        return;
      }
      outgoing.statusCode = 500;
      outgoing.setHeader('content-type', 'application/json; charset=utf-8');
      outgoing.end(JSON.stringify({ error: { code: 'ADAPTER_ERROR', message: 'Internal Server Error' } }));
    }
  }

  return {
    server,
    setApplication(nextApplication) {
      if (!nextApplication || typeof nextApplication.fetch !== 'function') {
        throw new TypeError('AXRNET application must provide fetch(request)');
      }
      application = nextApplication;
    },
    useMiddleware(middleware) {
      if (typeof middleware !== 'function') throw new TypeError('Middleware must be a Connect-compatible function');
      middlewares.push(middleware);
      return () => {
        const index = middlewares.indexOf(middleware);
        if (index >= 0) middlewares.splice(index, 1);
      };
    },
    async listen() {
      if (listening) throw new Error('Node adapter is already listening');
      const port = options.port ?? 3000;
      const host = options.host ?? '127.0.0.1';
      await new Promise((resolveListen, reject) => {
        const onError = (error) => reject(error);
        server.once('error', onError);
        server.listen({ port, host, backlog: options.backlog }, () => {
          server.off('error', onError);
          resolveListen();
        });
      });
      listening = true;
      const address = server.address();
      if (!address || typeof address === 'string') {
        await new Promise((resolveClose) => server.close(() => resolveClose()));
        listening = false;
        throw new Error('Node.js did not return a TCP server address');
      }
      return {
        server,
        address: { host: address.address, port: address.port, family: address.family },
        close: closeServer,
      };
    },
    close: closeServer,
  };
}

/** Start an HTTP server for any application implementing the Fetch API contract. */
export async function listen(app, options = {}) {
  const adapter = createNodeServer(app, options);
  for (const middleware of options.middlewares ?? []) adapter.useMiddleware(middleware);
  return adapter.listen();
}

function runConnectMiddleware(middleware, incoming, outgoing) {
  return new Promise((resolveMiddleware, rejectMiddleware) => {
    let settled = false;
    const cleanup = () => {
      outgoing.off('finish', onFinish);
      outgoing.off('close', onClose);
    };
    const settle = (handled, error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) rejectMiddleware(error);
      else resolveMiddleware(handled);
    };
    const onFinish = () => settle(true);
    const onClose = () => {
      if (outgoing.writableEnded || outgoing.writableFinished) settle(true);
      else settle(false);
    };
    outgoing.once('finish', onFinish);
    outgoing.once('close', onClose);
    try {
      const result = middleware(incoming, outgoing, (error) => settle(false, error));
      if (result && typeof result.then === 'function') result.catch((error) => settle(false, error));
      if (outgoing.writableEnded || outgoing.writableFinished) settle(true);
    } catch (error) {
      settle(false, error);
    }
  });
}

function writeWebResponse(incoming, outgoing, response) {
  outgoing.statusCode = response.status;
  outgoing.statusMessage = response.statusText;
  response.headers.forEach((value, name) => {
    if (name.toLowerCase() !== 'set-cookie') outgoing.setHeader(name, value);
  });
  const cookies = response.headers.getSetCookie?.();
  if (cookies?.length) outgoing.setHeader('set-cookie', cookies);
  if (incoming.method === 'HEAD' || response.body === null) {
    outgoing.end();
    return;
  }
  Readable.fromWeb(response.body).on('error', (error) => outgoing.destroy(error)).pipe(outgoing);
}

function toWebRequest(incoming) {
  const host = incoming.headers.host ?? 'localhost';
  const protocol = incoming.socket.encrypted ? 'https' : 'http';
  const url = new URL(incoming.url ?? '/', `${protocol}://${host}`);
  const headers = new Headers();
  for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
    const name = incoming.rawHeaders[index];
    const value = incoming.rawHeaders[index + 1];
    if (name !== undefined && value !== undefined) headers.append(name, value);
  }
  const method = (incoming.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return new Request(url, { method, headers });
  return new Request(url, { method, headers, body: Readable.toWeb(incoming), duplex: 'half' });
}

/** Recursively list supported app-router modules, returning paths rooted at `app/`. */
export async function scanAppDirectory(directory = 'app') {
  const root = resolve(directory);
  const rootName = 'app';
  const files = [];
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile() && /\.(?:tsx?|jsx?|mjs)$/i.test(entry.name)) {
        const relative = absolute.slice(root.length).replaceAll('\\', '/').replace(/^\/+/, '');
        files.push(`${rootName}/${relative}`);
      }
    }
  }
  await walk(root);
  return files;
}


const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.avif', 'image/avif'], ['.gif', 'image/gif'],
  ['.ico', 'image/x-icon'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
  ['.txt', 'text/plain; charset=utf-8'], ['.xml', 'application/xml; charset=utf-8'],
]);

/**
 * Serve files from a directory as Connect-compatible middleware.
 * It rejects traversal, decodes URL paths once, supports GET/HEAD and ETag revalidation.
 *
 * @param {{ root: string, prefix?: string, immutable?: boolean, maxAge?: number }} options
 */
export function staticFiles(options) {
  if (!options?.root) throw new TypeError('staticFiles requires a root directory');
  const root = resolve(options.root);
  let rootRealPathError;
  const rootRealPath = realpath(root).catch((error) => { rootRealPathError = error; return ''; });
  const prefix = normalizePrefix(options.prefix ?? '/');
  const maxAge = Math.max(0, Math.floor(options.maxAge ?? 0));
  const immutable = options.immutable ?? false;

  return async (request, response, next) => {
    const method = String(request.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return next();
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url ?? '/', `http://${request.headers?.host ?? 'localhost'}`).pathname);
    } catch {
      response.statusCode = 400;
      response.end('Bad Request');
      return;
    }
    if (!pathname.startsWith(prefix)) return next();
    const relativePath = pathname.slice(prefix.length).replace(/^\/+/, '');
    const pathParts = relativePath.split(/[\\/]/);
    if (!relativePath || relativePath.includes('\0') || pathParts.some((part) => part === '..' || part === '.' || part.startsWith('.'))) return next();
    const filePath = resolve(root, relativePath);
    const rel = relative(root, filePath);
    if (rel === '..' || rel.startsWith(`..${sep}`) || resolve(filePath) === root) return next();

    let info;
    let fileRealPath;
    try {
      [info, fileRealPath] = await Promise.all([stat(filePath), realpath(filePath)]);
    } catch (error) { if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return next(); throw error; }
    const canonicalRoot = await rootRealPath;
    if (!canonicalRoot) throw rootRealPathError ?? new Error('Static file root cannot be resolved');
    const canonicalRelative = relative(canonicalRoot, fileRealPath);
    if (canonicalRelative === '..' || canonicalRelative.startsWith(`..${sep}`) || !info.isFile()) return next();

    const etag = `W/"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;
    response.setHeader('etag', etag);
    response.setHeader('last-modified', info.mtime.toUTCString());
    response.setHeader('content-type', CONTENT_TYPES.get(extname(filePath).toLowerCase()) ?? 'application/octet-stream');
    response.setHeader('content-length', String(info.size));
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('cache-control', immutable ? `public, max-age=${Math.max(31536000, maxAge)}, immutable` : `public, max-age=${maxAge}`);
    if (request.headers?.['if-none-match'] === etag) {
      response.statusCode = 304;
      response.removeHeader('content-length');
      response.end();
      return;
    }
    response.statusCode = 200;
    if (method === 'HEAD') { response.end(); return; }
    await new Promise((resolveStream, rejectStream) => {
      const stream = createReadStream(filePath);
      stream.once('error', rejectStream);
      response.once('finish', resolveStream);
      response.once('close', resolveStream);
      stream.pipe(response);
    });
  };
}

function normalizePrefix(value) {
  if (!value.startsWith('/')) throw new TypeError('Static file prefix must start with /');
  return value === '/' ? '/' : `${value.replace(/\/+$/, '')}/`;
}
