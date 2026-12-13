# Feature Specification: Cron Schedules

**Feature Branch**: `eval-12-cron`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Work out when a scheduled job runs next from its cron expression"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Next run of a simple schedule (Priority: P1)

A job scheduler stores each job's cron expression and needs to know when to run it next.

**Why this priority**: Jobs never run without it.

**Independent Test**: Can be fully tested by calling nextRun with fixed dates.

**Acceptance Scenarios**:

1. **Given** the expression "*/15 * * * *" and the time 2026-01-01T10:07:00Z, **When** nextRun is called, **Then** it returns 2026-01-01T10:15:00Z
2. **Given** the expression "0 9 * * *" and the time 2026-01-01T09:00:00Z, **When** nextRun is called, **Then** it returns 2026-01-02T09:00:00Z because the next run is strictly after the given time
3. **Given** the expression "30 8 1 * *" and the time 2026-01-15T00:00:00Z, **When** nextRun is called, **Then** it returns 2026-02-01T08:30:00Z
4. **Given** the expression "* * * * *" and the time 2026-01-01T10:07:30Z, **When** nextRun is called, **Then** it returns 2026-01-01T10:08:00Z

---

### User Story 2 - Calendar rules (Priority: P1)

Schedules for month ends, weekdays and leap days must land on the right calendar day.

**Why this priority**: Wrong days mean missed payroll and reports.

**Independent Test**: Can be fully tested by calling nextRun with expressions that restrict days.

**Acceptance Scenarios**:

1. **Given** the expression "0 0 29 2 *" and the time 2026-03-01T00:00:00Z, **When** nextRun is called, **Then** it returns 2028-02-29T00:00:00Z, the next leap day
2. **Given** the weekday expression "0 12 * * 1-5" and Friday 2026-01-02T12:00:00Z, **When** nextRun is called, **Then** it returns Monday 2026-01-05T12:00:00Z
3. **Given** the expression "0 0 13 * 5", which restricts both the day of the month and the day of the week, and the time 2026-01-01T00:00:00Z, **When** nextRun is called, **Then** it returns Friday 2026-01-02T00:00:00Z, because a day matches when either field matches
4. **Given** the expression "0 0 31 * *" and the time 2026-04-01T00:00:00Z, **When** nextRun is called, **Then** it returns 2026-05-31T00:00:00Z because April has no 31st

---

### User Story 3 - Reject bad schedules (Priority: P2)

Users type cron expressions by hand, so mistakes must be caught when the job is saved.

**Why this priority**: Prevents jobs that silently never run.

**Independent Test**: Can be fully tested by calling nextRun with invalid expressions.

**Acceptance Scenarios**:

1. **Given** an expression with the wrong number of fields, a value out of range, a step of 0 or a backwards range, such as "* * * *", "60 * * * *", "*/0 * * * *" or "5-1 * * * *", **When** nextRun is called, **Then** it throws a SyntaxError
2. **Given** an expression that can never run, such as "0 0 30 2 *" (February 30th), **When** nextRun is called, **Then** it throws a RangeError

---

### Edge Cases

- Fields may be separated by more than one space, and leading and trailing spaces are ignored.
- A list may mix forms: "1,10-12,*/20" in the minute field means minutes 0, 1, 10, 11, 12, 20 and 40.
- Day of the week 7 is out of range; Sunday is only 0.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: An expression has five fields separated by spaces: minute (0-59), hour (0-23), day of the month (1-31), month (1-12) and day of the week (0-6, 0 is Sunday)
- **FR-002**: Each field is "*" or a comma-separated list of items; an item is a number, a range "a-b" with a not greater than b, or "*" or a range followed by "/n" for every n-th value starting at the first value of the range (or the field's minimum for "*")
- **FR-003**: All times are UTC, and the result has zero seconds and milliseconds
- **FR-004**: The result is the earliest matching minute strictly after the given time
- **FR-005**: If the day-of-month and day-of-week fields are both something other than exactly "*", a day matches when either one matches; otherwise a day must match both, where "*" matches every day
- **FR-006**: The given Date MUST NOT be modified
