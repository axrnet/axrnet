import type { Container } from '../container/container.js';
import type { RouteMatch } from './types.js';
export declare class Context {
    readonly request: Request;
    readonly url: URL;
    readonly params: Readonly<Record<string, string>>;
    readonly route: RouteMatch;
    readonly responseHeaders: Headers;
    readonly requestId: string;
    readonly container?: Container;
    private readonly values;
    constructor(request: Request, route: RouteMatch, options?: {
        container?: Container;
        requestId?: string;
    });
    get method(): string;
    get pathname(): string;
    json<T>(data: T, init?: ResponseInit): Response;
    text(data: string, init?: ResponseInit): Response;
    redirect(location: string | URL, status?: 301 | 302 | 303 | 307 | 308): Response;
    setHeader(name: string, value: string): void;
    set<T>(key: string | symbol, value: T): void;
    get<T>(key: string | symbol): T | undefined;
}
//# sourceMappingURL=context.d.ts.map