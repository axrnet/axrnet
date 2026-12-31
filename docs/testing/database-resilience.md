# Database resilience tests

The database resilience tests exercise adapter and pool behavior against real PostgreSQL and MariaDB/MySQL servers.

## Coverage

The shared resilience suite covers:

- Deadlock detection when concurrent transactions acquire row locks in opposite order.
- Expected engine-specific deadlock errors and transaction rollback behavior.
- Connection release after successful transactions and callback failures.
- Pool reuse following repeated successful and intentionally failed operations.
- Replacement of a deliberately discarded pooled connection.

The tests do not claim transparent retry of an in-flight failed query, database-service failover or full network-outage recovery.

## Run

Configure `.env.integration` using `.env.integration.example`, then start the local integration stack:

```bash
pnpm integration:up
pnpm test:database
```

The database integration command includes the PostgreSQL and MariaDB resilience test files.

## Safety boundaries

- Tests validate the expected `axrnet_test` database and `axrnet_user` role before acting.
- Tables are created with unique names and removed during cleanup.
- Migration history is not cleared.
- Use disposable local databases only. Never point this suite at a production database.

See [Database integration tests](database-integration.md) for environment setup and service lifecycle commands.
