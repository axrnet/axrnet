import test from 'node:test';
import assert from 'node:assert/strict';
import { startAdminDashboard } from '../examples/admin-dashboard/server.mjs';
import { clampPercentage, escapeHTML, safeCsvCell } from '../examples/admin-dashboard/assets/safe-values.mjs';

test('admin dashboard serves an accessible shell and versioned assets', async () => {
  const server = await startAdminDashboard({ host: '127.0.0.1', port: 0 });
  const origin = `http://127.0.0.1:${server.address.port}`;
  try {
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    const html = await page.text();
    assert.match(html, /AXRNET Studio/);
    assert.match(html, /class="skip-link"/);
    assert.match(html, /aria-label="Main navigation"/);
    assert.match(html, /id="task-modal"/);

    const tokens = await fetch(`${origin}/assets/tokens.css`);
    assert.equal(tokens.status, 200);
    assert.match(await tokens.text(), /--accent: #7757ee/);

    const compressed = await fetch(`${origin}/assets/styles.css`, { headers: { 'accept-encoding': 'br' } });
    assert.equal(compressed.headers.get('content-encoding'), 'br');
    assert.match(await compressed.text(), /\.sidebar \{/);

    const css = await fetch(`${origin}/assets/styles.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);
    assert.match(await css.text(), /\.sidebar \{/);

    const js = await fetch(`${origin}/assets/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type') ?? '', /javascript/);
    assert.match(await js.text(), /function renderDashboard/);
    const helpers = await fetch(`${origin}/assets/safe-values.mjs`);
    assert.equal(helpers.status, 200);
    assert.match(helpers.headers.get('content-type') ?? '', /javascript/);
    assert.match(await helpers.text(), /clampPercentage/);
  } finally {
    await server.close();
  }
});

test('admin demo API creates tasks, validates input and updates task status', async () => {
  const server = await startAdminDashboard({ host: '127.0.0.1', port: 0 });
  const origin = `http://127.0.0.1:${server.address.port}`;
  try {
    const initialTasks = await fetch(`${origin}/api/tasks`).then((response) => response.json());
    assert.equal(initialTasks.length, 24);
    const overview = await fetch(`${origin}/api/overview`).then((response) => response.json());
    assert.deepEqual([overview.totalTasks, overview.completed, overview.inProgress], [24, 18, 6]);

    const invalid = await fetch(`${origin}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '', project: 'Website redesign' }),
    });
    assert.equal(invalid.status, 400);

    const createdResponse = await fetch(`${origin}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Write dashboard tests', project: 'Design system', priority: 'high' }),
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json();
    assert.equal(created.title, 'Write dashboard tests');
    assert.equal(created.status, 'in-progress');

    const updatedResponse = await fetch(`${origin}/api/tasks/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'done' }),
    });
    assert.equal(updatedResponse.status, 200);
    assert.equal((await updatedResponse.json()).status, 'done');

    const missing = await fetch(`${origin}/api/tasks/does-not-exist`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'done' }),
    });
    assert.equal(missing.status, 404);
  } finally {
    await server.close();
  }
});


test('admin demo escapes text, bounds percentages and neutralizes spreadsheet formulas', () => {
  assert.equal(escapeHTML('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(clampPercentage(140), 100);
  assert.equal(clampPercentage(-12), 0);
  assert.equal(clampPercentage('42.5'), 42.5);
  assert.equal(clampPercentage('not-a-number'), 0);
  assert.equal(safeCsvCell('=HYPERLINK("https://attacker.invalid")'), `'=HYPERLINK("https://attacker.invalid")`);
  assert.equal(safeCsvCell('  +SUM(A1:A2)'), "'  +SUM(A1:A2)");
  assert.equal(safeCsvCell('ordinary text'), 'ordinary text');
});


test('admin dashboard refuses non-loopback binding without an authentication layer', async () => {
  await assert.rejects(() => startAdminDashboard({ host: '0.0.0.0', port: 0 }), /loopback host only/);
});
