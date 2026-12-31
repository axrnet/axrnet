export interface StoredObject {
  readonly key: string;
  readonly size: number;
  readonly contentType: string;
  readonly lastModified: Date;
  readonly metadata: Readonly<Record<string, string>>;
}
export interface StorageDriver {
  put(key: string, data: Uint8Array | ArrayBuffer | string, options?: { contentType?: string; metadata?: Record<string, string> }): Promise<StoredObject>;
  get(key: string): Promise<{ object: StoredObject; data: Uint8Array } | undefined>;
  delete(key: string): Promise<boolean>;
  exists(key: string): Promise<boolean>;
  url?(key: string): Promise<string>;
}
export class MemoryStorageDriver implements StorageDriver {
  private readonly objects = new Map<string, { object: StoredObject; data: Uint8Array }>();
  public async put(key: string, data: Uint8Array | ArrayBuffer | string, options: { contentType?: string; metadata?: Record<string, string> } = {}): Promise<StoredObject> {
    const safeKey = normalizeKey(key);
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data);
    const storedMetadata = normalizeWriteMetadata(options);
    const object: StoredObject = { key: safeKey, size: bytes.byteLength, contentType: storedMetadata.contentType, lastModified: new Date(), metadata: Object.freeze({ ...storedMetadata.metadata }) };
    this.objects.set(safeKey, { object, data: bytes });
    return object;
  }
  public async get(key: string): Promise<{ object: StoredObject; data: Uint8Array } | undefined> {
    const stored = this.objects.get(normalizeKey(key));
    return stored ? { object: stored.object, data: new Uint8Array(stored.data) } : undefined;
  }
  public async delete(key: string): Promise<boolean> { return this.objects.delete(normalizeKey(key)); }
  public async exists(key: string): Promise<boolean> { return this.objects.has(normalizeKey(key)); }
  public async url(key: string): Promise<string> { return `memory://${encodeURIComponent(normalizeKey(key))}`; }
}
export function normalizeKey(key: string): string {
  if (typeof key !== 'string') throw new TypeError('Storage key must be a string');
  const normalized = key.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || /^[A-Za-z]:/.test(normalized) || normalized.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new TypeError('Storage key must be a non-empty relative path without drive prefixes or traversal segments');
  }
  return normalized;
}

export interface FileSystemStorageIO {
  resolve(...segments: string[]): string;
  relative(from: string, to: string): string;
  dirname(path: string): string;
  realpath(path: string): Promise<string>;
  lstat(path: string): Promise<{ isSymbolicLink(): boolean }>;
  readonly separator: string;
  isAbsolute(path: string): boolean;
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  readFile(path: string): Promise<Uint8Array>;
  unlink(path: string): Promise<void>;
  stat(path: string): Promise<{ readonly size: number; readonly mtime: Date }>;
}

export interface FileSystemStorageOptions {
  readonly root: string;
  readonly publicBaseUrl?: string;
}

/** Durable storage adapter. Inject node:fs/promises and node:path functions from the consuming Node app. */
export class FileSystemStorageDriver implements StorageDriver {
  private readonly root: string;
  private readonly publicBaseUrl?: string;
  public constructor(private readonly io: FileSystemStorageIO, options: FileSystemStorageOptions) {
    if (!options.root.trim()) throw new TypeError('File system storage root is required');
    this.root = io.resolve(options.root);
    this.publicBaseUrl = normalizePublicBaseUrl(options.publicBaseUrl);
  }

  public async put(key: string, data: Uint8Array | ArrayBuffer | string, options: { contentType?: string; metadata?: Record<string, string> } = {}): Promise<StoredObject> {
    const normalized = normalizeKey(key);
    const path = this.pathFor(normalized);
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data);
    const storedMetadata = normalizeWriteMetadata(options);
    await this.io.mkdir(this.root, { recursive: true });
    await this.assertPathIfPresent(this.io.dirname(path));
    await this.io.mkdir(this.io.dirname(path), { recursive: true });
    await this.assertRealPathWithinRoot(this.io.dirname(path));
    await this.assertPathIfPresent(path);
    await this.io.writeFile(path, bytes);
    const metadata = storedMetadata;
    await this.assertPathIfPresent(`${path}.axrmeta.json`);
    await this.io.writeFile(`${path}.axrmeta.json`, new TextEncoder().encode(JSON.stringify(metadata)));
    const stat = await this.io.stat(path);
    return { key: normalized, size: stat.size, contentType: metadata.contentType, lastModified: stat.mtime, metadata: Object.freeze({ ...metadata.metadata }) };
  }

  public async get(key: string): Promise<{ object: StoredObject; data: Uint8Array } | undefined> {
    const normalized = normalizeKey(key);
    const path = this.pathFor(normalized);
    try {
      await this.assertRealPathWithinRoot(path);
      const [data, stat, sidecar] = await Promise.all([
        this.io.readFile(path),
        this.io.stat(path),
        this.readMetadata(path),
      ]);
      // Sidecar data is optional and may be externally modified. Parse as unknown
      // and validate every field before it reaches the public StoredObject shape.
      const metadata = parseStoredMetadata(sidecar);
      return {
        object: { key: normalized, size: stat.size, contentType: metadata.contentType, lastModified: stat.mtime, metadata: Object.freeze({ ...metadata.metadata }) },
        data: new Uint8Array(data),
      };
    } catch (error) {
      if (isFileNotFound(error)) return undefined;
      throw error;
    }
  }

  public async delete(key: string): Promise<boolean> {
    const path = this.pathFor(normalizeKey(key));
    let removed = false;
    try { await this.assertRealPathWithinRoot(path); await this.io.unlink(path); removed = true; }
    catch (error) { if (!isFileNotFound(error)) throw error; }
    try {
      const sidecar = `${path}.axrmeta.json`;
      await this.assertRealPathWithinRoot(sidecar);
      await this.io.unlink(sidecar);
    } catch (error) { if (!isFileNotFound(error)) throw error; }
    return removed;
  }

  public async exists(key: string): Promise<boolean> {
    try { const path = this.pathFor(normalizeKey(key)); await this.assertRealPathWithinRoot(path); await this.io.stat(path); return true; }
    catch (error) { if (isFileNotFound(error)) return false; throw error; }
  }

  public async url(key: string): Promise<string> {
    if (!this.publicBaseUrl) throw new Error('No publicBaseUrl was configured for this file system storage driver');
    return `${this.publicBaseUrl}/${normalizeKey(key).split('/').map(encodeURIComponent).join('/')}`;
  }

  private pathFor(key: string): string {
    const path = this.io.resolve(this.root, ...key.split('/'));
    this.assertLexicalPath(path);
    return path;
  }

  private assertLexicalPath(path: string): void {
    const relative = this.io.relative(this.root, path);
    if (!relative || relative === '..' || relative.startsWith(`..${this.io.separator}`) || this.io.isAbsolute(relative)) {
      throw new TypeError('Storage key resolves outside the configured root');
    }
  }

  private async assertRealPathWithinRoot(path: string): Promise<void> {
    // lstat detects even dangling symlinks. realpath alone reports ENOENT for a
    // dangling link, which could otherwise be followed by writeFile/mkdir.
    const relativePath = this.io.relative(this.root, path);
    if (relativePath === '') {
      // The root directory itself is a valid parent path for top-level objects.
      await this.io.realpath(this.root);
      return;
    }
    if (relativePath === '..' || relativePath.startsWith(`..${this.io.separator}`) || this.io.isAbsolute(relativePath)) {
      throw new TypeError('Storage path resolves outside the configured root');
    }
    let current = this.root;
    for (const segment of relativePath.split(this.io.separator)) {
      current = this.io.resolve(current, segment);
      let stat: { isSymbolicLink(): boolean };
      try { stat = await this.io.lstat(current); }
      catch (error) {
        if (isFileNotFound(error)) return;
        throw error;
      }
      if (stat.isSymbolicLink()) {
        throw new TypeError('Storage paths must not contain symbolic links');
      }
    }
    const [realRoot, realPath] = await Promise.all([this.io.realpath(this.root), this.io.realpath(path)]);
    const relative = this.io.relative(realRoot, realPath);
    if (!relative || relative === '..' || relative.startsWith(`..${this.io.separator}`) || this.io.isAbsolute(relative)) {
      throw new TypeError('Storage path resolves outside the configured root (possible symlink traversal)');
    }
  }

  private async assertPathIfPresent(path: string): Promise<void> {
    try { await this.assertRealPathWithinRoot(path); }
    catch (error) { if (!isFileNotFound(error)) throw error; }
  }

  private async readMetadata(path: string): Promise<Uint8Array> {
    const sidecar = `${path}.axrmeta.json`;
    try {
      await this.assertRealPathWithinRoot(sidecar);
      const sidecarStat = await this.io.stat(sidecar);
      if (sidecarStat.size > MAX_STORAGE_METADATA_BYTES) return new Uint8Array();
      return await this.io.readFile(sidecar);
    } catch (error) {
      if (isFileNotFound(error)) return new Uint8Array();
      // The sidecar is optional. Never follow an unsafe link, but keep the object
      // readable when only its metadata companion is suspicious.
      if (error instanceof TypeError && error.message === 'Storage paths must not contain symbolic links') return new Uint8Array();
      throw error;
    }
  }
}

export interface S3CompatibleClient {
  putObject(input: { Bucket: string; Key: string; Body: Uint8Array; ContentType: string; Metadata: Record<string, string> }): Promise<unknown>;
  getObject(input: { Bucket: string; Key: string }): Promise<{ Body?: Uint8Array | ArrayBuffer; ContentLength?: number; ContentType?: string; LastModified?: Date; Metadata?: Record<string, string> }>;
  headObject(input: { Bucket: string; Key: string }): Promise<{ ContentLength?: number; ContentType?: string; LastModified?: Date; Metadata?: Record<string, string> }>;
  deleteObject(input: { Bucket: string; Key: string }): Promise<unknown>;
}

/** S3-compatible adapter for AWS SDK v3 wrappers, MinIO and compatible object stores. */
export class S3StorageDriver implements StorageDriver {
  private readonly publicBaseUrl?: string;
  public constructor(private readonly client: S3CompatibleClient, private readonly bucket: string, options: { publicBaseUrl?: string } = {}) {
    if (!bucket.trim()) throw new TypeError('S3 bucket name is required');
    this.publicBaseUrl = normalizePublicBaseUrl(options.publicBaseUrl);
  }
  public async put(key: string, data: Uint8Array | ArrayBuffer | string, options: { contentType?: string; metadata?: Record<string, string> } = {}): Promise<StoredObject> {
    const normalized = normalizeKey(key);
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data);
    const storedMetadata = normalizeWriteMetadata(options);
    const contentType = storedMetadata.contentType;
    const metadata = storedMetadata.metadata;
    await this.client.putObject({ Bucket: this.bucket, Key: normalized, Body: bytes, ContentType: contentType, Metadata: metadata });
    const head = await this.client.headObject({ Bucket: this.bucket, Key: normalized });
    return { key: normalized, size: head.ContentLength ?? bytes.byteLength, contentType: head.ContentType ?? contentType, lastModified: head.LastModified ?? new Date(), metadata: Object.freeze({ ...(head.Metadata ?? metadata) }) };
  }
  public async get(key: string): Promise<{ object: StoredObject; data: Uint8Array } | undefined> {
    const normalized = normalizeKey(key);
    try {
      const result = await this.client.getObject({ Bucket: this.bucket, Key: normalized });
      if (!result.Body) return undefined;
      const data = result.Body instanceof Uint8Array ? new Uint8Array(result.Body) : new Uint8Array(result.Body);
      return { object: { key: normalized, size: result.ContentLength ?? data.byteLength, contentType: result.ContentType ?? 'application/octet-stream', lastModified: result.LastModified ?? new Date(), metadata: Object.freeze({ ...(result.Metadata ?? {}) }) }, data };
    } catch (error) { if (isObjectNotFound(error)) return undefined; throw error; }
  }
  public async delete(key: string): Promise<boolean> {
    const normalized = normalizeKey(key);
    const existed = await this.exists(normalized);
    if (!existed) return false;
    await this.client.deleteObject({ Bucket: this.bucket, Key: normalized });
    return true;
  }
  public async exists(key: string): Promise<boolean> {
    try { await this.client.headObject({ Bucket: this.bucket, Key: normalizeKey(key) }); return true; }
    catch (error) { if (isObjectNotFound(error)) return false; throw error; }
  }
  public async url(key: string): Promise<string> {
    if (!this.publicBaseUrl) throw new Error('No publicBaseUrl was configured for this S3 storage driver');
    return `${this.publicBaseUrl}/${normalizeKey(key).split('/').map(encodeURIComponent).join('/')}`;
  }
}

const MAX_STORAGE_METADATA_BYTES = 64 * 1024;

interface NormalizedStorageMetadata {
  readonly contentType: string;
  readonly metadata: Record<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeContentType(value: unknown): string {
  if (value === undefined) return 'application/octet-stream';
  if (typeof value !== 'string' || !value.trim() || /[\r\n\u0000]/u.test(value)) {
    throw new TypeError('Storage contentType must be a non-empty string without control characters');
  }
  return value.trim();
}

function normalizeCustomMetadata(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new TypeError('Storage metadata must be a plain string-valued object');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Storage metadata must be a plain string-valued object');
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!key || /[\r\n\u0000-\u001f\u007f]/u.test(key) || typeof item !== 'string' || /[\r\n\u0000]/u.test(item)) {
      throw new TypeError('Storage metadata keys and values must be valid strings without control characters');
    }
    Object.defineProperty(result, key, { value: item, enumerable: true, configurable: true, writable: true });
  }
  return result;
}

function normalizeWriteMetadata(options: { contentType?: string; metadata?: Record<string, string> }): NormalizedStorageMetadata {
  const normalized = {
    contentType: normalizeContentType(options.contentType),
    metadata: normalizeCustomMetadata(options.metadata),
  };
  if (new TextEncoder().encode(JSON.stringify(normalized)).byteLength > MAX_STORAGE_METADATA_BYTES) {
    throw new TypeError(`Storage metadata must not exceed ${MAX_STORAGE_METADATA_BYTES} bytes`);
  }
  return normalized;
}

function parseStoredMetadata(bytes: Uint8Array): NormalizedStorageMetadata {
  const fallback: NormalizedStorageMetadata = { contentType: 'application/octet-stream', metadata: {} };
  if (!bytes.byteLength) return fallback;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(parsed)) return fallback;
    let contentType = fallback.contentType;
    if (typeof parsed['contentType'] === 'string' && parsed['contentType'].trim() && !/[\r\n\u0000]/u.test(parsed['contentType'])) {
      contentType = parsed['contentType'].trim();
    }
    let metadata: Record<string, string> = {};
    if (isRecord(parsed['metadata'])) {
      metadata = {};
      for (const [key, value] of Object.entries(parsed['metadata'])) {
        if (key && !/[\r\n\u0000-\u001f\u007f]/u.test(key) && typeof value === 'string' && !/[\r\n\u0000]/u.test(value)) {
          Object.defineProperty(metadata, key, { value, enumerable: true, configurable: true, writable: true });
        }
      }
    }
    return { contentType, metadata };
  } catch {
    // Metadata is optional. Invalid JSON must not make otherwise-readable object data unavailable.
    return fallback;
  }
}

function normalizePublicBaseUrl(value?: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('Storage publicBaseUrl must be a non-empty absolute HTTP(S) URL');
  let url: URL;
  try { url = new URL(value); }
  catch { throw new TypeError('Storage publicBaseUrl must be a non-empty absolute HTTP(S) URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new TypeError('Storage publicBaseUrl must be an HTTP(S) URL without credentials, query or fragment');
  }
  return value.replace(/\/$/, '');
}

function isFileNotFound(error: unknown): boolean { return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === 'ENOENT'); }
function isObjectNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { name?: unknown; code?: unknown; $metadata?: { httpStatusCode?: number } };
  return value.name === 'NotFound' || value.code === 'NoSuchKey' || value.code === 'NotFound' || value.$metadata?.httpStatusCode === 404;
}
