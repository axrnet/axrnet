import type { AppManifest, AppPageRenderInput, AppRouteModule } from '@axrnet/app';
export interface SvelteRenderResult { readonly body: string; readonly head?: string; readonly css?: { readonly code?: string }; }
export interface SvelteComposeResult { readonly component: unknown; readonly props?: Record<string, unknown>; }
export interface SveltePageRendererOptions {
  readonly render: (component: unknown, options: { props: Record<string, unknown> }) => SvelteRenderResult | Promise<SvelteRenderResult>;
  readonly composePage?: (input: AppPageRenderInput) => SvelteComposeResult | Promise<SvelteComposeResult>;
  readonly documentLanguage?: string;
  readonly clientScripts?: readonly string[];
  readonly clientStyles?: readonly string[];
  readonly clientPreloads?: readonly string[];
  readonly cacheControl?: string;
}
export declare function createSveltePageRenderer(options: SveltePageRendererOptions): (input: AppPageRenderInput) => Promise<Response>;
export declare function hydrateSvelteRoute(options: { manifest: AppManifest; pathname: string; container: Element; props: unknown; hydrate(component: unknown, options: { target: Element; props: Record<string, unknown> }): unknown; loadModule(file: string): Promise<AppRouteModule>; composePage?: (input: { page: unknown; layouts: readonly unknown[]; props: Record<string, unknown> }) => SvelteComposeResult | Promise<SvelteComposeResult> }): Promise<unknown>;
export declare function readSvelteHydrationState<T = unknown>(documentLike: Pick<Document, 'getElementById'>): T | undefined;
