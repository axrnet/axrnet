import test from 'node:test';
import assert from 'node:assert/strict';
import { Database, query, MigrationRunner } from '../packages/database/dist/index.js';
import { Mysql2Adapter, compileMysqlPlaceholders, compileMysqlQuery } from '../packages/database-mysql/dist/index.js';

class FakeMysqlConnection {
  calls = [];
  state = [];
  async query(sql, values = []) {
    this.calls.push({ sql, values });
    if (sql.startsWith('SELECT GET_LOCK')) return [[{ acquired: 1 }], []];
    if (sql.startsWith('SELECT')) return [this.state, []];
    if (sql.startsWith('INSERT')) return [{ affectedRows: 1, insertId: 42 }, []];
    if (sql.startsWith('UPDATE') || sql.startsWith('DELETE')) return [{ affectedRows: 1, changedRows: 1 }, []];
    return [{ affectedRows: 0 }, []];
  }
  async beginTransaction() { this.calls.push({ sql: 'BEGIN' }); }
  async commit() { this.calls.push({ sql: 'COMMIT' }); }
  async rollback() { this.calls.push({ sql: 'ROLLBACK' }); }
  release() { this.calls.push({ sql: 'RELEASE' }); }
}
class FakeMysqlPool extends FakeMysqlConnection {
  connection = new FakeMysqlConnection();
  async getConnection() { return this.connection; }
  async end() { this.calls.push({ sql: 'END' }); }
}

test('mysql adapter translates positional placeholders and rejects missing parameters', () => {
  assert.equal(compileMysqlPlaceholders('SELECT * FROM users WHERE id = $1 AND status = $2', [1, 'active']), 'SELECT * FROM users WHERE id = ? AND status = ?');
  assert.deepEqual(compileMysqlQuery("SELECT '$1' AS literal, id FROM users WHERE id = $1 OR parent_id = $1 /* $2 */", [7]), { text: "SELECT '$1' AS literal, id FROM users WHERE id = ? OR parent_id = ? /* $2 */", values: [7, 7] });
  assert.throws(() => compileMysqlPlaceholders('SELECT * FROM users WHERE id = $2', [1]), /no matching parameter/);
  assert.throws(() => compileMysqlPlaceholders('SELECT * FROM users WHERE id = $1', [1, 2]), /parameter count mismatch|not referenced/);
});

test('mysql query builder uses backticks, question marks and omits RETURNING', async () => {
  const pool = new FakeMysqlPool();
  const db = new Database(new Mysql2Adapter(pool));
  const built = query.selectFrom('users').select('id', 'email').where('status', 'active').orderBy('id', 'DESC').limit(10).toSQL(db.dialect);
  assert.equal(built.text, 'SELECT `id`, `email` FROM `users` WHERE `status` = ? ORDER BY `id` DESC LIMIT 10');
  assert.deepEqual(built.values, ['active']);
  assert.throws(() => query.selectFrom('users').where('name', 'Ada', 'ILIKE').toSQL(db.dialect), /does not support ILIKE/);

  await query.insertInto('users', { email: 'ada@example.com' }).execute(db);
  assert.equal(pool.calls.at(-1).sql, 'INSERT INTO `users` (`email`) VALUES (?)');
  assert.equal(pool.calls.at(-1).values[0], 'ada@example.com');
  await db.close();
});

test('mysql adapter normalizes result headers and commits/rolls back dedicated transactions', async () => {
  const pool = new FakeMysqlPool();
  const db = new Database(new Mysql2Adapter(pool));
  const inserted = await db.query('INSERT INTO users(email) VALUES ($1)', ['ada@example.com']);
  assert.equal(inserted.rowCount, 1);
  assert.equal(inserted.insertId, 42);

  await db.transaction(async (tx) => {
    assert.equal(tx.dialect.name, 'mysql');
    await tx.query('UPDATE accounts SET balance = balance - $1 WHERE id = $2', [10, 1]);
  });
  assert.ok(pool.connection.calls.some((call) => call.sql === 'COMMIT'));
  assert.ok(pool.connection.calls.some((call) => call.sql === 'RELEASE'));

  await assert.rejects(() => db.transaction(async () => { throw new Error('rollback expected'); }), /rollback expected/);
  assert.ok(pool.connection.calls.some((call) => call.sql === 'ROLLBACK'));
  await db.close();
});

test('migration runner emits portable TIMESTAMP metadata and uses mysql placeholders', async () => {
  const pool = new FakeMysqlPool();
  const db = new Database(new Mysql2Adapter(pool));
  const runner = new MigrationRunner(db);
  await runner.migrate([{ id: '001', name: 'initial', async up(tx) { await tx.query('CREATE TABLE accounts (id INT PRIMARY KEY)'); } }]);
  // The migration tracking DDL is intentionally executed through the pool
  // before opening the advisory-locked transaction because MariaDB/MySQL
  // implicitly commits DDL. Verify it was sent outside the transaction.
  assert.ok(pool.calls.some((call) => call.sql.includes('applied_at TIMESTAMP')));
  assert.ok(!pool.connection.calls.some((call) => call.sql.includes('CREATE TABLE IF NOT EXISTS axrnet_migrations')));
  assert.ok(pool.connection.calls.some((call) => call.sql.includes('VALUES (?, ?)')));
  await db.close();
});

test('ORM repository re-reads MySQL inserts and updates and preserves the deleted row', async () => {
  const { Repository } = await import('../packages/orm/dist/index.js');
  const pool = new FakeMysqlPool();
  pool.state = [{ id: 42, name: 'Ada' }];
  const db = new Database(new Mysql2Adapter(pool));
  const users = new Repository(db, { table: 'users', primaryKey: 'id' });

  const created = await users.create({ name: 'Ada' });
  assert.deepEqual(created, { id: 42, name: 'Ada' });
  assert.ok(pool.calls.some((call) => call.sql.startsWith('INSERT INTO `users`')));

  const updated = await users.updateById(42, { name: 'Ada Lovelace' });
  assert.deepEqual(updated, { id: 42, name: 'Ada' });
  assert.ok(pool.calls.some((call) => call.sql.startsWith('UPDATE `users`')));

  const deleted = await users.deleteById(42);
  assert.deepEqual(deleted, { id: 42, name: 'Ada' });
  assert.ok(pool.calls.some((call) => call.sql.startsWith('DELETE FROM `users`')));
  await db.close();
});
