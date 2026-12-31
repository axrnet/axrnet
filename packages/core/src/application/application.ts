import { Container } from '../container/container.js';
import { FrameworkError } from '../errors/framework-error.js';
import { Router, type RouterOptions, type RouteRegistrar } from '../http/router.js';
import type { Context } from '../http/context.js';
import type { Middleware, RouteHandler, RouteOptions, RouteGroupOptions, RouteDescription } from '../http/types.js';
import { PluginManager, type NovaPlugin } from '../plugins/plugin-manager.js';

export type ApplicationState = 'created' | 'starting' | 'ready' | 'failed' | 'closed';

export interface ApplicationOptions extends RouterOptions {
  readonly environment?: 'development' | 'test' | 'production';
}

export interface FetchApplication {
  fetch(request: Request): Promise<Response>;
}

export class Application implements FetchApplication {
  public readonly container = new Container();
  private readonly router: Router;
  public readonly environment: 'development' | 'test' | 'production';

  private readonly plugins: PluginManager;
  private currentState: ApplicationState = 'created';
  private readyPromise?: Promise<void>;

  public constructor(options: ApplicationOptions = {}) {
    this.environment = options.environment ?? 'development';
    this.router = new Router({
      // Never expose unexpected exception details unless explicitly opted into.
      exposeErrors: options.exposeErrors ?? false,
      container: this.container,
    });
    this.plugins = new PluginManager({ container: this.container, router: this.router });
  }

  public get state(): ApplicationState {
    return this.currentState;
  }

  public register(...plugins: NovaPlugin[]): this {
    this.assertNotStarted('register plugins');
    this.plugins.add(...plugins);
    return this;
  }

  public use(...middleware: Middleware[]): this {
    this.assertNotStarted('register global middleware');
    this.router.use(...middleware);
    return this;
  }

  public route(
    method: string,
    path: string,
    handler: RouteHandler,
    options?: RouteOptions,
  ): this {
    this.assertNotStarted('register routes');
    this.router.add(method, path, handler, options);
    return this;
  }

  public get(path: string, handler: RouteHandler, options?: RouteOptions): this {
    return this.route('GET', path, handler, options);
  }

  public post(path: string, handler: RouteHandler, options?: RouteOptions): this {
    return this.route('POST', path, handler, options);
  }

  public put(path: string, handler: RouteHandler, options?: RouteOptions): this {
    return this.route('PUT', path, handler, options);
  }

  public patch(path: string, handler: RouteHandler, options?: RouteOptions): this {
    return this.route('PATCH', path, handler, options);
  }

  public delete(path: string, handler: RouteHandler, options?: RouteOptions): this {
    return this.route('DELETE', path, handler, options);
  }

  public options(path: string, handler: RouteHandler, options?: RouteOptions): this {
    return this.route('OPTIONS', path, handler, options);
  }

  public head(path: string, handler: RouteHandler, options?: RouteOptions): this {
    return this.route('HEAD', path, handler, options);
  }

  public group(prefix: string, callback: (routes: RouteRegistrar) => void, options?: RouteGroupOptions): this {
    this.assertNotStarted('register route groups');
    this.router.group(prefix, callback, options);
    return this;
  }

  public url(name: string, params?: Readonly<Record<string, string | number>>): string {
    return this.router.url(name, params);
  }

  public describeRoutes(): readonly RouteDescription[] {
    return this.router.describe();
  }

  public ready(): Promise<void> {
    if (this.currentState === 'ready') return Promise.resolve();
    if (this.currentState === 'closed') {
      return Promise.reject(new FrameworkError('Application has been closed', {
        statusCode: 500,
        code: 'APP_CLOSED',
        expose: true,
      }));
    }
    if (this.currentState === 'failed') {
      return Promise.reject(new FrameworkError('Application initialization previously failed', {
        statusCode: 500,
        code: 'APP_INITIALIZATION_FAILED',
        expose: true,
      }));
    }
    if (this.readyPromise) return this.readyPromise;

    this.currentState = 'starting';
    this.readyPromise = this.plugins.install().then(() => {
      this.router.seal();
      this.currentState = 'ready';
    }).catch((error: unknown) => {
      this.router.seal();
      this.currentState = 'failed';
      throw error;
    });

    return this.readyPromise;
  }

  public async fetch(request: Request): Promise<Response> {
    await this.ready();
    return this.router.handle(request);
  }

  public async close(): Promise<void> {
    if (this.currentState === 'closed') return;
    await this.readyPromise?.catch(() => undefined);
    try {
      await this.plugins.dispose();
    } finally {
      this.currentState = 'closed';
    }
  }

  private assertNotStarted(operation: string): void {
    if (this.currentState !== 'created') {
      throw new FrameworkError(`Cannot ${operation} after application initialization has started`, {
        statusCode: 500,
        code: 'APP_ALREADY_STARTED',
        expose: true,
      });
    }
  }
}

export function createApp(options: ApplicationOptions = {}): Application {
  return new Application(options);
}

export type { Context };
