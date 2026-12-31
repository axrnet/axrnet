# Contributing to AXRNET

## Rules for framework code

1. Keep `@axrnet/core` runtime-neutral. Do not import Node.js modules there.
2. Prefer Web Platform APIs (`Request`, `Response`, `Headers`, `URL`, `ReadableStream`).
3. Use explicit dependencies. Do not add reflection-based auto-wiring or hidden global registries.
4. Keep optional infrastructure in separate packages and adapters.
5. Add tests for success paths, failure paths, and lifecycle cleanup.
6. Do not claim a capability is supported until it is implemented, documented, and tested.
7. Do not invent cryptography or authentication protocols; use maintained libraries and document trade-offs.
8. Performance claims require reproducible benchmarks and a published test environment.

## Local workflow

```bash
corepack enable
corepack prepare pnpm@12.27.0 --activate
pnpm install
pnpm test
```

## Pull request checklist

- [ ] TypeScript strict build passes.
- [ ] Tests pass.
- [ ] Public API changes are documented.
- [ ] Runtime-specific code lives in an adapter package.
- [ ] Security implications have been considered.
- [ ] Roadmap and feature matrix reflect the actual implementation state.
