import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Database } from '../../packages/database/dist/index.js';
import { Mysql2Adapter } from '../../packages/database-mysql/dist/index.js';

function readDatabaseUrl() {
  const content = readFileSync('.env.integration', 'utf8');

  const line = content.split(/\r?\n/).find(
    (item) => /^\s*AXRNET_TEST_MYSQL_URL\s*=/.test(item),
  );

  assert.ok(line, 'MariaDB URL is missing.');

  let value = line.slice(line.indexOf('=') + 1).trim();

  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }

  return new URL(value);
}

async function main() {
  const url = readDatabaseUrl();

  assert.equal(url.protocol, 'mysql:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(Number(url.port), 3306);
  assert.equal(url.pathname.replace(/^\//, ''), 'axrnet_test');

  const mysql = await import('mysql2/promise');

  const pool = mysql.createPool({
    host: url.hostname,
    port: Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: 'axrnet_test',
    connectionLimit: 1,
    connectTimeout: 5000,
  });

  const db = new Database(new Mysql2Adapter(pool));

  try {
    const result = await db.query(`
      SELECT VERSION() AS version,
             DATABASE() AS database_name,
             CONNECTION_ID() AS connection_id
    `);

    const row = result.rows[0];

    assert.equal(row.database_name, 'axrnet_test');
    assert.match(String(row.version), /MariaDB/i);

    console.log('Connection after server restart: OK');
    console.log(`Version: ${row.version}`);
    console.log(`Database: ${row.database_name}`);
    console.log(`Connection ID: ${row.connection_id}`);

    const transactionResult = await db.transaction(async (tx) => {
      const query = await tx.query('SELECT 1 AS ok');
      return Number(query.rows[0].ok);
    });

    assert.equal(transactionResult, 1);

    console.log('Fresh transaction: COMMIT OK');
    console.log('\nRESULT: MariaDB post-restart health check PASSED.');
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error('RECOVERY CHECK FAILED');
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});