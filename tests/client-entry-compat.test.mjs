import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { transformWithEsbuild } from 'vite';

const entryPath = resolve('examples/vite-react/src/entry-client.tsx');

test('React browser entry compiles for Vite ES2020 browser targets without top-level await', async () => {
  const source = await readFile(entryPath, 'utf8');

  // Compile with the same target that caused the original production-build failure.
  // esbuild rejects top-level await for ES2020, while await inside async functions is valid.
  const transformed = await transformWithEsbuild(source, entryPath, {
    loader: 'tsx',
    target: 'es2020',
    format: 'esm',
  });

  assert.ok(transformed.code.length > 0, 'browser entry must produce JavaScript');
  assert.match(source, /async function bootstrapAxrnetClient/);
  assert.match(source, /void bootstrapAxrnetClient\(\)\.catch/);
});
