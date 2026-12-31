import type { Container } from '../container/container.js';
import type { RouteMatch } from './types.js';

export class Context {
  public readonly request: Request;
  public readonly url: URL;
  public readonly params: Readonly<Record<string, string>>;
  public readonly route: RouteMatch;
  public readonly responseHeaders = new Headers();
  public readonly requestId: string;
  public readonly container?: Container;
  private readonly values = new Map<string | symbol, unknown>();

  public constructor(request: Request, route: RouteMatch, options: { container?: Container; requestId?: string } = {}) {
    this.request = request;
    this.url = new URL(request.url);
    this.params = route.params;
    this.route = route;
    this.container = options.container;
    this.requestId = options.requestId ?? createRequestId(request);
    this.responseHeaders.set('x-request-id', this.requestId);
  }

  public get method(): string { return this.request.method.toUpperCase(); }
  public get pathname(): string { return this.url.pathname; }

  public json<T>(data: T, init: ResponseInit = {}): Response { return Response.json(data, init); }

  public text(data: string, init: ResponseInit = {}): Response {
    const headers = new Headers(init.headers);
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain; charset=utf-8');
    return new Response(data, { ...init, headers });
  }

  public redirect(location: string | URL, status: 301 | 302 | 303 | 307 | 308 = 302): Response {
    return Response.redirect(location, status);
  }

  public setHeader(name: string, value: string): void { this.responseHeaders.set(name, value); }
  public set<T>(key: string | symbol, value: T): void { this.values.set(key, value); }
  public get<T>(key: string | symbol): T | undefined { return this.values.get(key) as T | undefined; }
}

function createRequestId(request: Request): string {
  const supplied = request.headers.get('x-request-id');
  if (supplied && /^[A-Za-z0-9._-]{1,128}$/.test(supplied)) return supplied;
  return globalThis.crypto.randomUUID();
}
