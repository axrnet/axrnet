
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import pg from 'pg';

import {
  Database,
  PostgresAdapter,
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

const POOL_LIMIT = 5;
const TRANSACTION_COUNT = 30;
const READ_COUNT = 24;

const pool = new pg.Pool({
  connectionString,
  max: POOL_LIMIT,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 10000,
});

const db = new Database(new PostgresAdapter(pool));

const suffix = randomBytes(5).toString('hex');
const table = `axrnet_pg_load_${suffix}`;
const quotedTable = `"${table}"`;

let tableCreated = false;
let activeTransactions = 0;
let maxActiveTransactions = 0;
let completed = false;

try {
  // 1. Verify the real PostgreSQL connection.
  const identity = await db.query(`
    SELECT
      version() AS version,
      current_database() AS database_name,
      current_user AS connected_user
  `);

  assert.match(String(identity.rows[0]?.version), /PostgreSQL/i);
  assert.equal(identity.rows[0]?.database_name, 'axrnet_test');
  assert.equal(identity.rows[0]?.connected_user, 'axrnet_user');

  console.log(`✓ Connected to ${identity.rows[0].version}`);

  // 2. Create an isolated test table.
  await db.query(`
    CREATE TABLE ${quotedTable} (
      id INTEGER PRIMARY KEY,
      total BIGINT NOT NULL DEFAULT 0
    )
  `);

  tableCreated = true;

  await db.query(
    `INSERT INTO ${quotedTable} (id, total) VALUES ($1, $2)`,
    [1, 0],
  );

  console.log('✓ Isolated PostgreSQL load-test table created');
  console.log(`✓ Connection Pool configured: ${POOL_LIMIT}`);

  // 3. Execute concurrent transactions.
  await Promise.all(
    Array.from({ length: TRANSACTION_COUNT }, async () => {
      await db.transaction(async (tx) => {
        activeTransactions++;

        maxActiveTransactions = Math.max(
          maxActiveTransactions,
          activeTransactions,
        );

        try {
          await tx.query(
            `UPDATE ${quotedTable}
             SET total = total + 1
             WHERE id = $1`,
            [1],
          );

          // Keep the transaction open briefly to exercise pool contention.
          await new Promise(resolve => setTimeout(resolve, 20));

          const result = await tx.query(
            `SELECT total FROM ${quotedTable} WHERE id = $1`,
            [1],
          );

          assert.equal(result.rows.length, 1);
        } finally {
          activeTransactions--;
        }
      });
    }),
  );

  // 4. Verify no lost updates.
  const counter = await db.query(
    `SELECT total FROM ${quotedTable} WHERE id = $1`,
    [1],
  );

  assert.equal(
    Number(counter.rows[0]?.total),
    TRANSACTION_COUNT,
    'Lost updates detected during concurrent transactions',
  );

  assert.ok(
    maxActiveTransactions > 1,
    'Transactions did not overlap',
  );

  assert.ok(
    maxActiveTransactions <= POOL_LIMIT,
    'Active transactions exceeded the configured pool limit',
  );

  console.log(
    `✓ ${TRANSACTION_COUNT} concurrent transactions committed`,
  );

  console.log(
    `✓ Maximum simultaneous transactions: ${maxActiveTransactions}/${POOL_LIMIT}`,
  );

  console.log('✓ No lost updates detected');

  // 5. Verify ROLLBACK.
  const beforeRollback = Number(counter.rows[0].total);

  try {
    await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE ${quotedTable}
         SET total = total + 1000
         WHERE id = $1`,
        [1],
      );

      throw new Error('intentional PostgreSQL rollback check');
    });

    assert.fail('Expected transaction rollback');
  } catch (error) {
    assert.equal(
      error.message,
      'intentional PostgreSQL rollback check',
    );
  }

  const afterRollback = await db.query(
    `SELECT total FROM ${quotedTable} WHERE id = $1`,
    [1],
  );

  assert.equal(
    Number(afterRollback.rows[0]?.total),
    beforeRollback,
    'Rollback did not restore the original value',
  );

  console.log('✓ ROLLBACK preserved database consistency');

  // 6. Execute concurrent reads.
  const reads = await Promise.all(
    Array.from({ length: READ_COUNT }, () =>
      db.query(
        `SELECT total FROM ${quotedTable} WHERE id = $1`,
        [1],
      ),
    ),
  );

  assert.equal(reads.length, READ_COUNT);

  for (const result of reads) {
    assert.equal(
      Number(result.rows[0]?.total),
      TRANSACTION_COUNT,
    );
  }

  console.log(`✓ ${READ_COUNT} concurrent reads returned correct data`);

  // 7. Simulate an SQL error outside a transaction.
  let expectedSqlError;

  try {
    await db.query(
      `SELECT * FROM "axrnet_missing_${suffix}"`,
    );
  } catch (error) {
    expectedSqlError = error;
  }

  assert.equal(
    expectedSqlError?.code,
    '42P01',
    'Expected PostgreSQL undefined_table error',
  );

  const ping = await db.query('SELECT 1 AS ok');

  assert.equal(Number(ping.rows[0]?.ok), 1);

  console.log('✓ SQL error handled without breaking the pool');

  // 8. Verify final persisted state.
  const finalResult = await db.query(
    `SELECT total FROM ${quotedTable} WHERE id = $1`,
    [1],
  );

  assert.equal(
    Number(finalResult.rows[0]?.total),
    TRANSACTION_COUNT,
  );

  assert.equal(activeTransactions, 0);

  console.log('✓ All transactions completed');
  console.log('✓ Final persistent counter is correct');

  completed = true;

  console.log('\nAXRNET PostgreSQL load test PASSED.');
} catch (error) {
  console.error('\nAXRNET PostgreSQL load test FAILED:');
  console.error(error instanceof Error ? error.stack : error);

  process.exitCode = 1;
} finally {
  if (tableCreated) {
    try {
      await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);
      console.log('✓ Temporary PostgreSQL load-test table removed');
    } catch (error) {
      console.error('Cleanup warning:', error.message);
      process.exitCode = 1;
    }
  }

  await db.close();
}
