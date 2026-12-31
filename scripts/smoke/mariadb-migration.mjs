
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

if (!connectionUrl) {
  console.error('AXRNET_TEST_MYSQL_URL is missing in .env.integration');
  process.exit(1);
}

const suffix = randomBytes(5).toString('hex');
const migrationId = `smoke_${suffix}`;
const table = `axrnet_migration_smoke_${suffix}`;
const quotedTable = `\`${table}\``;

const pool = mysql.createPool(connectionUrl);
const db = new Database(new Mysql2Adapter(pool));
const runner = new MigrationRunner(db);

let migrationTableExisted = false;
let migrationTableChecked = false;
let migrationTableMayExist = false;
let testTableMayExist = false;

async function tableExists(name) {
  const result = await db.query(
    `SELECT COUNT(*) AS count_value
     FROM information_schema.tables
     WHERE table_schema = DATABASE()
       AND table_name = $1`,
    [name]
  );

  return Number(result.rows[0]?.count_value ?? 0) > 0;
}

const migration = {
  id: migrationId,
  name: 'AXRNET real MariaDB migration smoke test',

  async up(tx) {
    await tx.query(`
      CREATE TABLE ${quotedTable} (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        label VARCHAR(120) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    testTableMayExist = true;

    await tx.query(
      `INSERT INTO ${quotedTable} (label) VALUES ($1)`,
      ['created-by-migration']
    );
  },

  async down(tx) {
    await tx.query(`DROP TABLE IF EXISTS ${quotedTable}`);
    testTableMayExist = false;
  },
};

try {
  // Verify database identity.
  const identity = await db.query(`
    SELECT VERSION() AS version,
           DATABASE() AS database_name,
           CURRENT_USER() AS connected_user
  `);

  const server = identity.rows[0];

  assert.equal(server?.database_name, 'axrnet_test');
  assert.match(String(server?.version), /MariaDB/i);
  assert.match(String(server?.connected_user), /^axrnet_user@/);

  console.log(`✓ Connected to ${server.version}`);
  console.log(`✓ Database: ${server.database_name}`);

  // Protect existing migration history.
  migrationTableExisted = await tableExists('axrnet_migrations');
  migrationTableChecked = true;

  if (migrationTableExisted) {
    const existing = await db.query(
      'SELECT COUNT(*) AS total FROM axrnet_migrations'
    );

    if (Number(existing.rows[0]?.total ?? 0) !== 0) {
      throw new Error(
        'axrnet_migrations already contains records. ' +
        'Test stopped to protect existing migration history.'
      );
    }
  }

  // 1. Apply migration.
  const firstRun = await runner.migrate([migration]);

  assert.deepEqual([...firstRun], [migrationId]);
  migrationTableMayExist = true;

  assert.equal(await tableExists(table), true);

  const inserted = await db.query(
    `SELECT id, label FROM ${quotedTable}`
  );

  assert.equal(inserted.rows.length, 1);
  assert.equal(inserted.rows[0].label, 'created-by-migration');

  console.log('✓ Migration UP: table created and data inserted');

  // 2. Verify migration is recorded.
  const status = await runner.status([migration]);

  assert.ok(status.applied.some(item => item.id === migrationId));
  assert.ok(!status.pending.includes(migrationId));

  console.log('✓ Migration status: APPLIED');

  // 3. Verify idempotency.
  const secondRun = await runner.migrate([migration]);

  assert.equal(secondRun.length, 0);

  console.log('✓ Idempotency: migration was not applied twice');

  // 4. Roll back the latest migration.
  const rolledBack = await runner.rollbackLast([migration]);

  assert.equal(rolledBack, migrationId);
  assert.equal(await tableExists(table), false);

  console.log('✓ Migration DOWN: table removed');

  // 5. Verify migration is pending again.
  const pendingStatus = await runner.status([migration]);

  assert.ok(!pendingStatus.applied.some(item => item.id === migrationId));
  assert.ok(pendingStatus.pending.includes(migrationId));

  console.log('✓ Migration status: PENDING after rollback');

  // 6. Apply it again.
  const reApplied = await runner.migrate([migration]);

  assert.deepEqual([...reApplied], [migrationId]);
  assert.equal(await tableExists(table), true);

  console.log('✓ Migration can be applied again');

  // 7. Final rollback and cleanup verification.
  const finalRollback = await runner.rollbackLast([migration]);

  assert.equal(finalRollback, migrationId);
  assert.equal(await tableExists(table), false);

  console.log('✓ Final rollback successful');

  console.log('\nAXRNET migration integration test PASSED.');
} catch (error) {
  console.error('\nAXRNET migration integration test FAILED:');
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
} finally {
  // Remove only objects created by this test.
  try {
    if (testTableMayExist) {
      await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);
      console.log('✓ Temporary migration table cleaned up');
    }

    if (migrationTableChecked) {
      const trackingExists = await tableExists('axrnet_migrations');

      if (trackingExists) {
        await db.query(
          'DELETE FROM axrnet_migrations WHERE id = $1',
          [migrationId]
        );

        if (!migrationTableExisted) {
          await db.query('DROP TABLE IF EXISTS axrnet_migrations');
          console.log('✓ Temporary migration tracking table removed');
        }
      }
    }
  } catch (error) {
    console.error(
      'Cleanup warning:',
      error instanceof Error ? error.message : error
    );
    process.exitCode = 1;
  }

  await db.close();
}
