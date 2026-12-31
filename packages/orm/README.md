# @axrnet/orm

A typed repository layer over `@axrnet/database`.

The current implementation includes CRUD, create/update/delete lifecycle hooks and explicit batched eager loading for `belongsTo`, `hasOne`, `hasMany` and `belongsToMany` relations.

```ts
import { Repository } from '@axrnet/orm';

const users = new Repository(db, {
  table: 'users',
  primaryKey: 'id',
  relations: {
    posts: {
      kind: 'hasMany',
      model: { table: 'posts', primaryKey: 'id' },
      localKey: 'id',
      foreignKey: 'userId',
    },
  },
});

const result = await users.findManyWithRelations({}, ['posts']);
```

Repositories also accept the `SqlExecutor` passed to a database transaction. Bind the repository to that executor to keep its reads and writes on the transaction's physical connection:

```ts
await db.transaction(async (tx) => {
  const transactionalUsers = new Repository(tx, {
    table: 'users',
    primaryKey: 'id',
  });
  await transactionalUsers.create({ name: 'Ada' });
  // Other tx.query() calls and repository operations share this transaction.
});
```

The transaction executor is invalidated when the callback completes. Do not retain it for use outside the transaction.

This is not yet a feature-complete Active Record ORM. Schema inference, identity map, nested relation planning, polymorphic relations, lazy-loading proxies and a unit-of-work/change tracker remain future work.
