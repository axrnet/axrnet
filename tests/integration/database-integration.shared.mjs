import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  Database,
  MigrationRunner,
  query,
} from '../../packages/database/dist/index.js';

export function loadIntegrationEnv() {
  const envFile = resolve(process.cwd(), '.env.integration');
  if (existsSync(envFile) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envFile);
  }
}

function delay(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolveValue) => {
    resolvePromise = resolveValue;
  });
  return { promise, resolve: resolvePromise };
}

function stableLockId(value) {
  let hash = 0x4158524e;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return hash | 0;
}

function mysqlPoolConfig(connectionString, maxConnections) {
  const url = new URL(connectionString);
  if (url.protocol !== 'mysql:') {
    throw new Error('AXRNET_TEST_MYSQL_URL must use the mysql:// scheme.');
  }

  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  if (!database) {
    throw new Error('AXRNET_TEST_MYSQL_URL must include a database name.');
  }

  return {
    host: url.hostname || '127.0.0.1',
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    connectionLimit: maxConnections,
    maxIdle: maxConnections,
    waitForConnections: true,
    queueLimit: 100,
    charset: 'utf8mb4',
    connectTimeout: 10000,
  };
}

async function tableExists(db, dialectName, tableName) {
  if (dialectName === 'mysql') {
    const result = await db.query(
      `SELECT COUNT(*) AS total
         FROM information_schema.tables
        WHERE table_schema = DATABASE() AND table_name = $1`,
      [tableName],
    );
    return Number(result.rows[0]?.total ?? 0) > 0;
  }

  const result = await db.query(
    'SELECT to_regclass($1) IS NOT NULL AS exists',
    [`public.${tableName}`],
  );
  return result.rows[0]?.exists === true;
}

async function countMigrationRows(db, dialectName, migrationId) {
  if (!(await tableExists(db, dialectName, 'axrnet_migrations'))) {
    return 0;
  }

  const result = await db.query(
    'SELECT COUNT(*) AS total FROM axrnet_migrations WHERE id = $1',
    [migrationId],
  );
  return Number(result.rows[0]?.total ?? 0);
}

async function readMigrationHistoryCount(db, dialectName) {
  if (!(await tableExists(db, dialectName, 'axrnet_migrations'))) {
    return 0;
  }

  const result = await db.query(
    'SELECT COUNT(*) AS total FROM axrnet_migrations',
  );
  return Number(result.rows[0]?.total ?? 0);
}

async function runOrmChecks({ db, suffix, dialectName, createTable, quote }) {
  const { Repository } = await import('../../packages/orm/dist/index.js');
  const usersTable = `axrnet_it_users_${suffix}`;
  const postsTable = `axrnet_it_posts_${suffix}`;
  const profilesTable = `axrnet_it_profiles_${suffix}`;
  const tagsTable = `axrnet_it_tags_${suffix}`;
  const pivotTable = `axrnet_it_post_tags_${suffix}`;
  const createdTables = [];

  const hooks = { created: [], updated: 0, deleted: [] };

  try {
    await db.query(createTable(usersTable, `
      id ${dialectName === 'mysql' ? 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT' : 'BIGSERIAL'} PRIMARY KEY,
      name VARCHAR(120) NOT NULL
    `));
    createdTables.push(usersTable);

    await db.query(createTable(postsTable, `
      id ${dialectName === 'mysql' ? 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT' : 'BIGSERIAL'} PRIMARY KEY,
      user_id ${dialectName === 'mysql' ? 'BIGINT UNSIGNED' : 'BIGINT'} NOT NULL,
      title VARCHAR(180) NOT NULL,
      CONSTRAINT ${quote(`${postsTable}_user_fk`)} FOREIGN KEY (user_id) REFERENCES ${quote(usersTable)}(id)
    `));
    createdTables.push(postsTable);

    await db.query(createTable(profilesTable, `
      id ${dialectName === 'mysql' ? 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT' : 'BIGSERIAL'} PRIMARY KEY,
      user_id ${dialectName === 'mysql' ? 'BIGINT UNSIGNED' : 'BIGINT'} NOT NULL,
      bio VARCHAR(255) NOT NULL,
      CONSTRAINT ${quote(`${profilesTable}_user_fk`)} FOREIGN KEY (user_id) REFERENCES ${quote(usersTable)}(id)
    `));
    createdTables.push(profilesTable);

    await db.query(createTable(tagsTable, `
      id ${dialectName === 'mysql' ? 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT' : 'BIGSERIAL'} PRIMARY KEY,
      name VARCHAR(100) NOT NULL
    `));
    createdTables.push(tagsTable);

    await db.query(createTable(pivotTable, `
      post_id ${dialectName === 'mysql' ? 'BIGINT UNSIGNED' : 'BIGINT'} NOT NULL,
      tag_id ${dialectName === 'mysql' ? 'BIGINT UNSIGNED' : 'BIGINT'} NOT NULL,
      PRIMARY KEY (post_id, tag_id),
      CONSTRAINT ${quote(`${pivotTable}_post_fk`)} FOREIGN KEY (post_id) REFERENCES ${quote(postsTable)}(id),
      CONSTRAINT ${quote(`${pivotTable}_tag_fk`)} FOREIGN KEY (tag_id) REFERENCES ${quote(tagsTable)}(id)
    `));
    createdTables.push(pivotTable);

    const users = new Repository(db, {
      table: usersTable,
      primaryKey: 'id',
      hooks: {
        beforeCreate(values) {
          return { ...values, name: values.name.trim() };
        },
        afterCreate(record) {
          hooks.created.push(String(record.id));
        },
        beforeUpdate(_id, values) {
          return { ...values, name: values.name.trim() };
        },
        afterUpdate() {
          hooks.updated += 1;
        },
        beforeDelete(_id, existing) {
          assert.ok(existing);
        },
        afterDelete(record) {
          hooks.deleted.push(record.name);
        },
      },
      relations: {
        posts: {
          kind: 'hasMany',
          model: { table: postsTable, primaryKey: 'id' },
          localKey: 'id',
          foreignKey: 'user_id',
        },
        profile: {
          kind: 'hasOne',
          model: { table: profilesTable, primaryKey: 'id' },
          localKey: 'id',
          foreignKey: 'user_id',
        },
      },
    });

    const posts = new Repository(db, {
      table: postsTable,
      primaryKey: 'id',
      relations: {
        author: {
          kind: 'belongsTo',
          model: { table: usersTable, primaryKey: 'id' },
          localKey: 'user_id',
          foreignKey: 'id',
        },
        tags: {
          kind: 'belongsToMany',
          model: { table: tagsTable, primaryKey: 'id' },
          localKey: 'id',
          foreignKey: 'id',
          pivotTable,
          localPivotKey: 'post_id',
          foreignPivotKey: 'tag_id',
        },
      },
    });

    const profiles = new Repository(db, {
      table: profilesTable,
      primaryKey: 'id',
    });

    const tags = new Repository(db, {
      table: tagsTable,
      primaryKey: 'id',
    });

    const alice = await users.create({ name: ' Alice ' });
    const bob = await users.create({ name: ' Bob ' });
    assert.ok(alice.id !== undefined && alice.id !== null);
    assert.equal(alice.name, 'Alice');
    assert.equal(bob.name, 'Bob');
    assert.equal(hooks.created.length, 2);

    const post1 = await posts.create({ user_id: alice.id, title: 'First post' });
    const post2 = await posts.create({ user_id: alice.id, title: 'Second post' });
    await profiles.create({ user_id: alice.id, bio: 'AXRNET integration profile' });
    const tag1 = await tags.create({ name: 'TypeScript' });
    const tag2 = await tags.create({ name: dialectName === 'mysql' ? 'MariaDB' : 'PostgreSQL' });

    await db.query(
      `INSERT INTO ${quote(pivotTable)} (post_id, tag_id) VALUES ($1, $2)`,
      [post1.id, tag1.id],
    );
    await db.query(
      `INSERT INTO ${quote(pivotTable)} (post_id, tag_id) VALUES ($1, $2)`,
      [post1.id, tag2.id],
    );

    const builderResult = await query
      .selectFrom(usersTable, db.dialect)
      .where('name', 'Alice')
      .execute(db);
    assert.equal(builderResult.rows.length, 1);
    assert.equal(String(builderResult.rows[0].id), String(alice.id));

    const limitedPosts = await query
      .selectFrom(postsTable, db.dialect)
      .where('user_id', alice.id)
      .whereIn('id', [post1.id, post2.id])
      .orderBy('id', 'DESC')
      .limit(1)
      .execute(db);
    assert.equal(limitedPosts.rows.length, 1);
    assert.equal(String(limitedPosts.rows[0].id), String(post2.id));

    const postRelations = await posts.findManyWithRelations(
      { id: post1.id },
      ['author', 'tags'],
    );
    assert.equal(postRelations.length, 1);
    assert.equal(String(postRelations[0].author.id), String(alice.id));
    assert.equal(postRelations[0].tags.length, 2);

    const userRelations = await users.findManyWithRelations(
      { id: alice.id },
      ['posts', 'profile'],
    );
    assert.equal(userRelations.length, 1);
    assert.equal(userRelations[0].posts.length, 2);
    assert.equal(userRelations[0].profile.bio, 'AXRNET integration profile');

    const updatedPost = await posts.updateById(post2.id, {
      title: 'Updated second post',
    });
    assert.equal(updatedPost.title, 'Updated second post');

    const updatedBob = await users.updateById(bob.id, {
      name: ' Bob Updated ',
    });
    assert.equal(updatedBob.name, 'Bob Updated');
    assert.equal(hooks.updated, 1);

    const deletedBob = await users.deleteById(bob.id);
    assert.equal(deletedBob.name, 'Bob Updated');
    assert.deepEqual(hooks.deleted, ['Bob Updated']);

    const persisted = await users.findById(alice.id);
    assert.equal(persisted.name, 'Alice');

    return {
      usersTable,
      postsTable,
      profilesTable,
      tagsTable,
      pivotTable,
      createdTables,
    };
  } catch (error) {
    for (const tableName of createdTables.reverse()) {
      try {
        await db.query(`DROP TABLE IF EXISTS ${quote(tableName)}`);
      } catch {
        // Preserve the original integration-test failure.
      }
    }
    throw error;
  }
}

async function runMigrationChecks({
  db,
  pool,
  dialectName,
  suffix,
  createTable,
  quote,
  migrationHistoryInitiallyExisted,
}) {
  const migrationId = `zz_axrnet_it_${suffix}`;
  const dataTable = `axrnet_it_migration_data_${suffix}`;
  const ddlTable = `axrnet_it_migration_ddl_${suffix}`;
  const quotedDataTable = quote(dataTable);
  const quotedDdlTable = quote(ddlTable);
  let dataTableCreated = false;

  const runnerLockName = `axrnet:it:${suffix}`;
  const runner = new MigrationRunner(db, {
    lockName: runnerLockName,
    lockTimeoutSeconds: 5,
  });

  const createdMigrationIds = new Set([migrationId]);

  try {
    await db.query(createTable(dataTable, `
      id VARCHAR(100) PRIMARY KEY,
      label VARCHAR(120) NOT NULL
    `));
    dataTableCreated = true;

    const failingMigration = {
      id: migrationId,
      name: 'AXRNET integration failure recovery',
      async up(tx) {
        if (dialectName === 'postgres') {
          await tx.query(createTable(ddlTable, `id BIGINT PRIMARY KEY`));
        }
        await tx.query(
          `INSERT INTO ${quotedDataTable} (id, label) VALUES ($1, $2)`,
          [migrationId, 'must roll back'],
        );
        throw new Error('intentional integration migration failure');
      },
      async down(tx) {
        await tx.query(
          `DELETE FROM ${quotedDataTable} WHERE id = $1`,
          [migrationId],
        );
        if (dialectName === 'postgres') {
          await tx.query(`DROP TABLE IF EXISTS ${quotedDdlTable}`);
        }
      },
    };

    let migrationError;
    try {
      await runner.migrate([failingMigration]);
    } catch (error) {
      migrationError = error;
    }

    assert.equal(
      migrationError?.message,
      'intentional integration migration failure',
    );

    const afterFailure = await db.query(
      `SELECT COUNT(*) AS total FROM ${quotedDataTable} WHERE id = $1`,
      [migrationId],
    );
    assert.equal(Number(afterFailure.rows[0]?.total ?? 0), 0);
    assert.equal(await countMigrationRows(db, dialectName, migrationId), 0);

    if (dialectName === 'postgres') {
      assert.equal(await tableExists(db, dialectName, ddlTable), false);
    }

    const successfulMigration = {
      id: migrationId,
      name: 'AXRNET integration migration retry',
      async up(tx) {
        await tx.query(
          `INSERT INTO ${quotedDataTable} (id, label) VALUES ($1, $2)`,
          [migrationId, 'created by migration'],
        );
      },
      async down(tx) {
        await tx.query(
          `DELETE FROM ${quotedDataTable} WHERE id = $1`,
          [migrationId],
        );
      },
    };

    const applied = await runner.migrate([successfulMigration]);
    createdMigrationIds.add(migrationId);
    assert.deepEqual([...applied], [migrationId]);
    assert.equal(await countMigrationRows(db, dialectName, migrationId), 1);

    const status = await runner.status([successfulMigration]);
    assert.ok(status.applied.some((item) => item.id === migrationId));
    assert.ok(!status.pending.includes(migrationId));

    const secondRun = await runner.migrate([successfulMigration]);
    assert.equal(secondRun.length, 0);

    const rolledBack = await runner.rollbackLast([successfulMigration]);
    assert.equal(rolledBack, migrationId);
    assert.equal(await countMigrationRows(db, dialectName, migrationId), 0);

    const afterRollback = await db.query(
      `SELECT COUNT(*) AS total FROM ${quotedDataTable} WHERE id = $1`,
      [migrationId],
    );
    assert.equal(Number(afterRollback.rows[0]?.total ?? 0), 0);

    const pending = await runner.status([successfulMigration]);
    assert.ok(pending.pending.includes(migrationId));
    assert.ok(!pending.applied.some((item) => item.id === migrationId));

    // Verify concurrent MigrationRunner instances serialize the same migration.
    const concurrentId = `zz_axrnet_lock_${suffix}`;
    createdMigrationIds.add(concurrentId);
    const concurrentRunnerA = new MigrationRunner(db, {
      lockName: runnerLockName,
      lockTimeoutSeconds: 5,
    });
    const concurrentRunnerB = new MigrationRunner(db, {
      lockName: runnerLockName,
      lockTimeoutSeconds: 5,
    });

    const enteredUp = deferred();
    const releaseUp = deferred();
    let upExecutions = 0;
    let secondFinished = false;
    let secondTask;

    const concurrentMigration = {
      id: concurrentId,
      name: 'AXRNET concurrent migration integration test',
      async up(tx) {
        upExecutions += 1;
        if (upExecutions === 1) {
          enteredUp.resolve();
          await releaseUp.promise;
        }
        await tx.query(
          `INSERT INTO ${quotedDataTable} (id, label) VALUES ($1, $2)`,
          [concurrentId, 'concurrent migration'],
        );
      },
      async down(tx) {
        await tx.query(
          `DELETE FROM ${quotedDataTable} WHERE id = $1`,
          [concurrentId],
        );
      },
    };

    const firstTask = concurrentRunnerA.migrate([concurrentMigration]).then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );

    try {
      await Promise.race([
        enteredUp.promise,
        delay(10000).then(() => {
          throw new Error('First concurrent migration did not enter up().');
        }),
      ]);

      secondTask = concurrentRunnerB.migrate([concurrentMigration]).then(
        (value) => {
          secondFinished = true;
          return { ok: true, value };
        },
        (error) => {
          secondFinished = true;
          return { ok: false, error };
        },
      );

      await delay(250);
      assert.equal(upExecutions, 1);
      assert.equal(secondFinished, false);

      releaseUp.resolve();
      const [first, second] = await Promise.all([firstTask, secondTask]);
      assert.equal(first.ok, true, first.error?.stack);
      assert.equal(second.ok, true, second.error?.stack);
      assert.deepEqual([...first.value], [concurrentId]);
      assert.deepEqual([...second.value], []);
      assert.equal(upExecutions, 1);

      createdMigrationIds.add(concurrentId);
      const concurrentRollback = await concurrentRunnerA.rollbackLast([
        concurrentMigration,
      ]);
      assert.equal(concurrentRollback, concurrentId);
    } finally {
      releaseUp.resolve();
      // Ensure the first runner cannot remain blocked if an assertion fails.
      await firstTask;
      if (secondTask) await secondTask;
    }

    // Verify lock timeout while a separate connection owns the advisory lock.
    const timeoutLockName = `axrnet:timeout:${suffix}`;
    const timeoutRunner = new MigrationRunner(db, {
      lockName: timeoutLockName,
      lockTimeoutSeconds: 1,
    });
    const timeoutMigration = {
      id: `zz_axrnet_timeout_${suffix}`,
      name: 'AXRNET migration lock timeout test',
      async up() {
        throw new Error('Timed-out migration must never enter up().');
      },
    };

    let lockConnection;
    let lockHeld = false;
    let timeoutResult;
    const timeoutStartedAt = Date.now();

    try {
      if (dialectName === 'mysql') {
        lockConnection = await pool.getConnection();
        const [rows] = await lockConnection.query(
          'SELECT GET_LOCK(?, 0) AS acquired',
          [timeoutLockName],
        );
        assert.equal(Number(rows[0]?.acquired), 1);
        lockHeld = true;
      } else {
        lockConnection = await pool.connect();
        await lockConnection.query('BEGIN');
        await lockConnection.query(
          'SELECT pg_advisory_xact_lock($1)',
          [stableLockId(timeoutLockName)],
        );
        lockHeld = true;
      }

      try {
        await timeoutRunner.migrate([timeoutMigration]);
      } catch (error) {
        timeoutResult = error;
      }

      const elapsed = Date.now() - timeoutStartedAt;
      assert.ok(timeoutResult instanceof Error, 'Expected migration lock timeout.');
      assert.ok(
        elapsed >= 700 && elapsed < 3500,
        `Expected about one second of lock wait; observed ${elapsed}ms.`,
      );
    } finally {
      if (lockHeld && lockConnection) {
        if (dialectName === 'mysql') {
          await lockConnection.query(
            'SELECT RELEASE_LOCK(?) AS released',
            [timeoutLockName],
          );
        } else {
          await lockConnection.query('ROLLBACK');
        }
        lockHeld = false;
      }
      if (lockConnection) {
        if (dialectName === 'mysql') lockConnection.release();
        else lockConnection.release();
      }
    }

  } finally {
    if (dataTableCreated) {
      try {
        await db.query(`DROP TABLE IF EXISTS ${quotedDataTable}`);
      } catch {
        // Cleanup best-effort; caller receives the primary test failure.
      }
    }
    if (dialectName === 'postgres') {
      try {
        await db.query(`DROP TABLE IF EXISTS ${quotedDdlTable}`);
      } catch {
        // The DDL table is expected to be absent after transactional rollback.
      }
    }

    if (await tableExists(db, dialectName, 'axrnet_migrations')) {
      for (const id of createdMigrationIds) {
        await db.query(
          'DELETE FROM axrnet_migrations WHERE id = $1',
          [id],
        );
      }

      if (!migrationHistoryInitiallyExisted) {
        const remaining = await readMigrationHistoryCount(db, dialectName);
        if (remaining === 0) {
          await db.query('DROP TABLE IF EXISTS axrnet_migrations');
        }
      }
    }
  }
}

export async function runDatabaseIntegration({
  t,
  dialectName,
  connectionString,
}) {
  const suffix = randomBytes(5).toString('hex');
  const maxConnections = 5;
  let pool;
  let db;
  const ormTables = [];
  let migrationHistoryInitiallyExisted = false;

  try {
    if (dialectName === 'mysql') {
      const mysql = await import('mysql2/promise');
      const { Mysql2Adapter } = await import('../../packages/database-mysql/dist/index.js');
      pool = mysql.createPool(mysqlPoolConfig(connectionString, maxConnections));
      db = new Database(new Mysql2Adapter(pool));
    } else {
      const pg = await import('pg');
      pool = new pg.Pool({
        connectionString,
        max: maxConnections,
        idleTimeoutMillis: 10000,
        connectionTimeoutMillis: 10000,
      });
      const { PostgresAdapter } = await import('../../packages/database/dist/index.js');
      db = new Database(new PostgresAdapter(pool));
    }


const identitySql = dialectName === 'mysql'
  ? `SELECT VERSION() AS version,
            DATABASE() AS database_name,
            CURRENT_USER() AS connected_user`
  : `SELECT version() AS version,
            current_database() AS database_name,
            current_user AS connected_user`;

const identity = await db.query(identitySql);
const server = identity.rows[0];

assert.equal(server?.database_name, 'axrnet_test');

if (dialectName === 'mysql') {
  assert.match(
    String(server?.connected_user),
    /^axrnet_user@/i,
  );
} else {
  assert.equal(server?.connected_user, 'axrnet_user');
}

assert.match(
  String(server?.version),
  dialectName === 'mysql' ? /MariaDB/i : /PostgreSQL/i,
);

    t.diagnostic(`Connected to ${server.version}`);

    const quote = (name) => db.dialect.quoteIdentifier(name);
    const createTable = (name, definition) =>
      `CREATE TABLE ${quote(name)} (${definition})${dialectName === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : ''}`;

    const historyExists = await tableExists(db, dialectName, 'axrnet_migrations');
    migrationHistoryInitiallyExisted = historyExists;
    const historyCount = await readMigrationHistoryCount(db, dialectName);
    const migrationSafe = historyCount === 0;

    if (!migrationSafe) {
      t.diagnostic(
        'Migration/lock checks skipped: axrnet_migrations contains existing records; history was preserved.',
      );
    }

    const ormResult = await runOrmChecks({
      db,
      suffix,
      dialectName,
      createTable,
      quote,
    });
    ormTables.push(...ormResult.createdTables);
    t.diagnostic('Repository CRUD, hooks, Query Builder and four relation types passed.');

    if (migrationSafe) {
      await runMigrationChecks({
        db,
        pool,
        dialectName,
        suffix,
        createTable,
        quote,
        migrationHistoryInitiallyExisted,
      });
      t.diagnostic('Migration recovery, idempotency, rollback, concurrent locking and lock timeout passed.');
    }

    // Run a final independent pool/transaction pressure check even when an
    // existing migration history causes migration-only checks to be skipped.
    const loadTable = `axrnet_it_final_load_${suffix}`;
    await db.query(createTable(loadTable, `id INTEGER PRIMARY KEY, total BIGINT NOT NULL`));
    try {
      await db.query(
        `INSERT INTO ${quote(loadTable)} (id, total) VALUES ($1, $2)`,
        [1, 0],
      );

      let active = 0;
      let maximum = 0;
      await Promise.all(Array.from({ length: 30 }, async () => {
        await db.transaction(async (tx) => {
          active += 1;
          maximum = Math.max(maximum, active);
          try {
            await tx.query(
              `UPDATE ${quote(loadTable)} SET total = total + 1 WHERE id = $1`,
              [1],
            );
            await delay(15);
          } finally {
            active -= 1;
          }
        });
      }));

      assert.ok(maximum > 1 && maximum <= maxConnections);
      const count = await db.query(
        `SELECT total FROM ${quote(loadTable)} WHERE id = $1`,
        [1],
      );
      assert.equal(Number(count.rows[0]?.total), 30);

      let rollbackError;
      try {
        await db.transaction(async (tx) => {
          await tx.query(
            `UPDATE ${quote(loadTable)} SET total = total + 1000 WHERE id = $1`,
            [1],
          );
          throw new Error('intentional integration load rollback');
        });
      } catch (error) {
        rollbackError = error;
      }
      assert.equal(rollbackError?.message, 'intentional integration load rollback');

      const afterRollback = await db.query(
        `SELECT total FROM ${quote(loadTable)} WHERE id = $1`,
        [1],
      );
      assert.equal(Number(afterRollback.rows[0]?.total), 30);

      const reads = await Promise.all(Array.from({ length: 24 }, () =>
        db.query(`SELECT total FROM ${quote(loadTable)} WHERE id = $1`, [1]),
      ));
      assert.equal(reads.length, 24);
      for (const read of reads) assert.equal(Number(read.rows[0]?.total), 30);

      let sqlError;
      try {
        await db.query(`SELECT * FROM ${quote(`axrnet_it_missing_${suffix}`)}`);
      } catch (error) {
        sqlError = error;
      }
      assert.equal(
        sqlError?.code,
        dialectName === 'mysql' ? 'ER_NO_SUCH_TABLE' : '42P01',
        'Expected a missing-table SQL error.',
      );

      const ping = await db.query('SELECT 1 AS ok');
      assert.equal(Number(ping.rows[0]?.ok), 1);

      t.diagnostic(`30 concurrent transactions, max active ${maximum}/${maxConnections}, rollback, 24 concurrent reads and SQL-error recovery passed.`);
    } finally {
      await db.query(`DROP TABLE IF EXISTS ${quote(loadTable)}`);
    }

    t.diagnostic('Provider integration suite completed successfully.');
  } finally {
    if (db) {
      for (const tableName of ormTables.reverse()) {
        try {
          await db.query(`DROP TABLE IF EXISTS ${db.dialect.quoteIdentifier(tableName)}`);
        } catch {
          // Best-effort cleanup; do not mask the primary failure.
        }
      }
      await db.close();
    } else if (pool) {
      await pool.end();
    }
  }
}
