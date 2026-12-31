export function createRequest(path: string, options: RequestInit & { baseUrl?: string } = {}): Request {
  const baseUrl = options.baseUrl ?? 'http://localhost';
  const { baseUrl: _ignored, ...init } = options;
  return new Request(new URL(path, baseUrl), init);
}
export async function expectStatus(response: Response, status: number): Promise<void> {
  if (response.status !== status) throw new Error(`Expected HTTP ${status}, received ${response.status}`);
}
export async function expectJson<T = unknown>(response: Response): Promise<T> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) throw new Error(`Expected JSON response, received ${contentType || 'no content-type'}`);
  return response.json() as Promise<T>;
}
export async function expectHeader(response: Response, name: string, expected: string): Promise<void> {
  const actual = response.headers.get(name);
  if (actual !== expected) throw new Error(`Expected header ${name}=${expected}, received ${actual}`);
}
