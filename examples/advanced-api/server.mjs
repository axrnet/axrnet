import { pathToFileURL } from 'node:url';
import { createApp } from '../../packages/core/dist/index.js';
import { listen } from '../../packages/node-adapter/index.mjs';
import { createLogger, requestLogger } from '../../packages/logger/dist/index.js';
import { cors, rateLimit, securityHeaders } from '../../packages/security/dist/index.js';
import { generateOpenApi } from '../../packages/openapi/dist/index.js';

export function createAdvancedApi() {
  const app = createApp({ environment: process.env.NODE_ENV === 'production' ? 'production' : 'development' });
  const logger = createLogger({ level: process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info' });

  app.use(
    securityHeaders({ hsts: false }),
    cors({ origins: ['http://localhost:5173'], methods: ['GET', 'POST', 'OPTIONS'] }),
    rateLimit({ windowMs: 60_000, max: 120 }),
    requestLogger(logger),
  );

  app.group('/api/v1', (routes) => {
    routes.get('/health', () => ({ status: 'ok', service: 'axrnet-advanced-api' }), {
      name: 'health', summary: 'Health status', tags: ['System'],
    });
    routes.get('/users/:id', (context) => ({ id: context.params.id, framework: 'AXRNET' }), {
      name: 'users.show', summary: 'Get a user by ID', tags: ['Users'],
    });
  }, { namePrefix: 'api.v1.' });

  app.get('/openapi.json', () => generateOpenApi(app.describeRoutes(), {
    title: 'AXRNET Example API', version: '0.9.7', serverUrl: 'http://127.0.0.1:3100',
  }));

  return app;
}

export async function startAdvancedApi({ host = '127.0.0.1', port = Number(process.env.PORT || 3100) } = {}) {
  const app = createAdvancedApi();
  const server = await listen(app, { host, port });
  return { ...server, close: async () => { await server.close(); await app.close(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await startAdvancedApi();
  process.stdout.write(`AXRNET Advanced API listening at http://${server.address.host}:${server.address.port}\n`);
  process.once('SIGINT', async () => { await server.close(); process.exit(0); });
  process.once('SIGTERM', async () => { await server.close(); process.exit(0); });
}
