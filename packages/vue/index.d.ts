import type { AppManifest, AppPageRenderInput, AppRouteModule } from '@axrnet/app';
export interface VueRuntime {
  createSSRApp(root: unknown): { mount(container: Element | Document | string): unknown; unmount?(): void };
  h(component: unknown, props?: unknown, children?: unknown): unknown;
  renderToString(app: unknown): string | Promise<string>;
}
export interface VuePageRendererOptions extends VueRuntime {
  readonly documentLanguage?: string;
  readonly clientScripts?: readonly string[];
  readonly clientStyles?: readonly string[];
  readonly clientPreloads?: readonly string[];
  readonly cacheControl?: string;
}
export declare function createVuePageRenderer(options: VuePageRendererOptions): (input: AppPageRenderInput) => Promise<Response>;
export declare function hydrateVueRoute(options: Pick<VueRuntime, 'createSSRApp' | 'h'> & { manifest: AppManifest; pathname: string; container: Element; props: unknown; loadModule(file: string): Promise<AppRouteModule> }): Promise<unknown>;
export declare function readVueHydrationState<T = unknown>(documentLike: Pick<Document, 'getElementById'>): T | undefined;
