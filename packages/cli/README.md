# @axrnet/cli

Command-line interface for creating and operating AXRNET full-stack TypeScript applications.

## Requirements

- Node.js >=22.16.0
- An AXRNET application workspace for project commands.
- React 18+ and React DOM 18+ when using the React adapter.
- Vite 6+ for the Vite development and build workflow.

React, React DOM and Vite are optional peer dependencies.

## Installation

Install the CLI in an AXRNET application project:

```bash
pnpm add -D @axrnet/cli
```

The package exposes the `axrnet` executable.

For initial project scaffolding, use the separate `create-axrnet` package:

```bash
npm create axrnet@0.9.7 -- my-website
```

Run project commands from the generated application directory.

## Commands

### Create a project

```bash
axrnet create my-website
```

Creates an AXRNET starter project using the CLI generator.

### Development server

```bash
axrnet dev
```

Starts the development workflow for the current application.

### Production build

```bash
axrnet build
```

Builds the application using its configured AXRNET/Vite build pipeline.

### Static prerender

```bash
axrnet prerender
axrnet prerender dist-static
```

Generates a static site from a successful client/server build.

The default output directory is `dist/`. A different output directory can be supplied as the first argument.

Dynamic routes must export `generateStaticParams()` unless they explicitly export `dynamic = 'force-dynamic'`.

### Production server

```bash
axrnet start
```

Starts the production application from its generated build output.

### Code generators

The CLI provides three generators.

```bash
axrnet make:controller User
axrnet make:middleware Authentication
axrnet make:migration CreateUsers
```

Generated files are placed in:

- Controllers: `src/controllers/`
- Middleware: `src/middleware/`
- Migrations: `src/migrations/`

Generator names must start with a letter and contain only letters and numbers. Migration files receive a generated identifier.

The generated migration is a starter template containing placeholder SQL. Review and replace the generated statements before applying it to a real database.

## Starter project behavior

The generated starter includes an App Router structure, React/Vite integration, production server entry, example routes, SEO endpoints and a public favicon asset.

The generated home and About pages include an English/Persian language switch. Persian mode sets the page language to `fa`, switches the document to right-to-left direction and translates the starter guidance. The selected language is remembered in browser storage when available.

The generated blog example uses `generateStaticParams()` so its dynamic pages can be prerendered.

## Help

Run:

```bash
axrnet --help
```

The CLI prints its supported command list when invoked without a command or with `--help`.

## Package boundaries

- `@axrnet/cli` provides the `axrnet` executable and project commands.
- `create-axrnet` provides the project creation launcher used by `npm create axrnet`.
- `@axrnet/vite`, `@axrnet/app`, `@axrnet/react`, `@axrnet/ssr` and `@axrnet/node-adapter` provide the underlying runtime and build integrations.

CLI commands and generated project conventions may change during the AXRNET 0.x development series.
