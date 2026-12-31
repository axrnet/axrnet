
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import mysql from 'mysql2/promise';

import { Database } from '../../packages/database/dist/index.js';
import { Mysql2Adapter } from '../../packages/database-mysql/dist/index.js';

if (existsSync('.env.integration') && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile('.env.integration');
}

const connectionUrl = process.env.AXRNET_TEST_MYSQL_URL;

if (!connectionUrl) {
  throw new Error('AXRNET_TEST_MYSQL_URL is missing.');
}

const suffix = randomBytes(5).toString('hex');
const table = `axrnet_load_smoke_${suffix}`;
const quotedTable = `\`${table}\``;

const POOL_LIMIT = 5;
const TRANSACTION_COUNT = 30;
const READ_COUNT = 24;

const databaseUrl = new URL(connectionUrl);

if (databaseUrl.protocol !== 'mysql:') {
  throw new Error('Only mysql:// connection URLs are supported.');
}

const poolConfig = {
  host: databaseUrl.hostname,
  port: Number(databaseUrl.port || 3306),
  user: decodeURIComponent(databaseUrl.username),
  password: decodeURIComponent(databaseUrl.password),
  database: decodeURIComponent(databaseUrl.pathname.replace(/^\/+/, '')),

  connectionLimit: POOL_LIMIT,
  maxIdle: POOL_LIMIT,
  waitForConnections: true,
  queueLimit: TRANSACTION_COUNT + READ_COUNT + 10,
  charset: 'utf8mb4',
  connectTimeout: 10000,
};

const pool = mysql.createPool(poolConfig);

console.log(`✓ Connection Pool configured: ${POOL_LIMIT} connections`);

const db = new Database(new Mysql2Adapter(pool));

let tableCreated = false;
let activeTransactions = 0;
let maxActiveTransactions = 0;

try {
  // 1. Verify real database connection.
  const identity = await db.query(`
    SELECT VERSION() AS version,
           DATABASE() AS database_name
  `);

  assert.equal(identity.rows[0]?.database_name, 'axrnet_test');

  console.log(`✓ Connected to ${identity.rows[0].version}`);

  // 2. Create isolated test table.
  await db.query(`
    CREATE TABLE ${quotedTable} (
      id INT NOT NULL PRIMARY KEY,
      total BIGINT NOT NULL DEFAULT 0
    ) ENGINE=InnoDB
  `);

  tableCreated = true;

  await db.query(
    `INSERT INTO ${quotedTable} (id, total) VALUES ($1, $2)`,
    [1, 0],
  );

  console.log('✓ Isolated load-test table created');

  // 3. Execute many concurrent transactions.
  await Promise.all(
    Array.from({ length: TRANSACTION_COUNT }, async (_, index) => {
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
          await new Promise((resolve) => setTimeout(resolve, 20));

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

  // 4. Verify transaction rollback under load-test conditions.
  const beforeRollback = Number(counter.rows[0].total);

  try {
    await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE ${quotedTable}
         SET total = total + 1000
         WHERE id = $1`,
        [1],
      );

      throw new Error('intentional load-test rollback');
    });

    assert.fail('Expected transaction rollback');
  } catch (error) {
    assert.equal(error.message, 'intentional load-test rollback');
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

  console.log('✓ Rollback preserved database consistency');

  // 5. Execute concurrent reads through the pool.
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
    assert.equal(Number(result.rows[0]?.total), TRANSACTION_COUNT);
  }

  console.log(`✓ ${READ_COUNT} concurrent reads returned correct data`);

  // 6. Simulate a SQL error and verify pool recovery.
  let expectedSqlError;

  try {
    await db.query(
      `SELECT * FROM \`axrnet_missing_${suffix}\``,
    );
  } catch (error) {
    expectedSqlError = error;
  }

  assert.equal(
    expectedSqlError?.code,
    'ER_NO_SUCH_TABLE',
    'Expected a missing-table SQL error',
  );

  const ping = await db.query('SELECT 1 AS ok');

  assert.equal(Number(ping.rows[0]?.ok), 1);

  console.log('✓ SQL error handled without breaking the pool');

  // 7. Verify final persisted state.
  const finalResult = await db.query(
    `SELECT total FROM ${quotedTable} WHERE id = $1`,
    [1],
  );

  assert.equal(Number(finalResult.rows[0]?.total), TRANSACTION_COUNT);
  assert.equal(activeTransactions, 0);

  console.log('✓ All transactions completed');
  console.log('✓ Final persistent counter is correct');

  console.log('\nAXRNET MariaDB load test PASSED.');
} catch (error) {
  console.error('\nAXRNET MariaDB load test FAILED:');
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
} finally {
  if (tableCreated) {
    try {
      await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);
      console.log('✓ Temporary load-test table removed');
    } catch (error) {
      console.error('Cleanup warning:', error.message);
      process.exitCode = 1;
    }
  }

  await db.close();
}
