
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import mysql from 'mysql2/promise';

import { Database, query } from '../../packages/database/dist/index.js';
import { Mysql2Adapter } from '../../packages/database-mysql/dist/index.js';
import { Repository } from '../../packages/orm/dist/index.js';

if (existsSync('.env.integration') && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile('.env.integration');
}

const connectionUrl = process.env.AXRNET_TEST_MYSQL_URL;

if (!connectionUrl) {
  throw new Error('AXRNET_TEST_MYSQL_URL is missing.');
}

const suffix = randomBytes(5).toString('hex');

const usersTable = `axrnet_users_${suffix}`;
const postsTable = `axrnet_posts_${suffix}`;
const profilesTable = `axrnet_profiles_${suffix}`;
const tagsTable = `axrnet_tags_${suffix}`;
const pivotTable = `axrnet_post_tags_${suffix}`;

const q = (name) => `\`${name}\``;

const pool = mysql.createPool(connectionUrl);
const db = new Database(new Mysql2Adapter(pool));

const hooks = {
  created: [],
  updated: 0,
  deleted: [],
};

let completed = false;

try {
  // 1. Verify database.
  const identity = await db.query(
    'SELECT VERSION() AS version, DATABASE() AS database_name'
  );

  assert.equal(identity.rows[0]?.database_name, 'axrnet_test');

  console.log(`✓ Connected to ${identity.rows[0].version}`);

  // 2. Create isolated test tables.
  await db.query(`
    CREATE TABLE ${q(usersTable)} (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(120) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.query(`
    CREATE TABLE ${q(postsTable)} (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      user_id BIGINT UNSIGNED NOT NULL,
      title VARCHAR(180) NOT NULL,
      FOREIGN KEY (user_id) REFERENCES ${q(usersTable)}(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.query(`
    CREATE TABLE ${q(profilesTable)} (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      user_id BIGINT UNSIGNED NOT NULL,
      bio VARCHAR(255) NOT NULL,
      FOREIGN KEY (user_id) REFERENCES ${q(usersTable)}(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.query(`
    CREATE TABLE ${q(tagsTable)} (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.query(`
    CREATE TABLE ${q(pivotTable)} (
      post_id BIGINT UNSIGNED NOT NULL,
      tag_id BIGINT UNSIGNED NOT NULL,
      PRIMARY KEY (post_id, tag_id),
      FOREIGN KEY (post_id) REFERENCES ${q(postsTable)}(id),
      FOREIGN KEY (tag_id) REFERENCES ${q(tagsTable)}(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  console.log('✓ Test tables created');

  // 3. Define repositories and lifecycle hooks.
  const users = new Repository(db, {
    table: usersTable,
    primaryKey: 'id',

    hooks: {
      beforeCreate(values) {
        return { ...values, name: values.name.trim() };
      },

      afterCreate(record) {
        hooks.created.push(record.id);
      },

      beforeUpdate(id, values) {
        return { ...values, name: values.name.trim() };
      },

      afterUpdate() {
        hooks.updated++;
      },

      beforeDelete(id, existing) {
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

  // 4. Test ORM CREATE and generated IDs.
  const alice = await users.create({ name: ' Alice ' });
  const bob = await users.create({ name: ' Bob ' });

  assert.ok(alice.id);
  assert.ok(bob.id);
  assert.equal(alice.name, 'Alice');
  assert.equal(bob.name, 'Bob');

  assert.equal(hooks.created.length, 2);

  console.log('✓ Repository CREATE and generated primary keys');
  console.log('✓ beforeCreate / afterCreate hooks');

  // 5. Create related records.
  const post1 = await posts.create({
    user_id: alice.id,
    title: 'First post',
  });

  const post2 = await posts.create({
    user_id: alice.id,
    title: 'Second post',
  });

  await profiles.create({
    user_id: alice.id,
    bio: 'AXRNET test profile',
  });

  const tag1 = await tags.create({ name: 'TypeScript' });
  const tag2 = await tags.create({ name: 'Framework' });

  await db.query(
    `INSERT INTO ${q(pivotTable)} (post_id, tag_id) VALUES ($1, $2)`,
    [post1.id, tag1.id]
  );

  await db.query(
    `INSERT INTO ${q(pivotTable)} (post_id, tag_id) VALUES ($1, $2)`,
    [post1.id, tag2.id]
  );

  console.log('✓ Related test records created');

  // 6. Test Query Builder and bound parameters.
  const compiled = query
    .selectFrom(usersTable, db.dialect)
    .where('name', 'Alice')
    .toSQL();

  assert.ok(compiled.text.includes('?'));
  assert.deepEqual([...compiled.values], ['Alice']);

  const selected = await query
    .selectFrom(postsTable, db.dialect)
    .where('user_id', alice.id)
    .whereIn('id', [post1.id, post2.id])
    .orderBy('id', 'DESC')
    .limit(1)
    .execute(db);

  assert.equal(selected.rows.length, 1);
  assert.equal(selected.rows[0].id, post2.id);

  console.log('✓ Query Builder SELECT / WHERE / WHERE IN');
  console.log('✓ ORDER BY / LIMIT and MySQL placeholders');

  // 7. Test query safety.
  assert.throws(
    () => query.selectFrom(`${usersTable};DROP TABLE x`),
    /Unsafe SQL identifier/
  );

  assert.throws(
    () => query.updateTable(usersTable, { name: 'Unsafe' }).toSQL(db.dialect),
    /WHERE/
  );

  assert.throws(
    () => query.deleteFrom(usersTable, db.dialect).toSQL(db.dialect),
    /WHERE/
  );

  assert.throws(
    () => query.selectFrom(usersTable, db.dialect)
      .where('name', 'Alice', 'ILIKE'),
    /does not support ILIKE/
  );

  console.log('✓ Unsafe identifiers and unfiltered mutations rejected');
  console.log('✓ Unsupported MySQL ILIKE rejected');

  // 8. Test ORM UPDATE.
  const updatedPost = await posts.updateById(post2.id, {
    title: 'Updated second post',
  });

  assert.equal(updatedPost.title, 'Updated second post');

  console.log('✓ Repository UPDATE');

  // 9. Test belongsToMany and belongsTo.
  const postRelations = await posts.findManyWithRelations(
    { id: post1.id },
    ['author', 'tags']
  );

  assert.equal(postRelations.length, 1);
  assert.equal(postRelations[0].author.id, alice.id);
  assert.equal(postRelations[0].tags.length, 2);

  console.log('✓ belongsTo relation');
  console.log('✓ belongsToMany relation');

  // 10. Test hasMany and hasOne.
  const userRelations = await users.findManyWithRelations(
    { id: alice.id },
    ['posts', 'profile']
  );

  assert.equal(userRelations.length, 1);
  assert.equal(userRelations[0].posts.length, 2);
  assert.equal(userRelations[0].profile.bio, 'AXRNET test profile');

  console.log('✓ hasMany relation');
  console.log('✓ hasOne relation');

  // 11. Test lifecycle hooks during UPDATE and DELETE.
  const updatedBob = await users.updateById(bob.id, {
    name: ' Bob Updated ',
  });

  assert.equal(updatedBob.name, 'Bob Updated');
  assert.equal(hooks.updated, 1);

  const deletedBob = await users.deleteById(bob.id);

  assert.equal(deletedBob.name, 'Bob Updated');
  assert.deepEqual(hooks.deleted, ['Bob Updated']);

  console.log('✓ beforeUpdate / afterUpdate hooks');
  console.log('✓ Repository DELETE');
  console.log('✓ beforeDelete / afterDelete hooks');

  // 12. Verify persisted data.
  const persisted = await users.findById(alice.id);

  assert.equal(persisted.name, 'Alice');

  const remainingUsers = await users.findMany();

  assert.equal(remainingUsers.length, 1);

  console.log('✓ Database persistence verified');

  completed = true;

  console.log('\nAXRNET Query Builder and ORM test PASSED.');
} catch (error) {
  console.error('\nAXRNET Query Builder and ORM test FAILED:');
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
} finally {
  // Drop only the uniquely named tables created by this test.
  for (const table of [
    pivotTable,
    profilesTable,
    postsTable,
    tagsTable,
    usersTable,
  ]) {
    try {
      await db.query(`DROP TABLE IF EXISTS ${q(table)}`);
    } catch (error) {
      console.error(
        `Cleanup warning (${table}):`,
        error instanceof Error ? error.message : error
      );
      process.exitCode = 1;
    }
  }

  await db.close();

  if (completed) {
    console.log('✓ All temporary ORM tables removed');
  }
}
