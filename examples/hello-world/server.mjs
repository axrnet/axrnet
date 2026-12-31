import { createApp } from '../../packages/core/dist/index.js';
import { listen } from '../../packages/node-adapter/index.mjs';

const app = createApp({ environment: 'development' });

app.use(async (context, next) => {
  const startedAt = performance.now();
  const result = await next();
  context.setHeader('x-response-time', `${(performance.now() - startedAt).toFixed(2)}ms`);
  context.setHeader('x-powered-by', 'AXRNET');
  return result;
});

app.get('/', (context) => context.json({
  framework: 'AXRNET',
  version: '0.9.7',
  message: 'Your full-stack TypeScript framework is running.',
}));

app.get('/api/health', () => ({
  status: 'ok',
  framework: 'AXRNET',
}));

app.get('/api/users/:id', (context) => context.json({
  id: context.params.id,
  name: 'Demo User',
}));

const server = await listen(app, { host: '127.0.0.1', port: 3000 });
console.log(`AXRNET example listening at http://${server.address.host}:${server.address.port}`);
console.log('Try /, /api/health, or /api/users/42');

const shutdown = async () => {
  await server.close();
  await app.close();
  process.exit(0);
};

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
