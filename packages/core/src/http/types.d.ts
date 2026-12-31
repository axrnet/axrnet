import type { Context } from './context.js';
export type MaybePromise<T> = T | Promise<T>;
export type HandlerResult = unknown;
export type RouteHandler = (context: Context) => MaybePromise<HandlerResult>;
export type Next = () => Promise<HandlerResult>;
export type Middleware = (context: Context, next: Next) => MaybePromise<HandlerResult>;
export interface RouteOptions {
    readonly name?: string;
    readonly middleware?: readonly Middleware[];
    readonly summary?: string;
    readonly description?: string;
    readonly tags?: readonly string[];
    readonly operationId?: string;
    readonly deprecated?: boolean;
}
export interface RouteMatch {
    readonly method: string;
    readonly path: string;
    readonly params: Readonly<Record<string, string>>;
    readonly name?: string;
}
export interface RouteDescription {
    readonly method: string;
    readonly path: string;
    readonly name?: string;
    readonly summary?: string;
    readonly description?: string;
    readonly tags?: readonly string[];
    readonly operationId?: string;
    readonly deprecated?: boolean;
}
export interface RouteGroupOptions {
    readonly namePrefix?: string;
    readonly middleware?: readonly Middleware[];
}
//# sourceMappingURL=types.d.ts.map