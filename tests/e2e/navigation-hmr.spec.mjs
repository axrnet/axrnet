import { test, expect } from '@playwright/test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAppManifest, createAppRouter } from '../../packages/app/dist/index.js';
import { createNodeServer, scanAppDirectory } from '../../packages/node-adapter/index.mjs';
import { createAxrnetDevServer } from '../../packages/vite/index.mjs';

function clickAnchor(anchor) {
  anchor.dispatchEvent(new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    button: 0,
    view: window,
  }));
}

async function startIsolatedViteApp(root, onManifestError) {
  const server = await createAxrnetDevServer({
    root,
    host: '127.0.0.1',
    port: 0,
    appApi: { createAppManifest, createAppRouter },
    nodeAdapter: { createNodeServer, scanAppDirectory },
    onManifestError,
    routeManifestDebounceMs: 40,
    renderPage: ({ component }) => {
      if (typeof component !== 'function') {
        return new Response('Invalid test page module', { status: 500 });
      }
      const markup = component();
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><script type="module" src="/@vite/client"></script></head><body>${String(markup)}</body></html>`;
      return new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    },
  });
  return { server, origin: `http://127.0.0.1:${server.address.port}` };
}

test('rapid client navigations cannot commit stale HTML or trigger stale document fallback; Back and Forward remain client-side', async ({ page }) => {
  let documentNavigations = 0;
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.resourceType() === 'document') documentNavigations += 1;
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('AXRNET App Router');

  // A visible server-rendered button is not proof that React has hydrated.
  // Exercise a real state update before dispatching the navigation events.
  await page.getByRole('button', { name: 'Increment: 0' }).click();
  await expect(page.getByRole('button', { name: 'Increment: 1' })).toBeVisible();
  const documentCountAfterInitialLoad = documentNavigations;

  let releaseAbout;
  let notifyAboutIntercepted;
  let notifyAboutSettled;
  let aboutWasIntercepted = false;
  const aboutIntercepted = new Promise((resolve) => { notifyAboutIntercepted = resolve; });
  const aboutSettled = new Promise((resolve) => { notifyAboutSettled = resolve; });
  const aboutGate = new Promise((resolve) => { releaseAbout = resolve; });
  await page.route('**/about', async (route) => {
    aboutWasIntercepted = true;
    notifyAboutIntercepted();
    await aboutGate;
    try { await route.continue(); } catch { /* The newer navigation may already have aborted this request. */ }
    finally { notifyAboutSettled(); }
  });

  try {
    // Locator.evaluate avoids a pointerover event, so intent-prefetch cannot
    // consume the deliberately delayed request before the click is dispatched.
    await page.getByRole('link', { name: 'About', exact: true }).first().evaluate(clickAnchor);
    await aboutIntercepted;
    await expect(page).toHaveURL('/');

    // The first navigation is still blocked at the network layer. The second
    // must win without allowing the stale About request to commit or reload.
    await page.getByRole('link', { name: 'Blog', exact: true }).first().evaluate(clickAnchor);
    await expect(page).toHaveURL(/\/blog\/hello-world$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('AXRNET Blog Article');
  } finally {
    releaseAbout();
    if (aboutWasIntercepted) await aboutSettled;
    await page.unroute('**/about');
  }

  await expect(page).toHaveURL(/\/blog\/hello-world$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('AXRNET Blog Article');
  expect(documentNavigations).toBe(documentCountAfterInitialLoad);

  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('AXRNET App Router');
  await page.goForward();
  await expect(page).toHaveURL(/\/blog\/hello-world$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('AXRNET Blog Article');
  expect(documentNavigations).toBe(documentCountAfterInitialLoad);
});

test('real Vite HMR refreshes the route manifest on add/remove and preserves the last valid manifest on invalid intermediate trees', async ({ browser }) => {
  const root = await mkdtemp(join(tmpdir(), 'axrnet-playwright-hmr-'));
  const appDir = join(root, 'app');
  await mkdir(appDir, { recursive: true });
  await writeFile(join(appDir, 'page.ts'), 'export default function Page() { return "<h1>HOME_HMR</h1>"; }\n');

  const manifestErrors = [];
  let server;
  let page;
  try {
    const started = await startIsolatedViteApp(root, (error) => manifestErrors.push(error));
    server = started.server;
    const origin = started.origin;
    page = await browser.newPage();

    const documentNavigations = [];
    let hmrSocketOpened = false;
    page.on('websocket', (socket) => {
      if (socket.url().startsWith('ws://') || socket.url().startsWith('wss://')) hmrSocketOpened = true;
    });
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.resourceType() === 'document') documentNavigations.push(request.url());
    });
    await page.goto(`${origin}/`);
    await expect(page.locator('h1')).toHaveText('HOME_HMR');
    await expect.poll(() => documentNavigations.length).toBe(1);

    // Wait until Vite's browser client has opened its HMR WebSocket.
    await expect.poll(() => hmrSocketOpened, { timeout: 10_000 }).toBe(true);

    const aboutDir = join(appDir, 'about');
    await mkdir(aboutDir, { recursive: true });
    await writeFile(join(aboutDir, 'page.ts'), 'export default function Page() { return "<h1>ABOUT_ADDED</h1>"; }\n');

    await expect.poll(async () => (await page.request.get(`${origin}/about`)).status(), { timeout: 15_000 }).toBe(200);
    await expect.poll(() => documentNavigations.length, { timeout: 15_000 }).toBeGreaterThan(1);
    await expect(page.locator('h1')).toHaveText('HOME_HMR');

    const aboutResponse = await page.request.get(`${origin}/about`);
    expect(await aboutResponse.text()).toContain('ABOUT_ADDED');

    // A valid dynamic route is installed, then an equivalent parameter name is added.
    const dynamicDir = join(appDir, '[slug]');
    await mkdir(dynamicDir, { recursive: true });
    await writeFile(join(dynamicDir, 'page.ts'), 'export default function Page() { return "<h1>DYNAMIC_LAST_GOOD</h1>"; }\n');
    await expect.poll(async () => (await page.request.get(`${origin}/sample`)).status(), { timeout: 15_000 }).toBe(200);

    const duplicateDir = join(appDir, '[id]');
    await mkdir(duplicateDir, { recursive: true });
    await writeFile(join(duplicateDir, 'page.ts'), 'export default function Page() { return "<h1>DUPLICATE_ROUTE</h1>"; }\n');
    await expect.poll(() => manifestErrors.length, { timeout: 15_000 }).toBeGreaterThan(0);
    const stillGood = await page.request.get(`${origin}/sample`);
    expect(stillGood.status()).toBe(200);
    expect(await stillGood.text()).toContain('DYNAMIC_LAST_GOOD');

    await rm(duplicateDir, { recursive: true, force: true });
    const recoveredDir = join(appDir, 'recovered');
    await mkdir(recoveredDir, { recursive: true });
    await writeFile(recoveredDir + '/page.ts', 'export default function Page() { return \"<h1>RECOVERED_AFTER_INVALID_MANIFEST</h1>\"; }\n');

    // Check rendered content, not only HTTP 200: the still-active [slug] route
    // could otherwise make /recovered appear available before the manifest recovers.
    await expect.poll(async () => {
      const response = await page.request.get(`${origin}/recovered`);
      return response.ok() ? response.text() : `HTTP ${response.status()}`;
    }, { timeout: 15_000 }).toContain('RECOVERED_AFTER_INVALID_MANIFEST');

    // /about is also matched by [slug] after its static route is removed. A 404
    // would therefore be the wrong expectation; verify the manifest and fallback.
    const documentCountBeforeAboutRemoval = documentNavigations.length;
    await rm(aboutDir, { recursive: true, force: true });
    await expect.poll(
      () => server.manifest.routes.some((route) => route.pathname === '/about'),
      { timeout: 15_000 },
    ).toBe(false);

    const aboutAfterRemoval = await page.request.get(`${origin}/about`);
    expect(aboutAfterRemoval.status()).toBe(200);
    const aboutAfterRemovalHtml = await aboutAfterRemoval.text();
    expect(aboutAfterRemovalHtml).toContain('DYNAMIC_LAST_GOOD');
    expect(aboutAfterRemovalHtml).not.toContain('ABOUT_ADDED');

    await expect.poll(
      () => documentNavigations.length,
      { timeout: 15_000 },
    ).toBeGreaterThan(documentCountBeforeAboutRemoval);
  } finally {
    await page?.close().catch(() => undefined);
    await server?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
