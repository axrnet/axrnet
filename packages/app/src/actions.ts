/** Secure, runtime-neutral Server Actions endpoint helpers. */
export interface ServerActionContext {
  readonly request: Request;
  readonly url: URL;
  readonly actionId: string;
}

export type ServerActionHandler<TInput = unknown, TOutput = unknown> = (
  input: TInput,
  context: ServerActionContext,
) => TOutput | Promise<TOutput>;

export interface ServerActionTokenOptions {
  readonly expiresInSeconds?: number;
  readonly now?: () => number;
}

export interface ServerActionEndpointOptions {
  readonly secret: string | Uint8Array;
  readonly actions: Readonly<Record<string, ServerActionHandler>>;
  readonly allowedOrigins?: readonly string[];
  /** Missing Origin is rejected by default. Enable only for trusted non-browser callers. */
  readonly allowMissingOrigin?: boolean;
  readonly maxBodyBytes?: number;
  readonly maxTokenLifetimeSeconds?: number;
  readonly now?: () => number;
  readonly resolveContext?: (request: Request, actionId: string) => Promise<Record<string, unknown>> | Record<string, unknown>;
  readonly onError?: (error: unknown, actionId: string) => void;
}

const ACTION_ID = /^[A-Za-z0-9][A-Za-z0-9:_./-]{0,127}$/;
const DEFAULT_MAX_BODY = 1024 * 1024;
const DEFAULT_MAX_LIFETIME = 15 * 60;

/** Create a short-lived, action-bound HMAC token. Keep the secret on the server. */
export async function createServerActionToken(
  actionId: string,
  secret: string | Uint8Array,
  options: ServerActionTokenOptions = {},
): Promise<string> {
  validateActionId(actionId);
  const now = options.now?.() ?? Date.now();
  const lifetime = options.expiresInSeconds ?? 300;
  if (!Number.isInteger(lifetime) || lifetime < 1 || lifetime > DEFAULT_MAX_LIFETIME) {
    throw new RangeError(`Server Action token lifetime must be between 1 and ${DEFAULT_MAX_LIFETIME} seconds`);
  }
  const payload = encodeBase64Url(new TextEncoder().encode(JSON.stringify({ actionId, expiresAt: now + lifetime * 1000 })));
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, toArrayBuffer(new TextEncoder().encode(payload)));
  return `${payload}.${encodeBase64Url(new Uint8Array(signature))}`;
}

/** Build a POST-only endpoint with origin checks, bounded JSON bodies and signed action tokens. */
export function createServerActionHandler(options: ServerActionEndpointOptions): (request: Request) => Promise<Response> {
  const secretBytes = typeof options.secret === 'string' ? new TextEncoder().encode(options.secret) : options.secret;
  if (secretBytes.byteLength < 32) throw new RangeError('Server Action secret must contain at least 32 bytes');
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const maxTokenLifetime = options.maxTokenLifetimeSeconds ?? DEFAULT_MAX_LIFETIME;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) throw new RangeError('maxBodyBytes must be a positive safe integer');
  if (!Number.isInteger(maxTokenLifetime) || maxTokenLifetime < 1 || maxTokenLifetime > DEFAULT_MAX_LIFETIME) throw new RangeError('Invalid maxTokenLifetimeSeconds');

  return async (request) => {
    if (request.method.toUpperCase() !== 'POST') {
      return Response.json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Server Actions require POST.' } }, { status: 405, headers: { allow: 'POST' } });
    }
    if (!isJsonContentType(request.headers.get('content-type'))) {
      return actionError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Server Actions require application/json.');
    }
    const originError = validateOrigin(request, options);
    if (originError) return originError;

    const bodyBytes = await readBoundedRequestBody(request, maxBodyBytes);
    if (bodyBytes instanceof Response) return bodyBytes;

    let body: unknown;
    try { body = JSON.parse(new TextDecoder().decode(bodyBytes)); }
    catch { return actionError(400, 'INVALID_JSON', 'The action payload must be valid JSON.'); }
    if (!isRecord(body) || typeof body['actionId'] !== 'string' || typeof body['token'] !== 'string' || !('input' in body)) {
      return actionError(400, 'INVALID_ACTION_REQUEST', 'The action request is missing required fields.');
    }
    const actionId = body['actionId'] as string;
    if (!ACTION_ID.test(actionId)) return actionError(400, 'INVALID_ACTION_ID', 'The action identifier is invalid.');
    const action = Object.hasOwn(options.actions, actionId) ? options.actions[actionId] : undefined;
    if (typeof action !== 'function') return actionError(404, 'ACTION_NOT_FOUND', 'The requested action was not found.');

    const tokenPayload = await verifyActionToken(body['token'] as string, options.secret, options.now?.() ?? Date.now());
    if (!tokenPayload || tokenPayload.actionId !== actionId) return actionError(403, 'INVALID_ACTION_TOKEN', 'The action token is invalid or expired.');
    const tokenLifetime = tokenPayload.expiresAt - (options.now?.() ?? Date.now());
    if (tokenLifetime > maxTokenLifetime * 1000) return actionError(403, 'INVALID_ACTION_TOKEN', 'The action token lifetime exceeds the configured limit.');

    try {
      const extra = await options.resolveContext?.(request, actionId) ?? {};
      const result = await action(body['input'], { ...extra, request, url: new URL(request.url), actionId });
      return Response.json({ ok: true, data: result ?? null }, { headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
    } catch (error) {
      try { options.onError?.(error, actionId); }
      catch { /* An error-reporting callback must not replace the safe action response. */ }
      return actionError(500, 'ACTION_FAILED', 'The server action could not be completed.');
    }
  };
}

/** Browser helper for invoking a registered Server Action. */
export async function invokeServerAction<TOutput = unknown>(options: {
  readonly endpoint?: string;
  readonly actionId: string;
  readonly input: unknown;
  readonly token: string;
  readonly fetcher?: typeof fetch;
  readonly signal?: AbortSignal;
}): Promise<TOutput> {
  validateActionId(options.actionId);
  const fetcher = options.fetcher ?? fetch;
  const response = await fetcher(options.endpoint ?? '/__axrnet/action', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ actionId: options.actionId, input: options.input, token: options.token }),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  let payload: unknown;
  try { payload = await response.json(); }
  catch { throw new Error(`Server Action returned a non-JSON response (${response.status}).`); }
  if (!response.ok || !isRecord(payload) || payload['ok'] !== true) {
    const error = isRecord(payload) && isRecord(payload['error']) ? payload['error'] : {};
    throw new ServerActionError(
      typeof error['message'] === 'string' ? error['message'] : `Server Action failed (${response.status}).`,
      typeof error['code'] === 'string' ? error['code'] : 'ACTION_FAILED',
      response.status,
    );
  }
  return payload['data'] as TOutput;
}

export class ServerActionError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) {
    super(message);
    this.name = 'ServerActionError';
  }
}

async function verifyActionToken(token: string, secret: string | Uint8Array, now: number): Promise<{ actionId: string; expiresAt: number } | undefined> {
  const separator = token.indexOf('.');
  if (separator <= 0 || separator === token.length - 1) return undefined;
  const payloadPart = token.slice(0, separator);
  let payload: unknown;
  let signature: Uint8Array;
  try {
    payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(payloadPart)));
    signature = decodeBase64Url(token.slice(separator + 1));
  } catch { return undefined; }
  if (!isRecord(payload) || typeof payload['actionId'] !== 'string' || !ACTION_ID.test(payload['actionId']) || !Number.isSafeInteger(payload['expiresAt']) || Number(payload['expiresAt']) <= now) return undefined;
  try {
    const key = await importHmacKey(secret);
    const valid = await crypto.subtle.verify('HMAC', key, toArrayBuffer(signature), toArrayBuffer(new TextEncoder().encode(payloadPart)));
    return valid ? { actionId: payload['actionId'], expiresAt: Number(payload['expiresAt']) } : undefined;
  } catch { return undefined; }
}

async function importHmacKey(secret: string | Uint8Array): Promise<CryptoKey> {
  const bytes = typeof secret === 'string' ? new TextEncoder().encode(secret) : secret;
  if (bytes.byteLength < 32) throw new RangeError('Server Action secret must contain at least 32 bytes');
  return crypto.subtle.importKey('raw', toArrayBuffer(bytes), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError('Invalid base64url');
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  const binary = atob(normalized);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
function validateOrigin(request: Request, options: ServerActionEndpointOptions): Response | undefined {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite === 'cross-site') return actionError(403, 'CROSS_SITE_REQUEST', 'Cross-site Server Action requests are not allowed.');
  const origin = request.headers.get('origin');
  if (!origin) return options.allowMissingOrigin ? undefined : actionError(403, 'MISSING_ORIGIN', 'The request Origin header is required.');
  let normalized: string;
  try { normalized = new URL(origin).origin; }
  catch { return actionError(403, 'INVALID_ORIGIN', 'The request Origin header is invalid.'); }
  const allowed = options.allowedOrigins ?? [new URL(request.url).origin];
  if (!allowed.includes(normalized)) return actionError(403, 'ORIGIN_NOT_ALLOWED', 'The request Origin is not allowed.');
  return undefined;
}
/** Read a request body incrementally and stop as soon as the configured byte limit is exceeded. */
async function readBoundedRequestBody(request: Request, maxBytes: number): Promise<Uint8Array | Response> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      await request.body?.cancel('Invalid Content-Length').catch(() => undefined);
      return actionError(400, 'INVALID_CONTENT_LENGTH', 'The Content-Length header is invalid.');
    }
    if (BigInt(contentLength) > BigInt(maxBytes)) {
      await request.body?.cancel('Request body limit exceeded').catch(() => undefined);
      return actionError(413, 'PAYLOAD_TOO_LARGE', 'The action payload is too large.');
    }
  }

  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        await reader.cancel('Invalid request body chunk').catch(() => undefined);
        return actionError(400, 'INVALID_BODY', 'The action payload could not be read.');
      }
      if (value.byteLength > maxBytes - totalBytes) {
        await reader.cancel('Request body limit exceeded').catch(() => undefined);
        return actionError(413, 'PAYLOAD_TOO_LARGE', 'The action payload is too large.');
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return actionError(400, 'INVALID_BODY', 'The action payload could not be read.');
  } finally {
    try { reader.releaseLock(); } catch { /* The stream may already have released its reader. */ }
  }

  const output = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function isJsonContentType(value: string | null): boolean { return value?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'; }
function actionError(status: number, code: string, message: string): Response { return Response.json({ error: { code, message } }, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } }); }
function validateActionId(value: string): void { if (!ACTION_ID.test(value)) throw new TypeError('Invalid Server Action identifier'); }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
