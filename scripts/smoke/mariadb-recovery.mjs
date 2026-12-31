import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import mysql from 'mysql2/promise';

import { Database, MigrationRunner } from '../../packages/database/dist/index.js';
import { Mysql2Adapter } from '../../packages/database-mysql/dist/index.js';

if (existsSync('.env.integration') && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile('.env.integration');
}

const connectionUrl = process.env.AXRNET_TEST_MYSQL_URL;
if (!connectionUrl) throw new Error('AXRNET_TEST_MYSQL_URL is missing in .env.integration');

const suffix = randomBytes(5).toString('hex');
const migrationId = `recovery_${suffix}`;
const table = `axrnet_migration_recovery_${suffix}`;
const quotedTable = `\`${table}\``;
const lockName = 'axrnet:migrations';

const pool = mysql.createPool(connectionUrl, {
  waitForConnections: true,
  connectionLimit: 5,
  charset: 'utf8mb4',
});
const db = new Database(new Mysql2Adapter(pool));
const runner = new MigrationRunner(db, { lockName, lockTimeoutSeconds: 1 });

let migrationTableExisted = false;
let migrationTableChecked = false;
let testTableCreated = false;
let lockConnection;
let lockHeld = false;
let completed = false;

async function tableExists(name) {
  const result = await db.query(
    `SELECT COUNT(*) AS count_value
       FROM information_schema.tables
      WHERE table_schema = DATABASE() AND table_name = $1`,
    [name],
  );
  return Number(result.rows[0]?.count_value ?? 0) > 0;
}

async function countTestRows() {
  const result = await db.query(`SELECT COUNT(*) AS total FROM ${quotedTable}`);
  return Number(result.rows[0]?.total ?? 0);
}

async function countMigrationRows() {
  const result = await db.query(
    'SELECT COUNT(*) AS total FROM axrnet_migrations WHERE id = $1',
    [migrationId],
  );
  return Number(result.rows[0]?.total ?? 0);
}

try {
  const identity = await db.query(
    'SELECT VERSION() AS version, DATABASE() AS database_name, CURRENT_USER() AS connected_user',
  );
  assert.equal(identity.rows[0]?.database_name, 'axrnet_test');
  assert.match(String(identity.rows[0]?.version), /MariaDB/i);
  console.log(`✓ Connected to ${identity.rows[0].version}`);

  migrationTableExisted = await tableExists('axrnet_migrations');
  migrationTableChecked = true;
  if (migrationTableExisted) {
    const existing = await db.query('SELECT COUNT(*) AS total FROM axrnet_migrations');
    if (Number(existing.rows[0]?.total ?? 0) !== 0) {
      throw new Error(
        'axrnet_migrations contains existing records; recovery test stopped to protect migration history.',
      );
    }
  }

  await db.query(`
    CREATE TABLE ${quotedTable} (
      id VARCHAR(80) NOT NULL PRIMARY KEY,
      value_text VARCHAR(120) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  testTableCreated = true;
  console.log('✓ Isolated recovery table created');

  // Hold the same advisory lock from a different physical connection.
  lockConnection = await pool.getConnection();
  const [lockRows] = await lockConnection.query(
    'SELECT GET_LOCK(?, 0) AS acquired',
    [lockName],
  );
  assert.equal(Number(lockRows[0]?.acquired), 1, 'Could not acquire test advisory lock');
  lockHeld = true;

  let timeoutError;
  try {
    await runner.migrate([{ id: `timeout_${suffix}`, name: 'Lock timeout probe', async up() {} }]);
  } catch (error) {
    timeoutError = error;
  }
  assert.ok(timeoutError instanceof Error, 'MigrationRunner unexpectedly passed a held lock');
  assert.match(timeoutError.message, /Could not acquire MySQL advisory lock/);
  console.log('✓ MigrationRunner timed out while another connection held the lock');

  const [releaseRows] = await lockConnection.query(
    'SELECT RELEASE_LOCK(?) AS released',
    [lockName],
  );
  assert.equal(Number(releaseRows[0]?.released), 1);
  lockHeld = false;
  lockConnection.release();
  lockConnection = undefined;
  console.log('✓ External advisory lock released');

  const failingMigration = {
    id: migrationId,
    name: 'Intentional failure and retry test',
    async up(tx) {
      // This assertion detects implicit commits before migration.up().
      const state = await tx.query('SELECT @@in_transaction AS active');
      assert.equal(Number(state.rows[0]?.active), 1, 'Migration up() is not inside an active transaction');
      await tx.query(
        `INSERT INTO ${quotedTable} (id, value_text) VALUES ($1, $2)`,
        [migrationId, 'this insert must roll back'],
      );
      throw new Error('intentional migration failure');
    },
    async down(tx) {
      await tx.query(`DELETE FROM ${quotedTable} WHERE id = $1`, [migrationId]);
    },
  };

  let migrationError;
  try {
    await runner.migrate([failingMigration]);
  } catch (error) {
    migrationError = error;
  }
  assert.ok(migrationError instanceof Error, 'The intentional migration failure did not propagate');
  assert.equal(migrationError.message, 'intentional migration failure');

  const rowsAfterFailure = await countTestRows();
  const recordsAfterFailure = await countMigrationRows();
  console.log(`  Diagnostic: test rows after failure=${rowsAfterFailure}; migration records=${recordsAfterFailure}`);
  assert.equal(rowsAfterFailure, 0, 'Failed migration left inserted data behind');
  assert.equal(recordsAfterFailure, 0, 'Failed migration was recorded as applied');
  console.log('✓ Failed migration rolled back data and was not recorded');

  const retryMigration = {
    id: migrationId,
    name: 'Successful retry after failure',
    async up(tx) {
      const state = await tx.query('SELECT @@in_transaction AS active');
      assert.equal(Number(state.rows[0]?.active), 1, 'Retry up() is not inside an active transaction');
      await tx.query(
        `INSERT INTO ${quotedTable} (id, value_text) VALUES ($1, $2)`,
        [migrationId, 'successful retry'],
      );
    },
    async down(tx) {
      await tx.query(`DELETE FROM ${quotedTable} WHERE id = $1`, [migrationId]);
    },
  };

  const applied = await runner.migrate([retryMigration]);
  assert.deepEqual([...applied], [migrationId]);
  assert.equal(await countTestRows(), 1);
  assert.equal(await countMigrationRows(), 1);
  console.log('✓ Same migration ID succeeded on retry after failure');

  const rolledBack = await runner.rollbackLast([retryMigration]);
  assert.equal(rolledBack, migrationId);
  assert.equal(await countTestRows(), 0);
  assert.equal(await countMigrationRows(), 0);
  console.log('✓ Successful retry rolled back cleanly');

  completed = true;
  console.log('\nAXRNET MariaDB migration recovery test PASSED.');
} catch (error) {
  console.error('\nAXRNET MariaDB migration recovery test FAILED:');
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
} finally {
  if (lockHeld && lockConnection) {
    try {
      const [releaseRows] = await lockConnection.query(
        'SELECT RELEASE_LOCK(?) AS released',
        [lockName],
      );
      if (Number(releaseRows[0]?.released) !== 1) {
        throw new Error('The test advisory lock was not released by its owning connection');
      }
      lockHeld = false;
    } catch (error) {
      console.error('Lock cleanup warning:', error instanceof Error ? error.message : error);
      process.exitCode = 1;
      lockConnection.destroy?.();
      lockConnection = undefined;
    }
  }
  if (lockConnection) lockConnection.release();

  try {
    if (testTableCreated) {
      await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);
      console.log('✓ Temporary recovery table removed');
    }

    // Re-acquire the global migration lock before cleaning up our history table.
    if (migrationTableChecked && !migrationTableExisted && await tableExists('axrnet_migrations')) {
      const cleanupConnection = await pool.getConnection();
      let cleanupLockHeld = false;
      let discardCleanupConnection = false;
      try {
        const [acquireRows] = await cleanupConnection.query(
          'SELECT GET_LOCK(?, 5) AS acquired',
          [lockName],
        );
        if (Number(acquireRows[0]?.acquired) === 1) {
          cleanupLockHeld = true;
          await cleanupConnection.query('DELETE FROM axrnet_migrations WHERE id = ?', [migrationId]);
          const [countRows] = await cleanupConnection.query(
            'SELECT COUNT(*) AS total FROM axrnet_migrations',
          );
          if (Number(countRows[0]?.total ?? 0) === 0) {
            await cleanupConnection.query('DROP TABLE IF EXISTS axrnet_migrations');
            console.log('✓ Temporary migration tracking table removed');
          } else {
            console.log('✓ Preserved migration history table because it now contains other records');
          }
        } else {
          console.error('Cleanup warning: could not reacquire migration lock; tracking table was preserved');
          process.exitCode = 1;
        }
      } finally {
        if (cleanupLockHeld) {
          try {
            const [releaseRows] = await cleanupConnection.query(
              'SELECT RELEASE_LOCK(?) AS released',
              [lockName],
            );
            if (Number(releaseRows[0]?.released) !== 1) {
              throw new Error('Cleanup advisory lock was not released');
            }
          } catch (error) {
            discardCleanupConnection = true;
            console.error('Cleanup lock release warning:', error instanceof Error ? error.message : error);
            process.exitCode = 1;
          }
        }
        if (discardCleanupConnection) cleanupConnection.destroy();
        else cleanupConnection.release();
      }
    } else if (migrationTableChecked && migrationTableExisted && await tableExists('axrnet_migrations')) {
      await db.query('DELETE FROM axrnet_migrations WHERE id = $1', [migrationId]);
    }
  } catch (error) {
    console.error('Cleanup warning:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }

  await db.close();
  if (completed) console.log('✓ Test cleanup completed');
}
