import { test, expect } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const projectRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const cliPath = resolve(projectRoot, 'packages/cli/bin/axrnet.mjs');
let fixtureDirectory;
let productionProcess;
let baseUrl;
let processOutput = '';
let productionPort;

async function linkWorkspacePackages(fixtureDirectory) {
  const packageJson = JSON.parse(await readFile(join(fixtureDirectory, 'package.json'), 'utf8'));
  const declared = Object.keys({ ...(packageJson.dependencies ?? {}), ...(packageJson.devDependencies ?? {}) })
    .filter((name) => name.startsWith('@axrnet/'));
  const packageDirectory = join(projectRoot, 'packages');
  const entries = await readdir(packageDirectory, { withFileTypes: true });
  const available = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const directory = join(packageDirectory, entry.name);
    try {
      const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
      if (typeof manifest.name === 'string') available.set(manifest.name, directory);
    } catch (error) {
      if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }

  const scopeDirectory = join(fixtureDirectory, 'node_modules', '@axrnet');
  await mkdir(scopeDirectory, { recursive: true });
  for (const name of declared) {
    const destination = join(scopeDirectory, name.slice('@axrnet/'.length));
    const packagePath = available.get(name);
    if (!packagePath) throw new Error('AXRNET E2E fixture dependency ' + name + ' has no matching local workspace package under packages/.');
    // Junctions work on Windows without requiring Developer Mode or symlink privileges.
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    try { await access(destination); continue; }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
    await symlink(packagePath, destination, linkType);
  }
}

async function getAvailablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a local TCP port.');
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}

function runCli(args, cwd, env = process.env) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
  });
  if (result.error || result.status !== 0) {
    throw new Error([
      `AXRNET CLI ${args.join(' ')} failed (status ${result.status ?? 'unknown'}).`,
      result.error?.stack ?? '',
      result.stdout ?? '',
      result.stderr ?? '',
    ].filter(Boolean).join('\n'));
  }
  return result.stdout ?? '';
}

async function waitForProductionServer() {
  const healthUrl = `${baseUrl}/api/health`;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (productionProcess?.exitCode !== null && productionProcess?.exitCode !== undefined) {
      throw new Error(`Production server exited before becoming ready.\n${processOutput}`);
    }
    try {
      const response = await fetch(healthUrl, { signal: AbortSignal.timeout(700) });
      if (response.status === 200) return;
    } catch {
      // The server may still be starting or binding its listening socket.
    }
    await delay(100);
  }
  throw new Error(`Production server did not become ready.\n${processOutput}`);
}

async function waitForProcessExit(child, timeoutMs = 15_000) {
  return await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => rejectExit(new Error(`Production CLI did not exit after SIGINT.\n${processOutput}`)), timeoutMs);
    timer.unref?.();
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolveExit({ code, signal });
    });
  });
}

test.describe('AXRNET generated-project Production runtime', () => {
  test.setTimeout(150_000);

  test.beforeAll(async () => {
    fixtureDirectory = await mkdtemp(resolve(projectRoot, 'axrnet-production-e2e-'));
    const fixtureName = basename(fixtureDirectory);
    runCli(['create', fixtureName], projectRoot);
    await linkWorkspacePackages(fixtureDirectory);
    // A deliberately slow API route verifies that shutdown drains an active request.
    await mkdir(join(fixtureDirectory, 'app/api/drain'), { recursive: true });
    await writeFile(join(fixtureDirectory, 'app/api/drain/route.ts'), `import { writeFile } from 'node:fs/promises';\nexport async function GET() {\n  await writeFile(process.env.AXRNET_E2E_DRAIN_MARKER, 'started');\n  await new Promise((resolve) => setTimeout(resolve, 900));\n  return Response.json({ completed: true });\n}\n`, 'utf8');

    productionPort = await getAvailablePort();
    const env = {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(productionPort),
      AXRNET_E2E_DRAIN_MARKER: join(fixtureDirectory, '.drain-started'),
    };
    runCli(['build'], fixtureDirectory, env);

    baseUrl = `http://127.0.0.1:${productionPort}`;
    const stdio = process.platform === 'win32'
      ? ['ignore', 'pipe', 'pipe', 'ipc']
      : ['ignore', 'pipe', 'pipe'];
    productionProcess = spawn(process.execPath, [cliPath, 'start'], {
      cwd: fixtureDirectory,
      env,
      stdio,
      windowsHide: true,
    });
    productionProcess.stdout.setEncoding('utf8');
    productionProcess.stderr.setEncoding('utf8');
    productionProcess.stdout.on('data', (chunk) => { processOutput += chunk; });
    productionProcess.stderr.on('data', (chunk) => { processOutput += chunk; });
    await waitForProductionServer();
  });

  test.afterAll(async () => {
    if (productionProcess?.pid && productionProcess.exitCode === null && productionProcess.signalCode === null) {
      productionProcess.kill('SIGINT');
      try {
        await waitForProcessExit(productionProcess);
      } catch {
        productionProcess.kill();
        await waitForProcessExit(productionProcess, 5_000).catch(() => undefined);
      }
    }
    if (fixtureDirectory) await rm(fixtureDirectory, { recursive: true, force: true });
  });

  test('serves real SSR HTML and hashed production JavaScript/CSS without Vite dev assets', async () => {
    const response = await fetch(`${baseUrl}/`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1 id="hero-title">Your website starts here.</h1>');
    expect(html).toContain('id="axrnet-root"');
    expect(html).toContain('__AXRNET_DATA__');
    expect(html).not.toContain('/@vite/client');
    expect(html).not.toContain('/src/entry-client.tsx');

    const scriptPath = /<script\s+type="module"\s+src="([^"]+)"/.exec(html)?.[1];
    expect(scriptPath).toMatch(/^\/assets\/.+-[A-Za-z0-9_-]+\.js$/);
    const script = await fetch(new URL(scriptPath, baseUrl));
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type') ?? '').toMatch(/javascript/);

    const stylePath = /<link\s+rel="stylesheet"\s+href="([^"]+)"/.exec(html)?.[1];
    expect(stylePath).toMatch(/^\/assets\/.+-[A-Za-z0-9_-]+\.css$/);
    const style = await fetch(new URL(stylePath, baseUrl));
    expect(style.status).toBe(200);
    expect(style.headers.get('content-type') ?? '').toMatch(/css/);
    expect(await style.text()).toContain('.shell');
  });

  test('renders fixed and dynamic routes server-side and hydrates React in Chrome', async ({ page }) => {
    const about = await fetch(`${baseUrl}/about`);
    expect(about.status).toBe(200);
    expect(await about.text()).toContain('<h1>About</h1>');

    const dynamic = await fetch(`${baseUrl}/blog/production-check`);
    expect(dynamic.status).toBe(200);
    const dynamicHtml = (await dynamic.text()).replace(/<!--\s*-->/g, '');
    expect(dynamicHtml).toContain('data-testid=\"slug\"');
    expect(dynamicHtml).toContain('/production-check');

    await page.goto(baseUrl);
    await expect(page.getByRole('heading', { level: 1, name: 'Your website starts here.' })).toBeVisible();

    // The starter landing page switches between English/LTR and Persian/RTL.
    await page.getByRole('button', { name: 'فارسی' }).click();
    await expect(page.locator('main.site-home')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).toHaveAttribute('lang', 'fa');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1, name: 'وب‌سایت شما از اینجا شروع می‌شود.' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'شروع سریع' })).toBeVisible();
    await page.getByRole('link', { name: 'درباره پروژه' }).click();
    await expect(page).toHaveURL(/\/about$/);
    await expect(page.locator('main.site-home')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1, name: 'درباره AXRNET' })).toBeVisible();
    await page.getByRole('link', { name: 'بازگشت به خانه' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('main.site-home')).toHaveAttribute('dir', 'rtl');
    await page.getByRole('button', { name: 'English' }).click();
    await expect(page.locator('main.site-home')).toHaveAttribute('dir', 'ltr');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(page.getByRole('heading', { level: 1, name: 'Your website starts here.' })).toBeVisible();

    await page.getByRole('button', { name: 'Increment: 0' }).click();
    await expect(page.getByRole('button', { name: 'Increment: 1' })).toBeVisible();
    await page.getByRole('link', { name: 'About this project' }).click();
    await expect(page).toHaveURL(/\/about$/);
    await expect(page.getByRole('heading', { level: 1, name: 'About' })).toBeVisible();
    await page.getByRole('link', { name: 'Back home' }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('handles API, 404, HEAD and concurrent requests in Production', async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok', framework: 'AXRNET' });

    const missing = await fetch(`${baseUrl}/this-route-does-not-exist`);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain('Page not found');

    const head = await fetch(`${baseUrl}/api/health`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');

    const responses = await Promise.all(Array.from({ length: 16 }, (_, index) =>
      fetch(index % 2 === 0 ? `${baseUrl}/` : `${baseUrl}/api/health`)));
    expect(responses.every((response) => response.status === 200)).toBe(true);
  });

  test('forwards a shutdown request and drains an active Production request', async () => {
    expect(productionProcess).toBeTruthy();
    const activeRequest = fetch(`${baseUrl}/api/drain`);
    let drainStarted = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try { await access(join(fixtureDirectory, '.drain-started')); drainStarted = true; break; }
      catch { await delay(20); }
    }
    expect(drainStarted).toBe(true);
    if (process.platform === 'win32') {
      await new Promise((resolveAck, rejectAck) => {
        const timer = setTimeout(() => {
          cleanup();
          rejectAck(new Error('Production CLI did not acknowledge the Windows shutdown IPC request.'));
        }, 5_000);
        const onMessage = (message) => {
          if (message?.type !== 'axrnet:shutdown:accepted') return;
          cleanup();
          resolveAck();
        };
        const cleanup = () => {
          clearTimeout(timer);
          productionProcess.off('message', onMessage);
        };
        productionProcess.on('message', onMessage);
        productionProcess.send({ type: 'axrnet:shutdown', signal: 'SIGINT' }, (error) => {
          if (!error) return;
          cleanup();
          rejectAck(error);
        });
      });
    } else {
      productionProcess.kill('SIGINT');
    }
    const [drainedResponse, result] = await Promise.all([activeRequest, waitForProcessExit(productionProcess)]);
    expect(drainedResponse.status).toBe(200);
    expect(await drainedResponse.json()).toEqual({ completed: true });
    expect(result.code).toBe(0);
    expect(result.signal).toBeNull();
    expect(processOutput).toContain('AXRNET production server stopped.');
    productionProcess = undefined;

    let connectionClosed = false;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(300) });
      } catch {
        connectionClosed = true;
        break;
      }
      await delay(50);
    }
    expect(connectionClosed).toBe(true);
  });
});
