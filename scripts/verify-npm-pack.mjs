import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const packageRoot = resolve(root, 'packages');
const packageDirs = readdirSync(packageRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
const failures = [];
const publishable = [];
for (const dir of packageDirs) {
  const manifestPath = resolve(packageRoot, dir.name, 'package.json');
  let rawManifest;
  try {
    rawManifest = readFileSync(manifestPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') continue; // Non-package support directory.
    failures.push(dir.name + ': Could not read package.json: ' + (error?.message ?? error));
    continue;
  }

  let manifest;
  try {
    manifest = JSON.parse(rawManifest);
  } catch (error) {
    failures.push(dir.name + ': package.json contains invalid JSON: ' + (error?.message ?? error));
    continue;
  }
  if (!manifest || typeof manifest.name !== 'string' || typeof manifest.version !== 'string') {
    failures.push(dir.name + ': package.json must define string name and version fields.');
    continue;
  }
  if (manifest.name.startsWith('@axrnet/') || manifest.name === 'create-axrnet') {
    publishable.push({ dir: resolve(packageRoot, dir.name), name: manifest.name, version: manifest.version });
  }
}
for (const item of publishable) {
  const result = spawnSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], {
    cwd: item.dir,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    env: process.env,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    failures.push(`${item.name}: npm pack dry-run failed${result.error ? ` (${result.error.message})` : ''}\n${result.stderr || result.stdout}`);
    continue;
  }
  let packed;
  try { packed = JSON.parse(result.stdout)[0]; }
  catch {
    failures.push(`${item.name}: npm pack did not return valid JSON metadata.\n${result.stdout}\n${result.stderr}`);
    continue;
  }
  if (packed.name !== item.name || packed.version !== item.version) failures.push(`${item.name}: packed identity/version mismatch (${packed.name}@${packed.version}).`);
  if (!Array.isArray(packed.files) || packed.files.length === 0) failures.push(`${item.name}: npm pack produced an empty file list.`);
  else if (!packed.files.some((file) => file.path === 'LICENSE')) failures.push(`${item.name}: packed tarball is missing its LICENSE file.`);
}

if (failures.length) {
  console.error('AXRNET npm package dry-run failed:');
  for (const failure of failures) console.error(`\n- ${failure}`);
  process.exit(1);
}
console.log(`npm pack dry-run succeeded for ${publishable.length} public packages.`);
