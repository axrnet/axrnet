import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

for (const adapter of ['vue', 'svelte']) {
  test(`@axrnet/${adapter} declares @axrnet/app as a required runtime peer`, async () => {
    const manifest = JSON.parse(
      await readFile(new URL(`../packages/${adapter}/package.json`, import.meta.url), 'utf8'),
    );
    const source = await readFile(
      new URL(`../packages/${adapter}/index.mjs`, import.meta.url),
      'utf8',
    );
    const readme = await readFile(
      new URL(`../packages/${adapter}/README.md`, import.meta.url),
      'utf8',
    );

    assert.match(source, /from\s+['"]@axrnet\/app['"]/);
    assert.equal(manifest.peerDependencies?.['@axrnet/app'], 'workspace:*');
    assert.notEqual(manifest.peerDependenciesMeta?.['@axrnet/app']?.optional, true);
    assert.match(readme, /@axrnet\/app/);
  });
}
