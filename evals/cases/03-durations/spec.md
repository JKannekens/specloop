# Feature Specification: Durations

**Feature Branch**: `eval-03-durations`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Let people type timeouts like 1h30m in config files, and show durations the same way"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Read a duration (Priority: P1)

An operator writes timeouts like "1h30m" in a config file and the app reads them as seconds.

**Why this priority**: Config files can't be loaded without it.

**Independent Test**: Can be fully tested by calling parseDuration on sample strings.

**Acceptance Scenarios**:

1. **Given** the text "1h30m", **When** parseDuration is called, **Then** it returns 5400
2. **Given** the text "2d 4h" with a space between the parts, **When** parseDuration is called, **Then** it returns 187200
3. **Given** the text "90s", **When** parseDuration is called, **Then** it returns 90
4. **Given** text that is not a duration such as "", "abc", "5", "1x" or "1.5h", **When** parseDuration is called, **Then** it throws a SyntaxError
5. **Given** units out of order or repeated such as "30m1h" or "1h1h", **When** parseDuration is called, **Then** it throws a SyntaxError

---

### User Story 2 - Show a duration (Priority: P2)

A status page shows how long a job ran, in the same format people type.

**Why this priority**: Nice to have once durations can be read.

**Independent Test**: Can be fully tested by calling formatDuration on sample numbers.

**Acceptance Scenarios**:

1. **Given** 5400 seconds, **When** formatDuration is called, **Then** it returns "1h 30m"
2. **Given** 0 seconds, **When** formatDuration is called, **Then** it returns "0s"
3. **Given** 90061 seconds, **When** formatDuration is called, **Then** it returns "1d 1h 1m 1s"
4. **Given** a negative or non-integer number of seconds, **When** formatDuration is called, **Then** it throws a RangeError

---

### Edge Cases

- An amount may be larger than the next unit up: "90m" is valid and returns 5400.
- Leading and trailing spaces are ignored: " 1h " returns 3600.
- "0s" is valid and returns 0.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The units are d (86400 seconds), h (3600), m (60) and s (1), in lowercase only
- **FR-002**: Each part is a whole number (one or more digits) followed directly by its unit, with no space between them, and each unit appears at most once, in the order d, h, m, s
- **FR-003**: Parts may be separated by any number of spaces, or by none
- **FR-004**: formatDuration MUST leave out units whose amount is zero, use the largest units possible, and separate parts with one space

## Assumptions

- A number without a unit is ambiguous, so it is rejected rather than read as seconds.
