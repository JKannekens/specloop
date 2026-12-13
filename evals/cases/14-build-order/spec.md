# Feature Specification: Build Order

**Feature Branch**: `eval-14-build-order`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Work out the order to build packages in a monorepo from their dependencies, and which can build in parallel"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Build in a valid order (Priority: P1)

A build tool reads which packages depend on which, and builds every package after the packages it depends on.

**Why this priority**: Builds fail without a valid order.

**Independent Test**: Can be fully tested by calling buildOrder on sample dependency maps.

**Acceptance Scenarios**:

1. **Given** app depends on lib and lib depends on util, **When** buildOrder is called, **Then** it returns util, lib, app
2. **Given** tasks b, a and c with no dependencies, listed in that order, **When** buildOrder is called, **Then** it returns a, b, c
3. **Given** app depends on a and b, and a, b and c have no dependencies, **When** buildOrder is called, **Then** it returns a, b, app, c, because whenever several tasks are ready the one that sorts first goes next

---

### User Story 2 - Build in parallel (Priority: P2)

To build faster, the tool groups packages into waves that can each be built in parallel.

**Why this priority**: Speeds up builds but is not required for correctness.

**Independent Test**: Can be fully tested by calling buildWaves on sample dependency maps.

**Acceptance Scenarios**:

1. **Given** app depends on lib, ui and util, lib and ui each depend on util, and util has no dependencies, **When** buildWaves is called, **Then** it returns three waves: util; then lib and ui; then app
2. **Given** tasks with no dependencies, **When** buildWaves is called, **Then** it returns one wave with all of them in sorted order

---

### User Story 3 - Explain broken dependencies (Priority: P1)

When dependencies are broken, the tool says exactly what is wrong instead of building in a bad order.

**Why this priority**: Cycles and typos in dependency names are common and confusing.

**Independent Test**: Can be fully tested by calling buildOrder and buildWaves on broken dependency maps.

**Acceptance Scenarios**:

1. **Given** app depends on ui, ui depends on lib, lib depends on net and net depends on ui, **When** buildOrder or buildWaves is called, **Then** it throws a CycleError whose cycle is lib, net, ui, lib
2. **Given** a depends on itself, **When** buildOrder is called, **Then** it throws a CycleError whose cycle is a, a
3. **Given** a depends on "missing", which is not a task, **When** buildOrder or buildWaves is called, **Then** it throws a MissingDependencyError whose task is "a" and whose dependency is "missing"

---

### Edge Cases

- No tasks gives an empty order and no waves.
- A dependency listed twice counts once.
- A cycle with tasks outside it that depend on it still reports only the cycle: if c depends on a, a on b and b on a, the cycle is a, b, a.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Every task MUST come after all of its dependencies
- **FR-002**: Names are compared as plain strings by UTF-16 code units, so "B" sorts before "a"
- **FR-003**: A task's wave is the first wave after the waves of all its dependencies (a task with no dependencies is in the first wave); tasks within a wave are sorted
- **FR-004**: A CycleError's cycle lists task names so that each one depends on the next, starting and ending with the name in the cycle that sorts first
- **FR-005**: Missing dependencies are checked before cycles; if there are several, the error names the task that sorts first, and its missing dependency that sorts first
- **FR-006**: The input MUST NOT be modified

## Assumptions

- A dependency graph has at most one cycle.

## Key Entities

- **CycleError**: An Error subclass with a `cycle` array of task names.
- **MissingDependencyError**: An Error subclass with `task` and `dependency` string properties.
