import { Context } from './context.js';
import { Container } from '../container/container.js';
import {
  DuplicateRouteError,
  FrameworkError,
  MethodNotAllowedError,
  NotFoundError,
} from '../errors/framework-error.js';
import type { Middleware, RouteDescription, RouteHandler, RouteMatch, RouteOptions, RouteGroupOptions } from './types.js';

interface CompiledRoute extends RouteDescription {
  readonly pattern: RegExp;
  readonly parameterNames: readonly string[];
  readonly handler: RouteHandler;
  readonly middleware: readonly Middleware[];
}

export interface RouterOptions {
  readonly exposeErrors?: boolean;
  readonly container?: Container;
}

export interface RouteRegistrar {
  route(method: string, path: string, handler: RouteHandler, options?: RouteOptions): RouteRegistrar;
  get(path: string, handler: RouteHandler, options?: RouteOptions): RouteRegistrar;
  post(path: string, handler: RouteHandler, options?: RouteOptions): RouteRegistrar;
  put(path: string, handler: RouteHandler, options?: RouteOptions): RouteRegistrar;
  patch(path: string, handler: RouteHandler, options?: RouteOptions): RouteRegistrar;
  delete(path: string, handler: RouteHandler, options?: RouteOptions): RouteRegistrar;
  options(path: string, handler: RouteHandler, options?: RouteOptions): RouteRegistrar;
  head(path: string, handler: RouteHandler, options?: RouteOptions): RouteRegistrar;
}

export class Router {
  private readonly routes: CompiledRoute[] = [];
  private readonly middleware: Middleware[] = [];
  private readonly exposeErrors: boolean;
  private readonly container?: Container;
  private sealed = false;

  public constructor(options: RouterOptions = {}) {
    this.exposeErrors = options.exposeErrors ?? false;
    this.container = options.container;
  }

  public use(...middleware: Middleware[]): this {
    this.assertMutable();
    this.middleware.push(...middleware);
    return this;
  }

  public add(method: string, path: string, handler: RouteHandler, options: RouteOptions = {}): this {
    this.assertMutable();
    const normalizedMethod = method.toUpperCase();
    const normalizedPath = normalizePath(path);
    if (!/^[A-Z]+$/.test(normalizedMethod)) throw new TypeError(`Invalid HTTP method: ${method}`);
    if (this.routes.some((route) => route.method === normalizedMethod && route.path === normalizedPath)) {
      throw new DuplicateRouteError(normalizedMethod, normalizedPath);
    }
    if (options.name && this.routes.some((route) => route.name === options.name)) {
      throw new FrameworkError(`Duplicate route name: ${options.name}`, { code: 'DUPLICATE_ROUTE_NAME', statusCode: 500, expose: true });
    }
    const compiled = compilePath(normalizedPath);
    this.routes.push({
      method: normalizedMethod,
      path: normalizedPath,
      pattern: compiled.pattern,
      parameterNames: compiled.parameterNames,
      handler,
      middleware: options.middleware ?? [],
      ...(options.name ? { name: options.name } : {}),
      ...(options.summary ? { summary: options.summary } : {}),
      ...(options.description ? { description: options.description } : {}),
      ...(options.tags ? { tags: options.tags } : {}),
      ...(options.operationId ? { operationId: options.operationId } : {}),
      ...(options.deprecated !== undefined ? { deprecated: options.deprecated } : {}),
    });
    return this;
  }

  public get(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.add('GET', path, handler, options); }
  public post(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.add('POST', path, handler, options); }
  public put(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.add('PUT', path, handler, options); }
  public patch(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.add('PATCH', path, handler, options); }
  public delete(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.add('DELETE', path, handler, options); }
  public options(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.add('OPTIONS', path, handler, options); }
  public head(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.add('HEAD', path, handler, options); }

  public group(prefix: string, callback: (routes: RouteRegistrar) => void, options: RouteGroupOptions = {}): this {
    this.assertMutable();
    const group = new RouteGroup(this, normalizePrefix(prefix), options);
    callback(group);
    return this;
  }

  public url(name: string, params: Readonly<Record<string, string | number>> = {}): string {
    const route = this.routes.find((item) => item.name === name);
    if (!route) throw new FrameworkError(`Unknown route name: ${name}`, { code: 'ROUTE_NOT_FOUND', statusCode: 404, expose: true });
    return route.path.replace(/:([A-Za-z_$][\w$]*)|\*/g, (token, paramName: string | undefined) => {
      const key = paramName ?? 'wildcard';
      const value = params[key];
      if (value === undefined) throw new TypeError(`Missing route parameter "${key}" for route "${name}"`);
      return token === '*' ? String(value).split('/').map(encodeURIComponent).join('/') : encodeURIComponent(String(value));
    });
  }

  public async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    let matched: { route: CompiledRoute; params: Record<string, string> } | undefined;

    for (const route of this.routes) {
      if (route.method !== method && !(method === 'HEAD' && route.method === 'GET')) continue;
      const result = route.pattern.exec(url.pathname);
      if (result) { matched = { route, params: decodeParams(route.parameterNames, result) }; break; }
    }

    if (!matched) {
      const pathMatches = this.routes.filter((route) => route.pattern.test(url.pathname));
      if (pathMatches.length > 0) {
        const allowed = [...new Set(pathMatches.flatMap((route) => route.method === 'GET' ? ['GET', 'HEAD'] : [route.method]))].sort();
        if (!allowed.includes('OPTIONS')) allowed.push('OPTIONS');
        allowed.sort();
        if (method === 'OPTIONS') {
          const pseudoRoute: RouteMatch = { method: 'OPTIONS', path: url.pathname, params: {} };
          const scope = this.container?.createScope();
          const context = new Context(request, pseudoRoute, { container: scope });
          context.setHeader('allow', allowed.join(', '));
          try {
            const result = await compose(this.middleware, context, () => new Response(null, { status: 204 }));
            return normalizeResponse(result, context.responseHeaders);
          } catch (error) {
            return this.errorResponse(error, context);
          } finally {
            scope?.clearScope();
          }
        }
        const pseudoRoute: RouteMatch = { method, path: url.pathname, params: {} };
        const scope = this.container?.createScope();
        const context = new Context(request, pseudoRoute, { container: scope });
        context.setHeader('allow', allowed.join(', '));
        try {
          const result = await compose(this.middleware, context, () => this.errorResponse(new MethodNotAllowedError(allowed), context, { allow: allowed.join(', ') }));
          return normalizeResponse(result, context.responseHeaders);
        } catch (error) {
          return this.errorResponse(error, context);
        } finally {
          scope?.clearScope();
        }
      }
      const pseudoRoute: RouteMatch = { method, path: url.pathname, params: {} };
      const scope = this.container?.createScope();
      const context = new Context(request, pseudoRoute, { container: scope });
      try {
        const result = await compose(this.middleware, context, () => this.errorResponse(new NotFoundError(), context));
        return normalizeResponse(result, context.responseHeaders);
      } catch (error) {
        return this.errorResponse(error, context);
      } finally {
        scope?.clearScope();
      }
    }

    const route = matched.route;
    const routeMatch: RouteMatch = { method: route.method, path: route.path, params: matched.params, ...(route.name ? { name: route.name } : {}) };
    const scope = this.container?.createScope();
    const context = new Context(request, routeMatch, { container: scope });

    try {
      const result = await compose([...this.middleware, ...route.middleware], context, () => route.handler(context));
      const response = normalizeResponse(result, context.responseHeaders);
      if (method === 'HEAD') return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
      return response;
    } catch (error) {
      return this.errorResponse(error, context);
    } finally {
      scope?.clearScope();
    }
  }

  public seal(): void { this.sealed = true; }

  public describe(): readonly RouteDescription[] {
    return this.routes.map(({ method, path, name, summary, description, tags, operationId, deprecated }) => ({
      method, path,
      ...(name ? { name } : {}),
      ...(summary ? { summary } : {}),
      ...(description ? { description } : {}),
      ...(tags ? { tags } : {}),
      ...(operationId ? { operationId } : {}),
      ...(deprecated !== undefined ? { deprecated } : {}),
    }));
  }

  private assertMutable(): void {
    if (this.sealed) throw new Error('Router is sealed; routes and middleware can only be registered before the application becomes ready');
  }

  private errorResponse(error: unknown, context: Context | undefined, extraHeaders?: HeadersInit): Response {
    const frameworkError = error instanceof FrameworkError ? error : undefined;
    const status = frameworkError?.statusCode ?? 500;
    const code = frameworkError?.code ?? 'INTERNAL_ERROR';
    const message = frameworkError?.expose || this.exposeErrors
      ? error instanceof Error ? error.message : String(error)
      : 'Internal Server Error';
    const headers = new Headers(context?.responseHeaders);
    new Headers(extraHeaders).forEach((value, key) => headers.set(key, value));
    headers.set('content-type', 'application/json; charset=utf-8');
    if (error instanceof MethodNotAllowedError) headers.set('allow', error.allowedMethods.join(', '));
    return new Response(JSON.stringify({ error: { code, message } }), { status, headers });
  }
}

class RouteGroup implements RouteRegistrar {
  private readonly middleware: readonly Middleware[];
  private readonly namePrefix: string;
  public constructor(private readonly router: Router, private readonly prefix: string, options: RouteGroupOptions) {
    this.middleware = options.middleware ?? [];
    this.namePrefix = options.namePrefix ?? '';
  }
  public route(method: string, path: string, handler: RouteHandler, options: RouteOptions = {}): this {
    const name = options.name ? `${this.namePrefix}${options.name}` : undefined;
    this.router.add(method, joinPath(this.prefix, path), handler, {
      ...options,
      middleware: [...this.middleware, ...(options.middleware ?? [])],
      ...(name ? { name } : {}),
    });
    return this;
  }
  public get(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.route('GET', path, handler, options); }
  public post(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.route('POST', path, handler, options); }
  public put(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.route('PUT', path, handler, options); }
  public patch(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.route('PATCH', path, handler, options); }
  public delete(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.route('DELETE', path, handler, options); }
  public options(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.route('OPTIONS', path, handler, options); }
  public head(path: string, handler: RouteHandler, options?: RouteOptions): this { return this.route('HEAD', path, handler, options); }
}

async function compose(middleware: readonly Middleware[], context: Context, terminal: () => unknown | Promise<unknown>): Promise<unknown> {
  let lastIndex = -1;
  const dispatch = async (index: number): Promise<unknown> => {
    if (index <= lastIndex) throw new Error('next() was called more than once');
    lastIndex = index;
    const current = middleware[index];
    if (!current) return terminal();
    let nextCalled = false;
    return current(context, async () => {
      if (nextCalled) throw new Error('next() was called more than once');
      nextCalled = true;
      return dispatch(index + 1);
    });
  };
  return dispatch(0);
}

function normalizeResponse(result: unknown, inheritedHeaders: Headers): Response {
  if (result instanceof Response) {
    const headers = new Headers(result.headers);
    inheritedHeaders.forEach((value, key) => headers.set(key, value));
    return new Response(result.body, { status: result.status, statusText: result.statusText, headers });
  }
  const headers = new Headers(inheritedHeaders);
  if (result === undefined || result === null) return new Response(null, { status: 204, headers });
  if (typeof result === 'string') {
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain; charset=utf-8');
    return new Response(result, { status: 200, headers });
  }
  if (!headers.has('content-type')) headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(result), { status: 200, headers });
}

function normalizePath(path: string): string {
  if (!path.startsWith('/')) throw new TypeError(`Route path must start with "/": ${path}`);
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path || '/';
}
function normalizePrefix(prefix: string): string { return normalizePath(prefix); }
function joinPath(prefix: string, path: string): string {
  if (!path.startsWith('/')) throw new TypeError(`Route path must start with "/": ${path}`);
  return normalizePath(`${prefix === '/' ? '' : prefix}${path}` || '/');
}
function compilePath(path: string): { pattern: RegExp; parameterNames: string[] } {
  const parameterNames: string[] = [];
  const segments = path.split('/').map((segment) => {
    if (segment.startsWith(':')) {
      const name = segment.slice(1);
      if (!name || !/^[A-Za-z_$][\w$]*$/.test(name)) throw new TypeError(`Invalid route parameter in path: ${path}`);
      parameterNames.push(name);
      return '([^/]+)';
    }
    if (segment === '*') { parameterNames.push('wildcard'); return '(.*)'; }
    return escapeRegExp(segment);
  });
  return { pattern: new RegExp(`^${segments.join('/')}/?$`), parameterNames };
}
function decodeParams(names: readonly string[], match: RegExpExecArray): Record<string, string> {
  const params: Record<string, string> = {};
  names.forEach((name, index) => {
    const raw = match[index + 1] ?? '';
    try { params[name] = decodeURIComponent(raw); } catch { params[name] = raw; }
  });
  return params;
}
function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
