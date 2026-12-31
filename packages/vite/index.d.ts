export * from './dist/index.js';

export interface ViteConnectMiddleware {
  (request: any, response: any, next: (error?: unknown) => void): unknown;
}
export interface ViteWatcherLike {
  add?(paths: string | string[]): unknown;
  on(event: 'all', listener: (event: string, path: string) => void): unknown;
  off?(event: 'all', listener: (event: string, path: string) => void): unknown;
  removeListener?(event: 'all', listener: (event: string, path: string) => void): unknown;
}
export interface ViteWebSocketLike {
  send(payload: { readonly type: 'full-reload'; readonly path?: string }): void;
}
export interface ViteDevServerLike {
  readonly middlewares: ViteConnectMiddleware;
  readonly watcher?: ViteWatcherLike;
  readonly ws?: ViteWebSocketLike;
  ssrLoadModule(id: string): Promise<Record<string, unknown>>;
  transformIndexHtml?(url: string, html: string, originalUrl?: string): Promise<string>;
  close(): Promise<void>;
}
export interface ViteApiLike {
  createServer(config: Record<string, unknown>): Promise<ViteDevServerLike>;
  build(config: Record<string, unknown>): Promise<unknown>;
}
export interface AxrnetDevServerOptions {
  readonly root?: string;
  readonly appDirectory?: string;
  readonly host?: string;
  readonly port?: number;
  readonly allowEmptyApp?: boolean;
  /** Debounce structural app-directory changes before rebuilding the route manifest. Defaults to 30ms. */
  readonly routeManifestDebounceMs?: number;
  /** Receives route-manifest scan or validation errors; the last valid manifest remains active. */
  readonly onManifestError?: (error: unknown) => void;
  readonly pageCache?: import('@axrnet/app').AppPageCache;
  readonly cacheKey?: (context: import('@axrnet/app').AppRouteContext) => string;
  readonly renderPage?: (input: any) => Response | Promise<Response>;
  readonly onError?: (error: unknown, context: any) => Response | Promise<Response>;
  /** Load a server-only module with a `serverActions` export and mount it in development. */
  readonly serverActionsModule?: string;
  /** Unique secret with at least 32 bytes; never expose it to the browser bundle. */
  readonly serverActionSecret?: string;
  readonly serverActionsPath?: string;
  readonly serverActions?: import('@axrnet/app').AppServerActionsMount;
  readonly vite?: ViteApiLike;
  readonly appApi?: Record<string, any>;
  readonly nodeAdapter?: Record<string, any>;
  readonly viteConfig?: Record<string, any>;
}
export interface AxrnetDevServerHandle {
  readonly address: { readonly host: string; readonly port: number; readonly family: string };
  readonly manifest: any;
  readonly vite: ViteDevServerLike;
  readonly server: unknown;
  close(): Promise<void>;
}
export declare function createAxrnetDevServer(options?: AxrnetDevServerOptions): Promise<AxrnetDevServerHandle>;
export interface AxrnetBuildOptions {
  readonly root?: string;
  readonly clientEntry?: string;
  readonly serverEntry?: string;
  readonly outDir?: string;
  readonly version?: string;
  /** Target for the server-side bundle; defaults to Node 22. */
  readonly serverTarget?: string;
  readonly vite?: ViteApiLike;
  readonly viteConfig?: Record<string, any>;
}
export declare function buildAxrnetApp(options?: AxrnetBuildOptions): Promise<{
  readonly framework: 'AXRNET'; readonly version: string; readonly builtAt: string;
  readonly clientEntry: string; readonly clientFile: string; readonly clientManifest: Record<string, any>;
  readonly serverEntry: string; readonly buildManifestPath: string; readonly clientOutDir: string; readonly serverOutDir: string;
}>;
export declare function createAxrnetViteConfig(options?: Record<string, any>): Record<string, unknown>;
