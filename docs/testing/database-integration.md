# Database integration tests

AXRNET's database integration suite exercises the PostgreSQL and MySQL-compatible adapters against real database servers.

## Requirements

- PostgreSQL test database: `axrnet_test`
- PostgreSQL role: `axrnet_user`
- MySQL/MariaDB test database: `axrnet_test`
- MySQL/MariaDB user: `axrnet_user`
- Node.js 22.16.0 or later and the workspace's pinned pnpm toolchain.

The tests verify the configured database identity before creating test objects. Do not point these tests at production databases.

## Start local test services

The repository includes a Docker Compose stack with PostgreSQL 17, MySQL 8.4, Redis and Mailpit.

```bash
pnpm integration:up
```

Copy `.env.integration.example` to `.env.integration` and adjust only the local endpoints if required. The tracked example uses disposable local-only credentials matching the Compose stack.

Do not commit `.env.integration` or share real database passwords.

## Run database tests

```bash
pnpm test:database
```

This command builds the workspace and runs the PostgreSQL, MariaDB/MySQL integration and resilience test files.

To run the full integration harness, including optional Redis and SMTP tests:

```bash
pnpm test:integration
```

A provider whose connection URL is not configured is skipped with an explicit reason. A skipped test is not a passing integration result.

## Safety behavior

- The shared integration harness validates the database name and login role before performing database operations.
- Test tables use randomized names and are cleaned up after execution.
- Existing migration history is preserved; tests do not wipe the migration tracking table.
- PostgreSQL transactional DDL behavior is tested separately from MySQL/MariaDB DDL behavior because the engines have different transaction semantics.
- Use an isolated disposable test database with sufficient permissions to create and drop test tables.

## Stop local services

```bash
pnpm integration:down
```

This command removes the Compose test volumes. Use it only for this local disposable integration stack.
