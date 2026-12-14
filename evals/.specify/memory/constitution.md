# Eval Cases Constitution

Rules for every feature in this project: small TypeScript modules, each built from its spec.

## Core Principles

### I. Self-contained modules

Each feature is one module with no runtime dependencies: source files import only each other and
Node.js built-ins (`node:*`). Keep the code as simple as the spec allows.

### II. Documented public interface

Every exported function, class, interface, type alias and constant has a JSDoc comment
(`/** … */`) directly above it that says what it does. Internal helpers don't need one.

### III. Tests that trace to the spec

Every test file starts with a comment that quotes the acceptance scenario it covers: its clause ID
and its Given, When and Then. A reviewer can then check a test against the spec without opening
the spec.

### IV. Deterministic tests

Tests never depend on the real clock, timers or randomness. Pass times and clocks in explicitly,
or use fake timers.

## Governance

A feature's spec and plan decide what to build. This constitution decides how. Amend it by
editing this file and bumping the version.

**Version**: 1.0.0 | **Ratified**: 2026-12-14 | **Last Amended**: 2026-12-14
