export interface OpenApiRoute {
  readonly method: string;
  readonly path: string;
  readonly name?: string;
  readonly summary?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly operationId?: string;
  readonly deprecated?: boolean;
}
export interface OpenApiOptions { readonly title: string; readonly version: string; readonly description?: string; readonly serverUrl?: string; }
export interface OpenApiDocument {
  readonly openapi: '3.1.0';
  readonly info: { readonly title: string; readonly version: string; readonly description?: string };
  readonly servers?: readonly { readonly url: string }[];
  readonly paths: Record<string, Record<string, Record<string, unknown>>>;
}
export function generateOpenApi(routes: readonly OpenApiRoute[], options: OpenApiOptions): OpenApiDocument {
  if (!options.title.trim() || !options.version.trim()) throw new TypeError('OpenAPI title and version are required');
  const paths: OpenApiDocument['paths'] = {};
  for (const route of routes) {
    const method = route.method.toLowerCase();
    if (!['get', 'post', 'put', 'patch', 'delete', 'options', 'head'].includes(method)) continue;
    const path = route.path.replace(/:([A-Za-z_$][\w$]*)/g, '{$1}').replace(/\*/g, '{wildcard}');
    const parameters = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => ({ name: match[1], in: 'path', required: true, schema: { type: 'string' } }));
    const operation: Record<string, unknown> = {
      ...(route.operationId || route.name ? { operationId: route.operationId ?? route.name } : {}),
      ...(route.summary ? { summary: route.summary } : {}),
      ...(route.description ? { description: route.description } : {}),
      ...(route.tags ? { tags: [...route.tags] } : {}),
      ...(route.deprecated !== undefined ? { deprecated: route.deprecated } : {}),
      ...(parameters.length ? { parameters } : {}),
      responses: { '200': { description: 'Successful response' }, '400': { description: 'Bad request' }, '500': { description: 'Internal server error' } },
    };
    paths[path] ??= {};
    paths[path]![method] = operation;
  }
  return {
    openapi: '3.1.0',
    info: { title: options.title, version: options.version, ...(options.description ? { description: options.description } : {}) },
    ...(options.serverUrl ? { servers: [{ url: options.serverUrl }] } : {}),
    paths,
  };
}
