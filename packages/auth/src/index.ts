import type { Database } from '@axrnet/database';

export interface AuthPrincipal {
  readonly id: string;
  readonly roles?: readonly string[];
  readonly permissions?: readonly string[];
  readonly attributes?: Readonly<Record<string, unknown>>;
}
export interface SessionRecord {
  readonly idHash: string;
  readonly principal: AuthPrincipal;
  readonly data: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
  readonly expiresAt: number;
}
export interface SessionStore {
  get(idHash: string): Promise<SessionRecord | undefined>;
  set(record: SessionRecord): Promise<void>;
  delete(idHash: string): Promise<void>;
  deleteExpired?(now?: number): Promise<number>;
}
export interface SessionOptions {
  readonly ttlMs?: number;
  readonly cookieName?: string;
  readonly secure?: boolean;
  readonly sameSite?: 'Strict' | 'Lax' | 'None';
  readonly path?: string;
  readonly now?: () => number;
}
export interface CreatedSession { readonly token: string; readonly record: SessionRecord; readonly cookie: string; }

export class SessionManager {
  private readonly ttlMs: number;
  private readonly cookieName: string;
  private readonly secure: boolean;
  private readonly sameSite: 'Strict' | 'Lax' | 'None';
  private readonly path: string;
  private readonly now: () => number;
  public constructor(private readonly store: SessionStore, options: SessionOptions = {}) {
    this.ttlMs = options.ttlMs ?? 1000 * 60 * 60 * 24 * 7;
    this.cookieName = options.cookieName ?? 'axrnet_session';
    this.secure = options.secure ?? true;
    this.sameSite = options.sameSite ?? 'Lax';
    this.path = options.path ?? '/';
    this.now = options.now ?? Date.now;
    if (this.ttlMs <= 0 || !Number.isFinite(this.ttlMs)) throw new TypeError('Session ttlMs must be positive');
    validateCookieAttributes(this.cookieName, { path: this.path, secure: this.secure, sameSite: this.sameSite, httpOnly: true });
  }

  public async create(principal: AuthPrincipal, data: Record<string, unknown> = {}): Promise<CreatedSession> {
    const token = randomToken();
    const now = this.now();
    const record: SessionRecord = { idHash: await hashToken(token), principal, data: Object.freeze({ ...data }), createdAt: now, expiresAt: now + this.ttlMs };
    await this.store.set(record);
    return { token, record, cookie: serializeCookie(this.cookieName, token, { maxAge: Math.floor(this.ttlMs / 1000), secure: this.secure, sameSite: this.sameSite, path: this.path, httpOnly: true }) };
  }

  public async resolve(token: string | undefined): Promise<SessionRecord | undefined> {
    if (!token || token.length > 512) return undefined;
    const record = await this.store.get(await hashToken(token));
    if (!record) return undefined;
    if (record.expiresAt <= this.now()) { await this.store.delete(record.idHash); return undefined; }
    return record;
  }

  public async destroy(token: string | undefined): Promise<string> {
    if (token && token.length <= 512) await this.store.delete(await hashToken(token));
    return serializeCookie(this.cookieName, '', { maxAge: 0, secure: this.secure, sameSite: this.sameSite, path: this.path, httpOnly: true });
  }

  /** Rotate the session identifier after login, privilege changes or other trust-boundary transitions. */
  public async rotate(token: string | undefined, principal?: AuthPrincipal): Promise<CreatedSession | undefined> {
    const current = await this.resolve(token);
    if (!current) return undefined;
    await this.destroy(token);
    return this.create(principal ?? current.principal, { ...current.data });
  }

  public readCookie(cookieHeader: string | null): string | undefined {
    if (!cookieHeader) return undefined;
    let found: string | undefined;
    let matches = 0;
    for (const part of cookieHeader.split(';')) {
      const separator = part.indexOf('=');
      if (separator < 0) continue;
      if (part.slice(0, separator).trim() !== this.cookieName) continue;
      matches += 1;
      // Duplicate cookie names are ambiguous (for example, cookies with
      // different Path attributes). Fail closed rather than selecting one.
      if (matches > 1) return undefined;
      try {
        found = decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return undefined;
      }
      if (found.length > 512) return undefined;
    }
    return found;
  }
}

export class MemorySessionStore implements SessionStore {
  private readonly records = new Map<string, SessionRecord>();
  public async get(idHash: string): Promise<SessionRecord | undefined> {
    const record = this.records.get(idHash);
    return record ? cloneSessionRecord(record) : undefined;
  }
  public async set(record: SessionRecord): Promise<void> {
    this.records.set(record.idHash, cloneSessionRecord(record));
  }
  public async delete(idHash: string): Promise<void> { this.records.delete(idHash); }
}

function cloneSessionRecord(record: SessionRecord): SessionRecord {
  try {
    return structuredClone(record);
  } catch (error) {
    throw new TypeError('MemorySessionStore only accepts structured-cloneable session records', { cause: error });
  }
}

export type PermissionPolicy = (principal: AuthPrincipal, resource?: unknown) => boolean | Promise<boolean>;
export class AuthorizationRegistry {
  private readonly policies = new Map<string, PermissionPolicy>();
  public define(permission: string, policy: PermissionPolicy): this {
    if (!permission.trim()) throw new TypeError('Permission name is required');
    if (this.policies.has(permission)) throw new Error(`Permission already defined: ${permission}`);
    this.policies.set(permission, policy);
    return this;
  }
  public async allows(principal: AuthPrincipal, permission: string, resource?: unknown): Promise<boolean> {
    if (principal.permissions?.includes('*') || principal.permissions?.includes(permission)) return true;
    const policy = this.policies.get(permission);
    return policy ? Boolean(await policy(principal, resource)) : false;
  }
  public async authorize(principal: AuthPrincipal, permission: string, resource?: unknown): Promise<void> {
    if (!await this.allows(principal, permission, resource)) throw new AuthorizationError(permission);
  }
}
export class AuthorizationError extends Error {
  public readonly statusCode = 403;
  public readonly code = 'FORBIDDEN';
  public constructor(permission: string) { super(`Missing required permission: ${permission}`); this.name = 'AuthorizationError'; }
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, encodedHash: string): Promise<boolean>;
}
/** Adapter contract; production apps should use Argon2id or scrypt implementations. */
export function assertPasswordPolicy(password: string, options: { minLength?: number; maxLength?: number } = {}): void {
  const min = options.minLength ?? 12;
  const max = options.maxLength ?? 1024;
  if (password.length < min || password.length > max) throw new TypeError(`Password must contain between ${min} and ${max} characters`);
}

export function serializeCookie(name: string, value: string, options: { maxAge?: number; path?: string; secure?: boolean; httpOnly?: boolean; sameSite?: 'Strict' | 'Lax' | 'None' } = {}): string {
  const attributes = validateCookieAttributes(name, options);
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${attributes.path}`];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  if (options.httpOnly) parts.push('HttpOnly');
  if (attributes.secure) parts.push('Secure');
  parts.push(`SameSite=${attributes.sameSite}`);
  return parts.join('; ');
}

function validateCookieAttributes(
  name: string,
  options: { maxAge?: number; path?: string; secure?: boolean; httpOnly?: boolean; sameSite?: 'Strict' | 'Lax' | 'None' },
): { path: string; secure: boolean; sameSite: 'Strict' | 'Lax' | 'None' } {
  if (typeof name !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new TypeError('Invalid cookie name');
  const path = options.path ?? '/';
  if (typeof path !== 'string' || !path.startsWith('/') || /[\x00-\x1f\x7f;]/.test(path)) {
    throw new TypeError('Cookie path must start with / and must not contain control characters or semicolons');
  }
  const sameSite = options.sameSite ?? 'Lax';
  if (sameSite !== 'Strict' && sameSite !== 'Lax' && sameSite !== 'None') throw new TypeError('Invalid SameSite cookie attribute');
  const secure = options.secure ?? false;
  if (typeof secure !== 'boolean') throw new TypeError('Cookie secure option must be boolean');
  if (options.httpOnly !== undefined && typeof options.httpOnly !== 'boolean') throw new TypeError('Cookie httpOnly option must be boolean');
  if (sameSite === 'None' && !secure) throw new TypeError('SameSite=None cookies must be Secure');
  if (options.maxAge !== undefined && (!Number.isSafeInteger(options.maxAge) || options.maxAge < 0)) {
    throw new TypeError('Cookie maxAge must be a non-negative safe integer');
  }
  // __Host- cookies are restricted to Secure, Path=/ and no Domain attribute.
  // AXRNET never emits Domain; enforce the remaining prefix requirements here.
  if (name.startsWith('__Host-') && (!secure || path !== '/')) {
    throw new TypeError('__Host- cookies must be Secure and use Path=/');
  }
  return { path, secure, sameSite };
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return base64Url(bytes);
}
async function hashToken(token: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return base64Url(new Uint8Array(digest));
}
function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export interface AuthContext {
  readonly request: Request;
  set<T>(key: string | symbol, value: T): void;
  get<T>(key: string | symbol): T | undefined;
}
export type AuthMiddleware = (context: AuthContext, next: () => Promise<unknown>) => unknown | Promise<unknown>;
export const AUTH_PRINCIPAL_KEY = Symbol.for('axrnet.auth.principal');
export const AUTH_SESSION_KEY = Symbol.for('axrnet.auth.session');

export function sessionMiddleware(manager: SessionManager): AuthMiddleware {
  return async (context, next) => {
    const token = manager.readCookie(context.request.headers.get('cookie'));
    const session = await manager.resolve(token);
    if (session) {
      context.set(AUTH_SESSION_KEY, session);
      context.set(AUTH_PRINCIPAL_KEY, session.principal);
    }
    return next();
  };
}
export function requireAuthenticated(): AuthMiddleware {
  return async (context, next) => {
    if (!context.get<AuthPrincipal>(AUTH_PRINCIPAL_KEY)) {
      return Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Authentication is required' } }, { status: 401 });
    }
    return next();
  };
}
export function requirePermission(registry: AuthorizationRegistry, permission: string, resource?: (context: AuthContext) => unknown): AuthMiddleware {
  return async (context, next) => {
    const principal = context.get<AuthPrincipal>(AUTH_PRINCIPAL_KEY);
    if (!principal) return Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Authentication is required' } }, { status: 401 });
    try { await registry.authorize(principal, permission, resource?.(context)); }
    catch { return Response.json({ error: { code: 'FORBIDDEN', message: 'You do not have permission to perform this action' } }, { status: 403 }); }
    return next();
  };
}


/** Persistent session store backed by either AXRNET PostgreSQL or MySQL adapters. */
export class DatabaseSessionStore implements SessionStore {
  private schemaPromise?: Promise<void>;
  private readonly table: string;
  private readonly quotedTable: string;
  public constructor(private readonly database: Database, options: { table?: string } = {}) {
    this.table = options.table ?? 'axrnet_sessions';
    this.quotedTable = database.dialect.quoteIdentifier(this.table);
  }

  public async ensureSchema(): Promise<void> {
    this.schemaPromise ??= this.database.query(`CREATE TABLE IF NOT EXISTS ${this.quotedTable} (id_hash VARCHAR(64) PRIMARY KEY, principal_json TEXT NOT NULL, data_json TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL)`).then(() => undefined).catch((error) => {
      this.schemaPromise = undefined;
      throw error;
    });
    await this.schemaPromise;
  }

  public async get(idHash: string): Promise<SessionRecord | undefined> {
    await this.ensureSchema();
    const result = await this.database.query<{
      id_hash: string; principal_json: string; data_json: string; created_at: number | string; expires_at: number | string;
    }>(`SELECT id_hash, principal_json, data_json, created_at, expires_at FROM ${this.quotedTable} WHERE id_hash = $1 LIMIT 1`, [idHash]);
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      idHash: row.id_hash,
      principal: parseJson<AuthPrincipal>(row.principal_json),
      data: parseJson<Readonly<Record<string, unknown>>>(row.data_json),
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
    };
  }

  public async set(record: SessionRecord): Promise<void> {
    await this.ensureSchema();
    const params = [record.idHash, JSON.stringify(record.principal), JSON.stringify(record.data), record.createdAt, record.expiresAt];
    const sql = this.database.dialect.name === 'mysql'
      ? `INSERT INTO ${this.quotedTable} (id_hash, principal_json, data_json, created_at, expires_at) VALUES ($1, $2, $3, $4, $5) ON DUPLICATE KEY UPDATE principal_json = VALUES(principal_json), data_json = VALUES(data_json), created_at = VALUES(created_at), expires_at = VALUES(expires_at)`
      : `INSERT INTO ${this.quotedTable} (id_hash, principal_json, data_json, created_at, expires_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id_hash) DO UPDATE SET principal_json = EXCLUDED.principal_json, data_json = EXCLUDED.data_json, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at`;
    await this.database.query(sql, params);
  }

  public async delete(idHash: string): Promise<void> {
    await this.ensureSchema();
    await this.database.query(`DELETE FROM ${this.quotedTable} WHERE id_hash = $1`, [idHash]);
  }

  public async deleteExpired(now = Date.now()): Promise<number> {
    await this.ensureSchema();
    const result = await this.database.query(`DELETE FROM ${this.quotedTable} WHERE expires_at <= $1`, [now]);
    return result.rowCount;
  }
}

/** node-redis-compatible command surface used by the Redis session store. */
export interface RedisSessionClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { PX?: number }): Promise<unknown>;
  del(key: string): Promise<number>;
}

/** Redis-backed opaque session store. Redis TTL performs automatic expiry. */
export class RedisSessionStore implements SessionStore {
  private readonly prefix: string;
  private readonly now: () => number;
  public constructor(private readonly client: RedisSessionClient, options: { prefix?: string; now?: () => number } = {}) {
    this.prefix = options.prefix ?? 'axrnet:session:';
    this.now = options.now ?? Date.now;
    if (!this.prefix || this.prefix.includes('\0')) throw new TypeError('Redis session prefix must be non-empty and contain no NUL');
  }

  public async get(idHash: string): Promise<SessionRecord | undefined> {
    const encoded = await this.client.get(this.key(idHash));
    if (encoded === null) return undefined;
    try {
      const record = parseJson<SessionRecord>(encoded);
      if (record.idHash !== idHash || !Number.isFinite(record.expiresAt)) {
        await this.client.del(this.key(idHash));
        return undefined;
      }
      if (record.expiresAt <= this.now()) {
        await this.client.del(this.key(idHash));
        return undefined;
      }
      return record;
    } catch {
      await this.client.del(this.key(idHash));
      return undefined;
    }
  }

  public async set(record: SessionRecord): Promise<void> {
    const ttl = record.expiresAt - this.now();
    if (ttl <= 0) throw new TypeError('Cannot store an already-expired session');
    const encoded = JSON.stringify(record);
    await this.client.set(this.key(record.idHash), encoded, { PX: Math.max(1, Math.ceil(ttl)) });
  }

  public async delete(idHash: string): Promise<void> { await this.client.del(this.key(idHash)); }

  private key(idHash: string): string {
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(idHash)) throw new TypeError('Invalid session hash');
    return `${this.prefix}${idHash}`;
  }
}

/** Minimal runtime contract for an Argon2 package such as `argon2`. */
export interface Argon2Runtime {
  readonly argon2id?: number;
  hash(password: string, options: { type: number; memoryCost: number; timeCost: number; parallelism: number; hashLength: number }): Promise<string>;
  verify(encodedHash: string, password: string): Promise<boolean>;
}

export interface Argon2idOptions {
  readonly memoryCost?: number;
  readonly timeCost?: number;
  readonly parallelism?: number;
  readonly hashLength?: number;
}

/**
 * Create an Argon2id password hasher using an injected audited runtime.
 * Import `argon2` in the application and pass it here; AXRNET does not bundle a native binary.
 */
export function createArgon2idPasswordHasher(runtime: Argon2Runtime, options: Argon2idOptions = {}): PasswordHasher {
  const memoryCost = options.memoryCost ?? 19_456;
  const timeCost = options.timeCost ?? 2;
  const parallelism = options.parallelism ?? 1;
  const hashLength = options.hashLength ?? 32;
  if (!Number.isInteger(memoryCost) || memoryCost < 8_192 || memoryCost > 1_048_576) throw new TypeError('Argon2id memoryCost must be between 8192 and 1048576 KiB');
  if (!Number.isInteger(timeCost) || timeCost < 1 || timeCost > 10) throw new TypeError('Argon2id timeCost must be between 1 and 10');
  if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 16) throw new TypeError('Argon2id parallelism must be between 1 and 16');
  if (!Number.isInteger(hashLength) || hashLength < 16 || hashLength > 64) throw new TypeError('Argon2id hashLength must be between 16 and 64 bytes');
  if (typeof runtime?.hash !== 'function' || typeof runtime?.verify !== 'function') throw new TypeError('An Argon2-compatible runtime is required');
  return {
    async hash(password: string): Promise<string> {
      assertPasswordPolicy(password);
      const encoded = await runtime.hash(password, { type: runtime.argon2id ?? 2, memoryCost, timeCost, parallelism, hashLength });
      if (!/^\$argon2id\$/.test(encoded)) throw new Error('Argon2 runtime did not return an Argon2id encoded hash');
      return encoded;
    },
    async verify(password: string, encodedHash: string): Promise<boolean> {
      if (typeof password !== 'string' || password.length < 1 || password.length > 1024 || typeof encodedHash !== 'string' || encodedHash.length > 512 || !/^\$argon2id\$/.test(encodedHash)) return false;
      try { return await runtime.verify(encodedHash, password); } catch { return false; }
    },
  };
}

function accountTokenLockName(table: string, subjectId: string, purpose: string): string {
  // A short deterministic lock key fits MySQL GET_LOCK's 64-character limit.
  // Hash collisions only serialize unrelated issuances; they cannot merge token records.
  const input = `${table}\0${subjectId}\0${purpose}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 16777619);
  }
  return `axrnet:token:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export interface AccountTokenRecord {
  readonly tokenHash: string;
  readonly subjectId: string;
  readonly purpose: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface AccountTokenStore {
  issue(record: AccountTokenRecord): Promise<void>;
  consume(tokenHash: string, purpose: string, now: number): Promise<string | undefined>;
  deleteExpired(now?: number): Promise<number>;
}

/** In-memory one-time token store for tests and local development only. */
export class MemoryAccountTokenStore implements AccountTokenStore {
  private readonly records = new Map<string, AccountTokenRecord>();
  public async issue(record: AccountTokenRecord): Promise<void> {
    for (const [hash, current] of this.records) if (current.subjectId === record.subjectId && current.purpose === record.purpose) this.records.delete(hash);
    this.records.set(record.tokenHash, record);
  }
  public async consume(tokenHash: string, purpose: string, now: number): Promise<string | undefined> {
    const record = this.records.get(tokenHash);
    if (!record || record.purpose !== purpose) return undefined;
    this.records.delete(tokenHash);
    return record.expiresAt > now ? record.subjectId : undefined;
  }
  public async deleteExpired(now = Date.now()): Promise<number> {
    let removed = 0;
    for (const [hash, record] of this.records) if (record.expiresAt <= now) { this.records.delete(hash); removed += 1; }
    return removed;
  }
}

/** SQL one-time token store. Consumption is atomic within a database transaction. */
export class DatabaseAccountTokenStore implements AccountTokenStore {
  private schemaPromise?: Promise<void>;
  private readonly table: string;
  private readonly quotedTable: string;
  private readonly lockTimeoutSeconds: number;

  public constructor(
    private readonly database: Database,
    options: { table?: string; lockTimeoutSeconds?: number } = {},
  ) {
    this.table = options.table ?? 'axrnet_account_tokens';
    this.quotedTable = database.dialect.quoteIdentifier(this.table);
    this.lockTimeoutSeconds = options.lockTimeoutSeconds ?? 30;
    if (!Number.isInteger(this.lockTimeoutSeconds) || this.lockTimeoutSeconds < 0 || this.lockTimeoutSeconds > 3600) {
      throw new TypeError('Account token lockTimeoutSeconds must be between 0 and 3600 seconds');
    }
  }
  public async ensureSchema(): Promise<void> {
    this.schemaPromise ??= this.database.query(`CREATE TABLE IF NOT EXISTS ${this.quotedTable} (token_hash VARCHAR(64) PRIMARY KEY, subject_id VARCHAR(191) NOT NULL, purpose VARCHAR(64) NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL)`).then(() => undefined).catch((error) => { this.schemaPromise = undefined; throw error; });
    await this.schemaPromise;
  }
  public async issue(record: AccountTokenRecord): Promise<void> {
    await this.ensureSchema();
    // Serialize issuance for one (table, subject, purpose) tuple across processes.
    // PostgreSQL uses a transaction-scoped advisory lock; MySQL/MariaDB uses GET_LOCK.
    const lockName = accountTokenLockName(this.table, record.subjectId, record.purpose);
    await this.database.withAdvisoryLock(lockName, this.lockTimeoutSeconds, async (tx) => {
      await tx.query(`DELETE FROM ${this.quotedTable} WHERE subject_id = $1 AND purpose = $2`, [record.subjectId, record.purpose]);
      await tx.query(`INSERT INTO ${this.quotedTable} (token_hash, subject_id, purpose, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)`, [record.tokenHash, record.subjectId, record.purpose, record.createdAt, record.expiresAt]);
    });
  }
  public async consume(tokenHash: string, purpose: string, now: number): Promise<string | undefined> {
    await this.ensureSchema();
    return this.database.transaction(async (tx) => {
      const selected = await tx.query<{ subject_id: string; expires_at: number | string }>(`SELECT subject_id, expires_at FROM ${this.quotedTable} WHERE token_hash = $1 AND purpose = $2 FOR UPDATE`, [tokenHash, purpose]);
      const record = selected.rows[0];
      if (!record) return undefined;
      await tx.query(`DELETE FROM ${this.quotedTable} WHERE token_hash = $1 AND purpose = $2`, [tokenHash, purpose]);
      return Number(record.expires_at) > now ? record.subject_id : undefined;
    });
  }
  public async deleteExpired(now = Date.now()): Promise<number> {
    await this.ensureSchema();
    const result = await this.database.query(`DELETE FROM ${this.quotedTable} WHERE expires_at <= $1`, [now]);
    return result.rowCount;
  }
}

export interface AccountTokenManagerOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly createToken?: () => string;
}

/** Issue hashed, purpose-bound, one-time tokens for password reset and email verification. */
export class AccountTokenManager {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly createToken: () => string;
  public constructor(private readonly store: AccountTokenStore, options: AccountTokenManagerOptions = {}) {
    this.ttlMs = options.ttlMs ?? 30 * 60_000;
    this.now = options.now ?? Date.now;
    this.createToken = options.createToken ?? randomToken;
    if (!Number.isFinite(this.ttlMs) || this.ttlMs < 60_000 || this.ttlMs > 7 * 24 * 60 * 60_000) throw new TypeError('Account token ttlMs must be between 1 minute and 7 days');
  }
  public async issue(subjectId: string, purpose: string, options: { ttlMs?: number } = {}): Promise<{ token: string; expiresAt: number }> {
    if (!subjectId.trim() || subjectId.length > 191) throw new TypeError('Account token subjectId must contain 1-191 characters');
    if (!/^[a-z][a-z0-9:_-]{1,63}$/.test(purpose)) throw new TypeError('Account token purpose must be a lowercase identifier');
    const ttl = options.ttlMs ?? this.ttlMs;
    if (!Number.isFinite(ttl) || ttl < 60_000 || ttl > 7 * 24 * 60 * 60_000) throw new TypeError('Account token ttlMs must be between 1 minute and 7 days');
    const token = this.createToken();
    if (typeof token !== 'string' || token.length < 32 || token.length > 256) throw new TypeError('Account token generator must return a 32-256 character token');
    const createdAt = this.now();
    const expiresAt = createdAt + ttl;
    await this.store.issue({ tokenHash: await hashToken(token), subjectId, purpose, createdAt, expiresAt });
    return { token, expiresAt };
  }
  public async consume(token: string, purpose: string): Promise<string | undefined> {
    if (typeof token !== 'string' || token.length < 32 || token.length > 256 || !/^[a-z][a-z0-9:_-]{1,63}$/.test(purpose)) return undefined;
    return this.store.consume(await hashToken(token), purpose, this.now());
  }
  public deleteExpired(now = this.now()): Promise<number> { return this.store.deleteExpired(now); }
}

export interface Pbkdf2PasswordHasherOptions {
  /** Defaults to 600,000 PBKDF2-HMAC-SHA-256 iterations. */
  readonly iterations?: number;
  readonly saltBytes?: number;
  readonly now?: () => number;
}

/**
 * Portable Web Crypto PBKDF2-HMAC-SHA-256 password hasher.
 * Applications may instead provide an Argon2id PasswordHasher implementation.
 */
export class Pbkdf2PasswordHasher implements PasswordHasher {
  private readonly iterations: number;
  private readonly saltBytes: number;
  public constructor(options: Pbkdf2PasswordHasherOptions = {}) {
    this.iterations = options.iterations ?? 600_000;
    this.saltBytes = options.saltBytes ?? 16;
    if (!Number.isInteger(this.iterations) || this.iterations < 100_000 || this.iterations > 2_000_000) {
      throw new TypeError('PBKDF2 iterations must be between 100,000 and 2,000,000');
    }
    if (!Number.isInteger(this.saltBytes) || this.saltBytes < 16 || this.saltBytes > 64) {
      throw new TypeError('Password salt must be between 16 and 64 bytes');
    }
  }

  public async hash(password: string): Promise<string> {
    assertPasswordPolicy(password);
    const salt = new Uint8Array(this.saltBytes);
    globalThis.crypto.getRandomValues(salt);
    const derived = await derivePassword(password, salt, this.iterations);
    return `$axrnet$pbkdf2-sha256$${this.iterations}$${base64Url(salt)}$${base64Url(derived)}`;
  }

  public async verify(password: string, encodedHash: string): Promise<boolean> {
    // Match the hash-time upper bound without imposing the current minimum on
    // legacy credentials that may have been created under an older policy.
    if (typeof password !== 'string' || password.length < 1 || password.length > 1024 || typeof encodedHash !== 'string' || encodedHash.length > 512) return false;
    const parts = encodedHash.split('$');
    if (parts.length !== 6 || parts[1] !== 'axrnet' || parts[2] !== 'pbkdf2-sha256') return false;
    const iterations = Number(parts[3]);
    if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 2_000_000) return false;
    try {
      const salt = fromBase64Url(parts[4] ?? '');
      const expected = fromBase64Url(parts[5] ?? '');
      if (salt.byteLength < 16 || expected.byteLength !== 32) return false;
      const actual = await derivePassword(password, salt, iterations);
      return constantTimeEqual(actual, expected);
    } catch { return false; }
  }
}

async function derivePassword(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey('raw', toArrayBuffer(new TextEncoder().encode(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await globalThis.crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: toArrayBuffer(salt), iterations }, key, 256);
  return new Uint8Array(bits);
}
function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) difference |= left[index]! ^ right[index]!;
  return difference === 0;
}
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}
function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError('Invalid base64url value');
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
function parseJson<T>(value: string): T {
  const parsed: unknown = JSON.parse(value);
  if (parsed === null || typeof parsed !== 'object') throw new TypeError('Stored session JSON is invalid');
  return parsed as T;
}

/** Generate a base32-encoded secret for RFC 6238 TOTP enrollment. Store it encrypted at rest. */
export function generateTotpSecret(bytes = 20): string {
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > 64) throw new TypeError('TOTP secret length must be between 16 and 64 bytes');
  const secret = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(secret);
  return encodeBase32(secret);
}

export interface TotpOptions {
  readonly digits?: 6 | 8;
  readonly periodSeconds?: number;
  readonly window?: number;
  readonly algorithm?: 'SHA-1' | 'SHA-256' | 'SHA-512';
}

/** Create an RFC 6238 TOTP code. `at` is a Unix timestamp in milliseconds. */
export async function generateTotpCode(secret: string, at = Date.now(), options: TotpOptions = {}): Promise<string> {
  const digits = options.digits ?? 6;
  const period = options.periodSeconds ?? 30;
  const algorithm = options.algorithm ?? 'SHA-1';
  if (![6, 8].includes(digits)) throw new TypeError('TOTP digits must be 6 or 8');
  if (!Number.isInteger(period) || period < 15 || period > 120) throw new TypeError('TOTP periodSeconds must be between 15 and 120');
  if (!Number.isFinite(at) || at < 0) throw new TypeError('TOTP timestamp must be a non-negative millisecond timestamp');
  const counter = BigInt(Math.floor(at / 1000 / period));
  const message = new Uint8Array(8);
  let current = counter;
  for (let index = 7; index >= 0; index -= 1) { message[index] = Number(current & 0xffn); current >>= 8n; }
  const key = await globalThis.crypto.subtle.importKey('raw', toArrayBuffer(decodeBase32(secret)), { name: 'HMAC', hash: algorithm }, false, ['sign']);
  const signature = new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', key, toArrayBuffer(message)));
  const offset = signature[signature.length - 1]! & 0x0f;
  const binary = ((signature[offset]! & 0x7f) << 24) | (signature[offset + 1]! << 16) | (signature[offset + 2]! << 8) | signature[offset + 3]!;
  return String(binary % (10 ** digits)).padStart(digits, '0');
}

/**
 * Verify a TOTP using a small clock-drift window without consuming its time step.
 * @deprecated Do not use this helper as an authentication/MFA verification gate.
 * Use verifyTotpCodeOnce() with a durable TotpReplayStore to reject replay.
 */
export async function verifyTotpCode(secret: string, code: string, options: TotpOptions & { readonly at?: number } = {}): Promise<boolean> {
  const digits = options.digits ?? 6;
  const window = options.window ?? 1;
  const at = options.at ?? Date.now();
  if (!Number.isInteger(window) || window < 0 || window > 10 || !new RegExp(`^\\d{${digits}}$`).test(code)) return false;
  for (let offset = -window; offset <= window; offset += 1) {
    const candidate = await generateTotpCode(secret, at + offset * (options.periodSeconds ?? 30) * 1000, options);
    if (constantTimeStringEqual(candidate, code)) return true;
  }
  return false;
}

/**
 * Store contract for rejecting a TOTP time step that has already been accepted.
 * Production applications should use DatabaseTotpReplayStore or another durable,
 * atomic implementation. MemoryTotpReplayStore is only for tests/development.
 */
export interface TotpReplayStore {
  accept(subjectId: string, timeStep: number): Promise<boolean>;
}

/** In-memory replay protection for tests and single-process local development only. */
export class MemoryTotpReplayStore implements TotpReplayStore {
  private readonly lastAccepted = new Map<string, number>();
  public async accept(subjectId: string, timeStep: number): Promise<boolean> {
    validateTotpReplayInput(subjectId, timeStep);
    const previous = this.lastAccepted.get(subjectId);
    if (previous !== undefined && previous >= timeStep) return false;
    this.lastAccepted.set(subjectId, timeStep);
    return true;
  }
}

/** Durable TOTP replay protection serialized by a database advisory lock. */
export class DatabaseTotpReplayStore implements TotpReplayStore {
  private schemaPromise?: Promise<void>;
  private readonly quotedTable: string;
  private readonly table: string;
  private readonly lockTimeoutSeconds: number;

  public constructor(private readonly database: Database, options: { table?: string; lockTimeoutSeconds?: number } = {}) {
    this.table = options.table ?? 'axrnet_totp_replay';
    this.quotedTable = database.dialect.quoteIdentifier(this.table);
    this.lockTimeoutSeconds = options.lockTimeoutSeconds ?? 30;
    if (!Number.isInteger(this.lockTimeoutSeconds) || this.lockTimeoutSeconds < 0 || this.lockTimeoutSeconds > 3600) {
      throw new TypeError('TOTP replay lockTimeoutSeconds must be between 0 and 3600 seconds');
    }
  }

  public async ensureSchema(): Promise<void> {
    this.schemaPromise ??= this.database.query(
      `CREATE TABLE IF NOT EXISTS ${this.quotedTable} (subject_hash VARCHAR(64) PRIMARY KEY, last_step BIGINT NOT NULL, updated_at BIGINT NOT NULL)`,
    ).then(() => undefined).catch((error) => { this.schemaPromise = undefined; throw error; });
    await this.schemaPromise;
  }

  public async accept(subjectId: string, timeStep: number): Promise<boolean> {
    validateTotpReplayInput(subjectId, timeStep);
    await this.ensureSchema();
    const lockName = accountTokenLockName(this.table, subjectId, 'totp-replay');
    const subjectHash = await hashToken(subjectId);
    return this.database.withAdvisoryLock(lockName, this.lockTimeoutSeconds, async (tx) => {
      const selected = await tx.query<{ last_step: number | string }>(
        `SELECT last_step FROM ${this.quotedTable} WHERE subject_hash = $1 FOR UPDATE`, [subjectHash],
      );
      const current = selected.rows[0];
      if (current && BigInt(String(current.last_step)) >= BigInt(timeStep)) return false;
      const now = Date.now();
      if (current) {
        await tx.query(`UPDATE ${this.quotedTable} SET last_step = $1, updated_at = $2 WHERE subject_hash = $3`, [timeStep, now, subjectHash]);
      } else {
        await tx.query(`INSERT INTO ${this.quotedTable} (subject_hash, last_step, updated_at) VALUES ($1, $2, $3)`, [subjectHash, timeStep, now]);
      }
      return true;
    });
  }

}

function validateTotpReplayInput(subjectId: string, timeStep: number): void {
  if (typeof subjectId !== 'string' || !subjectId.trim() || subjectId.length > 191 || /[\x00-\x1f\x7f]/.test(subjectId)) {
    throw new TypeError('TOTP replay subjectId must contain 1-191 non-control characters');
  }
  if (!Number.isSafeInteger(timeStep) || timeStep < 0) throw new TypeError('TOTP replay timeStep must be a non-negative safe integer');
}

/**
 * Verify and atomically consume a TOTP time step. Unlike verifyTotpCode(), this
 * helper requires a stable subject identifier and replay store; use a durable
 * store for production and protect the endpoint with rate limiting.
 */
export async function verifyTotpCodeOnce(
  secret: string,
  subjectId: string,
  code: string,
  store: TotpReplayStore,
  options: TotpOptions & { readonly at?: number } = {},
): Promise<boolean> {
  const digits = options.digits ?? 6;
  const period = options.periodSeconds ?? 30;
  const window = options.window ?? 1;
  const at = options.at ?? Date.now();
  if (digits !== 6 && digits !== 8) throw new TypeError('TOTP digits must be 6 or 8');
  if (!Number.isInteger(period) || period < 15 || period > 120) throw new TypeError('TOTP periodSeconds must be between 15 and 120');
  if (!Number.isFinite(at) || at < 0) throw new TypeError('TOTP timestamp must be a non-negative millisecond timestamp');
  if (!Number.isInteger(window) || window < 0 || window > 10 || typeof code !== 'string' || !new RegExp(`^\\d{${digits}}$`).test(code)) return false;
  if (!store || typeof store.accept !== 'function') throw new TypeError('A TOTP replay store is required');
  validateTotpReplayInput(subjectId, 0);

  const currentStep = Math.floor(at / 1000 / period);
  const offsets = [0, ...Array.from({ length: window }, (_, index) => [-(index + 1), index + 1]).flat()];
  for (const offset of offsets) {
    const step = currentStep + offset;
    if (step < 0) continue;
    const candidate = await generateTotpCode(secret, (step * period) * 1000, options);
    if (constantTimeStringEqual(candidate, code)) return store.accept(subjectId, step);
  }
  return false;
}

export function totpProvisioningUri(options: { readonly issuer: string; readonly account: string; readonly secret: string; readonly digits?: 6 | 8; readonly periodSeconds?: number }): string {
  if (!options.issuer.trim() || !options.account.trim()) throw new TypeError('TOTP issuer and account are required');
  decodeBase32(options.secret);
  const label = `${options.issuer}:${options.account}`;
  const query = new URLSearchParams({ secret: options.secret.replace(/\s+/g, '').toUpperCase(), issuer: options.issuer, algorithm: 'SHA1', digits: String(options.digits ?? 6), period: String(options.periodSeconds ?? 30) });
  return `otpauth://totp/${encodeURIComponent(label)}?${query.toString()}`;
}

/** Generate one-time recovery codes. Persist only hashes and atomically remove a code on use. */
export function generateRecoveryCodes(count = 10): readonly string[] {
  if (!Number.isInteger(count) || count < 1 || count > 50) throw new TypeError('Recovery code count must be between 1 and 50');
  return Object.freeze(Array.from({ length: count }, () => {
    const bytes = new Uint8Array(10);
    globalThis.crypto.getRandomValues(bytes);
    const encoded = encodeBase32(bytes);
    return `${encoded.slice(0, 4)}-${encoded.slice(4, 8)}-${encoded.slice(8, 12)}-${encoded.slice(12)}`;
  }));
}

export async function hashRecoveryCode(code: string): Promise<string> {
  const normalized = normalizeRecoveryCode(code);
  if (normalized.length < 12 || normalized.length > 64) throw new TypeError('Invalid recovery code');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return base64Url(new Uint8Array(digest));
}

export async function consumeRecoveryCode(code: string, storedHashes: readonly string[]): Promise<readonly string[] | undefined> {
  let candidate: string;
  try { candidate = await hashRecoveryCode(code); } catch { return undefined; }
  let matched = -1;
  for (let index = 0; index < storedHashes.length; index += 1) {
    if (constantTimeStringEqual(candidate, storedHashes[index] ?? '')) matched = index;
  }
  if (matched < 0) return undefined;
  return Object.freeze(storedHashes.filter((_, index) => index !== matched));
}

function encodeBase32(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0; let value = 0; let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { output += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];
  return output;
}
function decodeBase32(input: string): Uint8Array {
  if (typeof input !== 'string') throw new TypeError('TOTP secret must be a string');
  const value = input.toUpperCase().replace(/[\s=-]/g, '');
  if (!/^[A-Z2-7]+$/.test(value)) throw new TypeError('TOTP secret is not valid base32');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0; let buffer = 0; const output: number[] = [];
  for (const character of value) {
    buffer = (buffer << 5) | alphabet.indexOf(character); bits += 5;
    if (bits >= 8) { output.push((buffer >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  if (!output.length || (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0)) throw new TypeError('TOTP secret has invalid base32 padding bits');
  return Uint8Array.from(output);
}
function normalizeRecoveryCode(code: string): string { return code.replace(/[-\s]/g, '').toUpperCase(); }
function constantTimeStringEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left); const b = new TextEncoder().encode(right);
  if (a.byteLength !== b.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}
