import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';

const envFile = new URL('../../.env.integration', import.meta.url);
if (existsSync(envFile) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envFile);
}

const postgresUrl = process.env.AXRNET_TEST_POSTGRES_URL;
const mysqlUrl = process.env.AXRNET_TEST_MYSQL_URL;

async function verifyRepositoryTransactionBinding(database, dialectName, table) {
  const { Repository } = await import('../../packages/orm/dist/index.js');
  const quotedTable = database.dialect.quoteIdentifier(table);
  await database.query(`CREATE TABLE ${quotedTable} (id INTEGER PRIMARY KEY, label VARCHAR(80) NOT NULL)`);
  let escapedRepository;

  try {
    await assert.rejects(database.transaction(async (tx) => {
      const repository = new Repository(tx, { table, primaryKey: 'id' });
      escapedRepository = repository;
      const created = await repository.create({ id: 1, label: `created-${dialectName}` });
      assert.equal(created.label, `created-${dialectName}`);
      assert.equal((await repository.findById(1))?.label, `created-${dialectName}`);
      throw new Error('intentional repository transaction rollback');
    }), /intentional repository transaction rollback/);

    await assert.rejects(
      escapedRepository.findById(1),
      (error) => error?.name === 'TransactionExecutorClosedError',
    );
    const remaining = await database.query(`SELECT id FROM ${quotedTable}`);
    assert.equal(remaining.rows.length, 0, 'repository insert must roll back with its enclosing transaction');
  } finally {
    await database.query(`DROP TABLE IF EXISTS ${quotedTable}`);
  }
}

async function verifyConcurrentTotpReplay(database, table) {
  const {
    DatabaseTotpReplayStore,
    generateTotpCode,
    generateTotpSecret,
    verifyTotpCodeOnce,
  } = await import('../../packages/auth/dist/index.js');
  const replayTable = `${table}_totp`;
  const store = new DatabaseTotpReplayStore(database, { table: replayTable, lockTimeoutSeconds: 30 });
  const credentialId = `totp-credential-${randomUUID()}`;
  const secret = generateTotpSecret();
  const currentStepAt = Math.floor(Date.now() / 30_000) * 30_000;
  const code = await generateTotpCode(secret, currentStepAt);
  try {
    const accepted = await Promise.all(Array.from({ length: 16 }, () =>
      verifyTotpCodeOnce(secret, credentialId, code, store, { at: currentStepAt, window: 0 }),
    ));
    assert.equal(accepted.filter(Boolean).length, 1, 'exactly one concurrent request may consume a TOTP code');
    assert.equal(
      await verifyTotpCodeOnce(secret, credentialId, code, store, { at: currentStepAt, window: 0 }),
      false,
      'the same TOTP time step must not be accepted twice',
    );

    const olderCode = await generateTotpCode(secret, currentStepAt - 30_000);
    assert.equal(
      await verifyTotpCodeOnce(secret, credentialId, olderCode, store, { at: currentStepAt, window: 1 }),
      false,
      'an older TOTP time step must not be accepted after a newer one',
    );

    const nextStepAt = currentStepAt + 30_000;
    const newerCode = await generateTotpCode(secret, nextStepAt);
    assert.equal(
      await verifyTotpCodeOnce(secret, credentialId, newerCode, store, { at: nextStepAt, window: 0 }),
      true,
      'a newer TOTP time step must be accepted',
    );
  } finally {
    await database.query(`DROP TABLE IF EXISTS ${database.dialect.quoteIdentifier(replayTable)}`);
  }
}

async function verifyConcurrentTokenIssuance(database, table) {
  const { DatabaseAccountTokenStore, AccountTokenManager } = await import('../../packages/auth/dist/index.js');
  const manager = new AccountTokenManager(
    new DatabaseAccountTokenStore(database, { table, lockTimeoutSeconds: 30 }),
    { ttlMs: 60_000 },
  );
  await verifyRepositoryTransactionBinding(database, database.dialect.name, `${table}_repo`);
  const subjectId = `concurrent-${randomUUID()}`;
  const purpose = 'email-verification';

  const issued = await Promise.all(Array.from({ length: 16 }, () => manager.issue(subjectId, purpose)));
  assert.equal(issued.length, 16);

  // The database lock must serialize all issuances so exactly one token remains valid.
  const consumed = await Promise.all(issued.map(({ token }) => manager.consume(token, purpose)));
  const valid = consumed.filter((value) => value === subjectId);
  assert.equal(valid.length, 1, 'exactly one concurrently issued token must remain valid');
  await verifyConcurrentTotpReplay(database, table);
}

test('PostgreSQL serializes concurrent account-token issuance and TOTP replay consumption', {
  skip: !postgresUrl && 'Set AXRNET_TEST_POSTGRES_URL to run PostgreSQL token concurrency tests',
}, async () => {
  const { Pool } = await import('pg');
  const { Database, PostgresAdapter } = await import('../../packages/database/dist/index.js');
  const pool = new Pool({ connectionString: postgresUrl, max: 8, connectionTimeoutMillis: 10_000 });
  const database = new Database(new PostgresAdapter(pool));
  const table = `axrnet_token_race_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

  try {
    await verifyConcurrentTokenIssuance(database, table);
  } finally {
    try { await database.query(`DROP TABLE IF EXISTS ${database.dialect.quoteIdentifier(table)}`); }
    finally { await database.close(); }
  }
});

test('MariaDB serializes concurrent account-token issuance and TOTP replay consumption', {
  skip: !mysqlUrl && 'Set AXRNET_TEST_MYSQL_URL to run MariaDB token concurrency tests',
}, async () => {
  const mysql = await import('mysql2/promise');
  const { Database } = await import('../../packages/database/dist/index.js');
  const { Mysql2Adapter } = await import('../../packages/database-mysql/dist/index.js');
  const url = new URL(mysqlUrl);
  const pool = mysql.createPool({
    host: url.hostname || '127.0.0.1',
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\/+/, '')),
    connectionLimit: 8,
    waitForConnections: true,
    queueLimit: 64,
    connectTimeout: 10_000,
  });
  const database = new Database(new Mysql2Adapter(pool));
  const table = `axrnet_token_race_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

  try {
    await verifyConcurrentTokenIssuance(database, table);
  } finally {
    try { await database.query(`DROP TABLE IF EXISTS ${database.dialect.quoteIdentifier(table)}`); }
    finally { await database.close(); }
  }
});
