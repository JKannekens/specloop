# Feature Specification: Rate Limiter

**Feature Branch**: `eval-09-rate-limiter`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Limit how fast each API client can call us, allowing short bursts"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Allow bursts up to a limit (Priority: P1)

An API gateway lets each client make a burst of calls, then refills their allowance at a steady rate.

**Why this priority**: Protects the service from overload.

**Independent Test**: Can be fully tested with a fake clock passed as the now option.

**Acceptance Scenarios**:

1. **Given** a limiter with capacity 3 at time 0, **When** tryTake is called 4 times without time passing, **Then** the first three calls return true and the fourth returns false
2. **Given** a limiter with capacity 3 and refillPerSecond 2 that was emptied at time 0, **When** the clock reaches 500 ms, **Then** 1 token is available and tryTake returns true
3. **Given** a limiter with capacity 3 that has been idle for an hour, **When** available is called, **Then** it returns 3, never more than the capacity
4. **Given** a capacity or refillPerSecond that is not a positive number, **When** the limiter is created, **Then** it throws a RangeError

---

### User Story 2 - Calls with a cost (Priority: P2)

Expensive calls, like bulk exports, cost more than one token.

**Why this priority**: Only some endpoints need it.

**Independent Test**: Can be fully tested by calling tryTake with a cost.

**Acceptance Scenarios**:

1. **Given** a limiter with 5 tokens available, **When** tryTake(3) is called, **Then** it returns true and 2 tokens remain
2. **Given** a limiter with 2 tokens available, **When** tryTake(3) is called, **Then** it returns false and 2 tokens still remain
3. **Given** a cost larger than the capacity, or a cost that is not a positive number, **When** tryTake is called, **Then** it throws a RangeError

---

### User Story 3 - Tell clients when to retry (Priority: P3)

The gateway sends a Retry-After header, so it needs to know how long until a call would be allowed.

**Why this priority**: Helpful to clients but not required.

**Independent Test**: Can be fully tested by calling msUntil.

**Acceptance Scenarios**:

1. **Given** an empty limiter with refillPerSecond 2, **When** msUntil(1) is called, **Then** it returns 500
2. **Given** a limiter with enough tokens, **When** msUntil is called, **Then** it returns 0
3. **Given** 0.5 tokens available and refillPerSecond 3, **When** msUntil(1) is called, **Then** it returns 167, because the exact wait of 166.67 ms is rounded up

---

### Edge Cases

- A failed tryTake does not use up any tokens.
- Costs may be fractions such as 0.5.
- If the clock goes backwards, no tokens are added or removed.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: A new limiter MUST start full
- **FR-002**: Tokens refill continuously at refillPerSecond, so fractions of a token build up: after 250 ms at 2 per second, 0.5 tokens are available
- **FR-003**: available returns the current number of tokens, including fractions
- **FR-004**: msUntil(cost) returns the milliseconds until tryTake(cost) would succeed if nothing else is taken, rounded up to a whole number, and 0 if it would succeed now; it throws a RangeError for the same costs tryTake does
- **FR-005**: The cost defaults to 1
