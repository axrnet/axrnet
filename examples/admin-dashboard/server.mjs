import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { isIP } from 'node:net';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { createApp } from '../../packages/core/dist/index.js';
import { listen } from '../../packages/node-adapter/index.mjs';

const directory = dirname(fileURLToPath(import.meta.url));
const assetCache = new Map();

const initialTasks = [
  ['Design landing page', 'Website redesign', 'done', 'high'],
  ['Publish design tokens', 'Design system', 'done', 'medium'],
  ['Create homepage wireframes', 'Website redesign', 'done', 'high'],
  ['Review typography scale', 'Design system', 'done', 'low'],
  ['Map onboarding journey', 'Mobile application', 'done', 'medium'],
  ['Build component library', 'Design system', 'done', 'high'],
  ['Prepare product screenshots', 'Marketing website', 'done', 'low'],
  ['Define navigation structure', 'Website redesign', 'done', 'medium'],
  ['Create empty states', 'Mobile application', 'done', 'medium'],
  ['Audit accessibility contrast', 'Design system', 'done', 'high'],
  ['Write release notes', 'Marketing website', 'done', 'low'],
  ['Review dashboard layout', 'Website redesign', 'done', 'medium'],
  ['Set up project workspace', 'Mobile application', 'done', 'low'],
  ['Create icon guidelines', 'Design system', 'done', 'low'],
  ['Prepare campaign brief', 'Marketing website', 'done', 'medium'],
  ['Prototype account settings', 'Mobile application', 'done', 'high'],
  ['Document UI patterns', 'Design system', 'done', 'medium'],
  ['Finalize responsive grid', 'Website redesign', 'done', 'high'],
  ['Implement core features', 'Mobile application', 'in-progress', 'high'],
  ['Review component library', 'Design system', 'in-progress', 'medium'],
  ['Write onboarding content', 'Marketing website', 'in-progress', 'low'],
  ['Set up analytics events', 'Website redesign', 'in-progress', 'medium'],
  ['Optimize mobile navigation', 'Mobile application', 'in-progress', 'high'],
  ['Prepare launch checklist', 'Marketing website', 'in-progress', 'medium'],
].map(([title, project, status, priority], index) => ({
  id: `task-${1001 + index}`, title, project, status, priority,
}));

const initialProjects = [
  { id: 'project-1', name: 'Website redesign', description: 'A fresh experience for the next generation of customers.', progress: 78 },
  { id: 'project-2', name: 'Mobile application', description: 'Bring the core workflow to mobile, with a native feel.', progress: 61 },
  { id: 'project-3', name: 'Design system', description: 'A consistent component language for every product surface.', progress: 84 },
  { id: 'project-4', name: 'Marketing website', description: 'A clear story, stronger messaging and a faster website.', progress: 42 },
];

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'cache-control': 'no-store' },
  });
}

export function createAdminApp() {
  const app = createApp({ environment: 'production' });
  const tasks = initialTasks.map((task) => ({ ...task }));
  const projects = initialProjects.map((project) => ({ ...project }));
  let nextTaskId = 1009;

  app.use(async (context, next) => {
    context.setHeader('x-content-type-options', 'nosniff');
    context.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
    context.setHeader('x-frame-options', 'DENY');
    context.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    context.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
    return next();
  });

  app.get('/', async (context) => {
    const html = await readFile(join(directory, 'index.html'));
    context.setHeader('content-type', 'text/html; charset=utf-8');
    context.setHeader('cache-control', 'no-cache');
    return new Response(html);
  });

  app.get('/assets/tokens.css', (context) => serveStaticAsset(
    context, join(directory, '../../packages/ui/styles/tokens.css'), 'text/css; charset=utf-8',
  ));

  app.get('/assets/styles.css', (context) => serveStaticAsset(
    context, join(directory, 'assets', 'styles.css'), 'text/css; charset=utf-8',
  ));

  app.get('/assets/app.js', (context) => serveStaticAsset(
    context, join(directory, 'assets', 'app.js'), 'text/javascript; charset=utf-8',
  ));

  app.get('/assets/safe-values.mjs', (context) => serveStaticAsset(
    context, join(directory, 'assets', 'safe-values.mjs'), 'text/javascript; charset=utf-8', 'no-cache',
  ));

  app.get('/health', () => ({ status: 'ok', service: 'axrnet-admin-demo' }));

  app.get('/api/overview', () => {
    const completed = tasks.filter((task) => task.status === 'done').length;
    const inProgress = tasks.filter((task) => task.status !== 'done').length;
    return {
      totalTasks: tasks.length,
      completed,
      inProgress,
      members: 8,
      completionRate: Math.round((completed / Math.max(tasks.length, 1)) * 100),
    };
  });

  app.get('/api/tasks', () => tasks);
  app.get('/api/projects', () => projects);

  app.post('/api/tasks', async (context) => {
    let payload;
    try {
      payload = await context.request.json();
    } catch {
      return json({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } }, 400);
    }

    const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
    const project = typeof payload?.project === 'string' ? payload.project.trim() : '';
    const priority = ['low', 'medium', 'high'].includes(payload?.priority) ? payload.priority : 'medium';

    if (!title || title.length > 120) {
      return json({ error: { code: 'INVALID_TITLE', message: 'Task title must contain between 1 and 120 characters.' } }, 400);
    }
    if (!projects.some((item) => item.name === project)) {
      return json({ error: { code: 'INVALID_PROJECT', message: 'Choose a project from this workspace.' } }, 400);
    }

    const task = {
      id: `task-${nextTaskId++}`,
      title,
      project,
      status: 'in-progress',
      priority,
    };
    tasks.unshift(task);
    return json(task, 201);
  });

  app.patch('/api/tasks/:id', async (context) => {
    let payload;
    try {
      payload = await context.request.json();
    } catch {
      return json({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } }, 400);
    }

    const task = tasks.find((item) => item.id === context.params.id);
    if (!task) return json({ error: { code: 'TASK_NOT_FOUND', message: 'Task was not found.' } }, 404);
    if (!['todo', 'in-progress', 'review', 'done'].includes(payload?.status)) {
      return json({ error: { code: 'INVALID_STATUS', message: 'The requested task status is not supported.' } }, 400);
    }

    task.status = payload.status;
    return json(task);
  });

  return app;
}


async function serveStaticAsset(context, filePath, contentType, cacheControl = 'public, max-age=300, stale-while-revalidate=86400') {
  let cached = assetCache.get(filePath);
  if (!cached) {
    const original = await readFile(filePath);
    cached = {
      original,
      br: brotliCompressSync(original),
      gzip: gzipSync(original, { level: 6 }),
    };
    assetCache.set(filePath, cached);
  }

  const accepted = context.request.headers.get('accept-encoding') || '';
  let body = cached.original;
  let encoding;
  if (/\bbr\b/.test(accepted)) {
    body = cached.br;
    encoding = 'br';
  } else if (/\bgzip\b/.test(accepted)) {
    body = cached.gzip;
    encoding = 'gzip';
  }

  context.setHeader('content-type', contentType);
  context.setHeader('cache-control', cacheControl);
  context.setHeader('vary', 'accept-encoding');
  context.setHeader('content-length', String(body.byteLength));
  if (encoding) context.setHeader('content-encoding', encoding);
  return new Response(body);
}

export async function startAdminDashboard({ host = '127.0.0.1', port = Number(process.env.PORT || 4173) } = {}) {
  const normalizedHost = typeof host === 'string' ? host.toLowerCase().replace(/^\[|\]$/g, '') : '';
  const loopback = normalizedHost === 'localhost' || normalizedHost === '::1'
    || (isIP(normalizedHost) === 4 && normalizedHost.startsWith('127.'));
  if (!loopback) throw new TypeError('The unauthenticated AXRNET admin demo must bind to a loopback host only.');
  const app = createAdminApp();
  const server = await listen(app, { host, port });
  return {
    ...server,
    close: async () => {
      await server.close();
      await app.close();
    },
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const server = await startAdminDashboard();
  process.stdout.write(`AXRNET Studio demo running at http://${server.address.host}:${server.address.port}\n`);
  process.stdout.write('Demo only: data is stored in memory and this server has no authentication. Keep it bound to localhost.\n');
  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
