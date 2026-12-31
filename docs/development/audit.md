# Static source audit

AXRNET includes a read-only audit utility that inventories workspace packages and scans TypeScript/JavaScript source for likely unfinished work, suppressed diagnostics, risky patterns, package metadata inconsistencies, missing package entry points, unresolved internal dependencies, dependency cycles and test gaps.

## Run on Windows, macOS or Linux

From the AXRNET repository root:

```bash
node scripts/audit-axrnet.mjs
```

The script writes reports under the ignored `reports/` directory:

- `reports/axrnet-audit-report.md`
- `reports/axrnet-audit-report.json`

## Scope and limitations

- The script does not modify source code or package manifests.
- It does not read `.env` files, credentials or database contents.
- It does not connect to MariaDB, PostgreSQL, Redis, SMTP or other network services.
- It excludes `node_modules`, generated `dist`/`build` output, caches and coverage folders.
- TypeScript compiler API checks fall back to textual checks when required compiler APIs are unavailable.
- Findings are heuristics, not confirmed defects. Empty methods, `any`, TODO comments and lint suppressions can be intentional.

This audit is a triage tool. It does not establish framework completeness or production readiness. Findings require source review and targeted behavioral tests.
