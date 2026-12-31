import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAxrnetApp } from '../packages/vite/index.mjs';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const cliPath = resolve(projectRoot, 'packages/cli/bin/axrnet.mjs');

test('generated browser entry keeps asynchronous hydration inside an async function', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'axrnet-scaffold-browser-target-'));
  try {
    const result = spawnSync(process.execPath, [cliPath, 'create', 'browser-target-check'], {
      cwd: temp,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15_000,
    });
    assert.equal(result.status, 0, String(result.stdout ?? '') + '\n' + String(result.stderr ?? ''));
    const source = await readFile(join(temp, 'browser-target-check', 'src/entry-client.tsx'), 'utf8');
    const bootstrapPosition = source.indexOf('async function bootstrapAxrnetClient()');
    assert.ok(bootstrapPosition >= 0, 'client bootstrap must be an async function');
    assert.doesNotMatch(source.slice(0, bootstrapPosition), /\bawait\b/, 'client source must not contain top-level await');
    assert.match(source, /void bootstrapAxrnetClient\(\)\.catch\(/, 'bootstrap errors must be surfaced');
    assert.match(source, /page\.\{js,jsx,ts,tsx,mjs\}/, 'client route glob must include .mjs files');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('Vite production SSR build defaults to a Node target without changing the client target', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axrnet-vite-ssr-target-'));
  const calls = [];
  const fakeVite = {
    async build(config) {
      calls.push(config);
      if (!config.build.ssr) {
        const manifestDirectory = join(root, config.build.outDir, '.vite');
        await mkdir(manifestDirectory, { recursive: true });
        await writeFile(join(manifestDirectory, 'manifest.json'), JSON.stringify({
          'src/entry-client.tsx': { file: 'assets/entry-client-abc123.js', isEntry: true },
        }));
      }
    },
  };
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/entry-client.tsx'), 'export const client = true;');
    await writeFile(join(root, 'src/entry-server.tsx'), 'export const server = true;');
    await buildAxrnetApp({
      root,
      vite: fakeVite,
      viteConfig: { build: { target: 'es2020' } },
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].build.target, 'es2020', 'client build must preserve the configured browser target');
    assert.equal(calls[1].build.target, 'node22', 'SSR build must compile for Node 22 by default');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
