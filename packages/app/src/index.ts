export type AppRouteKind = 'page' | 'api';
export type RouteParam = string | readonly string[];
export type RouteParams = Readonly<Record<string, RouteParam>>;

export interface AppRoute {
  readonly id: string;
  readonly file: string;
  readonly kind: AppRouteKind;
  readonly pathname: string;
  readonly pattern: string;
  readonly parameterNames: readonly string[];
  readonly priority: number;
  readonly layouts: readonly string[];
  readonly loadingFile?: string;
  readonly errorFile?: string;
  readonly notFoundFile?: string;
  readonly templateFile?: string;
}

export interface AppManifest {
  readonly routes: readonly AppRoute[];
  readonly layoutFiles: readonly string[];
  /** All not-found modules, used to select the deepest matching segment boundary. */
  readonly notFoundFiles?: readonly string[];
  readonly notFoundFile?: string;
  /** Optional root-level fallback when route-level error boundaries fail. */
  readonly globalErrorFile?: string;
}

export class AppNotFoundError extends Error {
  public constructor(message = 'Not Found') {
    super(message);
    this.name = 'AppNotFoundError';
  }
}

/** Throw this from a page loader or page handler to render its nearest not-found boundary. */
export function notFound(): never {
  throw new AppNotFoundError();
}

interface ParsedPattern {
  readonly pattern: string;
  readonly parameterNames: readonly string[];
  readonly priority: number;
}

const SPECIAL_FILES = new Set(['layout', 'loading', 'error', 'not-found', 'template', 'default', 'global-error', 'middleware']);
const ROUTE_EXTENSIONS = /\.(?:tsx?|jsx?|mjs)$/i;

/**
 * Build a Next-style manifest from app-directory file paths.
 * Paths may use either slash convention and should be relative to the project root.
 */
export function createAppManifest(files: readonly string[]): AppManifest {
  const normalized = [...new Set(files.map(normalizeFilePath))].sort();
  const layouts = normalized.filter((file) => isSpecialFile(file, 'layout'));
  const notFoundFiles = normalized.filter((file) => isSpecialFile(file, 'not-found'));
  const globalErrorFile = normalized.find((file) => isSpecialFile(file, 'global-error') && file.slice(0, file.lastIndexOf('/')) === 'app');
  const routes: AppRoute[] = [];
  const seen = new Set<string>();

  for (const file of normalized) {
    const base = basenameWithoutExtension(file);
    if (base !== 'page' && base !== 'route') continue;
    const kind: AppRouteKind = base === 'page' ? 'page' : 'api';
    const directory = file.slice(0, file.lastIndexOf('/'));
    const segments = visibleSegments(directory.replace(/^app\/?/, ''));
    const parsed = parseSegments(segments);
    const pathname = parsed.pattern === '/' ? '/' : parsed.pattern;
    const key = `${kind}:${canonicalizeRoutePattern(parsed.pattern)}`;
    if (seen.has(key)) throw new TypeError(`Duplicate ${kind} route pattern for ${pathname}`);
    seen.add(key);

    const relatedSpecial = normalized.filter((candidate) => {
      const special = basenameWithoutExtension(candidate);
      if (!SPECIAL_FILES.has(special)) return false;
      const specialDirectory = candidate.slice(0, candidate.lastIndexOf('/'));
      return isDirectoryPrefix(specialDirectory, directory);
    });
    const findNearestSpecial = (name: string): string | undefined => relatedSpecial
      .filter((candidate) => basenameWithoutExtension(candidate) === name)
      .sort((a, b) => b.length - a.length)[0];

    routes.push({
      id: `${kind}:${file}`,
      file,
      kind,
      pathname,
      pattern: parsed.pattern,
      parameterNames: parsed.parameterNames,
      priority: parsed.priority,
      layouts: layouts.filter((layout) => isDirectoryPrefix(layout.slice(0, layout.lastIndexOf('/')), directory)).sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)),
      ...(findNearestSpecial('loading') ? { loadingFile: findNearestSpecial('loading') } : {}),
      ...(findNearestSpecial('error') ? { errorFile: findNearestSpecial('error') } : {}),
      ...(findNearestSpecial('not-found') ? { notFoundFile: findNearestSpecial('not-found') } : {}),
      ...(findNearestSpecial('template') ? { templateFile: findNearestSpecial('template') } : {}),
    });
  }

  routes.sort((a, b) => compareRouteSpecificity(a, b) || a.pathname.localeCompare(b.pathname) || a.file.localeCompare(b.file));
  const rootNotFound = notFoundFiles.find((file) => file.slice(0, file.lastIndexOf('/')) === 'app');
  const defaultNotFound = rootNotFound ?? [...notFoundFiles].sort((a, b) => a.length - b.length)[0];
  return {
    routes,
    layoutFiles: layouts,
    ...(notFoundFiles.length ? { notFoundFiles } : {}),
    ...(defaultNotFound ? { notFoundFile: defaultNotFound } : {}),
    ...(globalErrorFile ? { globalErrorFile } : {}),
  };
}

export interface AppRouteMatch {
  readonly route: AppRoute;
  readonly params: RouteParams;
}

export function matchAppRoute(manifest: AppManifest, pathname: string, kind?: AppRouteKind): AppRouteMatch | undefined {
  const normalizedPath = normalizePathname(pathname);
  for (const route of manifest.routes) {
    if (kind && route.kind !== kind) continue;
    const match = matchPattern(route.pattern, normalizedPath, route.parameterNames);
    if (match) return { route, params: match };
  }
  return undefined;
}

export interface AppRouteContext {
  readonly request: Request;
  readonly url: URL;
  readonly params: RouteParams;
  readonly method: string;
}

export type AppRouteHandler = (context: AppRouteContext) => unknown | Response | Promise<unknown | Response>;

export interface AppRouteModule {
  readonly default?: unknown;
  readonly loader?: AppRouteHandler;
  readonly action?: AppRouteHandler;
  readonly metadata?: unknown | ((context: AppRouteContext) => unknown | Promise<unknown>);
  readonly GET?: AppRouteHandler;
  readonly POST?: AppRouteHandler;
  readonly PUT?: AppRouteHandler;
  readonly PATCH?: AppRouteHandler;
  readonly DELETE?: AppRouteHandler;
  readonly OPTIONS?: AppRouteHandler;
  readonly HEAD?: AppRouteHandler;
  /** Revalidate cached HTML after this many seconds; false means cache indefinitely. */
  readonly revalidate?: number | false;
  /** Force dynamic rendering or opt into static caching. */
  readonly dynamic?: 'auto' | 'force-static' | 'force-dynamic';
  /** Cache tags invalidated through the configured page cache. */
  readonly tags?: readonly string[];
  /** Enumerates dynamic route parameters for static generation. */
  readonly generateStaticParams?: () => readonly RouteParams[] | Promise<readonly RouteParams[]>;
}

export interface AppPageRenderInput {
  readonly route: AppRoute;
  readonly component: unknown;
  readonly layouts: readonly unknown[];
  readonly props: unknown;
  readonly metadata: unknown;
  readonly context: AppRouteContext;
  readonly loading?: unknown;
  readonly template?: unknown;
  readonly error?: unknown;
}

export interface AppPageCacheOptions {
  readonly revalidateSeconds: number | false;
  readonly tags?: readonly string[];
}

export interface AppPageCache {
  getOrRender(key: string, options: AppPageCacheOptions, render: () => Promise<Response>): Promise<Response>;
  revalidateTag(tag: string): Promise<number> | number;
}

export interface AppServerActionsMount {
  /** Request path used for the framework-managed Server Actions endpoint. */
  readonly path?: string;
  readonly handle: (request: Request) => Response | Promise<Response>;
}

export interface AppRouterOptions {
  readonly manifest: AppManifest;
  readonly loadModule: (file: string) => Promise<AppRouteModule>;
  readonly renderPage?: (page: AppPageRenderInput) => Response | Promise<Response>;
  readonly pageCache?: AppPageCache;
  readonly cacheKey?: (context: AppRouteContext) => string;
  readonly onError?: (error: unknown, context: AppRouteContext) => Response | Promise<Response>;
  readonly serverActions?: AppServerActionsMount;
}

/**
 * Runtime-neutral Fetch router for app/page and app/route convention files.
 * A UI renderer (React/Vue/Svelte) is injected; this package does not force a view library.
 */
export function createAppRouter(options: AppRouterOptions): { fetch(request: Request): Promise<Response> } {
  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const actionPath = options.serverActions?.path ?? '/__axrnet/action';
      if (options.serverActions && url.pathname === actionPath) {
        return options.serverActions.handle(request);
      }
      const match = matchAppRoute(options.manifest, url.pathname);
      const context: AppRouteContext = { request, url, params: match?.params ?? {}, method: request.method.toUpperCase() };
      if (!match) {
        const notFoundFile = selectNotFoundFile(options.manifest, url.pathname);
        if (notFoundFile && options.renderPage) {
          try {
            const notFoundModule = await options.loadModule(notFoundFile);
            const notFoundDirectory = notFoundFile.slice(0, notFoundFile.lastIndexOf('/'));
            const layoutFiles = options.manifest.layoutFiles
              .filter((file) => isDirectoryPrefix(file.slice(0, file.lastIndexOf('/')), notFoundDirectory))
              .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
            const layouts = await Promise.all(layoutFiles.map((file) => options.loadModule(file)));
            const response = await options.renderPage({
              route: { id: 'page:not-found', file: notFoundFile, kind: 'page', pathname: url.pathname, pattern: url.pathname, parameterNames: [], priority: 0, layouts: layoutFiles },
              component: notFoundModule.default,
              layouts: layouts.map((layout) => layout.default),
              props: {},
              metadata: await resolveModuleMetadata(notFoundModule, context) ?? { title: 'Not Found' },
              context,
            });
            return new Response(response.body, { status: 404, statusText: 'Not Found', headers: response.headers });
          } catch {
            return new Response('Not Found', { status: 404 });
          }
        }
        return new Response('Not Found', { status: 404 });
      }

      try {
        if (match.route.kind === 'api') {
          const module = await options.loadModule(match.route.file);
          const method = context.method === 'HEAD' ? 'HEAD' : context.method;
          const handler = module[method as keyof AppRouteModule] as AppRouteHandler | undefined
            ?? (method === 'HEAD' ? module.GET : undefined);
          if (method === 'OPTIONS' && !module.OPTIONS) {
            const allowed = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].filter((candidate) => candidate === 'OPTIONS' || typeof module[candidate as keyof AppRouteModule] === 'function' || (candidate === 'HEAD' && typeof module.GET === 'function'));
            return new Response(null, { status: 204, headers: { allow: allowed.join(', ') } });
          }
          if (!handler) return new Response('Method Not Allowed', { status: 405, headers: { allow: allowedMethods(module).join(', ') } });
          const result = await handler(context);
          const response = result instanceof Response ? result : Response.json(result ?? null);
          return context.method === 'HEAD' ? new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers }) : response;
        }

        if (context.method !== 'GET' && context.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
        if (!options.renderPage) return new Response('No page renderer is configured', { status: 501 });
        const module = await options.loadModule(match.route.file);
        const render = async (): Promise<Response> => {
          const [layoutModules, props, pageMetadata, loadingModule, templateModule] = await Promise.all([
            Promise.all(match.route.layouts.map((file) => options.loadModule(file))),
            module.loader ? module.loader(context) : Promise.resolve({}),
            resolveModuleMetadata(module, context),
            match.route.loadingFile ? options.loadModule(match.route.loadingFile) : Promise.resolve(undefined),
            match.route.templateFile ? options.loadModule(match.route.templateFile) : Promise.resolve(undefined),
          ]);
          const layoutMetadata = await Promise.all(layoutModules.map((layout) => resolveModuleMetadata(layout, context)));
          const metadata = mergeMetadata(...layoutMetadata, pageMetadata);
          return options.renderPage!({
            route: match.route,
            component: module.default,
            layouts: layoutModules.map((layout) => layout.default),
            props,
            metadata,
            context,
            ...(loadingModule?.default !== undefined ? { loading: loadingModule.default } : {}),
            ...(templateModule?.default !== undefined ? { template: templateModule.default } : {}),
          });
        };

        const revalidate = module.revalidate ?? (module.dynamic === 'force-static' ? false : undefined);
        const shouldCache = context.method === 'GET'
          && options.pageCache !== undefined
          && !request.headers.has('authorization')
          && !request.headers.has('cookie')
          && module.dynamic !== 'force-dynamic'
          && revalidate !== undefined
          && (revalidate === false || (Number.isInteger(revalidate) && revalidate > 0));
        const response = shouldCache
          ? await options.pageCache!.getOrRender(
            options.cacheKey?.(context) ?? `${url.origin}${url.pathname}${url.search}`,
            { revalidateSeconds: revalidate!, ...(module.tags ? { tags: module.tags } : {}) },
            render,
          )
          : await render();
        return context.method === 'HEAD' ? new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers }) : response;
      } catch (error) {
        if (error instanceof AppNotFoundError) {
          if (match.route.kind !== 'page') return new Response('Not Found', { status: 404 });
          const notFoundFile = match.route.notFoundFile ?? selectNotFoundFile(options.manifest, url.pathname);
          if (notFoundFile && options.renderPage) {
            try {
              const notFoundModule = await options.loadModule(notFoundFile);
              const notFoundDirectory = notFoundFile.slice(0, notFoundFile.lastIndexOf('/'));
              const layoutFiles = options.manifest.layoutFiles
                .filter((file) => isDirectoryPrefix(file.slice(0, file.lastIndexOf('/')), notFoundDirectory))
                .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
              const layouts = await Promise.all(layoutFiles.map((file) => options.loadModule(file)));
              const response = await options.renderPage({
                route: { ...match.route, file: notFoundFile, pathname: url.pathname, pattern: url.pathname, parameterNames: [], layouts: layoutFiles },
                component: notFoundModule.default,
                layouts: layouts.map((layout) => layout.default),
                props: {},
                metadata: await resolveModuleMetadata(notFoundModule, context) ?? { title: 'Not Found' },
                context,
              });
              return new Response(response.body, { status: 404, statusText: 'Not Found', headers: response.headers });
            } catch {
              return new Response('Not Found', { status: 404 });
            }
          }
          return new Response('Not Found', { status: 404 });
        }

        if (match.route.kind === 'page' && options.renderPage) {
          const boundaryFiles = [...new Set([match.route.errorFile, options.manifest.globalErrorFile].filter((file): file is string => Boolean(file)))];
          for (const boundaryFile of boundaryFiles) {
            try {
              const errorModule = await options.loadModule(boundaryFile);
              const isGlobalBoundary = boundaryFile === options.manifest.globalErrorFile;
              const layoutFiles = isGlobalBoundary ? [] : match.route.layouts;
              const layoutModules = await Promise.all(layoutFiles.map((file) => options.loadModule(file)));
              const errorResponse = await options.renderPage({
                route: match.route,
                component: errorModule.default,
                layouts: layoutModules.map((layout) => layout.default),
                props: { error: { message: 'Internal Server Error' } },
                metadata: await resolveModuleMetadata(errorModule, context),
                context,
                error: errorModule.default,
              });
              return new Response(errorResponse.body, { status: 500, statusText: 'Internal Server Error', headers: errorResponse.headers });
            } catch {
              // Try the root global-error boundary when a route-level boundary fails.
            }
          }
        }
        if (options.onError) return options.onError(error, context);
        return Response.json({ error: { code: 'APP_ROUTE_ERROR', message: 'Internal Server Error' } }, { status: 500 });
      }
    },
  };
}

async function resolveModuleMetadata(module: AppRouteModule, context: AppRouteContext): Promise<unknown> {
  return typeof module.metadata === 'function'
    ? (module.metadata as (ctx: AppRouteContext) => unknown | Promise<unknown>)(context)
    : module.metadata ?? {};
}

/** Child route metadata overrides parent layout metadata; Open Graph fields merge shallowly. */
export function mergeMetadata(...values: readonly unknown[]): Readonly<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  for (const value of values) {
    if (!isRecord(value)) continue;
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'openGraph' && isRecord(entry)) {
        const previousOpenGraph = result['openGraph'];
        result['openGraph'] = { ...(isRecord(previousOpenGraph) ? previousOpenGraph : {}), ...entry };
      } else if (key === 'title' && typeof entry === 'string' && isRecord(result['title']) && typeof result['title']['template'] === 'string') {
        result['title'] = { absolute: String(result['title']['template']).replaceAll('%s', entry) };
      } else if (key === 'title' && isRecord(entry) && isRecord(result['title'])) {
        result['title'] = { ...result['title'], ...entry };
      } else {
        result[key] = entry;
      }
    }
  }
  return result;
}

function allowedMethods(module: AppRouteModule): string[] {
  const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].filter((method) => typeof module[method as keyof AppRouteModule] === 'function');
  if (methods.includes('GET') && !methods.includes('HEAD')) methods.push('HEAD');
  return methods;
}

function parseSegments(segments: readonly string[]): ParsedPattern {
  const parameterNames: string[] = [];
  let priority = 0;
  const parts = segments.map((segment, index) => {
    const optionalCatch = /^\[\[\.\.\.([A-Za-z][A-Za-z0-9_]*)\]\]$/.exec(segment);
    const catchAll = /^\[\.\.\.([A-Za-z][A-Za-z0-9_]*)\]$/.exec(segment);
    const dynamic = /^\[([A-Za-z][A-Za-z0-9_]*)\]$/.exec(segment);
    const parameter = optionalCatch?.[1] ?? catchAll?.[1] ?? dynamic?.[1];
    if (parameter) {
      if (parameterNames.includes(parameter)) throw new TypeError(`Duplicate route parameter name: ${parameter}`);
      parameterNames.push(parameter);
    }
    if (optionalCatch) {
      if (index !== segments.length - 1) throw new TypeError('Optional catch-all route segments must be last');
      return `[[...${optionalCatch[1]}]]`;
    }
    if (catchAll) {
      if (index !== segments.length - 1) throw new TypeError('Catch-all route segments must be last');
      priority += 1;
      return `[...${catchAll[1]}]`;
    }
    if (dynamic) { priority += 10; return `:${dynamic[1]}`; }
    if (segment.includes('[') || segment.includes(']')) throw new TypeError(`Invalid dynamic route segment: ${segment}`);
    priority += 100;
    return segment;
  });
  return { pattern: parts.length ? `/${parts.join('/')}` : '/', parameterNames, priority };
}

function matchPattern(pattern: string, pathname: string, parameterNames: readonly string[]): RouteParams | undefined {
  const segments = pattern === '/' ? [] : pattern.slice(1).split('/');
  const pathSegments = pathname === '/' ? [] : pathname.slice(1).split('/');
  const params: Record<string, RouteParam> = {};
  let cursor = 0;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const optional = /^\[\[\.\.\.([A-Za-z][A-Za-z0-9_]*)\]\]$/.exec(segment);
    const catchAll = /^\[\.\.\.([A-Za-z][A-Za-z0-9_]*)\]$/.exec(segment);
    const dynamic = /^:([A-Za-z][A-Za-z0-9_]*)$/.exec(segment);
    if (optional) {
      const rest = pathSegments.slice(cursor);
      if (rest.length) params[optional[1]!] = decodeSegments(rest);
      cursor = pathSegments.length;
      break;
    }
    if (catchAll) {
      const rest = pathSegments.slice(cursor);
      if (!rest.length) return undefined;
      params[catchAll[1]!] = decodeSegments(rest);
      cursor = pathSegments.length;
      break;
    }
    const actual = pathSegments[cursor];
    if (actual === undefined) return undefined;
    if (dynamic) {
      params[dynamic[1]!] = safeDecode(actual);
    } else if (segment !== safeDecode(actual)) {
      return undefined;
    }
    cursor += 1;
  }
  if (cursor !== pathSegments.length) return undefined;
  if (parameterNames.length !== Object.keys(params).length && !pattern.includes('[[...')) return undefined;
  return params;
}

function canonicalizeRoutePattern(pattern: string): string {
  return pattern.split('/').map((segment) => {
    if (/^:[A-Za-z][A-Za-z0-9_]*$/.test(segment)) return ':dynamic';
    if (/^\[\.\.\.[A-Za-z][A-Za-z0-9_]*\]$/.test(segment)) return '[...catchall]';
    if (/^\[\[\.\.\.[A-Za-z][A-Za-z0-9_]*\]\]$/.test(segment)) return '[[...optional]]';
    return segment;
  }).join('/');
}

function compareRouteSpecificity(left: AppRoute, right: AppRoute): number {
  const leftSegments = left.pattern === '/' ? [] : left.pattern.slice(1).split('/');
  const rightSegments = right.pattern === '/' ? [] : right.pattern.slice(1).split('/');
  const count = Math.min(leftSegments.length, rightSegments.length);
  for (let index = 0; index < count; index += 1) {
    const rankDifference = routeSegmentRank(rightSegments[index]!) - routeSegmentRank(leftSegments[index]!);
    if (rankDifference !== 0) return rankDifference;
  }
  // An exact route must precede one whose remaining segment is an optional catch-all.
  if (leftSegments.length !== rightSegments.length) return leftSegments.length - rightSegments.length;
  return 0;
}

function routeSegmentRank(segment: string): number {
  if (/^\[\[\.\.\./.test(segment)) return 0;
  if (/^\[\.\.\./.test(segment)) return 1;
  if (segment.startsWith(':')) return 2;
  return 3;
}

function selectNotFoundFile(manifest: AppManifest, pathname: string): string | undefined {
  const candidates = manifest.notFoundFiles ?? (manifest.notFoundFile ? [manifest.notFoundFile] : []);
  const requestSegments = normalizePathname(pathname) === '/' ? [] : normalizePathname(pathname).slice(1).split('/').map(safeDecode);
  const matching = candidates.filter((file) => {
    const directory = file.slice(0, file.lastIndexOf('/'));
    const segments = visibleSegments(directory.replace(/^app\/?/, ''));
    const lastSegment = segments.at(-1);
    const hasOptionalCatchAll = lastSegment !== undefined && /^\[\[\.\.\./.test(lastSegment);
    if (segments.length > requestSegments.length && !hasOptionalCatchAll) return false;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!;
      if (/^\[\[\.\.\./.test(segment)) return true;
      if (/^\[\.\.\./.test(segment)) return index < requestSegments.length;
      if (/^\[[A-Za-z][A-Za-z0-9_]*\]$/.test(segment)) continue;
      if (segment !== requestSegments[index]) return false;
    }
    return true;
  });
  matching.sort((a, b) => {
    const aDepth = visibleSegments(a.slice(0, a.lastIndexOf('/')).replace(/^app\/?/, '')).length;
    const bDepth = visibleSegments(b.slice(0, b.lastIndexOf('/')).replace(/^app\/?/, '')).length;
    return bDepth - aDepth || b.length - a.length;
  });
  return matching[0];
}

function decodeSegments(segments: readonly string[]): readonly string[] { return segments.map(safeDecode); }
function safeDecode(value: string): string { try { return decodeURIComponent(value); } catch { return value; } }
function normalizePathname(pathname: string): string {
  if (!pathname.startsWith('/')) throw new TypeError('Route pathname must start with /');
  const normalized = pathname.replace(/\/{2,}/g, '/');
  return normalized.length > 1 ? normalized.replace(/\/$/, '') : '/';
}
function normalizeFilePath(file: string): string {
  const path = file.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/');
  if (!path.startsWith('app/')) throw new TypeError(`App route file must be inside app/: ${file}`);
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) throw new TypeError(`Invalid app route file path: ${file}`);
  if (!ROUTE_EXTENSIONS.test(path)) throw new TypeError(`Unsupported app file extension: ${file}`);
  return path;
}
function basenameWithoutExtension(file: string): string {
  const base = file.slice(file.lastIndexOf('/') + 1);
  return base.replace(ROUTE_EXTENSIONS, '');
}
function isSpecialFile(file: string, name: string): boolean { return basenameWithoutExtension(file) === name; }
function visibleSegments(path: string): string[] {
  return path.split('/').filter((segment) => segment && !/^\(.*\)$/.test(segment) && !segment.startsWith('@'));
}
function isDirectoryPrefix(prefix: string, target: string): boolean {
  const normalizedPrefix = prefix || 'app';
  const normalizedTarget = target || 'app';
  return normalizedTarget === normalizedPrefix || normalizedTarget.startsWith(`${normalizedPrefix}/`);
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
