import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Generate HTML files for static App Router pages.
 * Dynamic pages must export generateStaticParams(); unknown dynamic paths are reported as skipped.
 */
export async function generateStaticSite(options) {
  const { manifest, loadModule, renderPage } = options ?? {};
  if (!manifest?.routes || typeof loadModule !== 'function' || typeof renderPage !== 'function') {
    throw new TypeError('generateStaticSite requires manifest, loadModule and renderPage.');
  }
  const outputDirectory = resolve(options.outputDirectory ?? 'dist/static');
  const baseUrl = new URL(options.baseUrl ?? 'http://axrnet.local');
  const strictDynamic = options.strictDynamic ?? false;
  const generated = [];
  const skipped = [];
  const seen = new Set();

  await mkdir(outputDirectory, { recursive: true });
  for (const route of manifest.routes.filter((item) => item.kind === 'page')) {
    const module = await loadModule(route.file);
    if (module.dynamic === 'force-dynamic') {
      skipped.push({ route: route.file, reason: 'Route is explicitly configured for dynamic rendering.' });
      continue;
    }
    const isDynamic = /(^|\/)(?::[A-Za-z]|\[\.\.\.?)/.test(route.pattern);
    let parameterSets = [{}];
    if (isDynamic) {
      if (typeof module.generateStaticParams !== 'function') {
        const reason = `Dynamic route ${route.file} does not export generateStaticParams().`;
        if (strictDynamic) throw new Error(reason);
        skipped.push({ route: route.file, reason });
        continue;
      }
      parameterSets = await module.generateStaticParams();
      if (!Array.isArray(parameterSets)) throw new TypeError(`generateStaticParams() in ${route.file} must return an array.`);
    }

    for (const params of parameterSets) {
      const pathname = fillRoutePattern(route.pattern, params);
      if (seen.has(pathname)) throw new Error(`Static route collision for ${pathname}.`);
      seen.add(pathname);
      const url = new URL(pathname, baseUrl);
      const request = new Request(url, { method: 'GET' });
      const context = { request, url, params, method: 'GET' };
      const [layoutModules, props, pageMetadata] = await Promise.all([
        Promise.all(route.layouts.map((file) => loadModule(file))),
        module.loader ? module.loader(context) : Promise.resolve({}),
        resolveMetadata(module, context),
      ]);
      const layoutMetadata = await Promise.all(layoutModules.map((layout) => resolveMetadata(layout, context)));
      const loadingModule = route.loadingFile ? await loadModule(route.loadingFile) : undefined;
      const response = await renderPage({
        route,
        component: module.default,
        layouts: layoutModules.map((layout) => layout.default),
        props,
        metadata: mergeMetadata(...layoutMetadata, pageMetadata),
        context,
        ...(loadingModule?.default !== undefined ? { loading: loadingModule.default } : {}),
      });
      if (!(response instanceof Response)) throw new TypeError(`renderPage for ${pathname} did not return a Response.`);
      if (!response.ok) throw new Error(`Static render for ${pathname} returned HTTP ${response.status}.`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const destination = staticFilePath(outputDirectory, pathname);
      await mkdir(dirname(destination), { recursive: true });
      const temporary = `${destination}.${randomUUID()}.tmp`;
      await writeFile(temporary, bytes, { flag: 'wx' });
      await rename(temporary, destination);
      generated.push({ pathname, file: relative(outputDirectory, destination).split(sep).join('/'), status: response.status });
      await options.onRoute?.({ route, pathname, file: destination });
    }
  }

  const manifestFile = resolve(outputDirectory, '_axrnet', 'prerender-manifest.json');
  await mkdir(dirname(manifestFile), { recursive: true });
  await writeFile(manifestFile, `${JSON.stringify({ framework: 'AXRNET', version: 1, generated, skipped }, null, 2)}\n`, 'utf8');
  return { outputDirectory, manifestFile, generated, skipped };
}

function fillRoutePattern(pattern, params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new TypeError('Static route params must be an object.');
  const result = [];
  const segments = pattern.split('/').filter(Boolean);
  for (const segment of segments) {
    const dynamic = /^:([A-Za-z][A-Za-z0-9_]*)$/.exec(segment);
    const catchAll = /^\[\.\.\.([A-Za-z][A-Za-z0-9_]*)\]$/.exec(segment);
    const optionalCatchAll = /^\[\[\.\.\.([A-Za-z][A-Za-z0-9_]*)\]\]$/.exec(segment);
    if (dynamic) {
      const value = params[dynamic[1]];
      if (typeof value !== 'string' || value.length === 0) throw new TypeError(`Missing string route parameter "${dynamic[1]}".`);
      result.push(encodeSegment(value, dynamic[1]));
    } else if (catchAll || optionalCatchAll) {
      const name = (catchAll ?? optionalCatchAll)[1];
      const value = params[name];
      if (value === undefined && optionalCatchAll) continue;
      const values = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
      if (values.length === 0 && catchAll) throw new TypeError(`Missing catch-all route parameter "${name}".`);
      if (values.some((item) => typeof item !== 'string' || item.length === 0)) throw new TypeError(`Invalid catch-all route parameter "${name}".`);
      result.push(...values.map((item) => encodeSegment(item, name)));
    } else {
      result.push(segment);
    }
  }
  return `/${result.join('/')}` || '/';
}

function encodeSegment(value, name) {
  if (value === '.' || value === '..' || value.includes('/') || value.includes('\\') || value.includes('\0')) {
    throw new TypeError(`Unsafe value for route parameter "${name}".`);
  }
  return encodeURIComponent(value);
}

function staticFilePath(root, pathname) {
  const segments = pathname.split('/').filter(Boolean);
  const destination = resolve(root, ...segments, 'index.html');
  const rel = relative(root, destination);
  if (rel.startsWith(`..${sep}`) || rel === '..' || resolve(root, rel) !== destination) {
    throw new TypeError(`Static output path escapes the output directory: ${pathname}`);
  }
  return destination;
}

async function resolveMetadata(module, context) {
  return typeof module.metadata === 'function' ? module.metadata(context) : module.metadata ?? {};
}

function mergeMetadata(...values) {
  const result = {};
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'openGraph' && entry && typeof entry === 'object' && !Array.isArray(entry)) {
        result.openGraph = { ...(result.openGraph ?? {}), ...entry };
      } else result[key] = entry;
    }
  }
  return result;
}
