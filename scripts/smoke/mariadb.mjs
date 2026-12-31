
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import mysql from 'mysql2/promise';

import { Database } from '../../packages/database/dist/index.js';
import { Mysql2Adapter } from '../../packages/database-mysql/dist/index.js';

// Load local integration environment variables.
if (existsSync('.env.integration') && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile('.env.integration');
}

const connectionUrl = process.env.AXRNET_TEST_MYSQL_URL;

if (!connectionUrl) {
  console.error(
    'AXRNET_TEST_MYSQL_URL is missing. Set it in .env.integration.'
  );
  process.exit(1);
}

// Generate a unique table name for this test.
const suffix = randomBytes(5).toString('hex');
const table = `axrnet_connection_smoke_${suffix}`;
const quotedTable = `\`${table}\``;

// Connect to MariaDB/MySQL through mysql2.
const pool = mysql.createPool(connectionUrl, {
  connectionLimit: 2,
  waitForConnections: true,
  charset: 'utf8mb4',
});

const db = new Database(new Mysql2Adapter(pool));

let tableCreated = false;

try {
  // 1. Test connection.
  const identity = await db.query(`
    SELECT
      VERSION() AS version,
      DATABASE() AS database_name,
      CURRENT_USER() AS connected_user
  `);

  const server = identity.rows[0];

  assert.ok(server?.version, 'Database server did not return its version');

  assert.equal(
    server.database_name,
    'axrnet_test',
    'Connected database is not axrnet_test'
  );

  assert.match(
    String(server.connected_user),
    /^axrnet_user@/,
    'Connected account is not axrnet_user'
  );

  console.log(
    `✓ Connected to ${server.version} at database ${server.database_name} as ${server.connected_user}`
  );

  // 2. Create a temporary table.
  await db.query(`
    CREATE TABLE ${quotedTable} (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      label VARCHAR(120) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  tableCreated = true;

  console.log('✓ CREATE TABLE');

  // 3. Insert a record.
  const inserted = await db.query(
    `INSERT INTO ${quotedTable} (label) VALUES ($1)`,
    ['created-by-axrnet']
  );

  assert.ok(
    inserted.insertId !== undefined && inserted.insertId !== null,
    'MySQL adapter did not return insertId'
  );

  const id = inserted.insertId;

  console.log(`✓ INSERT (insertId=${id})`);

  // 4. Read the record.
  const selected = await db.query(
    `SELECT id, label FROM ${quotedTable} WHERE id = $1`,
    [id]
  );

  assert.equal(selected.rows.length, 1);

  assert.equal(
    selected.rows[0].label,
    'created-by-axrnet'
  );

  console.log('✓ SELECT with bound parameters');

  // 5. Update the record.
  const updated = await db.query(
    `UPDATE ${quotedTable} SET label = $1 WHERE id = $2`,
    ['updated-by-axrnet', id]
  );

  assert.equal(updated.rowCount, 1);

  console.log('✓ UPDATE');

  // 6. Test transaction rollback.
  try {
    await db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO ${quotedTable} (label) VALUES ($1)`,
        ['must-rollback']
      );

      throw new Error('intentional rollback check');
    });

    assert.fail('Transaction should have thrown');
  } catch (error) {
    assert.equal(
      error.message,
      'intentional rollback check'
    );
  }

  const rollbackCheck = await db.query(
    `SELECT id FROM ${quotedTable} WHERE label = $1`,
    ['must-rollback']
  );

  assert.equal(
    rollbackCheck.rows.length,
    0,
    'Rolled-back row is still present'
  );

  console.log('✓ Transaction ROLLBACK');

  // 7. Test transaction commit.
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO ${quotedTable} (label) VALUES ($1)`,
      ['must-commit']
    );
  });

  const commitCheck = await db.query(
    `SELECT id FROM ${quotedTable} WHERE label = $1`,
    ['must-commit']
  );

  assert.equal(
    commitCheck.rows.length,
    1,
    'Committed row was not persisted'
  );

  console.log('✓ Transaction COMMIT');

  // 8. Delete the original record.
  const deleted = await db.query(
    `DELETE FROM ${quotedTable} WHERE id = $1`,
    [id]
  );

  assert.equal(deleted.rowCount, 1);

  console.log('✓ DELETE');

  console.log('\nAXRNET database adapter smoke test passed.');

} catch (error) {
  console.error('\nAXRNET database adapter smoke test failed:');

  console.error(
    error instanceof Error ? error.message : error
  );

  process.exitCode = 1;

} finally {
  // Always clean up the temporary table.
  if (tableCreated) {
    try {
      await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);
      console.log('✓ Temporary table removed');
    } catch (error) {
      console.error(
        `Cleanup warning: ${
          error instanceof Error ? error.message : error
        }`
      );
    }
  }

  await db.close();
}
