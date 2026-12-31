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

## Manual PostgreSQL service-outage probe

WARNING: This is a destructive local resilience test. It deliberately
stops and restarts the Windows PostgreSQL service `postgresql-x64-19`.
Other databases hosted by the same service may become unavailable.

Safety requirements:

- Never execute this probe against production or shared database services.
- The target is restricted to the local `axrnet_test` database on loopback port 5432.
- The service must be running before the test.
- The preflight checks administrator privileges, the service, the listener and existing client connections.
- Explicit CLI and environment opt-in are both mandatory.
- The probe refuses execution in CI.
- A finally block attempts to restore the service, but cannot guarantee recovery after power loss, forced process termination or OS failure.
- Verify the PostgreSQL service is running after every test.

Run only from an elevated local PowerShell session when the database service is exclusively available for this test:

```powershell
$env:AXRNET_ALLOW_POSTGRES_SERVICE_SHUTDOWN = '1'
node tests/integration/postgres-service-outage-probe.mjs --confirm-service-shutdown
Remove-Item Env:AXRNET_ALLOW_POSTGRES_SERVICE_SHUTDOWN
```
