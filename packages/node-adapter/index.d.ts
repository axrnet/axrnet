import type { FetchApplication } from '@axrnet/core';

export interface ListenOptions {
  readonly port?: number;
  readonly host?: string;
  readonly backlog?: number;
  readonly middlewares?: readonly ConnectMiddleware[];
}
export interface ServerAddress { readonly host: string; readonly port: number; readonly family: string; }
export interface ServerHandle {
  /** Underlying Node.js HTTP server; Vite can use it for its HMR WebSocket server. */
  readonly server: unknown;
  readonly address: ServerAddress;
  close(): Promise<void>;
}
export interface ConnectMiddleware {
  (request: any, response: any, next: (error?: unknown) => void): unknown;
}
export interface NodeServerAdapter {
  readonly server: unknown;
  setApplication(application: Pick<FetchApplication, 'fetch'>): void;
  useMiddleware(middleware: ConnectMiddleware): () => void;
  listen(): Promise<ServerHandle>;
  close(): Promise<void>;
}
export declare function createNodeServer(
  app: Pick<FetchApplication, 'fetch'>,
  options?: ListenOptions,
): NodeServerAdapter;
export declare function listen(
  app: Pick<FetchApplication, 'fetch'>,
  options?: ListenOptions,
): Promise<ServerHandle>;
export declare function scanAppDirectory(directory?: string): Promise<readonly string[]>;
export interface StaticFilesOptions {
  readonly root: string;
  readonly prefix?: string;
  readonly immutable?: boolean;
  readonly maxAge?: number;
}
export declare function staticFiles(options: StaticFilesOptions): ConnectMiddleware;
