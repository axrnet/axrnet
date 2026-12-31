# AXRNET Studio dashboard demo

This folder contains a UI prototype and a deliberately small in-memory demo API. It is not a production admin application. It has no authentication, authorization, persistent database, tenant isolation or audit trail.

Run it from the workspace root after installing dependencies and building packages:

```bash
pnpm dev:admin
```

The server binds to loopback only and rejects public host addresses. Do not remove that guard or expose this demo through a reverse proxy. Build a separate authenticated admin application for production use.

Demo task and project values are stored in process memory and are reset when the server restarts. The HTML views escape user-facing values, clamp percentages, and neutralize spreadsheet formulas during CSV export; these controls do not turn the demo API into a production security boundary.
