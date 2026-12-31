export interface FileSystemPageCacheOptions {
  readonly directory: string;
  readonly clock?: () => number;
  readonly maxEntryBytes?: number;
}
export interface PageCacheRenderOptions {
  readonly revalidateSeconds: number | false;
  readonly staleWhileRevalidateSeconds?: number;
  readonly tags?: readonly string[];
}
/** Durable single-host file cache. Use a distributed adapter for multi-instance deployments. */
export class FileSystemPageCache {
  constructor(options: FileSystemPageCacheOptions);
  getOrRender(key: string, options: PageCacheRenderOptions, render: () => Response | Promise<Response>): Promise<Response>;
  revalidateTag(tag: string): Promise<number>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}
