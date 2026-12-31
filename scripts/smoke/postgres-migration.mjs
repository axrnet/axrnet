
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import pg from 'pg';

import {
  Database,
  PostgresAdapter,
  MigrationRunner,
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

const pool = new pg.Pool({
  connectionString,
  max: 5,
  connectionTimeoutMillis: 10000,
});

const db = new Database(new PostgresAdapter(pool));

const runner = new MigrationRunner(db, {
  lockName: 'axrnet:migrations',
  lockTimeoutSeconds: 5,
});

const suffix = randomBytes(5).toString('hex');
const migrationId = `pg_smoke_${suffix}`;
const table = `axrnet_pg_migration_${suffix}`;
const quotedTable = `"${table}"`;

let migrationTableExisted = false;
let trackingTableChecked = false;
let testCompleted = false;

async function tableExists(name) {
  const result = await db.query(
    'SELECT to_regclass($1) IS NOT NULL AS exists',
    [`public.${name}`],
  );

  return result.rows[0]?.exists === true;
}

async function migrationRecordCount() {
  // PostgreSQL may roll back creation of the tracking table
  // when a migration fails inside the same transaction.
  if (!(await tableExists('axrnet_migrations'))) {
    return 0;
  }

  const result = await db.query(
    'SELECT COUNT(*) AS total FROM axrnet_migrations WHERE id = $1',
    [migrationId],
  );

  return Number(result.rows[0]?.total ?? 0);
}

try {
  // 1. Verify PostgreSQL identity.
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

  // 2. Protect existing migration history.
  migrationTableExisted = await tableExists('axrnet_migrations');
  trackingTableChecked = true;

  if (migrationTableExisted) {
    const existing = await db.query(
      'SELECT COUNT(*) AS total FROM axrnet_migrations',
    );

    if (Number(existing.rows[0]?.total ?? 0) !== 0) {
      throw new Error(
        'Existing migration records found. Test stopped to protect history.',
      );
    }
  }

  // 3. Define a migration that intentionally fails.
  const failingMigration = {
    id: migrationId,
    name: 'PostgreSQL transactional DDL recovery test',

    async up(tx) {
      await tx.query(`
        CREATE TABLE ${quotedTable} (
          id BIGSERIAL PRIMARY KEY,
          label VARCHAR(120) NOT NULL
        )
      `);

      await tx.query(
        `INSERT INTO ${quotedTable} (label) VALUES ($1)`,
        ['must-rollback'],
      );

      throw new Error('intentional PostgreSQL migration failure');
    },

    async down(tx) {
      await tx.query(`DROP TABLE IF EXISTS ${quotedTable}`);
    },
  };

  // 4. Verify failed migration rolls back DDL and DML.
  let migrationError;

  try {
    await runner.migrate([failingMigration]);
  } catch (error) {
    migrationError = error;
  }

  assert.equal(
    migrationError?.message,
    'intentional PostgreSQL migration failure',
  );

  assert.equal(await tableExists(table), false);
  assert.equal(await migrationRecordCount(), 0);

  console.log('✓ Failed migration rolled back CREATE TABLE');
  console.log('✓ Failed migration rolled back INSERT');
  console.log('✓ Failed migration was not recorded');

  // 5. Retry the same migration ID successfully.
  const successfulMigration = {
    id: migrationId,
    name: 'PostgreSQL successful migration retry',

    async up(tx) {
      await tx.query(`
        CREATE TABLE ${quotedTable} (
          id BIGSERIAL PRIMARY KEY,
          label VARCHAR(120) NOT NULL
        )
      `);

      await tx.query(
        `INSERT INTO ${quotedTable} (label) VALUES ($1)`,
        ['created-by-migration'],
      );
    },

    async down(tx) {
      await tx.query(`DROP TABLE IF EXISTS ${quotedTable}`);
    },
  };

  const applied = await runner.migrate([successfulMigration]);

  assert.deepEqual([...applied], [migrationId]);
  assert.equal(await tableExists(table), true);
  assert.equal(await migrationRecordCount(), 1);

  console.log('✓ Same migration ID successfully retried');

  // 6. Verify persisted data.
  const data = await db.query(
    `SELECT id, label FROM ${quotedTable}`,
  );

  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].label, 'created-by-migration');

  console.log('✓ Migration data persisted');

  // 7. Verify migration status.
  const status = await runner.status([successfulMigration]);

  assert.ok(status.applied.some(item => item.id === migrationId));
  assert.ok(!status.pending.includes(migrationId));

  console.log('✓ Migration status: APPLIED');

  // 8. Verify idempotency.
  const secondRun = await runner.migrate([successfulMigration]);

  assert.equal(secondRun.length, 0);

  console.log('✓ Migration was not executed twice');

  // 9. Rollback the migration.
  const rolledBack = await runner.rollbackLast([successfulMigration]);

  assert.equal(rolledBack, migrationId);
  assert.equal(await tableExists(table), false);
  assert.equal(await migrationRecordCount(), 0);

  console.log('✓ Migration ROLLBACK successful');

  // 10. Verify pending status.
  const pendingStatus = await runner.status([successfulMigration]);

  assert.ok(
    !pendingStatus.applied.some(item => item.id === migrationId),
  );

  assert.ok(pendingStatus.pending.includes(migrationId));

  console.log('✓ Migration status: PENDING after rollback');

  testCompleted = true;

  console.log('\nAXRNET PostgreSQL migration test PASSED.');
} catch (error) {
  console.error('\nAXRNET PostgreSQL migration test FAILED:');
  console.error(error instanceof Error ? error.stack : error);

  process.exitCode = 1;
} finally {
  try {
    // Clean only this test's unique objects.
    await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);

    if (
      trackingTableChecked &&
      await tableExists('axrnet_migrations')
    ) {
      await db.query(
        'DELETE FROM axrnet_migrations WHERE id = $1',
        [migrationId],
      );

      if (!migrationTableExisted) {
        const count = await db.query(
          'SELECT COUNT(*) AS total FROM axrnet_migrations',
        );

        if (Number(count.rows[0]?.total ?? 0) === 0) {
          await db.query('DROP TABLE IF EXISTS axrnet_migrations');

          console.log('✓ Temporary migration tracking table removed');
        }
      }
    }

    console.log('✓ Temporary migration table cleaned up');
  } catch (error) {
    console.error('Cleanup warning:', error.message);
    process.exitCode = 1;
  }

  await db.close();

  if (testCompleted) {
    console.log('✓ Test cleanup completed');
  }
}
