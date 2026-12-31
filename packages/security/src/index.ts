export interface SecurityContext {
  readonly request: Request;
  readonly method: string;
  setHeader(name: string, value: string): void;
  readonly responseHeaders: Headers;
}
export type SecurityMiddleware = (context: SecurityContext, next: () => Promise<unknown>) => unknown | Promise<unknown>;

export interface SecurityHeadersOptions {
  readonly contentSecurityPolicy?: string | false;
  readonly crossOriginResourcePolicy?: 'same-origin' | 'same-site' | 'cross-origin';
  readonly referrerPolicy?: string;
  readonly frameOptions?: 'DENY' | 'SAMEORIGIN' | false;
  readonly permissionsPolicy?: string;
  readonly hsts?: { readonly maxAge: number; readonly includeSubDomains?: boolean; readonly preload?: boolean } | false;
}

export function securityHeaders(options: SecurityHeadersOptions = {}): SecurityMiddleware {
  return async (context, next) => {
    const production = options.hsts !== false;
    context.setHeader('x-content-type-options', 'nosniff');
    context.setHeader('referrer-policy', options.referrerPolicy ?? 'strict-origin-when-cross-origin');
    context.setHeader('cross-origin-resource-policy', options.crossOriginResourcePolicy ?? 'same-origin');
    if (options.frameOptions !== false) context.setHeader('x-frame-options', options.frameOptions ?? 'DENY');
    if (options.permissionsPolicy !== undefined) context.setHeader('permissions-policy', options.permissionsPolicy);
    if (options.contentSecurityPolicy !== false) context.setHeader('content-security-policy', options.contentSecurityPolicy ?? "default-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    if (production && options.hsts) {
      const { maxAge, includeSubDomains, preload } = options.hsts;
      if (Number.isInteger(maxAge) && maxAge >= 0) {
        context.setHeader('strict-transport-security', `max-age=${maxAge}${includeSubDomains ? '; includeSubDomains' : ''}${preload ? '; preload' : ''}`);
      }
    }
    return next();
  };
}

export interface CorsOptions {
  readonly origins: readonly string[] | '*';
  readonly methods?: readonly string[];
  readonly allowedHeaders?: readonly string[];
  readonly exposedHeaders?: readonly string[];
  readonly credentials?: boolean;
  readonly maxAge?: number;
}
export function cors(options: CorsOptions): SecurityMiddleware {
  if (options.origins === '*' && options.credentials) throw new TypeError('CORS credentials cannot be combined with wildcard origin');
  const methodsList = options.methods ?? ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
  const allowedHeadersList = options.allowedHeaders ?? ['content-type', 'authorization', 'x-requested-with'];
  const exposedHeadersList = options.exposedHeaders ?? [];
  const headerToken = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
  for (const method of methodsList) if (!headerToken.test(method)) throw new TypeError('CORS methods must be valid HTTP tokens');
  for (const name of [...allowedHeadersList, ...exposedHeadersList]) if (!headerToken.test(name)) throw new TypeError('CORS header names must be valid HTTP tokens');
  if (options.maxAge !== undefined && (!Number.isSafeInteger(options.maxAge) || options.maxAge < 0)) {
    throw new TypeError('CORS maxAge must be a non-negative safe integer');
  }
  const methods = methodsList.join(', ');
  const allowedHeaders = allowedHeadersList.join(', ');
  return async (context, next) => {
    const origin = context.request.headers.get('origin');
    if (origin) context.setHeader('vary', mergeVary(context.responseHeaders.get('vary'), 'Origin'));
    const allowed = origin && (options.origins === '*' || options.origins.includes(origin));
    if (allowed) {
      context.setHeader('access-control-allow-origin', options.origins === '*' ? '*' : origin);
      if (options.credentials) context.setHeader('access-control-allow-credentials', 'true');
      if (exposedHeadersList.length) context.setHeader('access-control-expose-headers', exposedHeadersList.join(', '));
    }
    if (context.method === 'OPTIONS' && context.request.headers.has('access-control-request-method')) {
      if (!allowed) return new Response(null, { status: 403 });
      context.setHeader('access-control-allow-methods', methods);
      context.setHeader('access-control-allow-headers', allowedHeaders);
      if (options.maxAge !== undefined) context.setHeader('access-control-max-age', String(options.maxAge));
      return new Response(null, { status: 204, headers: context.responseHeaders });
    }
    return next();
  };
}

export interface RateLimitOptions {
  readonly windowMs: number;
  readonly max: number;
  readonly key?: (context: SecurityContext) => string;
  readonly message?: string;
  readonly now?: () => number;
  readonly maxKeys?: number;
}
export function rateLimit(options: RateLimitOptions): SecurityMiddleware {
  if (!Number.isSafeInteger(options.windowMs) || options.windowMs <= 0 || !Number.isSafeInteger(options.max) || options.max < 1) {
    throw new TypeError('Rate limit requires positive safe-integer windowMs and max >= 1');
  }
  const maxKeys = options.maxKeys ?? 10_000;
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) {
    throw new TypeError('Rate limit maxKeys must be a positive safe integer');
  }
  const entries = new Map<string, { count: number; resetAt: number }>();
  const now = options.now ?? Date.now;
  return async (context, next) => {
    const key = options.key?.(context) ?? 'global';
    const timestamp = now();
    if (typeof key !== 'string' || !key || key.length > 512) throw new TypeError('Rate limit key must be a non-empty string of at most 512 characters');
    if (!Number.isFinite(timestamp)) throw new TypeError('Rate limit clock must return a finite timestamp');
    let entry = entries.get(key);
    if (!entry || entry.resetAt <= timestamp) {
      if (entry) entries.delete(key);
      else if (entries.size >= maxKeys) {
        // Never evict an active caller's counter to make room for an attacker who
        // can generate many distinct keys. Expired entries are reclaimed; if the
        // map is still full, new keys fail closed until the earliest window ends.
        for (const [storedKey, stored] of entries) {
          if (stored.resetAt <= timestamp) entries.delete(storedKey);
        }
        if (entries.size >= maxKeys) {
          const resetAt = Math.min(...Array.from(entries.values(), (stored) => stored.resetAt));
          context.setHeader('x-ratelimit-limit', String(options.max));
          context.setHeader('x-ratelimit-remaining', '0');
          context.setHeader('x-ratelimit-reset', String(Math.ceil(resetAt / 1000)));
          context.setHeader('retry-after', String(Math.max(1, Math.ceil((resetAt - timestamp) / 1000))));
          return Response.json({ error: { code: 'RATE_LIMITED', message: options.message ?? 'Rate limit capacity is temporarily exhausted' } }, { status: 429, headers: context.responseHeaders });
        }
      }
      const resetAt = timestamp + options.windowMs;
      if (!Number.isFinite(resetAt)) throw new TypeError('Rate limit reset timestamp is outside the supported numeric range');
      entry = { count: 0, resetAt };
    }
    entry.count += 1;
    entries.set(key, entry);
    context.setHeader('x-ratelimit-limit', String(options.max));
    context.setHeader('x-ratelimit-remaining', String(Math.max(0, options.max - entry.count)));
    context.setHeader('x-ratelimit-reset', String(Math.ceil(entry.resetAt / 1000)));
    if (entry.count > options.max) {
      context.setHeader('retry-after', String(Math.max(1, Math.ceil((entry.resetAt - timestamp) / 1000))));
      return Response.json({ error: { code: 'RATE_LIMITED', message: options.message ?? 'Too many requests' } }, { status: 429, headers: context.responseHeaders });
    }
    return next();
  };
}
function mergeVary(current: string | null, value: string): string {
  const values = new Set((current ?? '').split(',').map((item) => item.trim()).filter(Boolean));
  values.add(value);
  return [...values].join(', ');
}

export interface CsrfOptions {
  readonly secret: string | Uint8Array;
  readonly cookieName?: string;
  readonly headerName?: string;
  /** Stable, unguessable identifier for the authenticated session that received the token. */
  readonly binding: (context: SecurityContext) => string | Promise<string>;
}
export async function createCsrfToken(secret: string | Uint8Array, sessionBinding: string): Promise<string> {
  validateCsrfBinding(sessionBinding);
  const nonce = randomToken();
  const key = await importHmacKey(secret);
  const message = new TextEncoder().encode(`${nonce}.${sessionBinding}`);
  const signature = await globalThis.crypto.subtle.sign('HMAC', key, message);
  return `${nonce}.${base64Url(new Uint8Array(signature))}`;
}
export function csrfCookie(token: string, options: { name?: string; secure?: boolean; sameSite?: 'Strict' | 'Lax'; path?: string } = {}): string {
  if (typeof token !== 'string' || !token || token.length > 512) throw new TypeError('CSRF cookie token must be a non-empty string of at most 512 characters');
  const name = options.name ?? 'axrnet_csrf';
  const path = options.path ?? '/';
  const sameSite = options.sameSite ?? 'Lax';
  if (!isCookieToken(name)) throw new TypeError('CSRF cookie name is invalid');
  if (typeof path !== 'string' || !path.startsWith('/') || /[\r\n;\u0000-\u001f\u007f]/u.test(path)) {
    throw new TypeError('CSRF cookie path must be an absolute cookie path without control characters');
  }
  if (sameSite !== 'Strict' && sameSite !== 'Lax') throw new TypeError('CSRF cookie SameSite must be Strict or Lax');
  return `${name}=${encodeURIComponent(token)}; Path=${path}; SameSite=${sameSite}${options.secure === false ? '' : '; Secure'}`;
}

function isCookieToken(value: string): boolean {
  return typeof value === 'string' && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(value);
}
/** Double-submit CSRF protection with an HMAC-signed token and a required custom header. */
export function csrfProtection(options: CsrfOptions): SecurityMiddleware {
  const cookieName = options.cookieName ?? 'axrnet_csrf';
  const headerName = (options.headerName ?? 'x-csrf-token').toLowerCase();
  if (!isCookieToken(cookieName)) throw new TypeError('CSRF cookie name is invalid');
  if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/.test(headerName)) throw new TypeError('CSRF header name is invalid');
  if (typeof options.binding !== 'function') throw new TypeError('CSRF protection requires a session-binding callback');
  const keyPromise = importHmacKey(options.secret);
  return async (context, next) => {
    if (['GET', 'HEAD', 'OPTIONS', 'TRACE'].includes(context.method)) return next();
    const cookieToken = readCookie(context.request.headers.get('cookie'), cookieName);
    const headerToken = context.request.headers.get(headerName);
    if (!cookieToken || !headerToken || cookieToken.length > 512 || headerToken.length > 512 || cookieToken !== headerToken) {
      return Response.json({ error: { code: 'CSRF_INVALID', message: 'A valid CSRF token is required' } }, { status: 403 });
    }
    const [nonce, signatureText, extra] = cookieToken.split('.');
    if (!nonce || !signatureText || extra !== undefined) return csrfFailure();
    try {
      const sessionBinding = await options.binding(context);
      validateCsrfBinding(sessionBinding);
      const signature = fromBase64Url(signatureText);
      const message = new TextEncoder().encode(`${nonce}.${sessionBinding}`);
      const valid = await globalThis.crypto.subtle.verify(
        'HMAC',
        await keyPromise,
        toArrayBuffer(signature),
        toArrayBuffer(message),
      );
      if (!valid) return csrfFailure();
    } catch { return csrfFailure(); }
    return next();
  };
}
function validateCsrfBinding(value: string): void {
  if (typeof value !== 'string' || !value || value.length > 1024) {
    throw new TypeError('CSRF session binding must be a non-empty string of at most 1024 characters');
  }
}
async function importHmacKey(secret: string | Uint8Array): Promise<CryptoKey> {
  const bytes = typeof secret === 'string' ? new TextEncoder().encode(secret) : secret;
  if (bytes.byteLength < 32) throw new TypeError('CSRF secret must contain at least 32 bytes');
  return globalThis.crypto.subtle.importKey('raw', toArrayBuffer(bytes), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
/**
 * Web Crypto's BufferSource overloads in newer TypeScript versions require an
 * ArrayBuffer-backed view. Copy the bytes into a fresh ArrayBuffer so callers
 * may safely pass any Uint8Array, including views typed over ArrayBufferLike.
 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function csrfFailure(): Response {
  return Response.json({ error: { code: 'CSRF_INVALID', message: 'A valid CSRF token is required' } }, { status: 403 });
}
function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator >= 0 && part.slice(0, separator).trim() === name) {
      try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return undefined; }
    }
  }
  return undefined;
}
function randomToken(): string {
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  return base64Url(bytes);
}
function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export interface DistributedRateLimitStore {
  increment(key: string, windowMs: number, now?: number): Promise<{ readonly count: number; readonly resetAt: number }>;
}
export interface RedisRateLimitClient {
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

/** Atomic fixed-window counter using Redis INCR and PEXPIRE in one Lua script. */
export class RedisRateLimitStore implements DistributedRateLimitStore {
  private readonly prefix: string;
  public constructor(private readonly client: RedisRateLimitClient, options: { prefix?: string } = {}) {
    this.prefix = options.prefix ?? 'axrnet:rate-limit:';
  }
  public async increment(key: string, windowMs: number, now = Date.now()): Promise<{ readonly count: number; readonly resetAt: number }> {
    if (typeof key !== 'string' || !key.trim() || !Number.isSafeInteger(windowMs) || windowMs < 1 || !Number.isFinite(now)) {
      throw new TypeError('Redis rate limit requires a non-empty key, a positive safe-integer windowMs and a finite timestamp');
    }
    // Repair legacy or manually-created counters without an expiry. Keep an existing
    // positive TTL so all requests in the fixed window share the original deadline.
    const script = [
      "local count = redis.call('INCR', KEYS[1])",
      "local ttl = redis.call('PTTL', KEYS[1])",
      "if ttl == -1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = redis.call('PTTL', KEYS[1]) end",
      "if ttl < 0 then return redis.error_reply('rate-limit counter has no valid expiry') end",
      "return {count, ttl}",
    ].join('; ');
    const result = await this.client.eval(script, { keys: [`${this.prefix}${key}`], arguments: [String(windowMs)] });
    if (!Array.isArray(result) || result.length !== 2) throw new Error('Redis rate limit script returned an invalid result');
    const count = Number(result[0]);
    const ttl = Number(result[1]);
    if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(ttl) || ttl < 0) {
      throw new Error('Redis rate limit script returned an invalid count or expiry');
    }
    const resetAt = now + ttl;
    if (!Number.isFinite(resetAt)) throw new Error('Redis rate limit reset timestamp is outside the supported numeric range');
    return { count, resetAt };
  }
}

/** Distributed rate-limit middleware. Use RedisRateLimitStore when running multiple app instances. */
export function distributedRateLimit(options: RateLimitOptions & { readonly store: DistributedRateLimitStore }): SecurityMiddleware {
  if (!Number.isSafeInteger(options.windowMs) || options.windowMs <= 0 || !Number.isSafeInteger(options.max) || options.max < 1) {
    throw new TypeError('Distributed rate limit requires positive safe-integer windowMs and max >= 1');
  }
  const now = options.now ?? Date.now;
  return async (context, next) => {
    const key = options.key?.(context) ?? 'global';
    const timestamp = now();
    if (typeof key !== 'string' || !key || key.length > 512) throw new TypeError('Distributed rate limit key must be a non-empty string of at most 512 characters');
    if (!Number.isFinite(timestamp)) throw new TypeError('Distributed rate limit clock must return a finite timestamp');
    const entry = await options.store.increment(key, options.windowMs, timestamp);
    if (!Number.isSafeInteger(entry.count) || entry.count < 1 || !Number.isFinite(entry.resetAt)) {
      throw new Error('Distributed rate limit store returned an invalid count or reset timestamp');
    }
    context.setHeader('x-ratelimit-limit', String(options.max));
    context.setHeader('x-ratelimit-remaining', String(Math.max(0, options.max - entry.count)));
    context.setHeader('x-ratelimit-reset', String(Math.ceil(entry.resetAt / 1000)));
    if (entry.count > options.max) {
      context.setHeader('retry-after', String(Math.max(1, Math.ceil((entry.resetAt - timestamp) / 1000))));
      return Response.json({ error: { code: 'RATE_LIMITED', message: options.message ?? 'Too many requests' } }, { status: 429, headers: context.responseHeaders });
    }
    return next();
  };
}
