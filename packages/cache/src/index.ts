export interface CacheStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs?: number): Promise<void>;
  delete(key: string): Promise<boolean>;
  clear(): Promise<void>;
}
interface CacheEntry { readonly value: unknown; readonly expiresAt: number; }
export interface MemoryCacheOptions { readonly maxEntries?: number; readonly now?: () => number; }
export class MemoryCache implements CacheStore {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly maxEntries: number;
  private readonly now: () => number;
  public constructor(options: MemoryCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? 5_000;
    this.now = options.now ?? Date.now;
    if (!Number.isInteger(this.maxEntries) || this.maxEntries < 1) throw new TypeError('maxEntries must be >= 1');
  }
  public async get<T>(key: string): Promise<T | undefined> {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) { this.entries.delete(key); return undefined; }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value as T;
  }
  public async set<T>(key: string, value: T, ttlMs = 0): Promise<void> {
    if (ttlMs < 0 || !Number.isFinite(ttlMs)) throw new TypeError('ttlMs must be non-negative');
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: ttlMs === 0 ? Number.POSITIVE_INFINITY : this.now() + ttlMs });
    this.prune();
  }
  public async delete(key: string): Promise<boolean> { return this.entries.delete(key); }
  public async clear(): Promise<void> { this.entries.clear(); }
  private prune(): void {
    const timestamp = this.now();
    for (const [key, entry] of this.entries) if (entry.expiresAt <= timestamp) this.entries.delete(key);
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value as string);
  }
}

/** Minimal node-redis v4/v5-compatible surface used by the Redis adapter. */
export interface RedisCacheClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { PX?: number }): Promise<unknown>;
  del(key: string): Promise<number>;
  scanIterator?(options: { MATCH: string; COUNT?: number }): AsyncIterable<string>;
  mDel?(keys: readonly string[]): Promise<number>;
}

export interface RedisCacheOptions {
  readonly prefix?: string;
  readonly scanCount?: number;
}

/** Redis-backed JSON cache for shared multi-process deployments. Expects node-redis command options. */
export class RedisCache implements CacheStore {
  private readonly prefix: string;
  private readonly scanCount: number;
  public constructor(private readonly client: RedisCacheClient, options: RedisCacheOptions = {}) {
    this.prefix = options.prefix ?? 'axrnet:cache:';
    this.scanCount = options.scanCount ?? 250;
    if (!Number.isInteger(this.scanCount) || this.scanCount < 1) throw new TypeError('Redis scanCount must be a positive integer');
  }

  public async get<T>(key: string): Promise<T | undefined> {
    const value = await this.client.get(this.key(key));
    if (value === null) return undefined;
    try { return JSON.parse(value) as T; }
    catch { await this.client.del(this.key(key)); return undefined; }
  }

  public async set<T>(key: string, value: T, ttlMs = 0): Promise<void> {
    if (!Number.isFinite(ttlMs) || ttlMs < 0) throw new TypeError('ttlMs must be non-negative');
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new TypeError('Redis cache values must be JSON serializable');
    if (ttlMs > 0) await this.client.set(this.key(key), encoded, { PX: Math.max(1, Math.ceil(ttlMs)) });
    else await this.client.set(this.key(key), encoded);
  }

  public async delete(key: string): Promise<boolean> { return (await this.client.del(this.key(key))) > 0; }

  /** Deletes only this adapter's prefix. It never flushes the shared Redis database. */
  public async clear(): Promise<void> {
    if (!this.client.scanIterator) throw new Error('Redis clear() requires a client with scanIterator(); refusing to use KEYS on a production Redis server');
    let batch: string[] = [];
    for await (const key of this.client.scanIterator({ MATCH: `${escapeRedisGlob(this.prefix)}*`, COUNT: this.scanCount })) {
      batch.push(key);
      if (batch.length >= this.scanCount) {
        await deleteRedisKeys(this.client, batch);
        batch = [];
      }
    }
    if (batch.length) await deleteRedisKeys(this.client, batch);
  }

  private key(key: string): string {
    if (!key || key.includes('\0')) throw new TypeError('Cache key must be a non-empty string without NUL');
    return `${this.prefix}${key}`;
  }
}

async function deleteRedisKeys(client: RedisCacheClient, keys: readonly string[]): Promise<void> {
  if (client.mDel) await client.mDel(keys);
  else for (const key of keys) await client.del(key);
}
function escapeRedisGlob(value: string): string { return value.replace(/[\\*?\[\]]/g, (character) => `\\${character}`); }
