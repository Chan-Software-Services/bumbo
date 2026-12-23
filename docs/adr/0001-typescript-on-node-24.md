# 0001: TypeScript on Node 24, with no build step

Date: 2026-12-18

## Status

Accepted.

## Context

The engine is plain code that needs a good Discord library and an MCP server.
The agent team builds and reviews every change to it.
A release reaches the host and may have to be rolled back, so what runs should be easy to tell from what was reviewed.

## Decision

- Bumbo is TypeScript, run directly by Node 24 with its built-in type stripping, with no build step: `bin/bumbo`, not written yet, will run `node src/cli/main.ts`.
  The agent team reviews TypeScript well, discord.js is the strongest Discord library and the MCP SDK is TypeScript.
- `tsconfig.json` sets `strict`, `noEmit`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions` and `nodenext` modules.
  Imports carry their `.ts` extension, and `tsc --noEmit` is the typecheck.
- Node is pinned to one version in `.nvmrc`, and will be in `deploy/pins.json`, which will also hold the sha256 of its linux-x64 tarball.
  The host runs that tarball, never the system Node.
- npm with a committed `package-lock.json`, and every dependency pinned to an exact version.
- SQLite is Node's own `node:sqlite`, whose `backup` can make consistent copies, so there is no native addon.
- Biome lints and formats, and Vitest runs the tests.
  A contract suite will be a function in `test/contract/<port>.ts` that takes an adapter factory, and each adapter's test file will call it.

## Consequences

- A release is its source tree with its installed dependencies.
- TypeScript that needs compiling into something else (enums, namespaces, parameter properties) cannot be used.
- A new Node version is a reviewed change to the pins and reaches the host as a release.
