import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const version = '0.9.7';
const packageRoot = resolve(root, 'packages');
const directories = readdirSync(packageRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
const failures = [];
const packages = [];
const workspacePackages = new Map();
for (const directory of directories) {
  const manifestPath = resolve(packageRoot, directory.name, 'package.json');
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.name.startsWith('@axrnet/')) workspacePackages.set(manifest.name, manifest);
}

function check(file, message) { if (!existsSync(file)) failures.push(message ?? `Missing file: ${relative(root, file)}`); }
function flattenExportTargets(value, output = []) {
  if (typeof value === 'string') output.push(value);
  else if (value && typeof value === 'object') for (const child of Object.values(value)) flattenExportTargets(child, output);
  return output;
}

const rootManifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
if (rootManifest.version !== version) failures.push(`Root version must be ${version}.`);
if (rootManifest.devDependencies?.['@axrnet/ssr'] !== 'workspace:*') failures.push('Root test workspace must link @axrnet/ssr directly.');
for (const directory of directories) {
  const manifestPath = resolve(packageRoot, directory.name, 'package.json');
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.name.startsWith('@axrnet/')) packages.push(manifest);
  if (manifest.version !== version) failures.push(`${manifest.name} version is ${manifest.version}; expected ${version}.`);
  if (manifest.private) failures.push(`${manifest.name} is private and cannot be published.`);
  if (manifest.publishConfig?.access !== 'public') failures.push(`${manifest.name} lacks public npm publishConfig.`);
  check(resolve(packageRoot, directory.name, 'README.md'), `${manifest.name} is missing README.md.`);
  for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [dependency, range] of Object.entries(manifest[section] ?? {})) {
      if (dependency.startsWith('@axrnet/')) {
        if (range !== 'workspace:*') failures.push(`${manifest.name} dependency ${dependency} must use workspace:* inside the monorepo, found ${range}.`);
        const target = workspacePackages.get(dependency);
        if (!target) failures.push(`${manifest.name} references missing local workspace package ${dependency}.`);
        else if (target.version !== version) failures.push(`${manifest.name} references ${dependency}@${target.version}; expected ${version}.`);
      }
    }
  }
  for (const target of flattenExportTargets(manifest.exports ?? {})) {
    if (target.startsWith('./')) check(resolve(packageRoot, directory.name, target), `${manifest.name} export target is missing: ${target}`);
  }
  for (const target of [manifest.main, manifest.module, manifest.types]) {
    if (typeof target === 'string' && target.startsWith('./')) check(resolve(packageRoot, directory.name, target), `${manifest.name} entrypoint is missing: ${target}`);
  }
  for (const file of manifest.files ?? []) {
    if (file === 'README.md') continue;
    check(resolve(packageRoot, directory.name, file), `${manifest.name} published file is missing: ${file}`);
  }
}
if (packages.length !== 33) failures.push(`Expected 33 official @axrnet packages, found ${packages.length}.`);
const generatorPath = resolve(packageRoot, 'create-axrnet/package.json');
const generator = JSON.parse(readFileSync(generatorPath, 'utf8'));
if (generator.name !== 'create-axrnet' || generator.version !== version) failures.push('create-axrnet manifest is not aligned to v0.9.7.');
if (generator.dependencies?.['@axrnet/cli'] !== 'workspace:*') failures.push('create-axrnet must use workspace:* for the local @axrnet/cli dependency.');
if (!workspacePackages.has('@axrnet/cli')) failures.push('create-axrnet references missing @axrnet/cli workspace package.');

if (failures.length) {
  console.error('AXRNET release verification failed:');
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log(`AXRNET release manifests verified: ${packages.length} scoped packages + create-axrnet, all v${version}.`);
console.log('All package entrypoints and published files exist; internal dependencies use workspace:* and are rewritten by pnpm publish.');
