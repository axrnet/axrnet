import type { AppManifest, AppPageRenderInput, AppRouteModule, AppRoute, RouteParams } from '@axrnet/app';
export interface StaticGenerationOptions {
  readonly manifest: AppManifest;
  readonly loadModule: (file: string) => Promise<AppRouteModule>;
  readonly renderPage: (input: AppPageRenderInput) => Response | Promise<Response>;
  readonly outputDirectory?: string;
  readonly baseUrl?: string;
  readonly strictDynamic?: boolean;
  readonly onRoute?: (route: { readonly route: AppRoute; readonly pathname: string; readonly file: string }) => void | Promise<void>;
}
export interface StaticGenerationResult {
  readonly outputDirectory: string;
  readonly manifestFile: string;
  readonly generated: readonly { readonly pathname: string; readonly file: string; readonly status: number }[];
  readonly skipped: readonly { readonly route: string; readonly reason: string }[];
}
export function generateStaticSite(options: StaticGenerationOptions): Promise<StaticGenerationResult>;
