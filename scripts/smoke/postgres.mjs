
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import pg from 'pg';

import {
  Database,
  PostgresAdapter,
  query,
} from '../../packages/database/dist/index.js';

if (
  existsSync('.env.integration') &&
  typeof process.loadEnvFile === 'function'
) {
  process.loadEnvFile('.env.integration');
}

const connectionString = process.env.AXRNET_TEST_POSTGRES_URL;

if (!connectionString) {
  throw new Error('AXRNET_TEST_POSTGRES_URL is missing.');
}

const { Pool } = pg;

const pool = new Pool({
  connectionString,
  max: 5,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 10000,
});

const db = new Database(new PostgresAdapter(pool));

const suffix = randomBytes(5).toString('hex');
const table = `axrnet_pg_smoke_${suffix}`;
const quotedTable = `"${table}"`;

let tableCreated = false;

try {
  // 1. Verify actual PostgreSQL connection.
  const identity = await db.query(`
    SELECT
      version() AS version,
      current_database() AS database_name,
      current_user AS connected_user
  `);

  const server = identity.rows[0];

  assert.match(String(server.version), /PostgreSQL/i);
  assert.equal(server.database_name, 'axrnet_test');
  assert.equal(server.connected_user, 'axrnet_user');

  console.log(`✓ Connected to ${server.version}`);
  console.log(`✓ Database: ${server.database_name}`);
  console.log(`✓ User: ${server.connected_user}`);

  // 2. Create isolated test table.
  await db.query(`
    CREATE TABLE ${quotedTable} (
      id BIGSERIAL PRIMARY KEY,
      label VARCHAR(120) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  tableCreated = true;

  console.log('✓ CREATE TABLE');

  // 3. INSERT with RETURNING.
  const inserted = await db.query(
    `INSERT INTO ${quotedTable} (label)
     VALUES ($1)
     RETURNING id`,
    ['created-by-axrnet'],
  );

  assert.equal(inserted.rowCount, 1);

  const id = inserted.rows[0].id;

  assert.ok(id !== undefined && id !== null);

  console.log(`✓ INSERT (id=${id})`);

  // 4. SELECT with bound parameters.
  const selected = await db.query(
    `SELECT id, label FROM ${quotedTable} WHERE id = $1`,
    [id],
  );

  assert.equal(selected.rows.length, 1);
  assert.equal(selected.rows[0].label, 'created-by-axrnet');

  console.log('✓ SELECT with bound parameters');

  // 5. UPDATE.
  const updated = await db.query(
    `UPDATE ${quotedTable}
     SET label = $1
     WHERE id = $2`,
    ['updated-by-axrnet', id],
  );

  assert.equal(updated.rowCount, 1);

  console.log('✓ UPDATE');

  // 6. Query Builder.
  const compiled = query
    .selectFrom(table, db.dialect)
    .where('label', 'updated-by-axrnet')
    .toSQL();

  assert.match(compiled.text, /\$1/);
  assert.deepEqual([...compiled.values], ['updated-by-axrnet']);

  const builderResult = await query
    .selectFrom(table, db.dialect)
    .where('label', 'updated-by-axrnet')
    .execute(db);

  assert.equal(builderResult.rows.length, 1);

  console.log('✓ PostgreSQL Query Builder and $1 placeholders');

  // 7. Transaction ROLLBACK.
  try {
    await db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO ${quotedTable} (label) VALUES ($1)`,
        ['must-rollback'],
      );

      throw new Error('intentional rollback check');
    });

    assert.fail('Transaction should have thrown');
  } catch (error) {
    assert.equal(error.message, 'intentional rollback check');
  }

  const rollbackCheck = await db.query(
    `SELECT id FROM ${quotedTable} WHERE label = $1`,
    ['must-rollback'],
  );

  assert.equal(rollbackCheck.rows.length, 0);

  console.log('✓ Transaction ROLLBACK');

  // 8. Transaction COMMIT.
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO ${quotedTable} (label) VALUES ($1)`,
      ['must-commit'],
    );
  });

  const commitCheck = await db.query(
    `SELECT id FROM ${quotedTable} WHERE label = $1`,
    ['must-commit'],
  );

  assert.equal(commitCheck.rows.length, 1);

  console.log('✓ Transaction COMMIT');

  // 9. DELETE.
  const deleted = await db.query(
    `DELETE FROM ${quotedTable} WHERE id = $1`,
    [id],
  );

  assert.equal(deleted.rowCount, 1);

  console.log('✓ DELETE');

  console.log('\nAXRNET PostgreSQL adapter smoke test PASSED.');
} catch (error) {
  console.error('\nAXRNET PostgreSQL adapter smoke test FAILED:');
  console.error(error instanceof Error ? error.stack : error);

  process.exitCode = 1;
} finally {
  if (tableCreated) {
    try {
      await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);
      console.log('✓ Temporary table removed');
    } catch (error) {
      console.error('Cleanup warning:', error.message);
      process.exitCode = 1;
    }
  }

  await db.close();
}
