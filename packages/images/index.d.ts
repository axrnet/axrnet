export type ImageFormat = 'avif' | 'webp' | 'jpeg' | 'png';
export interface ImageTransformOptions { width: number; quality: number; format: ImageFormat; contentType: string; signal?: AbortSignal }
export interface LoadedImage { bytes: Uint8Array; contentType: string; lastModified?: Date }
export interface TransformedImage { bytes: Uint8Array; contentType: string }
export interface ImageUrlOptions { path?: string; width?: number; quality?: number; format?: 'auto' | ImageFormat; remoteHosts?: readonly string[] }
export declare function imageUrl(source: string, options?: ImageUrlOptions): string;
export interface ImageHandlerOptions {
  loadSource(source: string, request: Request): Promise<LoadedImage>;
  transform(bytes: Uint8Array, options: ImageTransformOptions): Promise<TransformedImage>;
  remoteHosts?: readonly string[];
  maxWidth?: number;
  maxInputBytes?: number;
  maxOutputBytes?: number;
  maxCacheEntries?: number;
  cacheTtlMs?: number;
  cacheControl?: string;
  formats?: readonly ImageFormat[];
  onSourceError?(error: unknown, source: string): void;
  onTransformError?(error: unknown, source: string): void;
}
export declare function createImageHandler(options: ImageHandlerOptions): (request: Request) => Promise<Response>;
export declare function createLocalImageLoader(options: { publicDirectory: string; maxBytes?: number }): (source: string) => Promise<LoadedImage>;
export declare function createSharpTransformer(options?: { sharp?: (input: Uint8Array, options?: Record<string, unknown>) => any; maxInputPixels?: number }): Promise<(bytes: Uint8Array, options: ImageTransformOptions) => Promise<TransformedImage>>;
