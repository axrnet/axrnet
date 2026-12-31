import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
  Database,
  PostgresAdapter,
} from '../../packages/database/dist/index.js';

const execFileAsync = promisify(execFile);

const SERVICE_NAME = 'postgresql-x64-19';
const DATABASE_NAME = 'axrnet_test';

const RECOVERY_TIMEOUT_MS = 60000;
const CONNECT_TIMEOUT_MS = 2500;

const sleep = (ms) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

function readPostgresUrl() {
  const envPath = resolve(process.cwd(), '.env.integration');
  const envText = readFileSync(envPath, 'utf8');

  const line = envText
    .split(/\r?\n/)
    .find((item) =>
      /^\s*AXRNET_TEST_POSTGRES_URL\s*=/.test(item),
    );

  if (!line) {
    throw new Error(
      'AXRNET_TEST_POSTGRES_URL not found.',
    );
  }

  let value = line.slice(line.indexOf('=') + 1).trim();

  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }

  return value;
}

function validatePostgresUrl(connectionString) {
  const url = new URL(connectionString);

  assert.ok(
    ['postgres:', 'postgresql:'].includes(url.protocol),
    'Invalid PostgreSQL protocol.',
  );

  const host = url.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase();

  assert.ok(
    ['127.0.0.1', '::1', 'localhost'].includes(host),
    'PostgreSQL must use a loopback address.',
  );

  const database = decodeURIComponent(
    url.pathname.replace(/^\/+/, ''),
  );

  assert.equal(database, DATABASE_NAME);

  assert.equal(
    Number(url.port || 5432),
    5432,
    'Unexpected PostgreSQL port.',
  );

  return url;
}

async function runPowerShell(script) {
  const result = await execFileAsync(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      script,
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 1024 * 1024,
    },
  );

  if (result.stderr?.trim()) {
    console.error(result.stderr.trim());
  }

  return result.stdout?.trim() ?? '';
}

const preflightScript = String.raw`
$ErrorActionPreference = 'Stop'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)

if (-not $principal.IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
)) {
    throw 'Run this test from an elevated Administrator PowerShell.'
}

$service = Get-Service -Name 'postgresql-x64-19'

if ($service.Status -ne 'Running') {
    throw 'PostgreSQL service is not Running.'
}

$listeners = @(
    Get-NetTCPConnection -State Listen -LocalPort 5432  -ErrorAction SilentlyContinue |
    Where-Object {
        $_.LocalAddress -in @('127.0.0.1', '::1')
    }
)

if ($listeners.Count -eq 0) {
    throw 'PostgreSQL loopback listener was not found.'
}

$clients = @(
    Get-NetTCPConnection -State Established  -ErrorAction SilentlyContinue |
    Where-Object {
        $_.RemotePort -eq 5432 -and
        $_.RemoteAddress -in @('127.0.0.1', '::1')
    }
)

if ($clients.Count -gt 0) {
    $clients |
        Select-Object LocalAddress,LocalPort,RemoteAddress,
            RemotePort,OwningProcess |
        Format-Table -AutoSize |
        Out-String |
        Write-Output

    throw 'Other PostgreSQL client connections exist. Test aborted.'
}

Write-Output 'PREFLIGHT_OK: administrator, service, listener and zero active clients.'
`;

const stopAndRestartScript = String.raw`
$ErrorActionPreference = 'Stop'

$name = 'postgresql-x64-19'
$service = Get-Service -Name $name

if ($service.Status -ne 'Running') {
    throw 'PostgreSQL was not Running before the outage test.'
}

try {
    Write-Output 'STOPPING PostgreSQL service...'

    Stop-Service -Name $name -Force -ErrorAction Stop

    $service = Get-Service -Name $name
    $service.WaitForStatus(
        [System.ServiceProcess.ServiceControllerStatus]::Stopped,
        [TimeSpan]::FromSeconds(45)
    )

    Write-Output 'SERVICE_STOPPED'

    $deadline = (Get-Date).AddSeconds(20)

    do {
        $listeners = @(
            Get-NetTCPConnection -State Listen -LocalPort 5432  -ErrorAction SilentlyContinue
        )

        if ($listeners.Count -eq 0) {
            break
        }

        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $deadline)

    if ($listeners.Count -gt 0) {
        throw 'Port 5432 is still listening after service shutdown.'
    }

    Write-Output 'PostgreSQL listener is offline.'

    Start-Sleep -Seconds 5
}
finally {
    $service = Get-Service -Name $name

    if ($service.Status -ne 'Running') {
        Write-Output 'STARTING PostgreSQL service...'

        if ($service.Status -eq 'StopPending') {
            $service.WaitForStatus(
                [System.ServiceProcess.ServiceControllerStatus]::Stopped,
                [TimeSpan]::FromSeconds(30)
            )
        }

        Start-Service -Name $name -ErrorAction Stop

        $service = Get-Service -Name $name

        $service.WaitForStatus(
            [System.ServiceProcess.ServiceControllerStatus]::Running,
            [TimeSpan]::FromSeconds(60)
        )
    }
}

$deadline = (Get-Date).AddSeconds(30)

do {
    $listeners = @(
        Get-NetTCPConnection -State Listen -LocalPort 5432  -ErrorAction SilentlyContinue
    )

    if ($listeners.Count -gt 0) {
        break
    }

    Start-Sleep -Milliseconds 300
} while ((Get-Date) -lt $deadline)

if ($listeners.Count -eq 0) {
    throw 'PostgreSQL service is Running but port 5432 did not return.'
}

Write-Output 'SERVICE_RUNNING: PostgreSQL listener restored.'
`;

const ensureServiceRunningScript = String.raw`
$ErrorActionPreference = 'Stop'

$name = 'postgresql-x64-19'
$service = Get-Service -Name $name

if ($service.Status -ne 'Running') {
    if ($service.Status -eq 'StopPending') {
        $service.WaitForStatus(
            [System.ServiceProcess.ServiceControllerStatus]::Stopped,
            [TimeSpan]::FromSeconds(30)
        )
    }

    Start-Service -Name $name -ErrorAction Stop

    $service = Get-Service -Name $name

    $service.WaitForStatus(
        [System.ServiceProcess.ServiceControllerStatus]::Running,
        [TimeSpan]::FromSeconds(60)
    )
}

$deadline = (Get-Date).AddSeconds(30)

do {
    $listeners = @(
        Get-NetTCPConnection -State Listen -LocalPort 5432  -ErrorAction SilentlyContinue
    )

    if ($listeners.Count -gt 0) {
        break
    }

    Start-Sleep -Milliseconds 300
} while ((Get-Date) -lt $deadline)

if ($listeners.Count -eq 0) {
    throw 'PostgreSQL listener is not available.'
}

Write-Output 'PostgreSQL service is Running.'
`;

async function getIdentity(db) {
  const result = await db.query(`
    SELECT
      version() AS version,
      current_database() AS database_name,
      pg_backend_pid() AS backend_pid,
      pg_postmaster_start_time() AS server_started_at
  `);

  const row = result.rows[0];

  assert.equal(row.database_name, DATABASE_NAME);
  assert.match(String(row.version), /PostgreSQL/i);

  return {
    version: String(row.version),
    backendPid: Number(row.backend_pid),
    startedAt: new Date(row.server_started_at).toISOString(),
  };
}

async function waitForRecovery(db) {
  const deadline = Date.now() + RECOVERY_TIMEOUT_MS;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const identity = await getIdentity(db);

      const health = await db.query('SELECT 1 AS ok');

      assert.equal(Number(health.rows[0]?.ok), 1);

      return identity;
    } catch (error) {
      lastError = error;
      await sleep(400);
    }
  }

  throw new Error(
    `PostgreSQL recovery timed out: ${
      lastError?.message ?? 'unknown error'
    }`,
  );
}

async function main() {
  if (process.env.CI && !/^(false|0)$/i.test(process.env.CI)) {
    throw new Error('PostgreSQL service-outage probe is prohibited in CI.');
  }

  if (
    !process.argv.includes('--confirm-service-shutdown') ||
    process.env.AXRNET_ALLOW_POSTGRES_SERVICE_SHUTDOWN !== '1'
  ) {
    throw new Error(
      'DESTRUCTIVE TEST BLOCKED. This probe stops the Windows ' +
      'PostgreSQL service. To authorize a deliberate local test, ' +
      'set AXRNET_ALLOW_POSTGRES_SERVICE_SHUTDOWN=1 and pass ' +
      '--confirm-service-shutdown. Never use production or shared services.',
    );
  }

  console.warn(
    'WARNING: The PostgreSQL Windows service will be stopped and restarted.',
  );

  const connectionString = readPostgresUrl();

  validatePostgresUrl(connectionString);

  console.log('AXRNET PostgreSQL REAL SERVICE-OUTAGE PROBE');
  console.log(`Target: ${DATABASE_NAME}`);
  console.log(`Windows service: ${SERVICE_NAME}`);
  console.log('No tables or persistent rows will be created.');

  const preflight = await runPowerShell(preflightScript);
  console.log(preflight);

  const pg = await import('pg');

  const pool = new pg.Pool({
    connectionString,
    max: 1,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    keepAlive: true,
    application_name: 'axrnet-real-service-outage-probe',
  });

  const db = new Database(new PostgresAdapter(pool));

  let serviceRestored = false;

  try {
    const before = await getIdentity(db);

    console.log(
      `[PostgreSQL] Initial connection OK: ${before.version}`,
    );

    console.log(
      `[PostgreSQL] Initial backend PID: ${before.backendPid}`,
    );

    console.log(
      `[PostgreSQL] Initial server start time: ${before.startedAt}`,
    );

    let transactionStartedResolve;

    const transactionStarted = new Promise((resolvePromise) => {
      transactionStartedResolve = resolvePromise;
    });

    const transactionOutcome = db.transaction(async (tx) => {
      await tx.query('SET statement_timeout = 45000');

      const ready = await tx.query('SELECT 1 AS ok');

      assert.equal(Number(ready.rows[0]?.ok), 1);

      transactionStartedResolve();

      console.log(
        '[PostgreSQL] Long-running transaction is active.',
      );

      await tx.query('SELECT pg_sleep(90)');

      return 'unexpected-success';
    }).then(
      (value) => ({ status: 'resolved', value }),
      (error) => ({ status: 'rejected', error }),
    );

    const startupTimeout = new Promise((_, reject) => {
      setTimeout(
        () => reject(new Error('Transaction did not start in time.')),
        15000,
      );
    });

    await Promise.race([
      transactionStarted,
      startupTimeout,
    ]);

    await sleep(1000);

    console.log(
      '[PostgreSQL] Injecting REAL service shutdown and restart.',
    );

    const serviceOutput = await runPowerShell(
      stopAndRestartScript,
    );

    serviceRestored = true;

    console.log(serviceOutput);

    const interrupted = await Promise.race([
      transactionOutcome,

      sleep(20000).then(() => ({
        status: 'timeout',
      })),
    ]);

    assert.equal(
      interrupted.status,
      'rejected',
      'The active transaction was not rejected after service shutdown.',
    );

    console.log(
      `[PostgreSQL] Interrupted transaction rejected: ${
        interrupted.error.message
      }`,
    );

    console.log(
      '[PostgreSQL] Waiting for a fresh server connection.',
    );

    const after = await waitForRecovery(db);

    assert.notEqual(
      after.startedAt,
      before.startedAt,
      'PostgreSQL server start time did not change.',
    );

    assert.notEqual(
      after.backendPid,
      before.backendPid,
      'PostgreSQL backend PID was unexpectedly reused.',
    );

    console.log(
      `[PostgreSQL] Recovery OK: backend PID ${after.backendPid}`,
    );

    console.log(
      `[PostgreSQL] New server start time: ${after.startedAt}`,
    );

    const transactionResult = await db.transaction(
      async (tx) => {
        const result = await tx.query('SELECT 1 AS ok');
        return Number(result.rows[0]?.ok);
      },
    );

    assert.equal(transactionResult, 1);

    console.log(
      '[PostgreSQL] Fresh transaction committed successfully.',
    );

    console.log(
      '\nRESULT: PostgreSQL recovered after a REAL service shutdown.',
    );
  } finally {
    try {
      const output = await runPowerShell(
        ensureServiceRunningScript,
      );

      serviceRestored = true;

      console.log(output);
    } catch (error) {
      serviceRestored = false;

      console.error(
        'CRITICAL: PostgreSQL service could not be confirmed running.',
      );

      console.error(error?.message ?? error);
    }

    try {
      if (serviceRestored) {
        await db.close();
      }
    } catch (error) {
      console.error(
        'Database pool cleanup error:',
        error?.message ?? error,
      );
    }
  }
}

main().catch((error) => {
  console.error('\nPOSTGRESQL SERVICE-OUTAGE PROBE FAILED');
  console.error(error?.stack ?? error);

  process.exitCode = 1;
});