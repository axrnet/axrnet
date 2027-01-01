import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createMysqlTestPoolConfig } from './mysql-test-config.mjs';

const integrationEnvFile = new URL('../../.env.integration', import.meta.url);
if (existsSync(integrationEnvFile) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(integrationEnvFile);
}

const postgresUrl = process.env.AXRNET_TEST_POSTGRES_URL;
const mysqlUrl = process.env.AXRNET_TEST_MYSQL_URL;
const redisUrl = process.env.AXRNET_TEST_REDIS_URL;
const smtpUrl = process.env.AXRNET_TEST_SMTP_URL;

async function exerciseSqlDatabase(database, dialectName) {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const sessionsTable = `axrnet_it_sessions_${suffix}`;
  const tokensTable = `axrnet_it_tokens_${suffix}`;
  const jobsTable = `axrnet_it_jobs_${suffix}`;
  const { DatabaseSessionStore, SessionManager, DatabaseAccountTokenStore, AccountTokenManager } = await import('../../packages/auth/dist/index.js');
  const { Queue, SqlQueueBackend } = await import('../../packages/queue/dist/index.js');

  try {
    const sessionManager = new SessionManager(new DatabaseSessionStore(database, { table: sessionsTable }), { secure: false, ttlMs: 60_000 });
    const created = await sessionManager.create({ id: `integration-${suffix}`, roles: ['tester'] });
    assert.equal((await sessionManager.resolve(created.token))?.principal.id, `integration-${suffix}`);
    await sessionManager.destroy(created.token);
    assert.equal(await sessionManager.resolve(created.token), undefined);

    const tokenManager = new AccountTokenManager(new DatabaseAccountTokenStore(database, { table: tokensTable }), { ttlMs: 60_000 });
    const issued = await tokenManager.issue(`integration-${suffix}`, 'email-verification');
    assert.equal(await tokenManager.consume(issued.token, 'email-verification'), `integration-${suffix}`);
    assert.equal(await tokenManager.consume(issued.token, 'email-verification'), undefined);

    const queue = new Queue(new SqlQueueBackend(database, { table: jobsTable, leaseMs: 10_000 }), { leaseHeartbeatMs: 1_000 });
    await queue.dispatch('integration.job', { dialect: dialectName });
    let handled;
    assert.equal(await queue.workOnce({ 'integration.job': async (payload) => { handled = payload; } }), true);
    assert.deepEqual(handled, { dialect: dialectName });

    await database.query(`DROP TABLE ${database.dialect.quoteIdentifier(jobsTable)}`);
    await database.query(`DROP TABLE ${database.dialect.quoteIdentifier(tokensTable)}`);
    await database.query(`DROP TABLE ${database.dialect.quoteIdentifier(sessionsTable)}`);
  } catch (error) {
    // Clean up only tables that the adapters may have created. Preserve the original error.
    await Promise.allSettled([jobsTable, tokensTable, sessionsTable].map((table) => database.query(`DROP TABLE IF EXISTS ${database.dialect.quoteIdentifier(table)}`)));
    throw error;
  }
}

test('live PostgreSQL sessions, one-time account tokens and SQL queue', { skip: !postgresUrl && 'Set AXRNET_TEST_POSTGRES_URL to run PostgreSQL integration tests' }, async () => {
  const { Pool } = await import('pg');
  const { Database, PostgresAdapter } = await import('../../packages/database/dist/index.js');
  const pool = new Pool({ connectionString: postgresUrl, max: 4 });
  const database = new Database(new PostgresAdapter(pool));
  try {
    const result = await database.query('SELECT 1 AS value');
    assert.equal(Number(result.rows[0]?.value), 1);
    await exerciseSqlDatabase(database, 'postgres');
  } finally { await database.close(); }
});

test('live MySQL sessions, one-time account tokens and SQL queue', { skip: !mysqlUrl && 'Set AXRNET_TEST_MYSQL_URL to run MySQL integration tests' }, async () => {
  const mysql = await import('mysql2/promise');
  const { Database } = await import('../../packages/database/dist/index.js');
  const { Mysql2Adapter } = await import('../../packages/database-mysql/dist/index.js');
  const pool = mysql.createPool(createMysqlTestPoolConfig(mysqlUrl, 4));
  const database = new Database(new Mysql2Adapter(pool));
  try {
    const result = await database.query('SELECT 1 AS value');
    assert.equal(Number(result.rows[0]?.value), 1);
    await exerciseSqlDatabase(database, 'mysql');
  } finally { await database.close(); }
});

test('live Redis cache and cross-process Pub/Sub round trip', { skip: !redisUrl && 'Set AXRNET_TEST_REDIS_URL to run Redis integration tests' }, async () => {
  const { createClient } = await import('redis');
  const { RedisCache } = await import('../../packages/cache/dist/index.js');
  const { RedisPubSubRealtimeAdapter } = await import('../../packages/realtime/dist/index.js');
  const publisher = createClient({ url: redisUrl });
  const subscriber = publisher.duplicate();
  await Promise.all([publisher.connect(), subscriber.connect()]);
  const prefix = `axrnet:integration:${randomUUID()}:`;
  const cache = new RedisCache(publisher, { prefix });
  const realtime = new RedisPubSubRealtimeAdapter(publisher, subscriber, prefix);
  try {
    await cache.set('health', { ok: true }, 10_000);
    assert.deepEqual(await cache.get('health'), { ok: true });
    let resolveMessage;
    const messagePromise = new Promise((resolve) => { resolveMessage = resolve; });
    const unsubscribe = await realtime.subscribe('smoke', (message) => resolveMessage(message));
    await realtime.publish('smoke', 'ready', { id: 7 });
    const received = await Promise.race([messagePromise, new Promise((_, reject) => setTimeout(() => reject(new Error('Redis Pub/Sub timed out')), 3_000))]);
    assert.equal(received.event, 'ready');
    assert.deepEqual(received.payload, { id: 7 });
    await unsubscribe();
    await cache.clear();
    assert.equal(await cache.get('health'), undefined);
  } finally {
    await realtime.close();
    await Promise.all([publisher.quit(), subscriber.quit()]);
  }
});

test('live SMTP transport can deliver to a local Mailpit/MailHog endpoint', { skip: !smtpUrl && 'Set AXRNET_TEST_SMTP_URL to run SMTP integration tests' }, async () => {
  const nodemailerModule = await import('nodemailer');
  const nodemailer = nodemailerModule.default ?? nodemailerModule;
  const { NodemailerTransport, Mailer } = await import('../../packages/mail/dist/index.js');
  const transporter = nodemailer.createTransport(smtpUrl);
  const mailer = new Mailer(new NodemailerTransport(transporter));
  const result = await mailer.send({
    from: { name: 'AXRNET integration', email: 'axrnet@example.test' },
    to: { email: 'tester@example.test' },
    subject: `AXRNET integration ${randomUUID()}`,
    text: 'SMTP delivery test from AXRNET integration suite.',
  });
  assert.ok(result);
  transporter.close();
});
