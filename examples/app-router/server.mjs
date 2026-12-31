import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAppManifest, createAppRouter } from '../../packages/app/dist/index.js';
import { listen, scanAppDirectory } from '../../packages/node-adapter/index.mjs';

export async function startAppRouterExample(options = {}) {
  const projectRoot = resolve('examples/app-router');
  const files = await scanAppDirectory(resolve(projectRoot, 'app'));
  const manifest = createAppManifest(files);
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => import(pathToFileURL(resolve(projectRoot, file)).href),
    renderPage: ({ component, layouts, props, metadata }) => {
      const title = typeof metadata === 'object' && metadata && 'title' in metadata ? String(metadata.title) : 'AXRNET';
      const layoutText = layouts.map((layout) => typeof layout === 'string' ? layout : '').join(' · ');
      const body = [layoutText, typeof component === 'string' ? component : 'Page component', JSON.stringify(props ?? {})].filter(Boolean).join(' — ');
      const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
      return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title></head><body><main><h1>${escape(title)}</h1><p>${escape(body)}</p><nav><a href="/">Home</a> · <a href="/about">About</a> · <a href="/blog/hello-world">Blog example</a></nav></main></body></html>`, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    },
  });
  return listen(router, { host: options.host ?? '127.0.0.1', port: options.port ?? Number(process.env.PORT ?? 3200) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await startAppRouterExample();
  console.log(`AXRNET App Router example running at http://${server.address.host}:${server.address.port}`);
  console.log('Try /, /about, /blog/hello-world, or /api/health');
}
