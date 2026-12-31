/** Browser-only Server Action client. Import this subpath from client components. */
export class ServerActionClientError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) {
    super(message);
    this.name = 'ServerActionClientError';
  }
}

export async function invokeServerAction<TOutput = unknown>(options: {
  readonly endpoint?: string;
  readonly actionId: string;
  readonly input: unknown;
  readonly token: string;
  readonly fetcher?: typeof fetch;
  readonly signal?: AbortSignal;
}): Promise<TOutput> {
  if (!/^[A-Za-z0-9][A-Za-z0-9:_./-]{0,127}$/.test(options.actionId)) throw new TypeError('Invalid Server Action identifier');
  if (!options.token || options.token.length > 4096) throw new TypeError('A valid Server Action token is required');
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
  catch { throw new ServerActionClientError(`Server Action returned a non-JSON response (${response.status}).`, 'INVALID_RESPONSE', response.status); }
  if (!response.ok || !isRecord(payload) || payload['ok'] !== true) {
    const error = isRecord(payload) && isRecord(payload['error']) ? payload['error'] : {};
    throw new ServerActionClientError(
      typeof error['message'] === 'string' ? error['message'] : `Server Action failed (${response.status}).`,
      typeof error['code'] === 'string' ? error['code'] : 'ACTION_FAILED',
      response.status,
    );
  }
  return payload['data'] as TOutput;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
