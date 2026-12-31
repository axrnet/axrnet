export { Application, createApp } from './application/application.js';
export type { ApplicationOptions, ApplicationState, FetchApplication } from './application/application.js';

export {
  Container,
  createToken,
  CircularDependencyError,
  DuplicateProviderError,
  MissingProviderError,
  ScopedDependencyError,
} from './container/container.js';
export type { Constructor, Factory, Lifetime, Token } from './container/container.js';

export {
  FrameworkError,
  NotFoundError,
  MethodNotAllowedError,
  DuplicateRouteError,
  PluginError,
} from './errors/framework-error.js';

export { Context } from './http/context.js';
export { Router } from './http/router.js';
export type { RouterOptions, RouteRegistrar } from './http/router.js';
export type { HandlerResult, MaybePromise, Middleware, Next, RouteHandler, RouteMatch, RouteOptions, RouteDescription, RouteGroupOptions } from './http/types.js';

export { PluginManager } from './plugins/plugin-manager.js';
export type { NovaPlugin, PluginContext } from './plugins/plugin-manager.js';

export const AXRNET_VERSION = '0.9.7';
