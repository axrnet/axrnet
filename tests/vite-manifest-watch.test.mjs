import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createAxrnetDevServer } from '../packages/vite/index.mjs';
import { createAppManifest, createAppRouter } from '../packages/app/dist/index.js';
import { createNodeServer, scanAppDirectory } from '../packages/node-adapter/index.mjs';

function waitFor(predicate, message, timeoutMs = 1_500) {
  return new Promise((resolveWait, rejectWait) => {
    const started = Date.now();
    const check = () => {
      if (predicate()) return resolveWait();
      if (Date.now() - started > timeoutMs) return rejectWait(new Error(message));
      setTimeout(check, 5);
    };
    check();
  });
}

test('Vite dev server refreshes route manifest on add/remove, reloads only valid changes and retains last good manifest on errors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axrnet-vite-watch-'));
  const appDirectory = join(root, 'app');
  await mkdir(appDirectory, { recursive: true });
  await writeFile(join(appDirectory, 'page.tsx'), 'export default function Home() {}');

  const watcher = new EventEmitter();
  watcher.add = () => watcher;
  const reloads = [];
  const manifestErrors = [];
  let viteClosed = false;
  const fakeVite = {
    async createServer() {
      return {
        watcher,
        ws: { send(payload) { reloads.push(payload); } },
        middlewares(_request, _response, next) { next(); },
        async ssrLoadModule(id) {
          if (id === '/app/page.tsx') return { default: 'home' };
          if (id === '/app/about/page.tsx') return { default: 'about' };
          if (id === '/app/about/[id]/page.tsx') return { default: 'about-id' };
          if (id === '/app/about/[slug]/page.tsx') return { default: 'about-slug' };
          throw new Error(`Unexpected SSR module ${id}`);
        },
        async close() { viteClosed = true; },
      };
    },
  };

  let server;
  try {
    server = await createAxrnetDevServer({
      root,
      host: '127.0.0.1',
      port: 0,
      routeManifestDebounceMs: 5,
      vite: fakeVite,
      appApi: { createAppManifest, createAppRouter },
      nodeAdapter: { createNodeServer, scanAppDirectory },
      renderPage: ({ component, context }) => new Response(`<main>${component}:${context.url.pathname}</main>`, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
      onManifestError(error) { manifestErrors.push(error); },
    });

    const origin = `http://127.0.0.1:${server.address.port}`;
    const home = await fetch(origin).then((response) => response.text());
    assert.equal(home, '<main>home:/</main>');
    assert.equal(server.manifest.routes.length, 1);

    const aboutDirectory = join(appDirectory, 'about');
    await mkdir(aboutDirectory, { recursive: true });
    const aboutFile = join(aboutDirectory, 'page.tsx');
    await writeFile(aboutFile, 'export default function About() {}');
    watcher.emit('all', 'addDir', aboutDirectory);
    watcher.emit('all', 'add', aboutFile);
    await waitFor(() => reloads.length === 1, 'Adding a route did not trigger a Vite full reload.');
    assert.deepEqual(reloads[0], { type: 'full-reload' });
    assert.ok(server.manifest.routes.some((route) => route.pathname === '/about'));
    const about = await fetch(`${origin}/about`).then((response) => response.text());
    assert.equal(about, '<main>about:/about</main>');

    // A duplicate route file must not replace the last valid manifest.
    const duplicateFile = join(aboutDirectory, 'page.jsx');
    await writeFile(duplicateFile, 'export default function DuplicateAbout() {}');
    watcher.emit('all', 'add', duplicateFile);
    await waitFor(() => manifestErrors.length > 0, 'Invalid duplicate route did not report a manifest error.');
    assert.equal(reloads.length, 1, 'invalid manifest must not trigger a reload');
    assert.ok(server.manifest.routes.some((route) => route.pathname === '/about'));

    await rm(duplicateFile);
    watcher.emit('all', 'unlink', duplicateFile);
    await new Promise((resolveWait) => setTimeout(resolveWait, 30));
    assert.equal(reloads.length, 1, 'removing an invalid intermediate file should preserve the active manifest');

    await rm(aboutFile);
    watcher.emit('all', 'unlink', aboutFile);
    await waitFor(() => reloads.length === 2, 'Removing a route did not trigger a Vite full reload.');
    assert.equal(server.manifest.routes.some((route) => route.pathname === '/about'), false);

    // Events outside app/ and non-structural file edits should be ignored.
    watcher.emit('all', 'add', resolve(root, 'src', 'unrelated.ts'));
    watcher.emit('all', 'change', join(appDirectory, 'page.tsx'));
    await new Promise((resolveWait) => setTimeout(resolveWait, 30));
    assert.equal(reloads.length, 2);
  } finally {
    if (server) await server.close();
    assert.equal(watcher.listenerCount('all'), 0, 'the Vite watcher listener should be removed on close');
    assert.equal(viteClosed, true);
    await rm(root, { recursive: true, force: true });
  }
});

test('Vite dev server rejects an invalid route-manifest debounce value before starting services', async () => {
  await assert.rejects(
    () => createAxrnetDevServer({ routeManifestDebounceMs: -1 }),
    /routeManifestDebounceMs must be a non-negative finite number/,
  );
});
