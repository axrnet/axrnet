# Manual database smoke tests

These scripts are optional, manual checks against a disposable local database. They are not part of the default test suite.

Run commands from the repository root so `.env.integration` is loaded from the expected location.

## Prepare

1. Copy `.env.integration.example` to `.env.integration`.
2. Confirm the URLs target the disposable `axrnet_test` databases and `axrnet_user` accounts.
3. Start the database services and build the workspace:

```bash
pnpm integration:up
pnpm build
```

## PostgreSQL

```bash
node scripts/smoke/postgres.mjs
node scripts/smoke/postgres-migration.mjs
node scripts/smoke/postgres-concurrency.mjs
node scripts/smoke/postgres-lock-timeout.mjs
node scripts/smoke/postgres-load.mjs
node scripts/smoke/postgres-orm.mjs
```

## MariaDB / MySQL-compatible adapter

```bash
node scripts/smoke/mariadb.mjs
node scripts/smoke/mariadb-migration.mjs
node scripts/smoke/mariadb-concurrency.mjs
node scripts/smoke/mariadb-load.mjs
node scripts/smoke/mariadb-recovery.mjs
node scripts/smoke/mariadb-orm.mjs
```

The scripts validate database identity before running, create uniquely named test objects and attempt cleanup. Use only disposable test databases. These checks are distinct from the automated `pnpm test:database` suite and should not be treated as performance benchmarks.
