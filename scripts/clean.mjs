import { readdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packagesRoot = join(root, 'packages');
const entries = await readdir(packagesRoot, { withFileTypes: true });

for (const entry of entries) {
  if (!entry.isDirectory()) continue;
  await rm(join(packagesRoot, entry.name, 'dist'), { recursive: true, force: true });
}

console.log('AXRNET package build output cleaned.');
